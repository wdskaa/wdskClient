use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::Child;
use tokio::sync::{broadcast, Mutex};
use tracing::{info, warn};
use wdsk_protocol::dto::{CoreStartSpec, CoreStateDto, CoreStatusDto, TunModeDto, TunStackDto};
use wdsk_protocol::logging::{RotatingFileWriter, DEFAULT_MAX_BACKUPS, DEFAULT_MAX_LOG_BYTES};
use wdsk_protocol::rpc::ServicePushEvent;

use crate::dns_guard::DnsGuard;
use crate::job::JobObject;
use crate::runtime_fs::{atomic_write_bytes, prepare_secure_dir, resolve_bundled_binary};
use crate::wintun_cleanup::cleanup_ghost_wintun_adapters;

const MAX_LOG_LINES: usize = 200;

struct RunningCore {
    _job: JobObject,
    xray_child: Option<Child>,
    tun_active: bool,
    spec_fingerprint: String,
}

fn compute_service_spec_fingerprint(spec: &CoreStartSpec) -> String {
    let mut normalized_sb = spec.singbox_config.clone();
    if let Some(outbounds) = normalized_sb
        .get_mut("outbounds")
        .and_then(|v| v.as_array_mut())
    {
        for ob in outbounds {
            if ob.get("type").and_then(|v| v.as_str()) == Some("selector") {
                if let Some(obj) = ob.as_object_mut() {
                    obj.remove("default");
                }
            }
        }
    }
    serde_json::json!({
        "mode": spec.mode,
        "tun_active": spec.tun_active,
        "tun_mode": spec.tun_mode,
        "enable_dns_guard": spec.enable_dns_guard,
        "fallback_process_names": spec.fallback_process_names,
        "tun_stack": spec.tun_stack,
        "mixed_port": spec.mixed_port,
        "clash_api_port": spec.clash_api_port,
        "singbox_config": normalized_sb,
        "xray_config": spec.xray_config,
        "xray_bridge_ports": spec.xray_bridge_ports,
    })
    .to_string()
}

struct SharedState {
    status: CoreStatusDto,
    clash_secret: Option<String>,
    logs: VecDeque<String>,
}

pub struct CoreManager {
    bin_dir: PathBuf,
    runtime_dir: PathBuf,
    restrict_runtime_acl: bool,
    dns_guard: Arc<DnsGuard>,
    core_log: Option<RotatingFileWriter>,
    op_lock: Mutex<()>,
    running: Mutex<Option<RunningCore>>,
    generation: Arc<AtomicU64>,
    shared: Arc<StdMutex<SharedState>>,
    events_tx: broadcast::Sender<ServicePushEvent>,
}

impl CoreManager {
    pub fn new(
        bin_dir: PathBuf,
        runtime_dir: PathBuf,
        restrict_runtime_acl: bool,
        events_tx: broadcast::Sender<ServicePushEvent>,
    ) -> Self {
        let dns_guard = Arc::new(DnsGuard::new(runtime_dir.clone(), restrict_runtime_acl));
        let logs_dir = runtime_dir.join("logs");
        let core_log = prepare_secure_dir(&logs_dir, restrict_runtime_acl)
            .and_then(|()| {
                RotatingFileWriter::open(
                    logs_dir.join("core.log"),
                    DEFAULT_MAX_LOG_BYTES,
                    DEFAULT_MAX_BACKUPS,
                )
            })
            .ok();
        Self {
            bin_dir,
            runtime_dir,
            restrict_runtime_acl,
            dns_guard,
            core_log,
            op_lock: Mutex::new(()),
            running: Mutex::new(None),
            generation: Arc::new(AtomicU64::new(0)),
            shared: Arc::new(StdMutex::new(SharedState {
                status: CoreStatusDto::default(),
                clash_secret: None,
                logs: VecDeque::with_capacity(MAX_LOG_LINES),
            })),
            events_tx,
        }
    }

    pub fn runtime_dir(&self) -> &Path {
        &self.runtime_dir
    }

    pub fn reconcile_dns_guard_on_boot(&self) {
        self.dns_guard.reconcile_on_boot();
    }

    pub fn restore_dns_guard(&self) {
        self.dns_guard.restore_all();
    }

    pub fn bin_dir(&self) -> &Path {
        &self.bin_dir
    }

    pub fn get_status(&self) -> CoreStatusDto {
        self.shared
            .lock()
            .map(|s| s.status.clone())
            .unwrap_or_default()
    }

    pub fn get_clash_secret(&self) -> Option<String> {
        self.shared.lock().ok().and_then(|s| s.clash_secret.clone())
    }

    pub fn get_recent_logs(&self, tail: usize) -> Vec<String> {
        let limit = tail.clamp(1, MAX_LOG_LINES);
        self.shared
            .lock()
            .map(|s| {
                let skip = s.logs.len().saturating_sub(limit);
                s.logs.iter().skip(skip).cloned().collect()
            })
            .unwrap_or_default()
    }

    fn update_status(&self, status: CoreStatusDto, clash_secret: Option<Option<String>>) {
        if let Ok(mut guard) = self.shared.lock() {
            guard.status = status.clone();
            if let Some(secret) = clash_secret {
                guard.clash_secret = secret;
            }
        }
        let _ = self.events_tx.send(ServicePushEvent::CoreState(status));
    }

    fn clear_logs(&self) {
        if let Ok(mut guard) = self.shared.lock() {
            guard.logs.clear();
        }
    }

    fn push_log_shared(
        shared: &Arc<StdMutex<SharedState>>,
        core_log: Option<&RotatingFileWriter>,
        tag: &str,
        line: String,
    ) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        if let Some(writer) = core_log {
            writer.write_line_with_ts(tag, trimmed);
        }
        if let Ok(mut guard) = shared.lock() {
            if guard.logs.len() >= MAX_LOG_LINES {
                guard.logs.pop_front();
            }
            guard.logs.push_back(format!("[{tag}] {trimmed}"));
        }
    }

    pub async fn start(&self, spec: CoreStartSpec) -> Result<(CoreStatusDto, String), String> {
        if spec.mixed_port == 0 || spec.clash_api_port == 0 {
            return Err("mixed_port and clash_api_port must be >= 1".to_string());
        }
        let _guard = self.op_lock.lock().await;
        let spec_fp = compute_service_spec_fingerprint(&spec);

        // Skip full restart if an identical core configuration is already running and healthy.
        {
            let running_guard = self.running.lock().await;
            if let Some(ref active) = *running_guard {
                let cur_status = self.get_status();
                if active.spec_fingerprint == spec_fp
                    && cur_status.state == CoreStateDto::Connected
                {
                    if let Some(secret) = self.get_clash_secret() {
                        info!("CoreManager::start skipped: running core already matches spec");
                        return Ok((cur_status, secret));
                    }
                }
            }
        }

        self.clear_logs();

        prepare_secure_dir(&self.runtime_dir, self.restrict_runtime_acl)
            .map_err(|e| format!("failed to prepare runtime dir: {e}"))?;

        let singbox_bin = resolve_bundled_binary(&self.bin_dir, "sing-box.exe")
            .map_err(|e| format!("sing-box.exe error: {e}"))?;

        let prev_running = self.running.lock().await.is_some();
        self.update_status(
            CoreStatusDto {
                state: if prev_running {
                    CoreStateDto::Reloading
                } else {
                    CoreStateDto::Connecting
                },
                mode: spec.mode,
                tun_active: spec.tun_active,
                tun_mode: spec.tun_mode,
                dns_guard_active: self.dns_guard.is_engaged(),
                fallback_process_names: spec.fallback_process_names.clone(),
                mixed_port: spec.mixed_port,
                clash_api_port: spec.clash_api_port,
                active_main_server_id: spec.active_main_server_id.clone(),
                active_game_server_id: spec.active_game_server_id.clone(),
                started_at: None,
                error: None,
            },
            None,
        );

        let started_at = std::time::Instant::now();
        info!(
            "CoreManager::start begin (mode={:?}, tun_active={}, tun_mode={:?}, dns_guard={}, mixed={}, clash={})",
            spec.mode,
            spec.tun_active,
            spec.tun_mode,
            spec.enable_dns_guard,
            spec.mixed_port,
            spec.clash_api_port
        );

        // Stop any existing core cleanly before starting the new one
        self.stop_internal("start_replace").await;
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        let clash_secret = generate_clash_secret();
        let mut first_attempt_cfg = spec.singbox_config.clone();
        inject_clash_api_settings(&mut first_attempt_cfg, spec.clash_api_port, &clash_secret);
        if spec.tun_mode == TunModeDto::Scoped {
            inject_cache_file_settings(&mut first_attempt_cfg, &self.runtime_dir);
        }

        let attempt1 = self
            .try_launch_once(
                &singbox_bin,
                &spec,
                &first_attempt_cfg,
                &clash_secret,
                my_gen,
                spec_fp.clone(),
            )
            .await;

        match attempt1 {
            Ok(core) => {
                *self.running.lock().await = Some(core);
                match self.maybe_engage_dns_guard(&spec).await {
                    Ok(dns_ok) => {
                        let status = self.build_connected_status(&spec, dns_ok);
                        self.update_status(status.clone(), Some(Some(clash_secret.clone())));
                        info!(
                            "CoreManager::start complete (gen={}, dns_guard={}, elapsed_ms={})",
                            my_gen,
                            dns_ok,
                            started_at.elapsed().as_millis()
                        );
                        Ok((status, clash_secret))
                    }
                    Err(err_msg) => {
                        self.stop_internal("dns_guard_failed").await;
                        self.emit_error(&spec, &err_msg);
                        Err(err_msg)
                    }
                }
            }
            Err(first_err) => {
                // Automatic TUN fallback: mixed/system -> gvisor + IPv4-only address
                if spec.tun_active && spec.tun_stack != TunStackDto::Gvisor {
                    warn!("TUN start failed ({first_err}); retrying with gvisor fallback");
                    self.stop_internal("gvisor_fallback").await;
                    let fallback_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
                    let _ = tokio::task::spawn_blocking(cleanup_ghost_wintun_adapters).await;
                    tokio::time::sleep(Duration::from_millis(500)).await;

                    let mut fallback_cfg = first_attempt_cfg;
                    apply_gvisor_fallback(&mut fallback_cfg);

                    match self
                        .try_launch_once(
                            &singbox_bin,
                            &spec,
                            &fallback_cfg,
                            &clash_secret,
                            fallback_gen,
                            spec_fp.clone(),
                        )
                        .await
                    {
                        Ok(core) => {
                            *self.running.lock().await = Some(core);
                            match self.maybe_engage_dns_guard(&spec).await {
                                Ok(dns_ok) => {
                                    let status = self.build_connected_status(&spec, dns_ok);
                                    self.update_status(
                                        status.clone(),
                                        Some(Some(clash_secret.clone())),
                                    );
                                    info!(
                                        "CoreManager::start complete via gvisor fallback (gen={}, dns_guard={}, elapsed_ms={})",
                                        fallback_gen,
                                        dns_ok,
                                        started_at.elapsed().as_millis()
                                    );
                                    return Ok((status, clash_secret));
                                }
                                Err(err_msg) => {
                                    self.stop_internal("gvisor_dns_guard_failed").await;
                                    self.emit_error(&spec, &err_msg);
                                    return Err(err_msg);
                                }
                            }
                        }
                        Err(second_err) => {
                            self.stop_internal("gvisor_launch_failed").await;
                            let err_msg = format!(
                                "sing-box failed ({first_err}); gvisor fallback failed ({second_err})"
                            );
                            self.emit_error(&spec, &err_msg);
                            return Err(err_msg);
                        }
                    }
                }

                self.stop_internal("launch_failed").await;
                self.emit_error(&spec, &first_err);
                Err(first_err)
            }
        }
    }

    pub async fn stop(&self) -> CoreStatusDto {
        let _guard = self.op_lock.lock().await;
        self.stop_internal("rpc_stop").await;
        let prev = self.get_status();
        let next = CoreStatusDto {
            state: CoreStateDto::Disconnected,
            mode: prev.mode,
            tun_active: false,
            tun_mode: TunModeDto::Off,
            dns_guard_active: false,
            fallback_process_names: Vec::new(),
            mixed_port: prev.mixed_port,
            clash_api_port: prev.clash_api_port,
            active_main_server_id: prev.active_main_server_id,
            active_game_server_id: prev.active_game_server_id,
            started_at: None,
            error: None,
        };
        self.update_status(next.clone(), Some(None));
        next
    }

    async fn maybe_engage_dns_guard(&self, spec: &CoreStartSpec) -> Result<bool, String> {
        if !spec.enable_dns_guard || spec.tun_mode != TunModeDto::Scoped {
            return Ok(false);
        }
        let guard = Arc::clone(&self.dns_guard);
        // Use loopback `127.19.0.2` (served by sing-box `dns-in` direct inbound on port 53) so
        // Windows `dnscache` (`IP_UNICAST_IF` / SMHNR) always reaches sing-box over loopback
        // instead of sending 172.19.0.2 packets out to the physical router.
        match tokio::task::spawn_blocking(move || guard.engage("127.19.0.2", None)).await {
            Ok(Ok(_count)) => Ok(true),
            Ok(Err(err)) => {
                warn!("DnsGuard::engage failed: {err}");
                Err(format!("Scoped TUN DNS guard failed: {err}"))
            }
            Err(err) => {
                warn!("DnsGuard::engage join error: {err}");
                Err(format!("Scoped TUN DNS guard task error: {err}"))
            }
        }
    }

    async fn stop_internal(&self, reason: &str) {
        // Bump generation BEFORE terminating so the crash watcher recognizes a planned stop
        let next_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        // Restore OS DNS BEFORE tearing down wdsk-tun so 172.19.0.2 never blackholes queries
        let guard = Arc::clone(&self.dns_guard);
        let _ = tokio::task::spawn_blocking(move || guard.restore_all()).await;
        let active = self.running.lock().await.take();
        if let Some(core) = active {
            info!(
                "CoreManager::stop_internal terminating core (reason={reason}, had_tun={}, next_gen={next_gen})",
                core.tun_active
            );
            let had_tun = core.tun_active;
            core._job.terminate(0);
            if let Some(mut xray) = core.xray_child {
                let _ = tokio::time::timeout(Duration::from_secs(1), xray.wait()).await;
            }
            drop(core._job);
            if had_tun {
                // Allow Windows NDIS / Wintun driver to release wintun.dll handle cleanly
                tokio::time::sleep(Duration::from_millis(450)).await;
            }
        }
    }

    async fn try_launch_once(
        &self,
        singbox_bin: &Path,
        spec: &CoreStartSpec,
        singbox_cfg: &Value,
        clash_secret: &str,
        my_gen: u64,
        spec_fingerprint: String,
    ) -> Result<RunningCore, String> {
        if spec.tun_active {
            let _ = tokio::task::spawn_blocking(cleanup_ghost_wintun_adapters).await;
        }

        let job = JobObject::new().map_err(|e| format!("JobObject failed: {e}"))?;

        // 1) Optional Xray child process for xray-json nodes
        let mut xray_child = None;
        if let Some(xray_cfg) = &spec.xray_config {
            let xray_bin = resolve_bundled_binary(&self.bin_dir, "xray.exe")
                .map_err(|e| format!("xray.exe error: {e}"))?;
            let xray_cfg_path = self.runtime_dir.join("runtime-xray.json");
            let xray_bytes = serde_json::to_vec_pretty(xray_cfg).map_err(|e| e.to_string())?;
            atomic_write_bytes(&xray_cfg_path, &xray_bytes)
                .map_err(|e| format!("failed to write runtime-xray.json: {e}"))?;

            let asset_dir = self.bin_dir.display().to_string();
            let mut xp = job
                .spawn_child(
                    &xray_bin,
                    ["run", "-c", &xray_cfg_path.display().to_string()],
                    Some(&self.bin_dir),
                    &[("XRAY_LOCATION_ASSET", &asset_dir)],
                    true,
                )
                .map_err(|e| format!("failed to spawn xray.exe: {e}"))?;
            self.attach_log_readers(&mut xp, "xray");

            if let Some(&first_port) = spec.xray_bridge_ports.first() {
                if !wait_for_tcp_port(first_port, Duration::from_secs(4)).await {
                    return Err(format!("xray.exe failed to open port {first_port}"));
                }
            }
            xray_child = Some(xp);
        }

        // 2) Write runtime-singbox.json atomically inside protected runtime_dir
        let sb_cfg_path = self.runtime_dir.join("runtime-singbox.json");
        let sb_bytes = serde_json::to_vec_pretty(singbox_cfg).map_err(|e| e.to_string())?;
        atomic_write_bytes(&sb_cfg_path, &sb_bytes)
            .map_err(|e| format!("failed to write runtime-singbox.json: {e}"))?;

        let mut sb_child = job
            .spawn_child(
                singbox_bin,
                ["run", "-c", &sb_cfg_path.display().to_string()],
                Some(&self.bin_dir),
                &[],
                true,
            )
            .map_err(|e| format!("failed to spawn sing-box.exe: {e}"))?;
        self.attach_log_readers(&mut sb_child, "sing-box");

        // 3-step readiness verification:
        // Step 1: mixed_port TCP accept
        if !wait_for_tcp_port(spec.mixed_port, Duration::from_secs(4)).await {
            return Err(format!(
                "sing-box mixedPort {} did not become ready. {}",
                spec.mixed_port,
                self.tail_error_summary()
            ));
        }

        // Step 2: Clash API GET /version with Bearer secret
        if !wait_for_clash_version(spec.clash_api_port, clash_secret, Duration::from_millis(2500))
            .await
        {
            return Err(format!(
                "sing-box Clash API port {} did not respond. {}",
                spec.clash_api_port,
                self.tail_error_summary()
            ));
        }

        // Step 3: 350ms survival check (catches delayed TUN init crashes)
        tokio::time::sleep(Duration::from_millis(350)).await;
        if let Ok(Some(code)) = sb_child.try_wait() {
            return Err(format!(
                "sing-box exited immediately ({code}). {}",
                self.tail_error_summary()
            ));
        }

        info!(
            "sing-box started successfully (mixed={}, clash={}, tun={})",
            spec.mixed_port, spec.clash_api_port, spec.tun_active
        );

        // Spawn crash-watcher so unexpected sing-box exits immediately restore DNS and emit CoreState::Error
        let watch_gen = Arc::clone(&self.generation);
        let watch_shared = Arc::clone(&self.shared);
        let watch_dns = Arc::clone(&self.dns_guard);
        let watch_tx = self.events_tx.clone();
        tokio::spawn(async move {
            let exit_res = sb_child.wait().await;
            if watch_gen.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let reason = match exit_res {
                Ok(st) => format!("sing-box exited unexpectedly ({st})"),
                Err(e) => format!("sing-box wait error: {e}"),
            };
            warn!("{reason}");
            let _ = tokio::task::spawn_blocking(move || watch_dns.restore_all()).await;
            let next_status = if let Ok(mut guard) = watch_shared.lock() {
                guard.clash_secret = None;
                guard.status.state = CoreStateDto::Error;
                guard.status.tun_active = false;
                guard.status.tun_mode = TunModeDto::Off;
                guard.status.dns_guard_active = false;
                guard.status.fallback_process_names.clear();
                guard.status.started_at = None;
                guard.status.error = Some(reason);
                Some(guard.status.clone())
            } else {
                None
            };
            if let Some(st) = next_status {
                let _ = watch_tx.send(ServicePushEvent::CoreState(st));
            }
        });

        Ok(RunningCore {
            _job: job,
            xray_child,
            tun_active: spec.tun_active,
            spec_fingerprint,
        })
    }

    fn attach_log_readers(&self, child: &mut Child, tag: &'static str) {
        if let Some(stdout) = child.stdout.take() {
            let shared = Arc::clone(&self.shared);
            let core_log = self.core_log.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    Self::push_log_shared(&shared, core_log.as_ref(), tag, line);
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let shared = Arc::clone(&self.shared);
            let core_log = self.core_log.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    Self::push_log_shared(&shared, core_log.as_ref(), tag, line);
                }
            });
        }
    }

    fn tail_error_summary(&self) -> String {
        let recent = self.get_recent_logs(6);
        recent.join(" | ").chars().take(260).collect()
    }

    fn build_connected_status(&self, spec: &CoreStartSpec, dns_guard_active: bool) -> CoreStatusDto {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        CoreStatusDto {
            state: CoreStateDto::Connected,
            mode: spec.mode,
            tun_active: spec.tun_active,
            tun_mode: spec.tun_mode,
            dns_guard_active,
            fallback_process_names: spec.fallback_process_names.clone(),
            mixed_port: spec.mixed_port,
            clash_api_port: spec.clash_api_port,
            active_main_server_id: spec.active_main_server_id.clone(),
            active_game_server_id: spec.active_game_server_id.clone(),
            started_at: Some(now_ms),
            error: None,
        }
    }

    fn emit_error(&self, spec: &CoreStartSpec, message: &str) {
        self.update_status(
            CoreStatusDto {
                state: CoreStateDto::Error,
                mode: spec.mode,
                tun_active: false,
                tun_mode: TunModeDto::Off,
                dns_guard_active: false,
                fallback_process_names: Vec::new(),
                mixed_port: spec.mixed_port,
                clash_api_port: spec.clash_api_port,
                active_main_server_id: spec.active_main_server_id.clone(),
                active_game_server_id: spec.active_game_server_id.clone(),
                started_at: None,
                error: Some(message.to_string()),
            },
            Some(None),
        );
    }
}

fn generate_clash_secret() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn inject_clash_api_settings(cfg: &mut Value, clash_api_port: u16, secret: &str) {
    if let Some(root) = cfg.as_object_mut() {
        let exp = root
            .entry("experimental")
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        if let Some(exp_obj) = exp.as_object_mut() {
            let clash = exp_obj
                .entry("clash_api")
                .or_insert_with(|| Value::Object(serde_json::Map::new()));
            if let Some(clash_obj) = clash.as_object_mut() {
                // Force loopback-only binding so Clash API can never be exposed on 0.0.0.0
                clash_obj.insert(
                    "external_controller".to_string(),
                    Value::String(format!("127.0.0.1:{clash_api_port}")),
                );
                clash_obj.insert("secret".to_string(), Value::String(secret.to_string()));
            }
        }
    }
}

fn inject_cache_file_settings(cfg: &mut Value, runtime_dir: &Path) {
    if let Some(root) = cfg.as_object_mut() {
        let exp = root
            .entry("experimental")
            .or_insert_with(|| Value::Object(serde_json::Map::new()));
        if let Some(exp_obj) = exp.as_object_mut() {
            let cache_path = runtime_dir.join("cache.db").display().to_string();
            exp_obj.insert(
                "cache_file".to_string(),
                serde_json::json!({
                    "enabled": true,
                    "path": cache_path,
                    "store_fakeip": true
                }),
            );
        }
    }
}

fn apply_gvisor_fallback(cfg: &mut Value) {
    if let Some(inbounds) = cfg.get_mut("inbounds").and_then(|v| v.as_array_mut()) {
        for inbound in inbounds {
            if inbound.get("type").and_then(|v| v.as_str()) == Some("tun") {
                if let Some(obj) = inbound.as_object_mut() {
                    obj.insert("stack".to_string(), Value::String("gvisor".to_string()));
                    obj.insert(
                        "address".to_string(),
                        serde_json::json!(["172.19.0.1/30"]),
                    );
                    if let Some(ra) = obj.get_mut("route_address").and_then(|v| v.as_array_mut()) {
                        ra.retain(|item| {
                            item.as_str()
                                .map(|s| !s.contains(':'))
                                .unwrap_or(true)
                        });
                    }
                }
            }
        }
    }
}

async fn wait_for_tcp_port(port: u16, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    while tokio::time::Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    false
}

async fn wait_for_clash_version(port: u16, secret: &str, timeout: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + timeout;
    let req = format!(
        "GET /version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {secret}\r\nConnection: close\r\n\r\n"
    );
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(mut stream)) =
            tokio::time::timeout(Duration::from_millis(450), TcpStream::connect(("127.0.0.1", port)))
                .await
        {
            if stream.write_all(req.as_bytes()).await.is_ok() {
                let mut buf = [0u8; 64];
                if let Ok(Ok(n)) =
                    tokio::time::timeout(Duration::from_millis(450), stream.read(&mut buf)).await
                {
                    let head = String::from_utf8_lossy(&buf[..n]);
                    if head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200") {
                        return true;
                    }
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    false
}
