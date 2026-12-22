use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_util::sync::CancellationToken;
use tracing::{debug, warn};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficTick {
    pub up_bps: u64,
    pub down_bps: u64,
    pub session_up_bytes: u64,
    pub session_down_bytes: u64,
    pub ping_ms: Option<u64>,
    pub jitter_ms: Option<u64>,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpGeoInfo {
    pub ip: String,
    pub country_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub city: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colo: Option<String>,
    pub updated_at: u64,
}

struct TelemetryInner {
    cancel: Option<CancellationToken>,
    mixed_port: u16,
    last_tick: Option<TrafficTick>,
    last_ip: Option<IpGeoInfo>,
    last_ping_ms: Option<u64>,
    last_jitter_ms: Option<u64>,
    recent_pings: VecDeque<u64>,
}

type TickCallback = Arc<dyn Fn(TrafficTick) + Send + Sync>;
type IpCallback = Arc<dyn Fn(Option<IpGeoInfo>) + Send + Sync>;

/// Direct Clash API WebSocket (`/traffic`) + Exit IP / Ping telemetry client.
/// Uses `epoch` + `CancellationToken` so stale reconnects or slow IP responses after a Hot-Swap
/// can never overwrite fresh state.
pub struct TelemetryService {
    inner: Arc<Mutex<TelemetryInner>>,
    ip_epoch: Arc<AtomicU64>,
    on_tick: TickCallback,
    on_ip: IpCallback,
}

impl TelemetryService {
    pub fn new<FT, FI>(on_tick: FT, on_ip: FI) -> Self
    where
        FT: Fn(TrafficTick) + Send + Sync + 'static,
        FI: Fn(Option<IpGeoInfo>) + Send + Sync + 'static,
    {
        Self {
            inner: Arc::new(Mutex::new(TelemetryInner {
                cancel: None,
                mixed_port: 12080,
                last_tick: None,
                last_ip: None,
                last_ping_ms: None,
                last_jitter_ms: None,
                recent_pings: VecDeque::with_capacity(8),
            })),
            ip_epoch: Arc::new(AtomicU64::new(0)),
            on_tick: Arc::new(on_tick),
            on_ip: Arc::new(on_ip),
        }
    }

    pub fn get_last_snapshot(&self) -> Value {
        if let Ok(guard) = self.inner.lock() {
            json!({
                "tick": guard.last_tick,
                "ip": guard.last_ip
            })
        } else {
            json!({ "tick": null, "ip": null })
        }
    }

    pub fn start(&self, mixed_port: u16, clash_port: u16, clash_secret: String) {
        self.stop();
        let token = CancellationToken::new();
        let ep = self.ip_epoch.fetch_add(1, Ordering::SeqCst) + 1;

        if let Ok(mut guard) = self.inner.lock() {
            guard.cancel = Some(token.clone());
            guard.mixed_port = mixed_port;
            guard.last_tick = None;
            guard.last_ip = None;
            guard.last_ping_ms = None;
            guard.last_jitter_ms = None;
            guard.recent_pings.clear();
        }
        (self.on_ip)(None);

        // 1) Clash WS /traffic loop
        let inner_ws = Arc::clone(&self.inner);
        let on_tick = Arc::clone(&self.on_tick);
        let ws_token = token.clone();
        tauri::async_runtime::spawn(async move {
            run_ws_loop(clash_port, clash_secret, inner_ws, on_tick, ws_token).await;
        });

        // 2) Periodic Ping + Exit IP loop
        let inner_probe = Arc::clone(&self.inner);
        let ip_epoch = Arc::clone(&self.ip_epoch);
        let on_ip = Arc::clone(&self.on_ip);
        let probe_token = token;
        tauri::async_runtime::spawn(async move {
            probe_once(mixed_port, ep, &inner_probe, &ip_epoch, &on_ip).await;
            let mut ping_interval = tokio::time::interval(Duration::from_millis(4500));
            let mut ip_interval = tokio::time::interval(Duration::from_secs(10));
            ping_interval.tick().await;
            ip_interval.tick().await;

            loop {
                tokio::select! {
                    _ = probe_token.cancelled() => break,
                    _ = ping_interval.tick() => {
                        probe_ping_only(mixed_port, &inner_probe).await;
                    }
                    _ = ip_interval.tick() => {
                        let cur_ep = ip_epoch.load(Ordering::SeqCst);
                        fetch_exit_ip(mixed_port, cur_ep, &inner_probe, &ip_epoch, &on_ip).await;
                    }
                }
            }
        });
    }

    pub fn stop(&self) {
        self.ip_epoch.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(cancel) = guard.cancel.take() {
                cancel.cancel();
            }
            guard.last_tick = None;
            guard.last_ip = None;
            guard.last_ping_ms = None;
            guard.last_jitter_ms = None;
            guard.recent_pings.clear();
        }
        (self.on_ip)(None);
    }

    /// Called after a zero-downtime Hot-Swap: keeps the live `/traffic` WS intact,
    /// invalidates stale exit IP / ping samples, and immediately re-probes via `mixed_port`.
    pub fn on_hot_swapped(&self) {
        let ep = self.ip_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let mixed_port = if let Ok(mut guard) = self.inner.lock() {
            if guard.cancel.is_none() {
                return;
            }
            guard.last_ip = None;
            guard.last_ping_ms = None;
            guard.last_jitter_ms = None;
            guard.recent_pings.clear();
            guard.mixed_port
        } else {
            return;
        };
        (self.on_ip)(None);

        let inner = Arc::clone(&self.inner);
        let ip_epoch = Arc::clone(&self.ip_epoch);
        let on_ip = Arc::clone(&self.on_ip);
        tauri::async_runtime::spawn(async move {
            probe_once(mixed_port, ep, &inner, &ip_epoch, &on_ip).await;
        });
    }
}

async fn run_ws_loop(
    clash_port: u16,
    clash_secret: String,
    inner: Arc<Mutex<TelemetryInner>>,
    on_tick: TickCallback,
    cancel: CancellationToken,
) {
    let mut backoff_ms = 300u64;
    let mut session_up_bytes = 0u64;
    let mut session_down_bytes = 0u64;

    loop {
        if cancel.is_cancelled() {
            break;
        }
        let enc_token = utf8_percent_encode(&clash_secret, NON_ALPHANUMERIC).to_string();
        let url = format!("ws://127.0.0.1:{clash_port}/traffic?token={enc_token}");
        let mut req = match url.into_client_request() {
            Ok(r) => r,
            Err(_) => break,
        };
        if let Ok(hdr) = HeaderValue::from_str(&format!("Bearer {clash_secret}")) {
            req.headers_mut().insert("Authorization", hdr);
        }

        let conn_res = tokio::select! {
            _ = cancel.cancelled() => break,
            res = tokio_tungstenite::connect_async(req) => res,
        };

        match conn_res {
            Ok((ws_stream, _)) => {
                backoff_ms = 300;
                let (_, mut read) = ws_stream.split();
                loop {
                    let msg = tokio::select! {
                        _ = cancel.cancelled() => return,
                        m = read.next() => m,
                    };
                    let Some(Ok(frame)) = msg else {
                        break;
                    };
                    if let Ok(text) = frame.to_text() {
                        if let Ok(parsed) = serde_json::from_str::<Value>(text) {
                            let up_bps = parsed.get("up").and_then(|v| v.as_u64()).unwrap_or(0);
                            let down_bps = parsed.get("down").and_then(|v| v.as_u64()).unwrap_or(0);
                            session_up_bytes = session_up_bytes.saturating_add(up_bps);
                            session_down_bytes = session_down_bytes.saturating_add(down_bps);

                            let (ping_ms, jitter_ms) = inner
                                .lock()
                                .map(|g| (g.last_ping_ms, g.last_jitter_ms))
                                .unwrap_or((None, None));
                            let now_ms = SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let tick = TrafficTick {
                                up_bps,
                                down_bps,
                                session_up_bytes,
                                session_down_bytes,
                                ping_ms,
                                jitter_ms,
                                timestamp: now_ms,
                            };
                            if let Ok(mut guard) = inner.lock() {
                                guard.last_tick = Some(tick.clone());
                            }
                            (on_tick)(tick);
                        }
                    }
                }
            }
            Err(WsError::Http(resp)) if resp.status().as_u16() == 401 => {
                warn!("Clash WS /traffic returned 401 Unauthorized (stale secret); stopping WS loop");
                break;
            }
            Err(err) => {
                debug!("Clash WS /traffic connect error ({err}); retrying in {backoff_ms}ms");
            }
        }

        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
        }
        backoff_ms = (backoff_ms * 2).min(3_000);
    }
}

fn build_proxy_client(mixed_port: u16, timeout: Duration) -> Option<reqwest::Client> {
    let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{mixed_port}")).ok()?;
    reqwest::Client::builder()
        .proxy(proxy)
        .timeout(timeout)
        .build()
        .ok()
}

async fn probe_once(
    mixed_port: u16,
    epoch: u64,
    inner: &Arc<Mutex<TelemetryInner>>,
    ip_epoch: &Arc<AtomicU64>,
    on_ip: &IpCallback,
) {
    tokio::join!(
        probe_ping_only(mixed_port, inner),
        fetch_exit_ip(mixed_port, epoch, inner, ip_epoch, on_ip)
    );
}

async fn probe_ping_only(mixed_port: u16, inner: &Arc<Mutex<TelemetryInner>>) {
    let Some(client) = build_proxy_client(mixed_port, Duration::from_millis(3500)) else {
        return;
    };
    let start = Instant::now();
    if client
        .get("https://cp.cloudflare.com/generate_204")
        .send()
        .await
        .is_ok()
    {
        let rtt = start.elapsed().as_millis() as u64;
        if let Ok(mut guard) = inner.lock() {
            if guard.recent_pings.len() >= 6 {
                guard.recent_pings.pop_front();
            }
            guard.recent_pings.push_back(rtt);
            guard.last_ping_ms = Some(rtt);
            if guard.recent_pings.len() > 1 {
                let mut diffs = 0u64;
                for i in 1..guard.recent_pings.len() {
                    diffs += guard.recent_pings[i].abs_diff(guard.recent_pings[i - 1]);
                }
                guard.last_jitter_ms = Some(diffs / (guard.recent_pings.len() as u64 - 1));
            } else {
                guard.last_jitter_ms = Some(0);
            }
        }
    }
}

async fn fetch_exit_ip(
    mixed_port: u16,
    epoch: u64,
    inner: &Arc<Mutex<TelemetryInner>>,
    ip_epoch: &Arc<AtomicU64>,
    on_ip: &IpCallback,
) {
    let Some(client) = build_proxy_client(mixed_port, Duration::from_secs(5)) else {
        return;
    };
    let Ok(resp) = client
        .get("https://speed.cloudflare.com/meta")
        .header("User-Agent", "Mozilla/5.0")
        .header("Referer", "https://speed.cloudflare.com/")
        .send()
        .await
    else {
        return;
    };
    if ip_epoch.load(Ordering::SeqCst) != epoch {
        return;
    }
    let Ok(data) = resp.json::<Value>().await else {
        return;
    };
    if ip_epoch.load(Ordering::SeqCst) != epoch {
        return;
    }
    if let Some(ip) = data.get("clientIp").and_then(|v| v.as_str()) {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let info = IpGeoInfo {
            ip: ip.to_string(),
            country_code: data
                .get("country")
                .and_then(|v| v.as_str())
                .unwrap_or("UN")
                .to_string(),
            city: data.get("city").and_then(|v| v.as_str()).map(String::from),
            asn: data
                .get("asOrganization")
                .and_then(|v| v.as_str())
                .map(String::from),
            colo: data
                .pointer("/colo/iata")
                .and_then(|v| v.as_str())
                .map(String::from),
            updated_at: now_ms,
        };
        if let Ok(mut guard) = inner.lock() {
            guard.last_ip = Some(info.clone());
        }
        (on_ip)(Some(info));
    }
}

#[cfg(test)]
mod tests {
    use futures_util::SinkExt;
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::Message;

    use super::*;

    #[tokio::test]
    async fn telemetry_ws_receives_traffic_ticks_and_stops_cleanly() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let srv = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            ws.send(Message::Text(r#"{"up":1024,"down":4096}"#.into()))
                .await
                .unwrap();
            ws.send(Message::Text(r#"{"up":512,"down":2048}"#.into()))
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(150)).await;
        });

        let ticks = Arc::new(Mutex::new(Vec::<TrafficTick>::new()));
        let ticks_cb = Arc::clone(&ticks);
        let svc = TelemetryService::new(
            move |t| {
                ticks_cb.lock().unwrap().push(t);
            },
            |_| {},
        );

        svc.start(1, port, "secret-1".to_string());
        for _ in 0..20 {
            if ticks.lock().unwrap().len() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let collected = ticks.lock().unwrap().clone();
        assert!(collected.len() >= 2);
        assert_eq!(collected[0].up_bps, 1024);
        assert_eq!(collected[0].down_bps, 4096);
        assert_eq!(collected[1].session_up_bytes, 1536);
        assert_eq!(collected[1].session_down_bytes, 6144);

        svc.stop();
        let _ = srv.await;
    }
}
