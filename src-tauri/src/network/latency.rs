use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;

pub struct ServerLatencyTester {
    active_cancel: Mutex<Option<CancellationToken>>,
}

impl Default for ServerLatencyTester {
    fn default() -> Self {
        Self::new()
    }
}

impl ServerLatencyTester {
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

    pub async fn test_all<F>(&self, servers: Vec<Value>, on_progress: F) -> Vec<Value>
    where
        F: Fn(Value) + Send + Sync + 'static,
    {
        self.cancel();
        let cancel = CancellationToken::new();
        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = Some(cancel.clone());
        }

        let total = servers.len();
        if total == 0 {
            return servers;
        }

        let targets: Vec<(String, String, u16)> = servers
            .iter()
            .map(|s| {
                (
                    s.get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    s.get("address")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    s.get("port").and_then(|v| v.as_u64()).unwrap_or(0) as u16,
                )
            })
            .collect();

        let targets = Arc::new(targets);
        let cursor = Arc::new(AtomicUsize::new(0));
        let done = Arc::new(AtomicUsize::new(0));
        let results = Arc::new(Mutex::new(HashMap::<String, Option<u64>>::new()));
        let cb: Arc<dyn Fn(Value) + Send + Sync> = Arc::new(on_progress);

        let workers = total.min(4);
        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            let targets = Arc::clone(&targets);
            let cursor = Arc::clone(&cursor);
            let done = Arc::clone(&done);
            let results = Arc::clone(&results);
            let cb = Arc::clone(&cb);
            let cancel = cancel.clone();
            handles.push(tauri::async_runtime::spawn(async move {
                loop {
                    if cancel.is_cancelled() {
                        break;
                    }
                    let idx = cursor.fetch_add(1, Ordering::SeqCst);
                    if idx >= targets.len() {
                        break;
                    }
                    let (id, host, port) = &targets[idx];
                    let ms = tcp_ping(host, *port, Duration::from_millis(2500), &cancel).await;
                    if cancel.is_cancelled() {
                        break;
                    }
                    if let Ok(mut map) = results.lock() {
                        map.insert(id.clone(), ms);
                    }
                    let finished = done.fetch_add(1, Ordering::SeqCst) + 1;
                    cb(json!({
                        "serverId": id,
                        "latencyMs": ms,
                        "done": finished,
                        "total": total
                    }));
                }
            }));
        }

        for h in handles {
            let _ = h.await;
        }

        if let Ok(mut guard) = self.active_cancel.lock() {
            *guard = None;
        }

        let map = results.lock().map(|g| g.clone()).unwrap_or_default();
        servers
            .into_iter()
            .map(|mut s| {
                if let Some(id) = s.get("id").and_then(|v| v.as_str()).map(String::from) {
                    if let Some(ms_opt) = map.get(&id) {
                        if let Some(obj) = s.as_object_mut() {
                            obj.insert("lastLatencyMs".into(), json!(ms_opt));
                        }
                    }
                }
                s
            })
            .collect()
    }
}

async fn tcp_ping(
    host: &str,
    port: u16,
    timeout: Duration,
    cancel: &CancellationToken,
) -> Option<u64> {
    if host.is_empty() || port == 0 {
        return None;
    }
    let start = Instant::now();
    let res = tokio::select! {
        _ = cancel.cancelled() => return None,
        r = tokio::time::timeout(timeout, TcpStream::connect((host, port))) => r,
    };
    match res {
        Ok(Ok(_)) => Some(start.elapsed().as_millis().max(1) as u64),
        _ => None,
    }
}
