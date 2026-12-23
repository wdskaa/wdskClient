use std::collections::{BTreeMap, HashSet};

use rand::RngCore;
use serde_json::{json, Value};
use url::Url;

use crate::config::store::ConfigStore;
use crate::core::subscription::{
    ensure_subscription_group, fetch_subscription, is_direct_http_proxy_uri, is_happ_encrypted_uri,
    parse_subscription_body, strip_happ_add_prefix,
};

fn normalize_sub_url(u: &str) -> String {
    strip_happ_add_prefix(u.trim())
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn stable_json(val: &Value, omit_tag: bool) -> String {
    match val {
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                if omit_tag && k == "tag" {
                    continue;
                }
                sorted.insert(k.as_str(), stable_json(v, omit_tag));
            }
            let inner: Vec<String> = sorted
                .into_iter()
                .map(|(k, v)| format!("{}:{}", serde_json::to_string(k).unwrap_or_default(), v))
                .collect();
            format!("{{{}}}", inner.join(","))
        }
        Value::Array(arr) => {
            let inner: Vec<String> = arr.iter().map(|i| stable_json(i, omit_tag)).collect();
            format!("[{}]", inner.join(","))
        }
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn canonicalize_json_str(raw: &str) -> String {
    serde_json::from_str::<Value>(raw)
        .map(|v| stable_json(&v, false))
        .unwrap_or_else(|_| raw.trim().to_string())
}

fn server_fingerprint(s: &Value) -> String {
    let spec = s
        .get("xrayOutbound")
        .or_else(|| s.get("outboundSpec"))
        .map(|v| stable_json(v, true))
        .unwrap_or_default();
    format!(
        "{}:{}:{}:{}",
        s.get("protocol").and_then(|v| v.as_str()).unwrap_or(""),
        s.get("address")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase(),
        s.get("port").and_then(|v| v.as_u64()).unwrap_or(0),
        spec
    )
}

fn random_sub_id() -> String {
    let mut buf = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut buf);
    format!(
        "sub-{:02x}{:02x}{:02x}{:02x}",
        buf[0], buf[1], buf[2], buf[3]
    )
}

pub async fn import_text_into_store(
    raw_text: &str,
    store: &ConfigStore,
    proxy_port: Option<u16>,
) -> Value {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return json!({ "ok": false, "message": "Буфер обмена пуст", "addedCount": 0 });
    }

    let cfg = store.get_config();
    let existing_servers = store.get_servers();
    let low = trimmed.to_ascii_lowercase();

    if is_happ_encrypted_uri(trimmed) {
        return json!({
            "ok": false,
            "message": "Зашифрованные ссылки Happ (happ://crypt...) не поддерживаются",
            "addedCount": 0
        });
    }

    // 1) Subscription URL (excluding direct HTTP/HTTPS proxy URIs)
    if (low.starts_with("happ://add/")
        || ((low.starts_with("http://") || low.starts_with("https://"))
            && !is_direct_http_proxy_uri(trimmed)))
        && !trimmed.contains('\n')
    {
        let clean_target = strip_happ_add_prefix(trimmed);
        match Url::parse(clean_target) {
            Ok(u) if matches!(u.scheme(), "http" | "https") => {}
            Ok(_) => {
                return json!({
                    "ok": false,
                    "message": "Неподдерживаемый протокол ссылки",
                    "addedCount": 0
                });
            }
            Err(_) => {
                return json!({
                    "ok": false,
                    "message": "Некорректная ссылка в буфере",
                    "addedCount": 0
                });
            }
        }

        let norm_target = normalize_sub_url(trimmed);
        let already_exists = cfg
            .get("subscriptions")
            .and_then(|v| v.as_array())
            .map(|subs| {
                subs.iter().any(|s| {
                    s.get("url")
                        .and_then(|v| v.as_str())
                        .map(|u| normalize_sub_url(u) == norm_target)
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        if already_exists {
            return json!({
                "ok": false,
                "message": "Подписка уже добавлена",
                "addedCount": 0,
                "skippedDuplicates": 1
            });
        }

        let sub_id = random_sub_id();
        match fetch_subscription(
            trimmed,
            &sub_id,
            "Подписка из буфера",
            proxy_port,
            Some(store.data_dir()),
        )
        .await
        {
            Ok((meta, fetched_servers)) => {
                let fresh_cfg = store.get_config();
                let mut fresh_servers = store.get_servers();
                let existing_ids: HashSet<String> = fresh_servers
                    .iter()
                    .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
                    .collect();
                let mut added_count = 0usize;
                for srv in &fetched_servers {
                    if let Some(id) = srv.get("id").and_then(|v| v.as_str()) {
                        if !existing_ids.contains(id) {
                            fresh_servers.push(srv.clone());
                            added_count += 1;
                        }
                    }
                }
                let _ = store.set_servers(fresh_servers);

                let mut subs = fresh_cfg
                    .get("subscriptions")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                subs.push(meta.clone());
                let mut patch = serde_json::Map::new();
                patch.insert("subscriptions".into(), Value::Array(subs));
                if !fetched_servers.is_empty() {
                    let mut groups = fresh_cfg
                        .get("serverGroups")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let sub_server_ids: Vec<String> = fetched_servers
                        .iter()
                        .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
                        .collect();
                    let meta_name = meta
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Подписка из буфера");
                    ensure_subscription_group(&mut groups, &sub_id, meta_name, &sub_server_ids);
                    patch.insert("serverGroups".into(), Value::Array(groups));
                }
                if fresh_cfg
                    .get("activeMainServerId")
                    .and_then(|v| v.as_str())
                    .is_none()
                {
                    if let Some(first_id) = fetched_servers.first().and_then(|s| s.get("id")) {
                        patch.insert("activeMainServerId".into(), first_id.clone());
                    }
                }
                if fresh_cfg
                    .get("defaultGameServerId")
                    .and_then(|v| v.as_str())
                    .is_none()
                {
                    if let Some(game_id) = fetched_servers
                        .iter()
                        .find(|s| s.get("udpGameSafe").and_then(|v| v.as_bool()).unwrap_or(false))
                        .and_then(|s| s.get("id"))
                    {
                        patch.insert("defaultGameServerId".into(), game_id.clone());
                    }
                }
                let _ = store.patch_config(Value::Object(patch));

                let skipped = fetched_servers.len().saturating_sub(added_count);
                let mut out = json!({
                    "ok": true,
                    "message": format!("Подписка добавлена (+{added_count})"),
                    "addedCount": added_count
                });
                if skipped > 0 {
                    out["skippedDuplicates"] = json!(skipped);
                }
                return out;
            }
            Err(err) => {
                let short: String = err.chars().take(88).collect();
                return json!({ "ok": false, "message": short, "addedCount": 0 });
            }
        }
    }

    // 2) JSON config or 3) direct proxy URI(s) / base64
    let is_json = trimmed.starts_with('{') || trimmed.starts_with('[');
    let sub_id = if is_json { "manual-json" } else { "clipboard" };
    let parsed_nodes = parse_subscription_body(trimmed, sub_id);
    if parsed_nodes.is_empty() {
        return json!({
            "ok": false,
            "message": if is_json {
                "JSON не содержит поддерживаемый сервер"
            } else {
                "В буфере нет ссылки подписки или конфига"
            },
            "addedCount": 0
        });
    }

    if is_json {
        let target_canon = canonicalize_json_str(trimmed);
        let exact_dup = existing_servers.iter().any(|s| {
            s.get("rawJson")
                .and_then(|v| v.as_str())
                .map(|r| canonicalize_json_str(r) == target_canon)
                .unwrap_or(false)
        });
        if exact_dup {
            return json!({
                "ok": false,
                "message": "Дубль — этот JSON уже добавлен",
                "addedCount": 0,
                "skippedDuplicates": parsed_nodes.len()
            });
        }
    }

    let mut existing_ids: HashSet<String> = existing_servers
        .iter()
        .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
        .collect();
    let mut existing_fps: HashSet<String> = existing_servers.iter().map(server_fingerprint).collect();
    let mut next_servers = existing_servers;
    let mut added_count = 0usize;
    let mut skipped_duplicates = 0usize;

    for mut n in parsed_nodes {
        let id = n
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let fp = server_fingerprint(&n);
        if existing_ids.contains(&id) || existing_fps.contains(&fp) {
            skipped_duplicates += 1;
            continue;
        }
        existing_ids.insert(id);
        existing_fps.insert(fp);
        if is_json {
            if let Some(obj) = n.as_object_mut() {
                obj.insert("rawJson".into(), json!(trimmed));
            }
        }
        next_servers.push(n);
        added_count += 1;
    }

    if added_count == 0 {
        return json!({
            "ok": false,
            "message": if is_json { "Дубль — этот JSON уже добавлен" } else { "Дубль — сервер уже добавлен" },
            "addedCount": 0,
            "skippedDuplicates": skipped_duplicates
        });
    }

    let _ = store.set_servers(next_servers.clone());
    let mut patch = serde_json::Map::new();
    if cfg
        .get("activeMainServerId")
        .and_then(|v| v.as_str())
        .is_none()
    {
        if let Some(first_id) = next_servers.first().and_then(|s| s.get("id")) {
            patch.insert("activeMainServerId".into(), first_id.clone());
        }
    }
    if cfg
        .get("defaultGameServerId")
        .and_then(|v| v.as_str())
        .is_none()
    {
        if let Some(game_id) = next_servers
            .iter()
            .find(|s| s.get("udpGameSafe").and_then(|v| v.as_bool()).unwrap_or(false))
            .and_then(|s| s.get("id"))
        {
            patch.insert("defaultGameServerId".into(), game_id.clone());
        }
    }
    if !patch.is_empty() {
        let _ = store.patch_config(Value::Object(patch));
    }

    let msg = if is_json {
        format!("JSON добавлен (+{added_count})")
    } else if skipped_duplicates > 0 {
        format!("Добавлено: {added_count} (дублей: {skipped_duplicates})")
    } else {
        format!("Добавлено серверов: {added_count}")
    };
    let mut out = json!({
        "ok": true,
        "message": msg,
        "addedCount": added_count
    });
    if skipped_duplicates > 0 {
        out["skippedDuplicates"] = json!(skipped_duplicates);
    }
    out
}
