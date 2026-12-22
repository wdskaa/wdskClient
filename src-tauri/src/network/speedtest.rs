use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use rand::RngCore;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio_util::sync::CancellationToken;

const CF_BASE: &str = "https://speed.cloudflare.com";
const CF_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

pub struct SpeedtestService {
    active_cancel: Mutex<Option<CancellationToken>>,
}

impl Default for SpeedtestService {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeedtestService {
    pub fn new() -> Self {
        Self {
            active_cancel: Mutex::new(None),
        }
    }

    pub fn cancel(&self) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some(tok) = guard.take() {
                tok.cancel();
            }
        }
    }

    pub async fn run_full<F>(
        &self,
        proxy_port: u16,
        mode: &str,
        server_name: &str,
        include_udp: bool,
        on_progress: F,
    ) -> Result<Value, String>
    where
        F: Fn(Value) + Send + Sync + 'static,
    {
        self.cancel();
        let cancel = CancellationToken::new();
        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = Some(cancel.clone());
        }

        let res = self
            .run_inner(proxy_port, mode, server_name, include_udp, &cancel, on_progress)
            .await;

        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = None;
        }
        res
    }

    async fn run_inner<F>(
        &self,
        proxy_port: u16,
        mode: &str,
        server_name: &str,
        include_udp: bool,
        cancel: &CancellationToken,
        on_progress: F,
    ) -> Result<Value, String>
    where
        F: Fn(Value) + Send + Sync + 'static,
    {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{proxy_port}"))
            .map_err(|e| format!("Ошибка конфигурации прокси: {e}"))?;
        let client = reqwest::Client::builder()
            .proxy(proxy)
            .user_agent(CF_UA)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| format!("Ошибка HTTP-клиента: {e}"))?;

        on_progress(json!({ "phase": "ping", "progressPct": 5 }));

        let mut exit_ip = "?".to_string();
        let mut country_code = "UN".to_string();
        if let Ok(resp) = client
            .get(format!("{CF_BASE}/meta"))
            .header("Referer", "https://speed.cloudflare.com/")
            .timeout(Duration::from_secs(5))
            .send()
            .await
        {
            if let Ok(meta) = resp.json::<Value>().await {
                if let Some(ip) = meta.get("clientIp").and_then(|v| v.as_str()) {
                    exit_ip = ip.to_string();
                }
                if let Some(cc) = meta.get("country").and_then(|v| v.as_str()) {
                    country_code = cc.to_string();
                }
            }
        }
        if cancel.is_cancelled() {
            return Err("Тест отменён".to_string());
        }

        let (avg_ping, jitter) = measure_ping(&client, cancel).await;
        if cancel.is_cancelled() {
            return Err("Тест отменён".to_string());
        }
        on_progress(json!({ "phase": "ping", "progressPct": 100 }));

        let cb: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(on_progress);
        let download_mbps = measure_download(&client, cancel, &cb).await;
        if cancel.is_cancelled() {
            return Err("Тест отменён".to_string());
        }

        let upload_mbps = measure_upload(&client, cancel, &cb).await;
        if cancel.is_cancelled() {
            return Err("Тест отменён".to_string());
        }

        let udp = if include_udp {
            let u = measure_socks5_udp(proxy_port, cancel, &cb).await;
            if cancel.is_cancelled() {
                return Err("Тест отменён".to_string());
            }
            Some(u)
        } else {
            None
        };

        let mut id_bytes = [0u8; 8];
        rand::thread_rng().fill_bytes(&mut id_bytes);
        let id = format!(
            "st-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            id_bytes[0],
            id_bytes[1],
            id_bytes[2],
            id_bytes[3],
            id_bytes[4],
            id_bytes[5],
            id_bytes[6],
            id_bytes[7]
        );
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let mut out = json!({
            "id": id,
            "timestamp": ts,
            "mode": mode,
            "serverName": server_name,
            "exitIp": exit_ip,
            "countryCode": country_code,
            "downloadMbps": (download_mbps * 100.0).round() / 100.0,
            "uploadMbps": (upload_mbps * 100.0).round() / 100.0,
            "pingMs": (avg_ping * 10.0).round() / 10.0,
            "jitterMs": (jitter * 10.0).round() / 10.0
        });
        if let Some(u) = udp {
            out["udp"] = u;
        }
        Ok(out)
    }
}

async fn measure_ping(client: &reqwest::Client, cancel: &CancellationToken) -> (f64, f64) {
    let mut rtts = Vec::with_capacity(5);
    for _ in 0..5 {
        if cancel.is_cancelled() {
            break;
        }
        let t0 = Instant::now();
        let req = client
            .get(format!("{CF_BASE}/__down?bytes=0"))
            .header("Referer", "https://speed.cloudflare.com/")
            .timeout(Duration::from_secs(4))
            .send();
        let res = tokio::select! {
            _ = cancel.cancelled() => break,
            r = req => r,
        };
        if res.is_ok() {
            rtts.push(t0.elapsed().as_secs_f64() * 1000.0);
        }
    }
    if rtts.is_empty() {
        return (999.0, 0.0);
    }
    let avg = rtts.iter().sum::<f64>() / rtts.len() as f64;
    let jitter = if rtts.len() > 1 {
        let diffs: f64 = rtts.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
        diffs / (rtts.len() - 1) as f64
    } else {
        0.0
    };
    (avg, jitter)
}

async fn measure_download(
    client: &reqwest::Client,
    cancel: &CancellationToken,
    on_progress: &Arc<dyn Fn(Value) + Send + Sync>,
) -> f64 {
    let window = Duration::from_millis(5500);
    let warmup = Duration::from_millis(500);
    let measured = Arc::new(AtomicU64::new(0));
    let started = Instant::now();
    let local_stop = cancel.child_token();

    let mut handles = Vec::new();
    for _ in 0..4 {
        let client = client.clone();
        let measured = Arc::clone(&measured);
        let stop = local_stop.clone();
        handles.push(tauri::async_runtime::spawn(async move {
            while !stop.is_cancelled() {
                let resp = tokio::select! {
                    _ = stop.cancelled() => break,
                    r = client
                        .get(format!("{CF_BASE}/__down?bytes=25000000"))
                        .header("Referer", "https://speed.cloudflare.com/")
                        .send() => r,
                };
                let Ok(resp) = resp else {
                    break;
                };
                if !resp.status().is_success() {
                    break;
                }
                let mut stream = resp.bytes_stream();
                while let Some(chunk) = tokio::select! {
                    _ = stop.cancelled() => None,
                    c = stream.next() => c,
                } {
                    let Ok(bytes) = chunk else { break };
                    if started.elapsed() >= warmup {
                        measured.fetch_add(bytes.len() as u64, Ordering::Relaxed);
                    }
                }
            }
        }));
    }

    let mut ticker = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = ticker.tick() => {
                let elapsed = started.elapsed();
                let pct = ((elapsed.as_secs_f64() / window.as_secs_f64()) * 100.0).min(100.0) as u64;
                let active_sec = elapsed.saturating_sub(warmup).as_secs_f64().max(0.1);
                let mbps = (measured.load(Ordering::Relaxed) as f64 * 8.0) / (active_sec * 1_000_000.0);
                on_progress(json!({
                    "phase": "dl",
                    "currentMbps": (mbps * 100.0).round() / 100.0,
                    "progressPct": pct
                }));
                if elapsed >= window {
                    break;
                }
            }
        }
    }

    local_stop.cancel();
    for h in handles {
        let _ = tokio::time::timeout(Duration::from_millis(300), h).await;
    }

    let active_sec = started.elapsed().saturating_sub(warmup).as_secs_f64().max(0.2);
    (measured.load(Ordering::Relaxed) as f64 * 8.0) / (active_sec * 1_000_000.0)
}

async fn measure_upload(
    client: &reqwest::Client,
    cancel: &CancellationToken,
    on_progress: &Arc<dyn Fn(Value) + Send + Sync>,
) -> f64 {
    let window = Duration::from_millis(4500);
    let warmup = Duration::from_millis(400);
    let measured = Arc::new(AtomicU64::new(0));
    let started = Instant::now();
    let local_stop = cancel.child_token();
    let payload = Arc::new(vec![0x5Au8; 512 * 1024]); // 512 KiB chunks

    let mut handles = Vec::new();
    for _ in 0..3 {
        let client = client.clone();
        let measured = Arc::clone(&measured);
        let stop = local_stop.clone();
        let payload = Arc::clone(&payload);
        handles.push(tauri::async_runtime::spawn(async move {
            while !stop.is_cancelled() {
                let body = (*payload).clone();
                let len = body.len() as u64;
                let req = client
                    .post(format!("{CF_BASE}/__up"))
                    .header("Referer", "https://speed.cloudflare.com/")
                    .header("Content-Type", "application/octet-stream")
                    .body(body)
                    .send();
                let res = tokio::select! {
                    _ = stop.cancelled() => break,
                    r = req => r,
                };
                if res.is_ok() {
                    if started.elapsed() >= warmup {
                        measured.fetch_add(len, Ordering::Relaxed);
                    }
                } else {
                    break;
                }
            }
        }));
    }

    let mut ticker = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = ticker.tick() => {
                let elapsed = started.elapsed();
                let pct = ((elapsed.as_secs_f64() / window.as_secs_f64()) * 100.0).min(100.0) as u64;
                let active_sec = elapsed.saturating_sub(warmup).as_secs_f64().max(0.1);
                let mbps = (measured.load(Ordering::Relaxed) as f64 * 8.0) / (active_sec * 1_000_000.0);
                on_progress(json!({
                    "phase": "ul",
                    "currentMbps": (mbps * 100.0).round() / 100.0,
                    "progressPct": pct
                }));
                if elapsed >= window {
                    break;
                }
            }
        }
    }

    local_stop.cancel();
    for h in handles {
        let _ = tokio::time::timeout(Duration::from_millis(300), h).await;
    }

    let active_sec = started.elapsed().saturating_sub(warmup).as_secs_f64().max(0.2);
    (measured.load(Ordering::Relaxed) as f64 * 8.0) / (active_sec * 1_000_000.0)
}

fn build_dns_query(tx_id: u16, padding_bytes: usize) -> Vec<u8> {
    // Minimal DNS query for cloudflare.com A record + optional OPT EDNS0 padding for large-MTU UDP test
    let mut pkt = vec![
        (tx_id >> 8) as u8,
        (tx_id & 0xFF) as u8,
        0x01,
        0x00, // standard query, RD=1
        0x00,
        0x01, // QDCOUNT=1
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        if padding_bytes > 0 { 0x01 } else { 0x00 }, // ARCOUNT
        10,
        b'c',
        b'l',
        b'o',
        b'u',
        b'd',
        b'f',
        b'l',
        b'a',
        b'r',
        b'e',
        3,
        b'c',
        b'o',
        b'm',
        0x00,
        0x00,
        0x01, // QTYPE A
        0x00,
        0x01, // QCLASS IN
    ];
    if padding_bytes > 0 {
        let opt_data_len = padding_bytes + 4;
        pkt.extend_from_slice(&[
            0x00, // root name
            0x00,
            0x29, // OPT
            0x05,
            0x00, // UDP payload size 1280
            0x00,
            0x00,
            0x00,
            0x00,
            (opt_data_len >> 8) as u8,
            (opt_data_len & 0xFF) as u8,
            0x00,
            0x0C, // EDNS0 Padding option code 12
            (padding_bytes >> 8) as u8,
            (padding_bytes & 0xFF) as u8,
        ]);
        pkt.resize(pkt.len() + padding_bytes, 0u8);
    }
    pkt
}

/// SOCKS5 UDP ASSOCIATE (RFC 1928) probe: 20 standard DNS packets + 8 large (~1150B) packets.
async fn measure_socks5_udp(
    proxy_port: u16,
    cancel: &CancellationToken,
    on_progress: &Arc<dyn Fn(Value) + Send + Sync>,
) -> Value {
    let fail = json!({
        "sent": 20,
        "received": 0,
        "lossPercent": 100.0,
        "avgPingMs": 0.0,
        "minPingMs": 0.0,
        "maxPingMs": 0.0,
        "jitterMs": 0.0,
        "largePacketPassed": false,
        "largePacketLossPercent": 100.0
    });

    let Ok(Ok(mut tcp)) = tokio::time::timeout(
        Duration::from_secs(3),
        TcpStream::connect(("127.0.0.1", proxy_port)),
    )
    .await
    else {
        return fail;
    };

    // Greeting: VER=5, NMETHODS=1, NOAUTH=0
    if tcp.write_all(&[0x05, 0x01, 0x00]).await.is_err() {
        return fail;
    }
    let mut greet = [0u8; 2];
    if tcp.read_exact(&mut greet).await.is_err() || greet != [0x05, 0x00] {
        return fail;
    }

    // UDP ASSOCIATE: VER=5, CMD=3, RSV=0, ATYP=1, 0.0.0.0:0
    if tcp
        .write_all(&[0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
        .await
        .is_err()
    {
        return fail;
    }
    let mut rep = [0u8; 10];
    if tcp.read_exact(&mut rep).await.is_err() || rep[0] != 0x05 || rep[1] != 0x00 {
        return fail;
    }
    let relay_port = u16::from_be_bytes([rep[8], rep[9]]);
    if relay_port == 0 {
        return fail;
    }
    let relay_addr: SocketAddr = ([127, 0, 0, 1], relay_port).into();

    let Ok(udp) = UdpSocket::bind("127.0.0.1:0").await else {
        return fail;
    };
    let mut rtts = Vec::new();
    let total_normal = 20usize;
    let total_large = 8usize;
    let mut recv_buf = [0u8; 2048];

    for i in 0..total_normal {
        if cancel.is_cancelled() {
            break;
        }
        let tx_id = 0x1000u16 + i as u16;
        let mut dgram = vec![0x00, 0x00, 0x00, 0x01, 1, 1, 1, 1, 0x00, 0x35];
        dgram.extend_from_slice(&build_dns_query(tx_id, 0));
        let t0 = Instant::now();
        if udp.send_to(&dgram, relay_addr).await.is_ok() {
            if let Ok(Ok((n, _))) =
                tokio::time::timeout(Duration::from_millis(600), udp.recv_from(&mut recv_buf)).await
            {
                if n > 12 {
                    rtts.push(t0.elapsed().as_secs_f64() * 1000.0);
                }
            }
        }
        let pct = (((i + 1) as f64 / (total_normal + total_large) as f64) * 100.0) as u64;
        on_progress(json!({ "phase": "udp", "progressPct": pct }));
    }

    let mut large_ok = 0usize;
    for i in 0..total_large {
        if cancel.is_cancelled() {
            break;
        }
        let tx_id = 0x2000u16 + i as u16;
        let mut dgram = vec![0x00, 0x00, 0x00, 0x01, 1, 1, 1, 1, 0x00, 0x35];
        dgram.extend_from_slice(&build_dns_query(tx_id, 1080));
        if udp.send_to(&dgram, relay_addr).await.is_ok() {
            if let Ok(Ok((n, _))) =
                tokio::time::timeout(Duration::from_millis(700), udp.recv_from(&mut recv_buf)).await
            {
                if n > 12 {
                    large_ok += 1;
                }
            }
        }
        let pct =
            (((total_normal + i + 1) as f64 / (total_normal + total_large) as f64) * 100.0) as u64;
        on_progress(json!({ "phase": "udp", "progressPct": pct }));
    }

    let received = rtts.len();
    let loss = ((total_normal - received) as f64 / total_normal as f64) * 100.0;
    let avg = if received > 0 {
        rtts.iter().sum::<f64>() / received as f64
    } else {
        0.0
    };
    let min = rtts.iter().copied().fold(f64::INFINITY, f64::min);
    let max = rtts.iter().copied().fold(0.0_f64, f64::max);
    let jitter = if received > 1 {
        let d: f64 = rtts.windows(2).map(|w| (w[1] - w[0]).abs()).sum();
        d / (received - 1) as f64
    } else {
        0.0
    };
    let large_loss = ((total_large - large_ok) as f64 / total_large as f64) * 100.0;

    json!({
        "sent": total_normal,
        "received": received,
        "lossPercent": (loss * 10.0).round() / 10.0,
        "avgPingMs": (avg * 10.0).round() / 10.0,
        "minPingMs": if min.is_finite() { (min * 10.0).round() / 10.0 } else { 0.0 },
        "maxPingMs": (max * 10.0).round() / 10.0,
        "jitterMs": (jitter * 10.0).round() / 10.0,
        "largePacketPassed": large_ok > 0,
        "largePacketLossPercent": (large_loss * 10.0).round() / 10.0
    })
}
