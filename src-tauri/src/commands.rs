use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use wdsk_protocol::dto::CoreStateDto;
use wdsk_protocol::rpc::{RpcMethod, RpcValue};

use crate::config::theme_preset::{sanitize_theme_for_export, validate_and_merge_theme_preset};
use crate::core::clipboard_importer::import_text_into_store;
use crate::core::happ_bridge::launch_happ_minimized;
use crate::core::singbox_config_gen::normalize_process_name;
use crate::core::subscription::{
    fetch_subscription, parse_subscription_body, reconcile_config_after_server_refresh,
};
use crate::network::clash_api::fetch_live_connections;
use crate::network::guard::{GuardEnforceInput, GuardEnforceResult};
use crate::network::rule_probe::{probe_app, probe_domain};
use crate::state::{AppState, LiveAccent};
use crate::system::ai_launcher::launch_ai_app;
use crate::system::autostart::set_user_autostart;
use crate::system::hotkeys::default_hotkeys_config;

const STAGE_3_ERR: &str = "NOT_IMPLEMENTED_STAGE_3";
const MAX_IMPORT_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MiB
const GITHUB_REPO_URL: &str = "https://github.com/wdskaa/wdskClient";
const GITHUB_RELEASES_URL: &str = "https://github.com/wdskaa/wdskClient/releases";

fn random_hex_id(prefix: &str) -> String {
    let mut b = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut b);
    format!("{prefix}-{:02x}{:02x}{:02x}{:02x}", b[0], b[1], b[2], b[3])
}

// --- Config & Theme Presets ---

#[tauri::command]
pub fn config_get(state: State<'_, AppState>) -> Value {
    state.store.get_config()
}

#[tauri::command]
pub fn config_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    partial: Value,
) -> Result<Value, String> {
    let has_hotkeys = partial.get("hotkeys").is_some();
    let updated = state.store.patch_config(partial)?;
    if has_hotkeys {
        let app_for_hk = app.clone();
        let _ = state.hotkeys.sync(&app, &updated, move |action| {
            crate::dispatch_hotkey_action(&app_for_hk, action);
        });
    }
    let _ = app.emit("config:updated", &updated);
    Ok(updated)
}

#[tauri::command]
pub async fn config_export(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Экспорт конфигурации wdskClient")
        .set_file_name("wdsk-config.json")
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(file_path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid export path: {e}"))?;
    let payload = serde_json::to_vec_pretty(&state.store.get_config())
        .map_err(|e| format!("serialize failed: {e}"))?;
    tokio::fs::write(&path, payload)
        .await
        .map_err(|e| format!("write failed: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub async fn config_import(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Value>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Импорт конфигурации wdskClient")
        .add_filter("JSON", &["json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(file_path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid import path: {e}"))?;
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("metadata failed: {e}"))?;
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err("config file exceeds 10 MiB limit".to_string());
    }
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("read failed: {e}"))?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("invalid JSON file: {e}"))?;
    let updated = state.store.import_config(parsed)?;
    let _ = app.emit("config:updated", &updated);
    Ok(Some(updated))
}

#[tauri::command]
pub async fn config_export_theme(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Экспорт пресета темы wdskClient")
        .set_file_name("wdsk-theme-preset.json")
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(file_path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid export path: {e}"))?;
    let preset = sanitize_theme_for_export(&state.store.get_config());
    let payload = serde_json::to_vec_pretty(&preset).map_err(|e| e.to_string())?;
    tokio::fs::write(&path, payload)
        .await
        .map_err(|e| format!("write failed: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub async fn config_import_theme(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Value>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Импорт пресета темы wdskClient")
        .add_filter("JSON", &["json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(file_path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid import path: {e}"))?;
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("metadata failed: {e}"))?;
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err("theme preset exceeds 10 MiB limit".to_string());
    }
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("read failed: {e}"))?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|e| format!("invalid JSON file: {e}"))?;
    let merged =
        validate_and_merge_theme_preset(parsed, &state.store.get_config(), state.store.data_dir())?;
    let updated = state.store.patch_config(json!({
        "uiScale": merged["uiScale"],
        "theme": merged["theme"],
        "layout": merged["layout"]
    }))?;
    let _ = app.emit("config:updated", &updated);
    Ok(Some(updated))
}

#[tauri::command]
pub async fn config_pick_media(app: AppHandle, kind: String) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    dialog = match kind.as_str() {
        "svg" => dialog
            .set_title("Выберите картинку или GIF для кнопки")
            .add_filter(
                "Изображения и GIF",
                &["png", "jpg", "jpeg", "webp", "avif", "gif", "svg"],
            ),
        "exe" => dialog
            .set_title("Выберите исполняемый файл (.exe)")
            .add_filter("Программы", &["exe"]),
        _ => dialog
            .set_title("Выберите фото, GIF или видео для обоев")
            .add_filter(
                "Медиа",
                &[
                    "png", "jpg", "jpeg", "webp", "avif", "bmp", "gif", "mp4", "webm", "mov",
                    "m4v", "ogv", "ogg",
                ],
            ),
    };
    dialog.pick_file(move |fp| {
        let _ = tx.send(fp);
    });

    let Some(file_path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("invalid media path: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub fn config_set_auto_start(enabled: bool) -> Result<bool, String> {
    set_user_autostart(enabled).map_err(|e| format!("autostart update failed: {e}"))
}

#[tauri::command]
pub fn config_open_data_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    app.opener()
        .open_path(state.store.data_dir().to_string_lossy().as_ref(), None::<&str>)
        .map_err(|e| e.to_string())
}

// --- Core & VPN Orchestration ---

#[tauri::command]
pub async fn core_get_status(state: State<'_, AppState>) -> Result<Value, String> {
    Ok(state.orchestrator.effective_status_json().await)
}

#[tauri::command]
pub async fn core_connect(state: State<'_, AppState>) -> Result<Value, String> {
    state.orchestrator.connect_with_initial_watcher_sync().await
}

#[tauri::command]
pub async fn core_disconnect(state: State<'_, AppState>) -> Result<Value, String> {
    state.orchestrator.disconnect().await
}

#[tauri::command]
pub async fn core_set_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<Value, String> {
    let updated = state.store.patch_config(json!({ "mode": mode }))?;
    let _ = app.emit("config:updated", &updated);
    let st = state.pipe.cached_core_status();
    if matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading) {
        state.orchestrator.connect_or_reload(None).await
    } else {
        Ok(state.orchestrator.effective_status_json().await)
    }
}

#[tauri::command]
pub async fn core_set_routing_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<Value, String> {
    let tun_enabled = mode == "tun";
    let updated = state.store.patch_config(json!({
        "network": {
            "routingMode": mode,
            "tunEnabled": tun_enabled
        }
    }))?;
    let _ = app.emit("config:updated", &updated);
    let st = state.pipe.cached_core_status();
    if matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading) {
        state.orchestrator.connect_or_reload(None).await
    } else {
        Ok(state.orchestrator.effective_status_json().await)
    }
}

#[tauri::command]
pub async fn core_select_server(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
    role: String,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let patch = if role == "game" {
        json!({ "defaultGameServerId": server_id })
    } else {
        json!({ "activeMainServerId": server_id })
    };
    let updated = state.store.patch_config(patch)?;
    let _ = app.emit("config:updated", &updated);

    let also_sync_game = role == "main"
        && cfg
            .get("defaultGameServerId")
            .and_then(|v| v.as_str())
            .is_none();
    let (_, status) = state
        .orchestrator
        .hot_switch_server(&role, &server_id, also_sync_game)
        .await?;
    Ok(status)
}

#[tauri::command]
pub async fn core_launch_happ(state: State<'_, AppState>) -> Result<bool, String> {
    let cfg = state.store.get_config();
    let exe_path = cfg
        .pointer("/network/happExePath")
        .and_then(|v| v.as_str())
        .unwrap_or(r"C:\Program Files\FlyFrogLLC\Happ\Happ.exe")
        .to_string();
    let socks_port = cfg
        .pointer("/network/happSocksPort")
        .and_then(|v| v.as_u64())
        .unwrap_or(10808) as u16;
    Ok(launch_happ_minimized(&exe_path, socks_port).await)
}

// --- Servers & Subscriptions ---

#[tauri::command]
pub fn servers_list(state: State<'_, AppState>) -> Vec<Value> {
    state.store.get_servers()
}

#[tauri::command]
pub async fn servers_add_subscription(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    custom_name: Option<String>,
) -> Result<Value, String> {
    let sub_id = random_hex_id("sub");
    let fallback_name = custom_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Подписка");

    let st = state.pipe.cached_core_status();
    let proxy_port = if st.state == CoreStateDto::Connected && st.mixed_port > 0 {
        Some(st.mixed_port)
    } else {
        None
    };

    let (meta, new_nodes) = fetch_subscription(&url, &sub_id, fallback_name, proxy_port).await?;

    let mut all_servers = state.store.get_servers();
    let existing_ids: HashSet<String> = all_servers
        .iter()
        .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
        .collect();
    for node in &new_nodes {
        if let Some(id) = node.get("id").and_then(|v| v.as_str()) {
            if !existing_ids.contains(id) {
                all_servers.push(node.clone());
            }
        }
    }
    let saved_servers = state
        .store
        .set_servers(all_servers)
        .map_err(|e| e.to_string())?;

    let cfg = state.store.get_config();
    let mut subs = cfg
        .get("subscriptions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    subs.push(meta.clone());
    let mut patch = serde_json::Map::new();
    patch.insert("subscriptions".into(), Value::Array(subs));
    if cfg
        .get("activeMainServerId")
        .and_then(|v| v.as_str())
        .is_none()
    {
        if let Some(first_id) = new_nodes.first().and_then(|s| s.get("id")) {
            patch.insert("activeMainServerId".into(), first_id.clone());
        }
    }
    if cfg
        .get("defaultGameServerId")
        .and_then(|v| v.as_str())
        .is_none()
    {
        if let Some(game_id) = new_nodes
            .iter()
            .find(|s| s.get("udpGameSafe").and_then(|v| v.as_bool()).unwrap_or(false))
            .and_then(|s| s.get("id"))
        {
            patch.insert("defaultGameServerId".into(), game_id.clone());
        }
    }
    let updated_cfg = state.store.patch_config(Value::Object(patch))?;

    let _ = app.emit("servers:updated", &saved_servers);
    let _ = app.emit("config:updated", &updated_cfg);

    Ok(json!({ "meta": meta, "servers": new_nodes }))
}

#[tauri::command]
pub fn servers_upsert_json(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Vec<Value>, String> {
    let raw_json = payload
        .get("rawJson")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "rawJson is required".to_string())?;
    let custom_name = payload
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let replace_id = payload
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut parsed = parse_subscription_body(raw_json, "manual-json");
    if parsed.is_empty() {
        return Err("JSON не содержит поддерживаемый Xray или sing-box outbound".to_string());
    }

    let mut servers = state.store.get_servers();
    if let Some(rid) = replace_id {
        let mut node = parsed.remove(0);
        if let Some(obj) = node.as_object_mut() {
            obj.insert("id".into(), json!(rid));
            obj.insert("rawJson".into(), json!(raw_json));
            if let Some(name) = custom_name {
                obj.insert("name".into(), json!(name));
            }
        }
        if let Some(pos) = servers
            .iter()
            .position(|s| s.get("id").and_then(|v| v.as_str()) == Some(rid))
        {
            servers[pos] = node;
        } else {
            servers.push(node);
        }
    } else {
        for mut node in parsed {
            if let Some(obj) = node.as_object_mut() {
                obj.insert("rawJson".into(), json!(raw_json));
                if let Some(name) = custom_name {
                    obj.insert("name".into(), json!(name));
                }
            }
            let nid = node
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !servers
                .iter()
                .any(|s| s.get("id").and_then(|v| v.as_str()) == Some(nid.as_str()))
            {
                servers.push(node);
            }
        }
    }

    let saved = state.store.set_servers(servers).map_err(|e| e.to_string())?;
    let _ = app.emit("servers:updated", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn servers_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<Value>, String> {
    let mut servers = state.store.get_servers();
    servers.retain(|s| s.get("id").and_then(|v| v.as_str()) != Some(id.as_str()));
    let saved = state
        .store
        .set_servers(servers.clone())
        .map_err(|e| e.to_string())?;

    let cfg = state.store.get_config();
    let patch = reconcile_config_after_server_refresh(&cfg, &[], &saved, &HashSet::new());
    let updated_cfg = state.store.patch_config(patch)?;

    let _ = app.emit("servers:updated", &saved);
    let _ = app.emit("config:updated", &updated_cfg);
    Ok(saved)
}

#[tauri::command]
pub fn servers_remove_subscription(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let mut servers = state.store.get_servers();
    servers.retain(|s| s.get("subscriptionId").and_then(|v| v.as_str()) != Some(id.as_str()));
    let saved = state.store.set_servers(servers).map_err(|e| e.to_string())?;

    let cfg = state.store.get_config();
    let subs: Vec<Value> = cfg
        .get("subscriptions")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|s| s.get("id").and_then(|v| v.as_str()) != Some(id.as_str()))
                .cloned()
                .collect()
        })
        .unwrap_or_default();

    let mut patch = reconcile_config_after_server_refresh(&cfg, &[], &saved, &HashSet::new());
    if let Some(obj) = patch.as_object_mut() {
        obj.insert("subscriptions".into(), Value::Array(subs));
    }
    let updated_cfg = state.store.patch_config(patch)?;

    let _ = app.emit("servers:updated", &saved);
    let _ = app.emit("config:updated", &updated_cfg);
    Ok(())
}

#[tauri::command]
pub async fn servers_refresh_subscriptions(
    app: AppHandle,
    state: State<'_, AppState>,
    id: Option<String>,
) -> Result<Vec<Value>, String> {
    let cfg = state.store.get_config();
    let old_servers = state.store.get_servers();
    let subs = cfg
        .get("subscriptions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let st = state.pipe.cached_core_status();
    let proxy_port = if st.state == CoreStateDto::Connected && st.mixed_port > 0 {
        Some(st.mixed_port)
    } else {
        None
    };

    let mut refreshed_ids = HashSet::new();
    let mut next_subs = Vec::with_capacity(subs.len());
    let mut next_servers: Vec<Value> = old_servers.clone();

    for sub in subs {
        let sub_id = sub
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let sub_url = sub
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let sub_name = sub
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Подписка")
            .to_string();

        let should_refresh = id.as_deref().is_none_or(|target| target == sub_id)
            && !sub_url.starts_with("manual://");

        if !should_refresh {
            next_subs.push(sub);
            continue;
        }

        match fetch_subscription(&sub_url, &sub_id, &sub_name, proxy_port).await {
            Ok((meta, fetched)) => {
                refreshed_ids.insert(sub_id.clone());
                next_subs.push(meta);
                next_servers.retain(|s| {
                    s.get("subscriptionId").and_then(|v| v.as_str()) != Some(sub_id.as_str())
                });
                next_servers.extend(fetched);
            }
            Err(_) => {
                next_subs.push(sub);
            }
        }
    }

    let saved = state
        .store
        .set_servers(next_servers)
        .map_err(|e| e.to_string())?;
    let mut patch =
        reconcile_config_after_server_refresh(&cfg, &old_servers, &saved, &refreshed_ids);
    if let Some(obj) = patch.as_object_mut() {
        obj.insert("subscriptions".into(), Value::Array(next_subs));
    }
    let updated_cfg = state.store.patch_config(patch)?;

    let _ = app.emit("servers:updated", &saved);
    let _ = app.emit("config:updated", &updated_cfg);
    Ok(saved)
}

#[tauri::command]
pub async fn servers_auto_test_all(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<Value>, String> {
    let servers = state.store.get_servers();
    let app_clone = app.clone();
    let updated = state
        .latency_tester
        .test_all(servers, move |ev| {
            let _ = app_clone.emit("server:testProgress", &ev);
        })
        .await;
    let saved = state.store.set_servers(updated).map_err(|e| e.to_string())?;
    let _ = app.emit("servers:updated", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn servers_cancel_auto_test(state: State<'_, AppState>) {
    state.latency_tester.cancel();
}

// --- Routing, PAC, Live Connections, Probes ---

#[tauri::command]
pub async fn routing_upsert_domain_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    mut rule: Value,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let mut rules = cfg
        .get("domainRules")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let id = rule
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| random_hex_id("dom"));
    if let Some(obj) = rule.as_object_mut() {
        obj.insert("id".into(), json!(id));
    }

    if let Some(pos) = rules
        .iter()
        .position(|r| r.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
    {
        rules[pos] = rule;
    } else {
        rules.push(rule);
    }

    let updated = state
        .store
        .patch_config(json!({ "domainRules": rules }))?;
    let _ = app.emit("config:updated", &updated);
    let _ = state.orchestrator.force_sync_all().await;
    Ok(updated["domainRules"].clone())
}

#[tauri::command]
pub async fn routing_delete_domain_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let mut rules = cfg
        .get("domainRules")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    rules.retain(|r| r.get("id").and_then(|v| v.as_str()) != Some(id.as_str()));

    let updated = state
        .store
        .patch_config(json!({ "domainRules": rules }))?;
    let _ = app.emit("config:updated", &updated);
    let _ = state.orchestrator.force_sync_all().await;
    Ok(updated["domainRules"].clone())
}

#[tauri::command]
pub async fn routing_upsert_app_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    mut rule: Value,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let mut rules = cfg
        .get("appTunRules")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let proc_raw = rule
        .get("processName")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let norm_proc = normalize_process_name(proc_raw);
    if norm_proc.is_empty() {
        return Err("processName is required".to_string());
    }
    let id = rule
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| random_hex_id("app"));
    if let Some(obj) = rule.as_object_mut() {
        obj.insert("id".into(), json!(id));
        obj.insert("processName".into(), json!(norm_proc));
    }

    if let Some(pos) = rules
        .iter()
        .position(|r| r.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
    {
        rules[pos] = rule;
    } else {
        rules.push(rule);
    }

    let updated = state
        .store
        .patch_config(json!({ "appTunRules": rules }))?;
    let _ = app.emit("config:updated", &updated);

    let snap = state.process_watcher.sync_now_silent(&updated);
    state.game_autoswitch.sync_active_apps(&snap.active_apps);

    let st = state.pipe.cached_core_status();
    if st.state == CoreStateDto::Connected {
        let _ = state.orchestrator.connect_or_reload(None).await;
        if state.pipe.is_service_available() {
            let _ = state
                .pipe
                .call(
                    RpcMethod::ResetTcp {
                        process_names: vec![norm_proc],
                        flush_dns: true,
                    },
                    Duration::from_secs(5),
                )
                .await;
        }
    }

    Ok(updated["appTunRules"].clone())
}

#[tauri::command]
pub async fn routing_delete_app_rule(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let mut rules = cfg
        .get("appTunRules")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    rules.retain(|r| r.get("id").and_then(|v| v.as_str()) != Some(id.as_str()));

    let updated = state
        .store
        .patch_config(json!({ "appTunRules": rules }))?;
    let _ = app.emit("config:updated", &updated);

    let snap = state.process_watcher.sync_now_silent(&updated);
    state.game_autoswitch.sync_active_apps(&snap.active_apps);

    let st = state.pipe.cached_core_status();
    if st.state == CoreStateDto::Connected {
        let _ = state.orchestrator.connect_or_reload(None).await;
    }

    Ok(updated["appTunRules"].clone())
}

#[tauri::command]
pub async fn routing_force_sync_all(state: State<'_, AppState>) -> Result<Value, String> {
    Ok(state.orchestrator.force_sync_all().await)
}

#[tauri::command]
pub async fn routing_get_live_connections(state: State<'_, AppState>) -> Result<Value, String> {
    let st = state.pipe.cached_core_status();
    let Some(secret) = state.pipe.cached_clash_secret() else {
        return Ok(json!([]));
    };
    if st.state != CoreStateDto::Connected {
        return Ok(json!([]));
    }
    let conns = fetch_live_connections(st.clash_api_port, &secret).await;
    serde_json::to_value(conns).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn routing_probe_domain(
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let pattern = payload
        .get("pattern")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let action = payload
        .get("action")
        .and_then(|v| v.as_str())
        .unwrap_or("vpn");
    let st = state.pipe.cached_core_status();
    let is_connected = st.state == CoreStateDto::Connected;
    let mixed_port = if st.mixed_port > 0 {
        st.mixed_port
    } else {
        state
            .store
            .get_config()
            .pointer("/network/mixedPort")
            .and_then(|v| v.as_u64())
            .unwrap_or(12080) as u16
    };
    Ok(probe_domain(pattern, action, is_connected, mixed_port).await)
}

#[tauri::command]
pub async fn routing_probe_app(
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let process_name = payload
        .get("processName")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let action = payload
        .get("action")
        .and_then(|v| v.as_str())
        .unwrap_or("vpn");
    let st = state.pipe.cached_core_status();
    let is_connected = st.state == CoreStateDto::Connected;
    let mixed_port = if st.mixed_port > 0 {
        st.mixed_port
    } else {
        12080
    };
    Ok(probe_app(process_name, action, is_connected, st.tun_active, mixed_port).await)
}

// --- Speedtest ---

#[tauri::command]
pub async fn speedtest_run_full(
    app: AppHandle,
    state: State<'_, AppState>,
    options: Value,
) -> Result<Value, String> {
    let include_udp = options
        .get("includeUdp")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let st = state.pipe.cached_core_status();
    if st.state != CoreStateDto::Connected {
        return Err("Подключите VPN перед запуском замера скорости".to_string());
    }
    let cfg = state.store.get_config();
    let mode = cfg
        .get("mode")
        .and_then(|v| v.as_str())
        .unwrap_or("core")
        .to_string();
    let servers = state.store.get_servers();
    let active_id = cfg.get("activeMainServerId").and_then(|v| v.as_str());
    let server_name = active_id
        .and_then(|id| {
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        })
        .and_then(|s| s.get("name").and_then(|v| v.as_str()))
        .unwrap_or("VPN")
        .to_string();

    let app_clone = app.clone();
    let res = state
        .speedtest
        .run_full(st.mixed_port, &mode, &server_name, include_udp, move |ev| {
            let _ = app_clone.emit("speedtest:progress", &ev);
        })
        .await?;

    let _ = state.store.append_speed_history(res.clone());
    Ok(res)
}

#[tauri::command]
pub fn speedtest_cancel(state: State<'_, AppState>) {
    state.speedtest.cancel();
}

#[tauri::command]
pub fn speedtest_history(state: State<'_, AppState>) -> Vec<Value> {
    state.store.get_speed_history()
}

#[tauri::command]
pub fn speedtest_clear_history(state: State<'_, AppState>) -> Result<(), String> {
    state.store.clear_speed_history().map_err(|e| e.to_string())
}

// --- Extras: NetworkGuard, PanicReset, Zapret, AI Launcher ---

#[tauri::command]
pub async fn extras_guard_now(state: State<'_, AppState>) -> Result<GuardEnforceResult, String> {
    let cfg = state.store.get_config();
    let st = state.pipe.cached_core_status();
    let is_connected = matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading);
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
        active_port: if st.mixed_port > 0 { st.mixed_port } else { configured_port },
        is_connected,
        pac_url: state.routing_sync.get_pac_url(),
        bypass_string: crate::core::orchestrator::build_bypass_string(&cfg),
        force: true,
        reset_to_direct: false,
    };
    let guard = Arc::clone(&state.guard);
    tokio::task::spawn_blocking(move || guard.enforce_once(&input))
        .await
        .map_err(|e| format!("guard task join error: {e}"))
}

#[tauri::command]
pub async fn extras_panic_reset(state: State<'_, AppState>) -> Result<Value, String> {
    state.telemetry.stop();
    let cfg = state.store.get_config();
    let zapret_service_name = cfg
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    let mut errors = Vec::new();
    let mut killed_processes = 0u32;
    let mut dns_flushed = false;
    let mut zapret_restarted: Option<bool> = None;

    if state.pipe.is_service_available() {
        match state
            .pipe
            .call(
                RpcMethod::PanicReset {
                    zapret_service_name,
                },
                Duration::from_secs(15),
            )
            .await
        {
            Ok(RpcValue::PanicReport(rep)) => {
                killed_processes = rep.killed_processes;
                dns_flushed = rep.dns_flushed;
                zapret_restarted = rep.zapret_restarted;
                errors.extend(rep.errors);
            }
            Ok(_) => errors.push("unexpected RPC response from wdsk-service".to_string()),
            Err(err) => errors.push(err.message),
        }
    } else {
        errors.push("wdsk-service offline: privileged cleanup skipped".to_string());
    }

    let guard = Arc::clone(&state.guard);
    let input = GuardEnforceInput {
        guard_mode: "takeover".to_string(),
        routing_mode: "hybrid".to_string(),
        configured_port: 12080,
        active_port: 12080,
        is_connected: false,
        pac_url: None,
        bypass_string: "localhost;127.0.0.1;*.local;<local>".to_string(),
        force: true,
        reset_to_direct: true,
    };
    let guard_res = tokio::task::spawn_blocking(move || guard.enforce_once(&input))
        .await
        .unwrap_or(GuardEnforceResult {
            win_inet_clean: false,
            env_clean: false,
            legacy_guard_killed: false,
        });

    Ok(json!({
        "killedProcesses": killed_processes,
        "winInetClean": guard_res.win_inet_clean,
        "envClean": guard_res.env_clean,
        "dnsFlushed": dns_flushed,
        "zapretRestarted": zapret_restarted,
        "errors": errors
    }))
}

#[tauri::command]
pub async fn extras_zapret_health(state: State<'_, AppState>) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let active = cfg
        .pointer("/zapret/activeStrategyFile")
        .and_then(|v| v.as_str())
        .map(String::from);
    Ok(state
        .zapret_doctor
        .check_current_health(active.as_deref())
        .await)
}

#[tauri::command]
pub async fn extras_zapret_service_status(state: State<'_, AppState>) -> Result<Value, String> {
    let service_name = state
        .store
        .get_config()
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    if !state.pipe.is_service_available() {
        return Ok(json!({
            "installed": false,
            "running": false,
            "detectedRootDir": null
        }));
    }

    match state
        .pipe
        .call(
            RpcMethod::ZapretQueryStatus { service_name },
            Duration::from_secs(5),
        )
        .await
    {
        Ok(RpcValue::ZapretStatus(st)) => serde_json::to_value(st).map_err(|e| e.to_string()),
        Ok(_) => Err("unexpected RPC response".to_string()),
        Err(err) => Err(err.message),
    }
}

#[tauri::command]
pub async fn extras_zapret_toggle_service(state: State<'_, AppState>) -> Result<Value, String> {
    let service_name = state
        .store
        .get_config()
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    if !state.pipe.is_service_available() {
        return Ok(json!({
            "installed": false,
            "running": false,
            "detectedRootDir": null,
            "error": "Служба wdsk-service не запущена"
        }));
    }

    match state
        .pipe
        .call(
            RpcMethod::ZapretToggleService { service_name },
            Duration::from_secs(10),
        )
        .await
    {
        Ok(RpcValue::ZapretToggleResult(st)) => serde_json::to_value(st).map_err(|e| e.to_string()),
        Ok(_) => Err("unexpected RPC response".to_string()),
        Err(err) => Err(err.message),
    }
}

#[tauri::command]
pub async fn extras_detect_or_pick_zapret_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
) -> Result<Value, String> {
    let detected = if mode == "pick" {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .set_title("Выберите корневую папку Zapret")
            .pick_folder(move |fp| {
                let _ = tx.send(fp);
            });
        rx.await
            .ok()
            .flatten()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.display().to_string())
    } else {
        let service_name = state
            .store
            .get_config()
            .pointer("/zapret/serviceName")
            .and_then(|v| v.as_str())
            .unwrap_or("zapret")
            .to_string();
        state
            .zapret_doctor
            .auto_detect_dir(&state.pipe, &service_name)
            .await
    };

    let Some(root_dir) = detected else {
        return Ok(json!({ "rootDir": null, "userListPath": null }));
    };

    let user_list = PathBuf::from(&root_dir)
        .join("lists")
        .join("list-general-user.txt");
    let user_list_str = user_list.display().to_string();

    if let Ok(updated) = state.store.patch_config(json!({
        "zapret": {
            "rootDir": root_dir,
            "userListPath": user_list_str
        }
    })) {
        let _ = app.emit("config:updated", &updated);
    }

    Ok(json!({
        "rootDir": root_dir,
        "userListPath": user_list_str
    }))
}

#[tauri::command]
pub async fn extras_run_zapret_doctor(
    app: AppHandle,
    state: State<'_, AppState>,
    apply_best: bool,
) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let app_clone = app.clone();
    let res = state
        .zapret_doctor
        .run_doctor(&state.pipe, &cfg, apply_best, move |ev| {
            let _ = app_clone.emit("zapret:doctorLog", &ev);
        })
        .await?;

    if let Some(applied) = res.get("appliedStrategy").and_then(|v| v.as_str()) {
        if let Ok(updated) = state.store.patch_config(json!({
            "zapret": { "activeStrategyFile": applied }
        })) {
            let _ = app.emit("config:updated", &updated);
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn extras_cancel_zapret_doctor(state: State<'_, AppState>) -> Result<(), String> {
    state.zapret_doctor.cancel_with_service(&state.pipe).await;
    Ok(())
}

#[tauri::command]
pub async fn extras_rollback_zapret(state: State<'_, AppState>) -> Result<bool, String> {
    let service_name = state
        .store
        .get_config()
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    if !state.pipe.is_service_available() {
        return Ok(false);
    }

    match state
        .pipe
        .call(
            RpcMethod::ZapretRollback { service_name },
            Duration::from_secs(15),
        )
        .await
    {
        Ok(RpcValue::ZapretApplied { applied }) => Ok(applied),
        Ok(_) => Ok(false),
        Err(err) => Err(err.message),
    }
}

#[tauri::command]
pub async fn extras_launch_ai_app(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Value, String> {
    let st = state.pipe.cached_core_status();
    let port = if st.mixed_port > 0 {
        st.mixed_port
    } else {
        state
            .store
            .get_config()
            .pointer("/network/mixedPort")
            .and_then(|v| v.as_u64())
            .unwrap_or(12080) as u16
    };
    Ok(launch_ai_app(&profile_id, port).await)
}

// --- Diagnostics ---

#[tauri::command]
pub async fn diagnostics_run_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let zapret_root = state
        .store
        .get_config()
        .pointer("/zapret/rootDir")
        .and_then(|v| v.as_str())
        .map(String::from);

    let report = if state.pipe.is_service_available() {
        match state
            .pipe
            .call(
                RpcMethod::DiagnosticsProbe {
                    zapret_root_dir: zapret_root,
                },
                Duration::from_secs(5),
            )
            .await
        {
            Ok(RpcValue::Diagnostics(d)) => json!({
                "checkedAt": now_ms,
                "isAdmin": true,
                "serviceAvailable": true,
                "binDir": d.bin_dir,
                "missingBinaries": d.missing_binaries,
                "conflictingDpiProcesses": d.conflicting_dpi_processes,
                "sanitizedMediaCount": 0
            }),
            _ => degraded_diagnostics(now_ms),
        }
    } else {
        degraded_diagnostics(now_ms)
    };

    let _ = app.emit("diagnostics:updated", &report);
    Ok(report)
}

pub fn resolve_client_bin_dir() -> PathBuf {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_default();

    #[cfg(debug_assertions)]
    {
        if let Ok(raw) = std::env::var("WDSK_DEV_CORES_DIR") {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        let install_bin = exe_dir.join("bin");
        if install_bin.join("sing-box.exe").is_file() {
            return install_bin;
        }
        for ancestor in exe_dir.ancestors().take(6) {
            let candidate = ancestor.join("resources").join("bin");
            if candidate.is_dir() {
                return candidate;
            }
        }
        let manifest_candidate = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin");
        if manifest_candidate.is_dir() {
            return manifest_candidate;
        }
        install_bin
    }

    #[cfg(not(debug_assertions))]
    {
        exe_dir.join("bin")
    }
}

fn degraded_diagnostics(now_ms: u64) -> Value {
    const REQUIRED_BINARIES: [&str; 5] = [
        "sing-box.exe",
        "xray.exe",
        "wintun.dll",
        "geoip.dat",
        "geosite.dat",
    ];
    let bin_dir = resolve_client_bin_dir();
    let missing_binaries: Vec<&str> = REQUIRED_BINARIES
        .iter()
        .copied()
        .filter(|file| !bin_dir.join(file).is_file())
        .collect();

    json!({
        "checkedAt": now_ms,
        "isAdmin": false,
        "serviceAvailable": false,
        "binDir": bin_dir.display().to_string(),
        "missingBinaries": missing_binaries,
        "conflictingDpiProcesses": [],
        "sanitizedMediaCount": 0
    })
}

#[tauri::command]
pub fn diagnostics_open_bin_dir(app: AppHandle) -> Result<(), String> {
    let dir = resolve_client_bin_dir();
    app.opener()
        .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn diagnostics_open_logs(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let log_path = state.store.data_dir().join("app.log");
    if !log_path.exists() {
        let _ = std::fs::write(&log_path, "");
    }
    app.opener()
        .reveal_item_in_dir(&log_path)
        .map_err(|e| e.to_string())
}

// --- Hotkeys ---

#[tauri::command]
pub fn hotkeys_get_status(state: State<'_, AppState>) -> Value {
    state.hotkeys.get_status()
}

#[tauri::command]
pub fn hotkeys_set_recording_paused(app: AppHandle, state: State<'_, AppState>, paused: bool) {
    let cfg = state.store.get_config();
    let app_for_hk = app.clone();
    state
        .hotkeys
        .set_recording_paused(&app, paused, &cfg, move |action| {
            crate::dispatch_hotkey_action(&app_for_hk, action);
        });
}

#[tauri::command]
pub fn hotkeys_reset_defaults(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let updated = state
        .store
        .patch_config(json!({ "hotkeys": default_hotkeys_config() }))?;
    let app_for_hk = app.clone();
    let status = state.hotkeys.sync(&app, &updated, move |action| {
        crate::dispatch_hotkey_action(&app_for_hk, action);
    });
    let _ = app.emit("config:updated", &updated);
    Ok(json!({
        "config": updated,
        "status": status
    }))
}

// --- Window, Tray, Clipboard, Theme, Updater basics ---

#[tauri::command]
pub fn window_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
    }
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_maximized().unwrap_or(false) {
            let _ = win.unmaximize();
        } else {
            let _ = win.maximize();
        }
    }
}

#[tauri::command]
pub fn window_close_to_tray(app: AppHandle, state: State<'_, AppState>) {
    let minimize_to_tray = state
        .store
        .get_config()
        .get("minimizeToTrayOnClose")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if minimize_to_tray {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.hide();
        }
    } else {
        app.exit(0);
    }
}

#[tauri::command]
pub async fn window_quit(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.hotkeys.unregister_all(&app);
    state.process_watcher.stop();
    state.routing_sync.stop_pac_server();
    let _ = state.orchestrator.disconnect().await;
    state.pipe.shutdown();
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn tray_import_clipboard(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let text = app.clipboard().read_text().unwrap_or_default();
    let st = state.pipe.cached_core_status();
    let proxy_port = if st.state == CoreStateDto::Connected && st.mixed_port > 0 {
        Some(st.mixed_port)
    } else {
        None
    };
    let res = import_text_into_store(&text, &state.store, proxy_port).await;
    if res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
        let _ = app.emit("servers:updated", state.store.get_servers());
        let _ = app.emit("config:updated", state.store.get_config());
    }
    Ok(res)
}

#[tauri::command]
pub fn tray_copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn tray_get_last_telemetry(state: State<'_, AppState>) -> Value {
    state.telemetry.get_last_snapshot()
}

#[tauri::command]
pub fn theme_sync_live_accent(state: State<'_, AppState>, hex: String, rgb: String) {
    if let Ok(mut guard) = state.last_live_accent.lock() {
        *guard = Some(LiveAccent { hex, rgb });
    }
}

#[tauri::command]
pub fn updater_get_state() -> Value {
    json!({
        "phase": "idle",
        "currentVersion": env!("CARGO_PKG_VERSION"),
        "latest": null,
        "progress": null,
        "error": null,
        "isInstalledCopy": false,
        "checkedAt": null
    })
}

#[tauri::command]
pub fn updater_open_release_page(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(GITHUB_RELEASES_URL, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn updater_open_repo_page(app: AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(GITHUB_REPO_URL, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Explicit Stage 3 placeholder ONLY for Stage 3 features (`hud:test`, `updater:downloadAndInstall`).
#[tauri::command]
pub fn stage_3_stub(feature: String) -> Result<Value, String> {
    Err(format!("{STAGE_3_ERR}: {feature}"))
}
