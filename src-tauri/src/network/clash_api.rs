use std::collections::HashSet;
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};

const PATH_SEGMENT_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveConnectionItem {
    pub id: String,
    pub host: String,
    pub destination_ip: String,
    pub destination_port: String,
    pub process_name: String,
    pub rule: String,
    pub chains: Vec<String>,
    pub upload: u64,
    pub download: u64,
    pub start: String,
}

fn build_local_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(timeout)
        .build()
        .map_err(|e| format!("failed to build Clash HTTP client: {e}"))
}

/// Switches a Clash API selector outbound (`proxy-main` / `proxy-game`) to `target_tag`
/// (`node-<server_id>`) without restarting `sing-box.exe` or tearing down `wdsk-tun`.
pub async fn put_selector_outbound(
    clash_port: u16,
    clash_secret: &str,
    selector: &str,
    target_tag: &str,
) -> bool {
    let Ok(client) = build_local_client(Duration::from_millis(2500)) else {
        return false;
    };
    let enc_sel = utf8_percent_encode(selector, PATH_SEGMENT_SET).to_string();
    let url = format!("http://127.0.0.1:{clash_port}/proxies/{enc_sel}");
    match client
        .put(&url)
        .header("Authorization", format!("Bearer {clash_secret}"))
        .json(&json!({ "name": target_tag }))
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

/// Selectively closes ONLY active Clash API connections whose `chains` pass through one of
/// `selectors` (e.g. `proxy-main` / `proxy-game`), strictly leaving `direct` / `direct_zapret`
/// connections (such as Discord voice/screenshare or YouTube) completely untouched.
pub async fn close_connections_for_selectors(
    clash_port: u16,
    clash_secret: &str,
    selectors: &[&str],
) -> usize {
    if selectors.is_empty() {
        return 0;
    }
    let Ok(client) = build_local_client(Duration::from_millis(2000)) else {
        return 0;
    };
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    let Ok(resp) = client
        .get(&url)
        .header("Authorization", format!("Bearer {clash_secret}"))
        .send()
        .await
    else {
        return 0;
    };
    if !resp.status().is_success() {
        return 0;
    }
    let Ok(body) = resp.json::<Value>().await else {
        return 0;
    };
    let Some(raw_list) = body.get("connections").and_then(|v| v.as_array()) else {
        return 0;
    };

    let target_ids: Vec<String> = raw_list
        .iter()
        .filter_map(|c| {
            let id = c.get("id").and_then(|v| v.as_str())?.trim();
            if id.is_empty() {
                return None;
            }
            let chains = c.get("chains").and_then(|v| v.as_array())?;
            let mut matches_selector = false;
            for ch in chains {
                if let Some(tag) = ch.as_str() {
                    if tag.eq_ignore_ascii_case("direct") {
                        return None;
                    }
                    if selectors.contains(&tag) {
                        matches_selector = true;
                    }
                }
            }
            if matches_selector {
                Some(id.to_string())
            } else {
                None
            }
        })
        .collect();

    if target_ids.is_empty() {
        return 0;
    }

    let mut closed = 0usize;
    let mut handles = Vec::with_capacity(target_ids.len());
    for id in target_ids {
        let client_c = client.clone();
        let secret_c = clash_secret.to_string();
        let enc_id = utf8_percent_encode(&id, PATH_SEGMENT_SET).to_string();
        let del_url = format!("http://127.0.0.1:{clash_port}/connections/{enc_id}");
        handles.push(tokio::spawn(async move {
            client_c
                .delete(&del_url)
                .header("Authorization", format!("Bearer {secret_c}"))
                .send()
                .await
                .is_ok_and(|r| r.status().is_success())
        }));
    }
    for h in handles {
        if matches!(h.await, Ok(true)) {
            closed += 1;
        }
    }
    closed
}

/// Queries `GET /proxies/proxy-main` to recover currently mounted `server_id`s (`node-<id>`)
/// and active `now` selection when the UI reconnects to an already-running `wdsk-service`.
pub async fn fetch_mounted_selector_state(
    clash_port: u16,
    clash_secret: &str,
    selector: &str,
) -> Option<(HashSet<String>, Option<String>)> {
    let client = build_local_client(Duration::from_millis(2500)).ok()?;
    let enc_sel = utf8_percent_encode(selector, PATH_SEGMENT_SET).to_string();
    let url = format!("http://127.0.0.1:{clash_port}/proxies/{enc_sel}");
    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {clash_secret}"))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    let mut ids = HashSet::new();
    if let Some(all) = body.get("all").and_then(|v| v.as_array()) {
        for item in all {
            if let Some(tag) = item.as_str() {
                if let Some(sid) = tag.strip_prefix("node-") {
                    ids.insert(sid.to_string());
                }
            }
        }
    }
    let now = body
        .get("now")
        .and_then(|v| v.as_str())
        .and_then(|tag| tag.strip_prefix("node-"))
        .map(String::from);
    Some((ids, now))
}

fn extract_process_name(meta: &Value) -> String {
    let raw = meta
        .get("process")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| meta.get("processPath").and_then(|v| v.as_str()))
        .unwrap_or("");
    if raw.is_empty() {
        return String::new();
    }
    raw.rsplit(['\\', '/']).next().unwrap_or(raw).to_string()
}

/// Fetches live connections from `GET http://127.0.0.1:<clash_port>/connections`,
/// sorted newest-first and capped at 150 items.
pub async fn fetch_live_connections(clash_port: u16, clash_secret: &str) -> Vec<LiveConnectionItem> {
    let Ok(client) = build_local_client(Duration::from_millis(2500)) else {
        return Vec::new();
    };
    let url = format!("http://127.0.0.1:{clash_port}/connections");
    let Ok(resp) = client
        .get(&url)
        .header("Authorization", format!("Bearer {clash_secret}"))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(body) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let Some(raw_list) = body.get("connections").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let mut mapped: Vec<LiveConnectionItem> = raw_list
        .iter()
        .enumerate()
        .map(|(idx, c)| {
            let meta = c.get("metadata").unwrap_or(&Value::Null);
            let host = meta
                .get("host")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let dest_ip = meta
                .get("destinationIP")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let dest_port = meta
                .get("destinationPort")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    meta.get("destinationPort")
                        .and_then(|v| v.as_u64())
                        .map(|n| n.to_string())
                })
                .unwrap_or_default();
            let rule_base = c.get("rule").and_then(|v| v.as_str()).unwrap_or("");
            let rule_payload = c.get("rulePayload").and_then(|v| v.as_str()).unwrap_or("");
            let rule = if rule_payload.is_empty() {
                rule_base.trim().to_string()
            } else {
                format!("{rule_base} ({rule_payload})").trim().to_string()
            };
            let chains = c
                .get("chains")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();

            LiveConnectionItem {
                id: c
                    .get("id")
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .unwrap_or_else(|| format!("conn-{idx}")),
                host: if !host.is_empty() {
                    host
                } else if !dest_ip.is_empty() {
                    dest_ip.clone()
                } else {
                    "unknown".to_string()
                },
                destination_ip: dest_ip,
                destination_port: dest_port,
                process_name: extract_process_name(meta),
                rule,
                chains,
                upload: c.get("upload").and_then(|v| v.as_u64()).unwrap_or(0),
                download: c.get("download").and_then(|v| v.as_u64()).unwrap_or(0),
                start: c
                    .get("start")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            }
        })
        .collect();

    mapped.sort_by(|a, b| b.start.cmp(&a.start));
    mapped.truncate(150);
    mapped
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[tokio::test]
    async fn clash_api_handles_hot_swap_put_and_mounted_selector_recovery() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let srv = tokio::spawn(async move {
            for _ in 0..3 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(
                    req.to_ascii_lowercase()
                        .contains("authorization: bearer test-secret"),
                    "missing auth header in: {req}"
                );
                if req.starts_with("PUT /proxies/proxy-main") {
                    assert!(req.contains(r#""name":"node-srv-2""#));
                    let _ = sock
                        .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .await;
                } else if req.starts_with("GET /proxies/proxy-main") {
                    let body = r#"{"name":"proxy-main","now":"node-srv-2","all":["node-srv-1","node-srv-2"]}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                } else if req.starts_with("GET /connections") {
                    let body = r#"{"connections":[{"id":"c1","upload":100,"download":500,"start":"2026-01-01T00:00:01Z","chains":["proxy-main"],"rule":"DomainSuffix","rulePayload":"claude.ai","metadata":{"host":"claude.ai","destinationIP":"1.1.1.1","destinationPort":"443","processPath":"C:\\Apps\\chrome.exe"}}]}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            }
        });

        assert!(put_selector_outbound(port, "test-secret", "proxy-main", "node-srv-2").await);
        let (mounted, now) = fetch_mounted_selector_state(port, "test-secret", "proxy-main")
            .await
            .unwrap();
        assert!(mounted.contains("srv-1"));
        assert!(mounted.contains("srv-2"));
        assert_eq!(now.as_deref(), Some("srv-2"));

        let conns = fetch_live_connections(port, "test-secret").await;
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0].host, "claude.ai");
        assert_eq!(conns[0].process_name, "chrome.exe");

        let _ = srv.await;
    }

    #[tokio::test]
    async fn close_connections_for_selectors_never_touches_direct_connections() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let deleted = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let deleted_srv = std::sync::Arc::clone(&deleted);

        let srv = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.starts_with("GET /connections") {
                    let body = r#"{"connections":[{"id":"vpn-1","chains":["node-a","proxy-main"]},{"id":"discord-direct","chains":["direct"]},{"id":"game-1","chains":["node-b","proxy-game"]}]}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                } else if let Some(rest) = req.strip_prefix("DELETE /connections/") {
                    let id = rest.split_whitespace().next().unwrap_or("").to_string();
                    deleted_srv.lock().unwrap().push(id);
                    let _ = sock
                        .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .await;
                }
            }
        });

        let closed = close_connections_for_selectors(port, "test-secret", &["proxy-main"]).await;
        let _ = srv.await;

        assert_eq!(closed, 1);
        assert_eq!(*deleted.lock().unwrap(), vec!["vpn-1".to_string()]);
    }
}
