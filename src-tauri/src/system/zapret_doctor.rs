use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::net::UdpSocket;
use tokio_util::sync::CancellationToken;
use wdsk_protocol::dto::ZapretStrategyReq;
use wdsk_protocol::rpc::{RpcMethod, RpcValue};

use crate::pipe_client::PipeClient;

/// User-space orchestrator for Zapret health probes, directory auto-detection, and Zapret Doctor.
/// All privileged SCM / `winws.exe` JobObject operations are executed exclusively by `wdsk-service`.
pub struct ZapretDoctorService {
    active_cancel: Mutex<Option<CancellationToken>>,
}

impl Default for ZapretDoctorService {
    fn default() -> Self {
        Self::new()
    }
}

impl ZapretDoctorService {
    pub fn new() -> Self {
        Self {
            active_cancel: Mutex::new(None),
        }
    }

    pub fn cancel(&self) {
        if let Ok(guard) = self.active_cancel.lock() {
            if let Some(tok) = guard.as_ref() {
                tok.cancel();
            }
        }
    }

    pub async fn cancel_with_service(&self, pipe: &PipeClient) {
        self.cancel();
        if pipe.is_service_available() {
            let _ = pipe
                .call(RpcMethod::ZapretCancelTest, Duration::from_secs(5))
                .await;
        }
    }

    pub async fn check_current_health(&self, active_strategy: Option<&str>) -> Value {
        run_direct_probes(active_strategy.unwrap_or("current-service")).await
    }

    pub async fn auto_detect_dir(&self, pipe: &PipeClient, service_name: &str) -> Option<String> {
        if pipe.is_service_available() {
            if let Ok(RpcValue::ZapretStatus(st)) = pipe
                .call(
                    RpcMethod::ZapretQueryStatus {
                        service_name: service_name.to_string(),
                    },
                    Duration::from_secs(4),
                )
                .await
            {
                if let Some(root) = st.detected_root_dir {
                    if Path::new(&root).join("bin").join("winws.exe").is_file() {
                        return Some(root);
                    }
                }
            }
        }

        tokio::task::spawn_blocking(scan_common_zapret_dirs)
            .await
            .ok()
            .flatten()
    }

    pub async fn run_doctor<F>(
        &self,
        pipe: &PipeClient,
        cfg: &Value,
        apply_best: bool,
        on_log: F,
    ) -> Result<Value, String>
    where
        F: Fn(Value) + Send + Sync + 'static,
    {
        {
            let mut guard = self
                .active_cancel
                .lock()
                .map_err(|_| "zapret doctor lock poisoned")?;
            if guard.is_some() {
                on_log(json!({ "line": "Доктор Zapret уже выполняется.", "progressPct": 0 }));
                return Ok(json!({ "appliedStrategy": null, "results": [] }));
            }
            *guard = Some(CancellationToken::new());
        }
        let cancel = self
            .active_cancel
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_default();

        let result = self
            .run_doctor_inner(pipe, cfg, apply_best, &cancel, &on_log)
            .await;

        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = None;
        }
        result
    }

    async fn run_doctor_inner<F>(
        &self,
        pipe: &PipeClient,
        cfg: &Value,
        apply_best: bool,
        cancel: &CancellationToken,
        on_log: &F,
    ) -> Result<Value, String>
    where
        F: Fn(Value) + Send + Sync,
    {
        let service_name = cfg
            .pointer("/zapret/serviceName")
            .and_then(|v| v.as_str())
            .unwrap_or("zapret")
            .to_string();
        let root_dir = cfg
            .pointer("/zapret/rootDir")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let game_ports = cfg
            .pointer("/zapret/preserveGameFilterPorts")
            .and_then(|v| v.as_str())
            .map(String::from);

        if !pipe.is_service_available() {
            on_log(json!({
                "line": "Ошибка: служба wdsk-service недоступна (требуется для тестирования стратегий Zapret).",
                "progressPct": 100
            }));
            return Ok(json!({ "appliedStrategy": null, "results": [] }));
        }

        let detected_root = if !root_dir.is_empty() && Path::new(&root_dir).is_dir() {
            root_dir
        } else if let Some(d) = self.auto_detect_dir(pipe, &service_name).await {
            d
        } else {
            on_log(json!({
                "line": "Ошибка: не найдена папка Zapret (укажите её в настройках Zapret).",
                "progressPct": 100
            }));
            return Ok(json!({ "appliedStrategy": null, "results": [] }));
        };

        on_log(json!({
            "line": "1/4 Проверка текущей стратегии Zapret...",
            "progressPct": 10
        }));
        let current_probe = run_direct_probes(
            cfg.pointer("/zapret/activeStrategyFile")
                .and_then(|v| v.as_str())
                .unwrap_or("current"),
        )
        .await;
        let mut results = vec![current_probe.clone()];

        let mut strategies: Vec<String> = std::fs::read_dir(&detected_root)
            .ok()
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter_map(|e| {
                        let name = e.file_name().to_string_lossy().to_string();
                        let low = name.to_ascii_lowercase();
                        if low.starts_with("general") && low.ends_with(".bat") {
                            Some(name)
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        strategies.sort();

        if strategies.is_empty() {
            on_log(json!({
                "line": "В папке Zapret не найдено файлов стратегий general*.bat.",
                "progressPct": 100
            }));
            return Ok(json!({ "appliedStrategy": null, "results": results }));
        }

        let total = strategies.len();
        let mut best_strategy: Option<(String, u64, u64)> = None; // (name, score, avg_latency)

        for (idx, strat) in strategies.iter().enumerate() {
            if cancel.is_cancelled() {
                let _ = pipe
                    .call(RpcMethod::ZapretCancelTest, Duration::from_secs(5))
                    .await;
                on_log(json!({ "line": "Подбор стратегий отменён пользователем.", "progressPct": 100 }));
                break;
            }
            let pct = 15 + ((idx as u64 * 75) / total.max(1) as u64);
            on_log(json!({
                "line": format!("Тестирую стратегию {}/{}: {}...", idx + 1, total, strat),
                "progressPct": pct,
                "currentStrategy": strat
            }));

            let test_res = pipe
                .call(
                    RpcMethod::ZapretTestStrategy(ZapretStrategyReq {
                        service_name: service_name.clone(),
                        strategy_filename: strat.clone(),
                        preserve_game_filter_ports: game_ports.clone(),
                    }),
                    Duration::from_secs(15),
                )
                .await;

            if let Err(err) = test_res {
                on_log(json!({
                    "line": format!("Пропуск {}: {}", strat, err.message),
                    "progressPct": pct,
                    "currentStrategy": strat
                }));
                continue;
            }

            tokio::time::sleep(Duration::from_millis(800)).await;
            let probe = run_direct_probes(strat).await;
            let score = probe.get("score").and_then(|v| v.as_u64()).unwrap_or(0);
            let avg_ms = probe
                .get("avgLatencyMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(9999);
            on_log(json!({
                "line": format!("Результат {}: {}/4 ({} мс)", strat, score, avg_ms),
                "progressPct": pct,
                "currentStrategy": strat
            }));

            let is_better = match &best_strategy {
                None => true,
                Some((_, bs, bl)) => score > *bs || (score == *bs && avg_ms < *bl),
            };
            if is_better {
                best_strategy = Some((strat.clone(), score, avg_ms));
            }
            results.push(probe);

            let _ = pipe
                .call(RpcMethod::ZapretCancelTest, Duration::from_secs(5))
                .await;
        }

        let mut applied_strategy: Option<String> = None;
        if apply_best && !cancel.is_cancelled() {
            if let Some((best_name, score, _)) = best_strategy {
                if score > 0 {
                    on_log(json!({
                        "line": format!("Применяю лучшую стратегию: {best_name} ({score}/4)..."),
                        "progressPct": 95,
                        "currentStrategy": best_name
                    }));
                    if let Ok(RpcValue::ZapretApplied { applied: true }) = pipe
                        .call(
                            RpcMethod::ZapretApplyStrategy(ZapretStrategyReq {
                                service_name,
                                strategy_filename: best_name.clone(),
                                preserve_game_filter_ports: game_ports,
                            }),
                            Duration::from_secs(15),
                        )
                        .await
                    {
                        applied_strategy = Some(best_name);
                    }
                }
            }
        }

        on_log(json!({ "line": "Доктор Zapret завершён.", "progressPct": 100 }));
        Ok(json!({
            "appliedStrategy": applied_strategy,
            "results": results
        }))
    }
}

async fn direct_https_probe(url: &str) -> Option<u64> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(3500))
        .danger_accept_invalid_certs(true)
        .user_agent("Mozilla/5.0")
        .build()
        .ok()?;
    let t0 = Instant::now();
    client.get(url).send().await.ok()?;
    Some(t0.elapsed().as_millis().max(1) as u64)
}

async fn direct_udp_dns_probe() -> Option<u64> {
    let sock = UdpSocket::bind("0.0.0.0:0").await.ok()?;
    let query: [u8; 29] = [
        0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x06, b'r', b'o',
        b'b', b'l', b'o', b'x', 0x03, b'c', b'o', b'm', 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
    ];
    let t0 = Instant::now();
    sock.send_to(&query[..28], "1.1.1.1:53").await.ok()?;
    let mut buf = [0u8; 512];
    let (n, _) = tokio::time::timeout(Duration::from_millis(2000), sock.recv_from(&mut buf))
        .await
        .ok()?
        .ok()?;
    if n > 12 {
        Some(t0.elapsed().as_millis().max(1) as u64)
    } else {
        None
    }
}

pub async fn run_direct_probes(strategy_file: &str) -> Value {
    let (yt, discord, roblox, mlai) = tokio::join!(
        direct_https_probe("https://www.youtube.com/generate_204"),
        direct_https_probe("https://discord.com/api/v9/experiments"),
        direct_udp_dns_probe(),
        direct_https_probe("https://code.ml.ai/")
    );

    let mut score = 0u64;
    let mut lat_sum = 0u64;
    let mut lat_cnt = 0u64;
    for ms in [yt, discord, roblox, mlai].into_iter().flatten() {
        score += 1;
        lat_sum += ms;
        lat_cnt += 1;
    }
    let avg_latency = lat_sum.checked_div(lat_cnt).unwrap_or(0);

    json!({
        "strategyFile": strategy_file,
        "youtubeOk": yt.is_some(),
        "discordVoiceOk": discord.is_some(),
        "robloxUdpOk": roblox.is_some(),
        "codeMlAiOk": mlai.is_some(),
        "score": score,
        "avgLatencyMs": avg_latency
    })
}

fn scan_common_zapret_dirs() -> Option<String> {
    let user_profile = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let mut roots = vec![PathBuf::from(r"C:\")];
    if let Some(up) = user_profile {
        roots.push(up.join("Desktop"));
        roots.push(up.join("Downloads"));
        roots.push(up.join("Documents"));
    }

    fn find_in_dir(dir: &Path, depth: usize) -> Option<String> {
        if dir.join("bin").join("winws.exe").is_file() {
            return Some(dir.display().to_string());
        }
        if depth == 0 {
            return None;
        }
        let rd = std::fs::read_dir(dir).ok()?;
        for ent in rd.filter_map(|e| e.ok()) {
            let path = ent.path();
            if !path.is_dir() {
                continue;
            }
            let name = ent.file_name().to_string_lossy().to_lowercase();
            if name.starts_with('.') || name == "windows" || name == "node_modules" {
                continue;
            }
            if depth >= 2
                && !(name.contains("zapret")
                    || name.contains("dpi")
                    || name.contains("bypass")
                    || name.contains("утилит"))
            {
                continue;
            }
            if let Some(hit) = find_in_dir(&path, depth - 1) {
                return Some(hit);
            }
        }
        None
    }

    for root in roots {
        if root.is_dir() {
            if let Some(hit) = find_in_dir(&root, 2) {
                return Some(hit);
            }
        }
    }
    None
}
