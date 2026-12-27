use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex as AsyncMutex;
use tracing::{info, warn};
use wdsk_protocol::dto::{
    ChromePolicySpec, CoreModeDto, CoreStartSpec, CoreStateDto, CoreStatusDto, TunModeDto,
    TunStackDto,
};
use wdsk_protocol::rpc::{RpcMethod, RpcValue};

use crate::config::store::ConfigStore;
use crate::core::app_presets::{resolve_tun_plan, ResolvedTunPlan};
use crate::core::happ_bridge::is_port_alive;
use crate::core::singbox_config_gen::{
    expand_process_companions, generate_core_configs, process_name_key, server_outbound_tag,
    GenerateCoreConfigsInput,
};
use crate::network::clash_api::{
    close_connections_for_selectors, fetch_mounted_selector_state, put_selector_outbound,
};
use crate::network::guard::{GuardEnforceInput, NetworkGuardService};
use crate::network::routing_sync::RoutingSyncService;
use crate::network::telemetry::TelemetryService;
use crate::pipe_client::PipeClient;
use crate::system::game_autoswitch::{GameAutoSwitchController, GameSwitchAction};
use crate::system::process_watcher::{ProcessKind, ProcessPollSnapshot, ProcessStateEvent, ProcessWatcher};

const ROUTING_RELOAD_DEBOUNCE_MS: u64 = 900;
const STARTUP_AUTOCONNECT_BACKOFF_SECS: [u64; 2] = [2, 4];

const FULL_TUN_AI_RESET_CANDIDATES: &[&str] = &[
    "Antigravity.exe",
    "language_server.exe",
    "language_server_windows_x64.exe",
    "Claude.exe",
    "Gemini.exe",
];

/// Collects executable names whose stale direct (non-TUN, non-LAN) TCP sockets should be reset
/// right after `CoreStart` succeeds so already-open HTTP/2 & gRPC apps (e.g. Antigravity IDE +
/// `language_server.exe`, Telegram) immediately reconnect through `wdsk-tun` without restart.
pub fn collect_post_connect_tcp_reset_processes(cfg: &Value, routing_mode: &str) -> Vec<String> {
    let mut excluded: HashSet<String> = HashSet::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();

    if let Some(apps) = cfg.get("appTunRules").and_then(|v| v.as_array()) {
        for r in apps {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let Some(pn) = r.get("processName").and_then(|v| v.as_str()) else {
                continue;
            };
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("vpn");
            if action == "direct_zapret" {
                for exp in expand_process_companions(pn) {
                    excluded.insert(process_name_key(&exp));
                }
            }
        }
        for r in apps {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let Some(pn) = r.get("processName").and_then(|v| v.as_str()) else {
                continue;
            };
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("vpn");
            if action == "vpn" {
                for exp in expand_process_companions(pn) {
                    let key = process_name_key(&exp);
                    if !key.is_empty() && !excluded.contains(&key) && seen.insert(key) {
                        out.push(exp);
                    }
                }
            }
        }
    }

    if routing_mode == "tun" {
        for &cand in FULL_TUN_AI_RESET_CANDIDATES {
            let key = process_name_key(cand);
            if !excluded.contains(&key) && seen.insert(key) {
                out.push(cand.to_string());
            }
        }
    }

    out
}

/// Pure predicate deciding whether startup auto-connect should be attempted on the
/// first `Welcome` handshake from `wdsk-service`.
pub fn should_attempt_startup_autoconnect(
    initial_status: &CoreStatusDto,
    cfg: &Value,
    servers: &[Value],
) -> bool {
    if initial_status.state != CoreStateDto::Disconnected {
        return false;
    }
    let enabled = cfg
        .get("autoConnectOnLaunch")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !enabled {
        return false;
    }
    let mode = cfg.get("mode").and_then(|v| v.as_str()).unwrap_or("core");
    mode == "happ-bridge" || !servers.is_empty()
}

/// Coalesces rapid bursts of routing rule toggles into at most one deferred core reload.
#[derive(Default)]
pub struct RoutingReloadCoalescer {
    seq: AtomicU64,
}

impl RoutingReloadCoalescer {
    pub fn new() -> Self {
        Self {
            seq: AtomicU64::new(0),
        }
    }

    pub fn bump(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn is_latest(&self, token: u64) -> bool {
        self.seq.load(Ordering::SeqCst) == token
    }
}

/// Computes a deterministic canonical fingerprint for a `CoreStartSpec`.
/// Strips `selector.default` fields (which are mutated at runtime via Clash API Hot-Swap)
/// so unchanged routing edits after a Hot-Swap never trigger an unnecessary core restart.
pub fn compute_core_spec_fingerprint(spec: &CoreStartSpec) -> String {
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
    json!({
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

#[derive(Default)]
struct RuntimeOverlay {
    mounted_server_ids: HashSet<String>,
    effective_main_server_id: Option<String>,
    effective_game_server_id: Option<String>,
    active_xray_ports: HashMap<String, u16>,
    active_routing_mode: String,
    active_spec_fingerprint: Option<String>,
}

/// Central Stage 2B VPN lifecycle orchestrator.
/// Enforces strict lock ordering: `op_lock (tokio::Mutex)` -> short `StdMutex` (never held across `.await`).
pub struct VpnOrchestrator {
    op_lock: AsyncMutex<()>,
    overlay: StdMutex<RuntimeOverlay>,
    reload_coalescer: RoutingReloadCoalescer,
    startup_autoconnect_attempted: AtomicBool,
    user_op_epoch: AtomicU64,
    store: Arc<ConfigStore>,
    pipe: Arc<PipeClient>,
    guard: Arc<NetworkGuardService>,
    routing_sync: Arc<RoutingSyncService>,
    telemetry: Arc<TelemetryService>,
    process_watcher: Arc<ProcessWatcher>,
    game_autoswitch: Arc<GameAutoSwitchController>,
    app: AppHandle,
}

impl VpnOrchestrator {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        app: AppHandle,
        store: Arc<ConfigStore>,
        pipe: Arc<PipeClient>,
        guard: Arc<NetworkGuardService>,
        routing_sync: Arc<RoutingSyncService>,
        telemetry: Arc<TelemetryService>,
        process_watcher: Arc<ProcessWatcher>,
        game_autoswitch: Arc<GameAutoSwitchController>,
    ) -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
            overlay: StdMutex::new(RuntimeOverlay::default()),
            reload_coalescer: RoutingReloadCoalescer::new(),
            startup_autoconnect_attempted: AtomicBool::new(false),
            user_op_epoch: AtomicU64::new(0),
            store,
            pipe,
            guard,
            routing_sync,
            telemetry,
            process_watcher,
            game_autoswitch,
            app,
        }
    }

    pub async fn effective_status_json(&self) -> Value {
        let mut st = self.pipe.cached_core_status();
        if let Ok(ov) = self.overlay.lock() {
            if st.state == CoreStateDto::Connected {
                if ov.effective_main_server_id.is_some() {
                    st.active_main_server_id = ov.effective_main_server_id.clone();
                }
                if ov.effective_game_server_id.is_some() {
                    st.active_game_server_id = ov.effective_game_server_id.clone();
                }
            }
        }
        let happ_port = self
            .store
            .get_config()
            .pointer("/network/happSocksPort")
            .and_then(|v| v.as_u64())
            .unwrap_or(10808) as u16;
        let happ_alive = is_port_alive(happ_port, 250).await;
        status_to_frontend_json(&st, happ_alive)
    }

    /// Manual connect / autoConnectOnLaunch entry point (`connectWithInitialWatcherSync`):
    /// 1) Silently syncs ProcessWatcher so already-running games/apps are detected without racing.
    /// 2) Marks user intent (`mark_user_connected`) so closing an already-open game restores main server instead of disconnecting.
    /// 3) Starts/reloads the core with the right TUN state.
    pub async fn connect_with_initial_watcher_sync(&self) -> Result<Value, String> {
        self.user_op_epoch.fetch_add(1, Ordering::SeqCst);
        self.connect_with_initial_watcher_sync_inner().await
    }

    async fn connect_with_initial_watcher_sync_inner(&self) -> Result<Value, String> {
        let _guard = self.op_lock.lock().await;
        let cfg = self.store.get_config();
        let snap = self.process_watcher.sync_now_silent(&cfg);
        self.game_autoswitch.sync_active_apps(&snap.active_apps);
        self.game_autoswitch.mark_user_connected();

        self.connect_or_reload_locked(None).await
    }

    /// Triggers `autoConnectOnLaunch` at most once per process lifetime on the first
    /// `PipeLifecycleEvent::Welcome` from `wdsk-service`. Runs in a background task so it
    /// never blocks the pipe event loop, retries up to 3 times on transient boot-time errors
    /// (e.g. network adapter not yet up), and aborts immediately if the user performs any
    /// manual connect/disconnect or the app begins shutting down.
    pub fn maybe_spawn_startup_autoconnect(self: &Arc<Self>, initial_status: &CoreStatusDto) {
        if self.startup_autoconnect_attempted.swap(true, Ordering::SeqCst) {
            return;
        }
        let cfg = self.store.get_config();
        let servers = self.store.get_servers();
        if !should_attempt_startup_autoconnect(initial_status, &cfg, &servers) {
            return;
        }

        let initial_epoch = self.user_op_epoch.load(Ordering::SeqCst);
        let orch = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let max_attempts = STARTUP_AUTOCONNECT_BACKOFF_SECS.len() + 1;
            for attempt in 0..max_attempts {
                if attempt > 0 {
                    let delay_sec = STARTUP_AUTOCONNECT_BACKOFF_SECS[attempt - 1];
                    tokio::time::sleep(Duration::from_secs(delay_sec)).await;
                }

                if orch.user_op_epoch.load(Ordering::SeqCst) != initial_epoch {
                    info!("Startup auto-connect cancelled due to manual user operation");
                    return;
                }
                if orch
                    .app
                    .try_state::<crate::state::AppState>()
                    .is_some_and(|st| st.main_window.is_quitting())
                {
                    return;
                }
                if !orch.pipe.is_service_available() {
                    warn!("Startup auto-connect paused: wdsk-service pipe unavailable");
                    continue;
                }
                if orch.pipe.cached_core_status().state != CoreStateDto::Disconnected {
                    return;
                }
                let fresh_cfg = orch.store.get_config();
                if !fresh_cfg
                    .get("autoConnectOnLaunch")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    return;
                }

                info!(
                    "Running startup autoConnectOnLaunch (attempt {}/{})",
                    attempt + 1,
                    max_attempts
                );
                match orch.connect_with_initial_watcher_sync_inner().await {
                    Ok(status_json) => {
                        let connected = status_json
                            .get("state")
                            .and_then(|v| v.as_str())
                            .is_some_and(|s| s == "connected");
                        if connected {
                            orch.show_startup_autoconnect_hud(&status_json);
                            return;
                        }
                    }
                    Err(err) => {
                        warn!(
                            "Startup autoConnectOnLaunch attempt {}/{} failed: {err}",
                            attempt + 1,
                            max_attempts
                        );
                    }
                }
            }
        });
    }

    fn show_startup_autoconnect_hud(&self, status_json: &Value) {
        let cfg = self.store.get_config();
        let show_hud = cfg
            .pointer("/gameHud/showOnAutoConnect")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if !show_hud {
            return;
        }
        let Some(app_state) = self.app.try_state::<crate::state::AppState>() else {
            return;
        };
        let live_accent = app_state
            .last_live_accent
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let accent = crate::windows::hud_window::resolve_hud_accent(&cfg, live_accent.as_ref());
        let corner = cfg
            .pointer("/gameHud/corner")
            .and_then(|v| v.as_str())
            .unwrap_or("top-right")
            .to_string();
        let duration_ms = cfg
            .pointer("/gameHud/durationMs")
            .and_then(|v| v.as_u64())
            .unwrap_or(4200);
        let servers = self.store.get_servers();
        let mode_str = status_json
            .get("mode")
            .and_then(|v| v.as_str())
            .unwrap_or("core");
        let active_id = status_json
            .get("activeMainServerId")
            .and_then(|v| v.as_str())
            .or_else(|| cfg.get("activeMainServerId").and_then(|v| v.as_str()));
        let srv = active_id.and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        });
        let server_name = if mode_str == "happ-bridge" {
            "Happ Bridge".to_string()
        } else if let Some(s) = srv {
            let sid = s.get("id").and_then(|v| v.as_str()).unwrap_or("");
            cfg.get("serverCustomizations")
                .and_then(|m| m.get(sid))
                .and_then(|c| c.get("customName"))
                .and_then(|v| v.as_str())
                .filter(|name| !name.trim().is_empty())
                .or_else(|| s.get("name").and_then(|v| v.as_str()))
                .unwrap_or("Активный сервер")
                .to_string()
        } else {
            "Активный сервер".to_string()
        };
        let country_code = srv
            .and_then(|s| s.get("countryCode").and_then(|v| v.as_str()))
            .unwrap_or("UN")
            .to_string();
        let latency_ms = srv
            .and_then(|s| s.get("lastLatencyMs").and_then(|v| v.as_u64()))
            .map(|ms| ms as u32);
        let payload = crate::windows::hud_window::GameHudPayload {
            id: 0,
            kind: "auto-connect".to_string(),
            corner,
            duration_ms,
            title_line: "wdskClient · VPN запущен".to_string(),
            subtitle_prefix: None,
            server_name,
            country_code,
            latency_ms,
            badge_text: None,
            accent_hex: accent.accent_hex,
            accent_rgb: accent.accent_rgb,
            use_brand_gradient: accent.use_brand_gradient,
            is_disconnected: Some(false),
        };
        let hud_mgr = Arc::clone(&app_state.hud_window);
        let app_h = self.app.clone();
        tauri::async_runtime::spawn(async move {
            hud_mgr.show(app_h, payload).await;
        });
    }

    pub async fn connect_or_reload(&self, force_tun: Option<bool>) -> Result<Value, String> {
        self.user_op_epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.op_lock.lock().await;
        self.connect_or_reload_locked(force_tun).await
    }

    fn compute_effective_tun_plan(&self, cfg: &Value, force_tun: Option<bool>) -> ResolvedTunPlan {
        let snap = self.process_watcher.snapshot();
        let active_keys: HashSet<String> = snap
            .active_apps
            .iter()
            .map(|a| process_name_key(a))
            .filter(|k| !k.is_empty())
            .collect();
        let mut plan = resolve_tun_plan(cfg, snap.active_game.as_deref(), &active_keys);
        if let Some(forced) = force_tun {
            if !forced {
                plan.mode = TunModeDto::Off;
                plan.fallback_process_names.clear();
            } else if plan.mode == TunModeDto::Off {
                let routing_mode = cfg
                    .pointer("/network/routingMode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("hybrid");
                plan.mode = if routing_mode == "tun" {
                    TunModeDto::FullSystem
                } else {
                    TunModeDto::FullIntercept
                };
            }
        }
        plan
    }

    async fn connect_or_reload_locked(&self, force_tun: Option<bool>) -> Result<Value, String> {
        let cfg = self.store.get_config();
        let servers = self.store.get_servers();

        let mode_str = cfg.get("mode").and_then(|v| v.as_str()).unwrap_or("core");
        let mode = if mode_str == "happ-bridge" {
            CoreModeDto::HappBridge
        } else {
            CoreModeDto::Core
        };
        let routing_mode = cfg
            .pointer("/network/routingMode")
            .and_then(|v| v.as_str())
            .unwrap_or("hybrid")
            .to_string();
        let plan = self.compute_effective_tun_plan(&cfg, force_tun);
        let tun_active = plan.tun_active();
        let tun_stack_str = cfg
            .pointer("/network/tunStack")
            .and_then(|v| v.as_str())
            .unwrap_or("system");
        let tun_stack = match tun_stack_str {
            "gvisor" => TunStackDto::Gvisor,
            _ => TunStackDto::System,
        };

        let mixed_port = cfg
            .pointer("/network/mixedPort")
            .and_then(|v| v.as_u64())
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&p| p > 0)
            .unwrap_or(12080);
        let clash_api_port = cfg
            .pointer("/network/clashApiPort")
            .and_then(|v| v.as_u64())
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&p| p > 0)
            .unwrap_or(19090);

        let main_id = cfg
            .get("activeMainServerId")
            .and_then(|v| v.as_str())
            .map(String::from);
        let game_id = cfg
            .get("defaultGameServerId")
            .and_then(|v| v.as_str())
            .map(String::from);
        let main_server = main_id.as_deref().and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        });
        let game_server = game_id.as_deref().and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        });

        let existing_xray = self
            .overlay
            .lock()
            .map(|g| g.active_xray_ports.clone())
            .unwrap_or_default();

        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server,
            game_server,
            all_servers: &servers,
            tun_active,
            tun_mode: plan.mode,
            scoped_domains: &plan.scoped_domains,
            scoped_ipv4_cidrs: &plan.scoped_ipv4_cidrs,
            scoped_ipv6_cidrs: &plan.scoped_ipv6_cidrs,
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port,
            clash_api_port,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_xray,
        });

        let spec = CoreStartSpec {
            mode,
            tun_active,
            tun_mode: plan.mode,
            enable_dns_guard: plan.enable_dns_guard(),
            fallback_process_names: plan.fallback_process_names.clone(),
            tun_stack,
            mixed_port,
            clash_api_port,
            active_main_server_id: main_id.clone(),
            active_game_server_id: game_id.clone(),
            singbox_config: generated.singbox_config,
            xray_config: generated.xray_config,
            xray_bridge_ports: generated.xray_bridge_ports,
        };
        let spec_fp = compute_core_spec_fingerprint(&spec);

        // Start PAC HTTP server and sync PAC + Zapret user list before enforcing WinINet
        let _ = self.routing_sync.start_pac_server().await;
        self.routing_sync.sync_zen_pac(&cfg, mixed_port, false);
        self.routing_sync.sync_zapret_user_list(&cfg);

        // Call privileged wdsk-service with >=30s timeout (allows 3-step readiness + gvisor fallback)
        info!(
            "Orchestrator starting core (mode={:?}, tun_active={}, tun_mode={:?}, dns_guard={}, fallback_procs={})",
            spec.mode,
            spec.tun_active,
            spec.tun_mode,
            spec.enable_dns_guard,
            spec.fallback_process_names.len()
        );
        let core_start_ts = std::time::Instant::now();
        let rpc_res = self
            .pipe
            .call(RpcMethod::CoreStart(Box::new(spec)), Duration::from_secs(35))
            .await
            .map_err(|e| e.message)?;

        let (status, clash_secret) = match rpc_res {
            RpcValue::CoreStarted {
                status,
                clash_secret,
            } => (status, clash_secret),
            other => return Err(format!("unexpected CoreStart response: {other:?}")),
        };
        info!(
            "Orchestrator core started (state={:?}, tun_mode={:?}, dns_guard={}, elapsed_ms={})",
            status.state,
            status.tun_mode,
            status.dns_guard_active,
            core_start_ts.elapsed().as_millis()
        );

        // Enforce active selectors via Clash API right after CoreStart: in Scoped TUN,
        // sing-box's `cache_file` (`cache.db`, enabled for `store_fakeip: true`) always
        // restores previously persisted selector choices and overrides `"default"` on restart.
        if mode == CoreModeDto::Core && !clash_secret.is_empty() {
            if let Some(ref mid) = main_id {
                let target_tag = server_outbound_tag(mid);
                if !put_selector_outbound(
                    status.clash_api_port,
                    &clash_secret,
                    "proxy-main",
                    &target_tag,
                )
                .await
                {
                    warn!("Post-start selector sync failed for proxy-main -> {target_tag}");
                }
            }
            if let Some(ref gid) = game_id {
                if status.tun_active && status.tun_mode != TunModeDto::Scoped {
                    let target_tag = server_outbound_tag(gid);
                    let _ = put_selector_outbound(
                        status.clash_api_port,
                        &clash_secret,
                        "proxy-game",
                        &target_tag,
                    )
                    .await;
                }
            }
        }

        if let Ok(mut ov) = self.overlay.lock() {
            ov.mounted_server_ids = generated.mounted_server_ids;
            ov.effective_main_server_id = main_id;
            ov.effective_game_server_id = game_id;
            ov.active_xray_ports = generated.xray_port_map;
            ov.active_routing_mode = routing_mode.clone();
            ov.active_spec_fingerprint = Some(spec_fp);
        }

        // Enforce WinINet NetworkGuard + Chrome policies (if takeover)
        self.enforce_network_guard(&cfg, true, status.mixed_port, false)
            .await;
        self.sync_chrome_policies_if_takeover(&cfg, true, status.mixed_port)
            .await;

        // Flush Windows DNS cache and reset stale direct external TCP sockets of VPN-routed apps
        // AFTER wdsk-tun and mixed-in are ready, so persistent HTTP/2 & gRPC clients (e.g.
        // Antigravity.exe + language_server.exe) recover online immediately without IDE restart.
        let reset_procs = if status.tun_active {
            collect_post_connect_tcp_reset_processes(&cfg, &routing_mode)
        } else {
            Vec::new()
        };
        let reset_proc_count = reset_procs.len();
        let reset_ts = std::time::Instant::now();
        if let Ok(RpcValue::TcpResetCount(closed)) = self
            .pipe
            .call(
                RpcMethod::ResetTcp {
                    process_names: reset_procs,
                    flush_dns: true,
                },
                Duration::from_secs(5),
            )
            .await
        {
            info!(
                "Post-connect ResetTcp completed (target_procs={}, closed_conns={}, elapsed_ms={})",
                reset_proc_count,
                closed,
                reset_ts.elapsed().as_millis()
            );
        }

        // Start live Clash WS telemetry
        self.telemetry
            .start(status.mixed_port, status.clash_api_port, clash_secret);

        let happ_port = cfg
            .pointer("/network/happSocksPort")
            .and_then(|v| v.as_u64())
            .unwrap_or(10808) as u16;
        let happ_alive = is_port_alive(happ_port, 250).await;
        let payload = status_to_frontend_json(&status, happ_alive);
        let _ = self.app.emit("core:state", &payload);
        Ok(payload)
    }

    pub async fn disconnect(&self) -> Result<Value, String> {
        self.user_op_epoch.fetch_add(1, Ordering::SeqCst);
        let _guard = self.op_lock.lock().await;
        self.disconnect_locked().await
    }

    async fn disconnect_locked(&self) -> Result<Value, String> {
        self.telemetry.stop();

        let status = if self.pipe.is_service_available() {
            match self
                .pipe
                .call(RpcMethod::CoreStop, Duration::from_secs(15))
                .await
            {
                Ok(RpcValue::CoreStatus(s)) => s,
                _ => CoreStatusDto::default(),
            }
        } else {
            CoreStatusDto::default()
        };

        self.reload_coalescer.bump();
        if let Ok(mut ov) = self.overlay.lock() {
            ov.mounted_server_ids.clear();
            ov.effective_main_server_id = None;
            ov.effective_game_server_id = None;
            ov.active_xray_ports.clear();
            ov.active_spec_fingerprint = None;
        }

        let cfg = self.store.get_config();
        self.enforce_network_guard(&cfg, false, status.mixed_port, false)
            .await;
        self.sync_chrome_policies_if_takeover(&cfg, false, status.mixed_port)
            .await;

        let payload = status_to_frontend_json(&status, false);
        let _ = self.app.emit("core:state", &payload);
        Ok(payload)
    }

    /// Zero-downtime Hot-Swap via Clash API `PUT /proxies/<selector>`, enforcing all 5 safety invariants
    /// and falling back to full `CoreStart` reload if any invariant is not met.
    pub async fn hot_switch_server(
        &self,
        role: &str,
        server_id: &str,
        also_sync_game: bool,
    ) -> Result<(bool, Value), String> {
        let _guard = self.op_lock.lock().await;
        self.hot_switch_server_locked(role, server_id, also_sync_game)
            .await
    }

    async fn hot_switch_server_locked(
        &self,
        role: &str,
        server_id: &str,
        also_sync_game: bool,
    ) -> Result<(bool, Value), String> {
        let cfg = self.store.get_config();
        let st = self.pipe.cached_core_status();
        let clash_secret = self.pipe.cached_clash_secret();
        let routing_mode = cfg
            .pointer("/network/routingMode")
            .and_then(|v| v.as_str())
            .unwrap_or("hybrid");

        let (is_mounted, mode_unchanged) = self
            .overlay
            .lock()
            .map(|ov| {
                (
                    ov.mounted_server_ids.contains(server_id),
                    ov.active_routing_mode.is_empty() || ov.active_routing_mode == routing_mode,
                )
            })
            .unwrap_or((false, false));

        if st.state == CoreStateDto::Connected
            && st.mode == CoreModeDto::Core
            && is_mounted
            && mode_unchanged
        {
            if let Some(secret) = clash_secret {
                let target_tag = server_outbound_tag(server_id);
                let selectors: Vec<&str> = match role {
                    "game" => vec!["proxy-game"],
                    _ if also_sync_game => vec!["proxy-main", "proxy-game"],
                    _ => vec!["proxy-main"],
                };
                let mut all_ok = true;
                for &sel in &selectors {
                    if !put_selector_outbound(st.clash_api_port, &secret, sel, &target_tag).await {
                        all_ok = false;
                        break;
                    }
                }
                if all_ok {
                    // Selectively close only stale connections on the swapped selector(s),
                    // leaving all `direct` / `direct_zapret` connections (Discord voice/screenshare) untouched.
                    let closed =
                        close_connections_for_selectors(st.clash_api_port, &secret, &selectors)
                            .await;
                    if let Ok(mut ov) = self.overlay.lock() {
                        if role == "game" {
                            ov.effective_game_server_id = Some(server_id.to_string());
                        } else {
                            ov.effective_main_server_id = Some(server_id.to_string());
                            if also_sync_game {
                                ov.effective_game_server_id = Some(server_id.to_string());
                            }
                        }
                    }
                    self.telemetry.on_hot_swapped();
                    let status_json = self.effective_status_json().await;
                    let mut tray_st = st.clone();
                    if role == "game" {
                        tray_st.active_game_server_id = Some(server_id.to_string());
                    } else {
                        tray_st.active_main_server_id = Some(server_id.to_string());
                        if also_sync_game {
                            tray_st.active_game_server_id = Some(server_id.to_string());
                        }
                    }
                    let srv_name = crate::resolve_active_server_name(&self.store, &tray_st);
                    crate::windows::tray_icon::update_tray_status(
                        &self.app,
                        &tray_st,
                        srv_name.as_deref(),
                    );
                    let _ = self.app.emit("core:state", &status_json);
                    info!("Zero-downtime Hot-Swap succeeded: role={role} server={server_id} closed_vpn_conns={closed}");
                    return Ok((true, status_json));
                }
            }
        }

        // Fallback to full reload when connected
        if st.state == CoreStateDto::Connected {
            let status_json = self.connect_or_reload_locked(None).await?;
            return Ok((false, status_json));
        }

        Ok((false, self.effective_status_json().await))
    }

    /// Rehydrates UI state when connecting/reconnecting to an already-running `wdsk-service`
    /// without interrupting an active VPN tunnel.
    pub async fn rehydrate_from_service(&self, status: CoreStatusDto, clash_secret: Option<String>) {
        let _guard = self.op_lock.lock().await;
        let cfg = self.store.get_config();

        if status.state == CoreStateDto::Connected {
            let _ = self.routing_sync.start_pac_server().await;
            self.routing_sync.sync_zen_pac(&cfg, status.mixed_port, false);
            self.enforce_network_guard(&cfg, true, status.mixed_port, false)
                .await;

            if let Some(ref secret) = clash_secret {
                if let Some((mounted, now_main)) =
                    fetch_mounted_selector_state(status.clash_api_port, secret, "proxy-main").await
                {
                    if let Ok(mut ov) = self.overlay.lock() {
                        ov.mounted_server_ids = mounted;
                        ov.effective_main_server_id =
                            now_main.or_else(|| status.active_main_server_id.clone());
                        ov.effective_game_server_id = status.active_game_server_id.clone();
                        ov.active_routing_mode = cfg
                            .pointer("/network/routingMode")
                            .and_then(|v| v.as_str())
                            .unwrap_or("hybrid")
                            .to_string();
                    }
                }
                self.telemetry
                    .start(status.mixed_port, status.clash_api_port, secret.clone());
            }
            let snap = self.process_watcher.sync_now_silent(&cfg);
            self.game_autoswitch.sync_active_apps(&snap.active_apps);
            self.game_autoswitch.mark_user_connected();
        } else {
            self.telemetry.stop();
        }

        let payload = self.effective_status_json().await;
        let _ = self.app.emit("core:state", &payload);
    }

    pub async fn handle_process_events(&self, events: Vec<ProcessStateEvent>) {
        let _guard = self.op_lock.lock().await;
        for ev in events {
            let cfg = self.store.get_config();
            let servers = self.store.get_servers();
            let status = self.pipe.cached_core_status();
            let plan = self
                .game_autoswitch
                .plan_transition(&ev, &cfg, &servers, &status);

            if let Some(next_main) = plan.set_active_main_server {
                if let Ok(updated) = self
                    .store
                    .patch_config(json!({ "activeMainServerId": next_main }))
                {
                    let _ = self.app.emit("config:updated", &updated);
                }
            }
            if let Some(gd) = plan.game_detected_event {
                let _ = self.app.emit("process:gameDetected", &gd);
            }
            if let Some(notice) = plan.notice {
                let _ = self.app.emit("app:notice", &notice);
            }

            match plan.action {
                GameSwitchAction::None => {}
                GameSwitchAction::ConnectOrReload { force_tun } => {
                    if let Err(err) = self.connect_or_reload_locked(Some(force_tun)).await {
                        warn!("GameAutoSwitch connect/reload failed: {err}");
                    } else if ev.active && ev.kind == ProcessKind::App && force_tun {
                        // Reset external TCP sockets so newly started VPN app (and its companion
                        // backend processes like language_server.exe) immediately enters TUN
                        let _ = self
                            .pipe
                            .call(
                                RpcMethod::ResetTcp {
                                    process_names: expand_process_companions(&ev.process_name),
                                    flush_dns: true,
                                },
                                Duration::from_secs(5),
                            )
                            .await;
                    }
                }
                GameSwitchAction::HotSwapOrReload {
                    server_id,
                    force_tun,
                    ..
                } => {
                    if self
                        .hot_switch_server_locked("main", &server_id, false)
                        .await
                        .is_err()
                    {
                        let _ = self.connect_or_reload_locked(Some(force_tun)).await;
                    }
                }
                GameSwitchAction::Disconnect { .. } => {
                    let _ = self.disconnect_locked().await;
                }
            }

            // Show non-activating Game HUD overlay using cached Live Ambilight accent (works even when main window is destroyed in tray)
            if ev.kind == ProcessKind::Game
                && cfg
                    .pointer("/gameHud/enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true)
            {
                if let Some(app_state) = self.app.try_state::<crate::state::AppState>() {
                    let live_accent = app_state
                        .last_live_accent
                        .lock()
                        .ok()
                        .and_then(|g| g.clone());
                    let accent =
                        crate::windows::hud_window::resolve_hud_accent(&cfg, live_accent.as_ref());
                    let corner = cfg
                        .pointer("/gameHud/corner")
                        .and_then(|v| v.as_str())
                        .unwrap_or("top-right")
                        .to_string();
                    let duration_ms = cfg
                        .pointer("/gameHud/durationMs")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(4200);
                    let kind = if ev.active { "enter" } else { "exit" }.to_string();
                    let game_name = ev
                        .process_name
                        .trim_end_matches(".exe")
                        .trim_end_matches(".EXE");
                    let target_srv_id = cfg
                        .get("activeMainServerId")
                        .and_then(|v| v.as_str())
                        .or_else(|| cfg.get("defaultGameServerId").and_then(|v| v.as_str()));
                    let srv = target_srv_id.and_then(|tid| {
                        servers
                            .iter()
                            .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(tid))
                    });
                    let server_name = srv
                        .and_then(|s| s.get("name").and_then(|v| v.as_str()))
                        .unwrap_or("VPN")
                        .to_string();
                    let country_code = srv
                        .and_then(|s| s.get("countryCode").and_then(|v| v.as_str()))
                        .unwrap_or("UN")
                        .to_string();
                    let latency_ms = srv
                        .and_then(|s| s.get("lastLatencyMs").and_then(|v| v.as_u64()))
                        .map(|ms| ms as u32);
                    let title_line = if ev.active {
                        format!("{game_name} · Игровой сервер")
                    } else {
                        format!("{game_name} · Игра закрыта")
                    };
                    let subtitle_prefix = if ev.active {
                        None
                    } else {
                        Some("Возврат:".to_string())
                    };
                    let payload = crate::windows::hud_window::GameHudPayload {
                        id: 0,
                        kind,
                        corner,
                        duration_ms,
                        title_line,
                        subtitle_prefix,
                        server_name,
                        country_code,
                        latency_ms,
                        badge_text: None,
                        accent_hex: accent.accent_hex,
                        accent_rgb: accent.accent_rgb,
                        use_brand_gradient: accent.use_brand_gradient,
                        is_disconnected: Some(
                            self.pipe.cached_core_status().state == CoreStateDto::Disconnected,
                        ),
                    };
                    let hud_mgr = Arc::clone(&app_state.hud_window);
                    let app_h = self.app.clone();
                    tauri::async_runtime::spawn(async move {
                        hud_mgr.show(app_h, payload).await;
                    });
                }
            }
        }
    }

    pub async fn handle_reconcile(&self, snap: ProcessPollSnapshot) {
        let _guard = self.op_lock.lock().await;
        let st = self.pipe.cached_core_status();
        if st.state != CoreStateDto::Connected {
            return;
        }
        let cfg = self.store.get_config();
        let active_keys: HashSet<String> = snap
            .active_apps
            .iter()
            .map(|a| process_name_key(a))
            .filter(|k| !k.is_empty())
            .collect();
        let desired_plan = resolve_tun_plan(&cfg, snap.active_game.as_deref(), &active_keys);
        if st.tun_mode != desired_plan.mode
            || st.fallback_process_names != desired_plan.fallback_process_names
        {
            info!(
                "ProcessWatcher reconcile detected TUN mode drift ({:?} -> {:?})",
                st.tun_mode, desired_plan.mode
            );
            let _ = self.connect_or_reload_locked(None).await;
        }
    }

    /// Builds the effective `CoreStartSpec` for current config/servers and returns its fingerprint
    /// without starting or restarting the core.
    fn preview_current_spec_fingerprint(&self, force_tun: Option<bool>) -> String {
        let cfg = self.store.get_config();
        let servers = self.store.get_servers();
        let mode = if cfg.get("mode").and_then(|v| v.as_str()).unwrap_or("core") == "happ-bridge" {
            CoreModeDto::HappBridge
        } else {
            CoreModeDto::Core
        };
        let plan = self.compute_effective_tun_plan(&cfg, force_tun);
        let tun_active = plan.tun_active();
        let tun_stack = match cfg
            .pointer("/network/tunStack")
            .and_then(|v| v.as_str())
            .unwrap_or("system")
        {
            "gvisor" => TunStackDto::Gvisor,
            _ => TunStackDto::System,
        };
        let mixed_port = cfg
            .pointer("/network/mixedPort")
            .and_then(|v| v.as_u64())
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&p| p > 0)
            .unwrap_or(12080);
        let clash_api_port = cfg
            .pointer("/network/clashApiPort")
            .and_then(|v| v.as_u64())
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&p| p > 0)
            .unwrap_or(19090);
        let main_id = cfg
            .get("activeMainServerId")
            .and_then(|v| v.as_str())
            .map(String::from);
        let game_id = cfg
            .get("defaultGameServerId")
            .and_then(|v| v.as_str())
            .map(String::from);
        let main_server = main_id.as_deref().and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        });
        let game_server = game_id.as_deref().and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        });
        let existing_xray = self
            .overlay
            .lock()
            .map(|g| g.active_xray_ports.clone())
            .unwrap_or_default();

        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server,
            game_server,
            all_servers: &servers,
            tun_active,
            tun_mode: plan.mode,
            scoped_domains: &plan.scoped_domains,
            scoped_ipv4_cidrs: &plan.scoped_ipv4_cidrs,
            scoped_ipv6_cidrs: &plan.scoped_ipv6_cidrs,
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port,
            clash_api_port,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_xray,
        });

        let spec = CoreStartSpec {
            mode,
            tun_active,
            tun_mode: plan.mode,
            enable_dns_guard: plan.enable_dns_guard(),
            fallback_process_names: plan.fallback_process_names,
            tun_stack,
            mixed_port,
            clash_api_port,
            active_main_server_id: main_id,
            active_game_server_id: game_id,
            singbox_config: generated.singbox_config,
            xray_config: generated.xray_config,
            xray_bridge_ports: generated.xray_bridge_ports,
        };
        compute_core_spec_fingerprint(&spec)
    }

    /// Reloads the running core ONLY if the effective generated `CoreStartSpec` actually differs
    /// from the currently running fingerprint. Returns `Ok(true)` if reloaded, `Ok(false)` if skipped.
    pub async fn reload_if_spec_changed(&self, force_tun: Option<bool>) -> Result<bool, String> {
        let _guard = self.op_lock.lock().await;
        self.reload_if_spec_changed_locked(force_tun).await
    }

    async fn reload_if_spec_changed_locked(&self, force_tun: Option<bool>) -> Result<bool, String> {
        let st = self.pipe.cached_core_status();
        if !matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading) {
            return Ok(false);
        }
        let next_fp = self.preview_current_spec_fingerprint(force_tun);
        let unchanged = self
            .overlay
            .lock()
            .ok()
            .and_then(|ov| ov.active_spec_fingerprint.clone())
            .is_some_and(|cur| cur == next_fp);
        if unchanged {
            info!("Skipping sing-box reload: effective core config is unchanged");
            return Ok(false);
        }
        self.connect_or_reload_locked(force_tun).await?;
        Ok(true)
    }

    /// Applies domain-rule edits immediately to PAC, Zapret user list, NetworkGuard, and Chrome policies,
    /// then schedules a coalesced/debounced (~900ms) core reload so rapid toggles ("on -> off")
    /// coalesce into 0 restarts if the effective core config returns to its running fingerprint.
    pub async fn sync_domain_rules_change(self: &Arc<Self>) -> Value {
        let (pac_ok, zapret_ok, chrome_ok, is_connected) = {
            let _guard = self.op_lock.lock().await;
            let cfg = self.store.get_config();
            let st = self.pipe.cached_core_status();
            let is_connected = matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading);
            let mixed_port = if is_connected && st.mixed_port > 0 {
                st.mixed_port
            } else {
                cfg.pointer("/network/mixedPort")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(12080) as u16
            };

            let _ = self.routing_sync.start_pac_server().await;
            let pac_ok = self.routing_sync.sync_zen_pac(&cfg, mixed_port, false);
            let zapret_ok = self.routing_sync.sync_zapret_user_list(&cfg);
            self.enforce_network_guard(&cfg, is_connected, mixed_port, false)
                .await;
            let chrome_ok = self
                .sync_chrome_policies_if_takeover(&cfg, is_connected, mixed_port)
                .await;
            (pac_ok, zapret_ok, chrome_ok, is_connected)
        };

        if is_connected {
            let token = self.reload_coalescer.bump();
            let orch = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(ROUTING_RELOAD_DEBOUNCE_MS)).await;
                if !orch.reload_coalescer.is_latest(token) {
                    return;
                }
                let _guard = orch.op_lock.lock().await;
                if !orch.reload_coalescer.is_latest(token) {
                    return;
                }
                if let Err(err) = orch.reload_if_spec_changed_locked(None).await {
                    warn!("Debounced routing core reload failed: {err}");
                }
            });
        }

        json!({
            "pac": pac_ok,
            "singBox": true,
            "zapretList": zapret_ok,
            "chromePolicy": chrome_ok
        })
    }

    pub async fn force_sync_all(&self) -> Value {
        let _guard = self.op_lock.lock().await;
        self.reload_coalescer.bump();
        let cfg = self.store.get_config();
        let st = self.pipe.cached_core_status();
        let is_connected = matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading);
        let mixed_port = if is_connected && st.mixed_port > 0 {
            st.mixed_port
        } else {
            cfg.pointer("/network/mixedPort")
                .and_then(|v| v.as_u64())
                .unwrap_or(12080) as u16
        };

        let _ = self.routing_sync.start_pac_server().await;
        let pac_ok = self.routing_sync.sync_zen_pac(&cfg, mixed_port, false);
        let zapret_ok = self.routing_sync.sync_zapret_user_list(&cfg);
        self.enforce_network_guard(&cfg, is_connected, mixed_port, true)
            .await;
        let chrome_ok = self
            .sync_chrome_policies_if_takeover(&cfg, is_connected, mixed_port)
            .await;

        let mut singbox_ok = true;
        if is_connected {
            singbox_ok = self.reload_if_spec_changed_locked(None).await.is_ok();
        }

        json!({
            "pac": pac_ok,
            "singBox": singbox_ok,
            "zapretList": zapret_ok,
            "chromePolicy": chrome_ok
        })
    }

    async fn enforce_network_guard(
        &self,
        cfg: &Value,
        is_connected: bool,
        mixed_port: u16,
        force: bool,
    ) {
        let guard = Arc::clone(&self.guard);
        let pac_url = self.routing_sync.get_pac_url();
        let configured_port = cfg
            .pointer("/network/mixedPort")
            .and_then(|v| v.as_u64())
            .unwrap_or(12080) as u16;
        let input = GuardEnforceInput {
            guard_mode: cfg
                .pointer("/network/guardMode")
                .and_then(|v| v.as_str())
                .unwrap_or("coexist")
                .to_string(),
            routing_mode: cfg
                .pointer("/network/routingMode")
                .and_then(|v| v.as_str())
                .unwrap_or("hybrid")
                .to_string(),
            configured_port,
            active_port: if mixed_port > 0 { mixed_port } else { configured_port },
            is_connected,
            pac_url,
            bypass_string: build_bypass_string(cfg),
            force,
            reset_to_direct: false,
        };
        let _ = tokio::task::spawn_blocking(move || guard.enforce_once(&input)).await;
    }

    async fn sync_chrome_policies_if_takeover(
        &self,
        cfg: &Value,
        is_connected: bool,
        mixed_port: u16,
    ) -> bool {
        let guard_mode = cfg
            .pointer("/network/guardMode")
            .and_then(|v| v.as_str())
            .unwrap_or("coexist");
        let sync_chrome = cfg
            .pointer("/network/syncChromePolicies")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        if guard_mode != "takeover" || !sync_chrome || !self.pipe.is_service_available() {
            return true;
        }

        let routing_mode = cfg
            .pointer("/network/routingMode")
            .and_then(|v| v.as_str())
            .unwrap_or("hybrid");
        let spec = if !is_connected || routing_mode == "tun" {
            ChromePolicySpec::Clear
        } else if routing_mode == "hybrid" {
            match self.routing_sync.get_pac_url() {
                Some(pac_url) => ChromePolicySpec::PacScript { pac_url },
                None => ChromePolicySpec::Clear,
            }
        } else {
            ChromePolicySpec::FixedServers {
                proxy_server: format!("127.0.0.1:{mixed_port}"),
                bypass_list: build_bypass_string(cfg),
            }
        };

        self.pipe
            .call(RpcMethod::SyncChromePolicies(spec), Duration::from_secs(5))
            .await
            .is_ok()
    }
}

pub fn build_bypass_string(cfg: &Value) -> String {
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    let mut push = |item: String| {
        if !item.is_empty() && seen.insert(item.clone()) {
            entries.push(item);
        }
    };

    for base in [
        "localhost",
        "127.0.0.1",
        "*.local",
        "10.*",
        "192.168.*",
        "*.ru",
        "*.su",
        "*.xn--p1ai",
        "*.youtube.com",
        "*.googlevideo.com",
        "*.ytimg.com",
        "*.ggpht.com",
    ] {
        push(base.to_string());
    }

    if let Some(rules) = cfg.get("domainRules").and_then(|v| v.as_array()) {
        for r in rules {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("");
            if action != "direct" && action != "direct_zapret" {
                continue;
            }
            let pat = crate::network::routing_sync::clean_domain_pattern(
                r.get("pattern").and_then(|v| v.as_str()).unwrap_or(""),
            );
            if pat.is_empty() || pat.contains(';') {
                continue;
            }
            let mt = r
                .get("matchType")
                .and_then(|v| v.as_str())
                .unwrap_or("domain_suffix");
            if mt == "domain" {
                push(pat);
            } else {
                push(pat.clone());
                push(format!("*.{pat}"));
            }
        }
    }

    push("<local>".to_string());
    entries.join(";")
}

pub fn status_to_frontend_json(st: &CoreStatusDto, happ_alive: bool) -> Value {
    json!({
        "state": st.state,
        "mode": st.mode,
        "tunActive": st.tun_active,
        "tunMode": st.tun_mode,
        "dnsGuardActive": st.dns_guard_active,
        "fallbackProcessNames": st.fallback_process_names,
        "happAlive": happ_alive,
        "mixedPort": st.mixed_port,
        "clashApiPort": st.clash_api_port,
        "activeMainServerId": st.active_main_server_id,
        "activeGameServerId": st.active_game_server_id,
        "startedAt": st.started_at,
        "error": st.error
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::config::sanitizer::default_config_value;

    use super::*;

    fn make_spec_for_config(cfg: &Value, servers: &[Value], tun_active: bool) -> CoreStartSpec {
        let tun_mode = if tun_active {
            TunModeDto::FullIntercept
        } else {
            TunModeDto::Off
        };
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: cfg,
            main_server: servers.first(),
            game_server: servers.get(1),
            all_servers: servers,
            tun_active,
            tun_mode,
            scoped_domains: &[],
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &HashMap::new(),
        });
        CoreStartSpec {
            mode: CoreModeDto::Core,
            tun_active,
            tun_mode,
            enable_dns_guard: false,
            fallback_process_names: Vec::new(),
            tun_stack: TunStackDto::System,
            mixed_port: 12080,
            clash_api_port: 19090,
            active_main_server_id: cfg
                .get("activeMainServerId")
                .and_then(|v| v.as_str())
                .map(String::from),
            active_game_server_id: None,
            singbox_config: generated.singbox_config,
            xray_config: generated.xray_config,
            xray_bridge_ports: generated.xray_bridge_ports,
        }
    }

    #[test]
    fn spec_fingerprint_unchanged_for_disabled_or_zapret_only_rule_and_hot_swap_default() {
        let servers = vec![
            json!({
                "id": "srv-1",
                "name": "NL-1",
                "outboundSpec": { "type": "socks", "server": "1.2.3.4", "server_port": 1080 }
            }),
            json!({
                "id": "srv-2",
                "name": "DE-2",
                "outboundSpec": { "type": "socks", "server": "5.6.7.8", "server_port": 1080 }
            }),
        ];

        let mut base_cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        base_cfg["activeMainServerId"] = json!("srv-1");
        base_cfg["domainRules"] = json!([
            {
                "id": "r1",
                "pattern": "youtube.com",
                "matchType": "domain_suffix",
                "action": "direct_zapret",
                "enabled": true,
                "syncToZapret": false
            }
        ]);
        let fp_base = compute_core_spec_fingerprint(&make_spec_for_config(&base_cfg, &servers, false));

        // 1) Toggling syncToZapret does NOT alter sing-box config -> identical fingerprint (0 restarts)
        let mut zapret_sync_cfg = base_cfg.clone();
        zapret_sync_cfg["domainRules"][0]["syncToZapret"] = json!(true);
        assert_eq!(
            fp_base,
            compute_core_spec_fingerprint(&make_spec_for_config(&zapret_sync_cfg, &servers, false))
        );

        // 2) Adding a disabled rule does NOT alter sing-box config -> identical fingerprint
        let mut disabled_rule_cfg = base_cfg.clone();
        disabled_rule_cfg["domainRules"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id": "r2",
                "pattern": "example.org",
                "matchType": "domain_suffix",
                "action": "vpn",
                "enabled": false
            }));
        assert_eq!(
            fp_base,
            compute_core_spec_fingerprint(&make_spec_for_config(&disabled_rule_cfg, &servers, false))
        );

        // 3) Switching selector.default (Hot-Swap) does NOT trigger a false-positive full reload
        let mut swapped_spec = make_spec_for_config(&base_cfg, &servers, false);
        if let Some(obs) = swapped_spec
            .singbox_config
            .get_mut("outbounds")
            .and_then(|v| v.as_array_mut())
        {
            for ob in obs {
                if ob.get("type").and_then(|v| v.as_str()) == Some("selector") {
                    ob["default"] = json!("node-srv-2");
                }
            }
        }
        assert_eq!(fp_base, compute_core_spec_fingerprint(&swapped_spec));

        // 4) Actually changing an enabled domain rule (direct_zapret -> vpn) MUST change fingerprint
        let mut changed_cfg = base_cfg.clone();
        changed_cfg["domainRules"][0]["action"] = json!("vpn");
        assert_ne!(
            fp_base,
            compute_core_spec_fingerprint(&make_spec_for_config(&changed_cfg, &servers, false))
        );
    }

    #[test]
    fn reload_coalescer_coalesces_rapid_toggles_to_latest_token() {
        let coalescer = RoutingReloadCoalescer::new();
        let t1 = coalescer.bump();
        assert!(coalescer.is_latest(t1));

        // Rapid second toggle ("on -> off") supersedes t1
        let t2 = coalescer.bump();
        assert!(!coalescer.is_latest(t1));
        assert!(coalescer.is_latest(t2));
    }

    #[test]
    fn startup_autoconnect_predicate_respects_state_flag_and_servers() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        let disconnected = CoreStatusDto::default();
        let connected = CoreStatusDto {
            state: CoreStateDto::Connected,
            ..Default::default()
        };
        let servers = vec![json!({ "id": "srv-1", "name": "NL" })];

        // Disabled by default -> false
        assert!(!should_attempt_startup_autoconnect(
            &disconnected,
            &cfg,
            &servers
        ));

        // Enabled + Disconnected + servers present -> true
        cfg["autoConnectOnLaunch"] = json!(true);
        assert!(should_attempt_startup_autoconnect(
            &disconnected,
            &cfg,
            &servers
        ));

        // Already Connected (e.g. UI restarted while service kept tunnel up) -> false
        assert!(!should_attempt_startup_autoconnect(
            &connected,
            &cfg,
            &servers
        ));

        // Fresh install with empty servers in core mode -> false
        assert!(!should_attempt_startup_autoconnect(
            &disconnected,
            &cfg,
            &[]
        ));

        // Happ Bridge mode works even without servers -> true
        cfg["mode"] = json!("happ-bridge");
        assert!(should_attempt_startup_autoconnect(
            &disconnected,
            &cfg,
            &[]
        ));
    }

    #[test]
    fn post_connect_tcp_reset_expands_antigravity_and_respects_direct_exclusions() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["appTunRules"] = json!([
            { "id": "a1", "processName": "Antigravity.exe", "action": "vpn", "enabled": true },
            { "id": "a2", "processName": "Telegram.exe", "action": "vpn", "enabled": true },
            { "id": "a3", "processName": "Claude.exe", "action": "direct_zapret", "enabled": true }
        ]);

        let hybrid_procs = collect_post_connect_tcp_reset_processes(&cfg, "hybrid");
        assert!(hybrid_procs.iter().any(|p| p == "Antigravity.exe"));
        assert!(hybrid_procs.iter().any(|p| p == "language_server.exe"));
        assert!(hybrid_procs.iter().any(|p| p == "language_server_windows_x64.exe"));
        assert!(hybrid_procs.iter().any(|p| p == "Telegram.exe"));
        assert!(!hybrid_procs.iter().any(|p| p == "Claude.exe"));

        // In Full TUN mode, AI candidates are added unless explicitly excluded by direct_zapret
        let tun_procs = collect_post_connect_tcp_reset_processes(&cfg, "tun");
        assert!(tun_procs.iter().any(|p| p == "Gemini.exe"));
        assert!(!tun_procs.iter().any(|p| p == "Claude.exe"));
    }
}
