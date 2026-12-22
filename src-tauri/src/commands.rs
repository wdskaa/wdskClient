use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use wdsk_protocol::rpc::{RpcMethod, RpcValue};

use crate::network::guard::{GuardEnforceInput, GuardEnforceResult};
use crate::state::{AppState, LiveAccent};
use crate::system::autostart::set_user_autostart;

const STAGE_2B_ERR: &str = "NOT_IMPLEMENTED_STAGE_2B";
const MAX_IMPORT_FILE_BYTES: u64 = 10 * 1024 * 1024; // 10 MiB
const GITHUB_REPO_URL: &str = "https://github.com/wdskaa/wdskClient";
const GITHUB_RELEASES_URL: &str = "https://github.com/wdskaa/wdskClient/releases";

// --- Config ---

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
    let next = state.store.patch_config(partial)?;
    let _ = app.emit("config:updated", &next);
    Ok(next)
}

#[tauri::command]
pub async fn config_export(app: AppHandle, state: State<'_, AppState>) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Экспорт настроек wdskClient")
        .set_file_name("wdskClient-config.json")
        .add_filter("JSON", &["json"])
        .save_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("invalid export path: {e}"))?;
    let cfg = state.store.get_config();
    let payload = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    tokio::fs::write(&path, payload)
        .await
        .map_err(|e| format!("failed to write export: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub async fn config_import(app: AppHandle, state: State<'_, AppState>) -> Result<Option<Value>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Импорт настроек wdskClient")
        .add_filter("JSON", &["json"])
        .pick_file(move |fp| {
            let _ = tx.send(fp);
        });

    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("invalid import path: {e}"))?;
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|_| "Не удалось прочитать файл конфигурации".to_string())?;
    if meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err("Файл конфигурации слишком большой (лимит 10 МБ)".to_string());
    }
    let raw = tokio::fs::read_to_string(&path)
        .await
        .map_err(|_| "Не удалось прочитать файл конфигурации".to_string())?;
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|_| "Не удалось прочитать файл конфигурации — повреждённый JSON".to_string())?;
    let replaced = state.store.import_config(parsed)?;
    let _ = app.emit("config:updated", &replaced);
    Ok(Some(replaced))
}

#[tauri::command]
pub async fn config_pick_media(app: AppHandle, kind: String) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    builder = match kind.as_str() {
        "wallpaper" => builder
            .set_title("Выберите обои")
            .add_filter(
                "Обои (Фото / GIF / Видео)",
                &[
                    "png", "jpg", "jpeg", "webp", "avif", "bmp", "jfif", "gif", "mp4", "webm",
                    "mov", "m4v", "ogv", "ogg",
                ],
            ),
        "svg" => builder
            .set_title("Выберите SVG-иконку")
            .add_filter("SVG / Иконка", &["svg", "png"]),
        _ => builder
            .set_title("Выберите .exe")
            .add_filter("Приложение (.exe)", &["exe"]),
    };

    builder.pick_file(move |fp| {
        let _ = tx.send(fp);
    });
    let Some(fp) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("invalid selected file path: {e}"))?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub fn config_set_auto_start(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<bool, String> {
    let ok = set_user_autostart(enabled)?;
    let next = state
        .store
        .patch_config(json!({ "autoStartMinimized": enabled }))?;
    let _ = app.emit("config:updated", &next);
    Ok(ok)
}

#[tauri::command]
pub fn config_open_data_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    app.opener()
        .open_path(state.store.data_dir().display().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}

// --- Core & Service Bridge ---

#[tauri::command]
pub async fn core_get_status(state: State<'_, AppState>) -> Result<Value, String> {
    let service_available = state.pipe.is_service_available();
    let status = if service_available {
        match state
            .pipe
            .call(RpcMethod::CoreGetStatus, Duration::from_secs(3))
            .await
        {
            Ok(RpcValue::CoreStatus(st)) => st,
            _ => state.pipe.cached_core_status(),
        }
    } else {
        state.pipe.cached_core_status()
    };

    let mut val = serde_json::to_value(&status).map_err(|e| e.to_string())?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("happAlive".to_string(), Value::Bool(false));
        obj.insert(
            "serviceAvailable".to_string(),
            Value::Bool(service_available),
        );
    }
    Ok(val)
}

#[tauri::command]
pub async fn core_disconnect(state: State<'_, AppState>) -> Result<Value, String> {
    let st = match state
        .pipe
        .call(RpcMethod::CoreStop, Duration::from_secs(10))
        .await
    {
        Ok(RpcValue::CoreStatus(s)) => s,
        Err(err) => return Err(err.message),
        _ => state.pipe.cached_core_status(),
    };

    let cfg = state.store.get_config();
    let input = build_guard_input(&cfg, false, false, false);
    let guard = Arc::clone(&state.guard);
    let _ = tokio::task::spawn_blocking(move || guard.enforce_once(&input)).await;

    serde_json::to_value(&st).map_err(|e| e.to_string())
}

// --- NetworkGuard & Extras ---

#[tauri::command]
pub async fn extras_guard_now(state: State<'_, AppState>) -> Result<GuardEnforceResult, String> {
    let cfg = state.store.get_config();
    let is_connected = state.pipe.cached_core_status().state
        == wdsk_protocol::dto::CoreStateDto::Connected;
    let input = build_guard_input(&cfg, is_connected, false, false);
    let guard = Arc::clone(&state.guard);
    tokio::task::spawn_blocking(move || guard.enforce_once(&input))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn extras_panic_reset(state: State<'_, AppState>) -> Result<Value, String> {
    let cfg = state.store.get_config();
    let zapret_svc = cfg
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    let mut errors: Vec<String> = Vec::new();
    let (killed_processes, dns_flushed, zapret_restarted) = match state
        .pipe
        .call(
            RpcMethod::PanicReset {
                zapret_service_name: zapret_svc,
            },
            Duration::from_secs(15),
        )
        .await
    {
        Ok(RpcValue::PanicReport(rep)) => {
            errors.extend(rep.errors);
            (rep.killed_processes, rep.dns_flushed, rep.zapret_restarted)
        }
        Err(err) => {
            errors.push(err.message);
            (0, false, None)
        }
        _ => (0, false, None),
    };

    let input = build_guard_input(&cfg, false, true, true);
    let guard = Arc::clone(&state.guard);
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
pub async fn extras_zapret_service_status(state: State<'_, AppState>) -> Result<Value, String> {
    let svc_name = state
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
            RpcMethod::ZapretQueryStatus {
                service_name: svc_name,
            },
            Duration::from_secs(5),
        )
        .await
    {
        Ok(RpcValue::ZapretStatus(st)) => serde_json::to_value(st).map_err(|e| e.to_string()),
        Err(err) => Err(err.message),
        _ => Err("unexpected response from wdsk-service".to_string()),
    }
}

#[tauri::command]
pub async fn extras_zapret_toggle_service(state: State<'_, AppState>) -> Result<Value, String> {
    let svc_name = state
        .store
        .get_config()
        .pointer("/zapret/serviceName")
        .and_then(|v| v.as_str())
        .unwrap_or("zapret")
        .to_string();

    match state
        .pipe
        .call(
            RpcMethod::ZapretToggleService {
                service_name: svc_name,
            },
            Duration::from_secs(10),
        )
        .await
    {
        Ok(RpcValue::ZapretToggleResult(res)) => {
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        Err(err) => Err(err.message),
        _ => Err("unexpected response from wdsk-service".to_string()),
    }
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

fn resolve_client_bin_dir() -> PathBuf {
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
pub fn diagnostics_open_logs(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let log_path = state.store.data_dir().join("app.log");
    if !log_path.exists() {
        let _ = std::fs::write(&log_path, "");
    }
    app.opener()
        .reveal_item_in_dir(&log_path)
        .map_err(|e| e.to_string())
}

// --- Servers & Speedtest (Read-only 2A storage) ---

#[tauri::command]
pub fn servers_list(state: State<'_, AppState>) -> Vec<Value> {
    state.store.get_servers()
}

#[tauri::command]
pub fn speedtest_history(state: State<'_, AppState>) -> Vec<Value> {
    state.store.get_speed_history()
}

#[tauri::command]
pub fn speedtest_clear_history(state: State<'_, AppState>) -> Result<(), String> {
    state.store.clear_speed_history().map_err(|e| e.to_string())
}

// --- Window, Tray, Theme, Updater basics ---

#[tauri::command]
pub fn window_minimize(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.minimize();
    }
}

#[tauri::command]
pub fn window_toggle_maximize(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_maximized().unwrap_or(false) {
            let _ = w.unmaximize();
        } else {
            let _ = w.maximize();
        }
    }
}

#[tauri::command]
pub fn window_close_to_tray(app: AppHandle, state: State<'_, AppState>) {
    let hide_on_close = state
        .store
        .get_config()
        .get("minimizeToTrayOnClose")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if hide_on_close {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    } else {
        app.exit(0);
    }
}

#[tauri::command]
pub async fn window_quit(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.pipe.is_service_available() {
        let _ = state
            .pipe
            .call(RpcMethod::CoreStop, Duration::from_secs(3))
            .await;
    }
    let cfg = state.store.get_config();
    let input = build_guard_input(&cfg, false, true, false);
    let guard = Arc::clone(&state.guard);
    let _ = tokio::task::spawn_blocking(move || guard.enforce_once(&input)).await;
    state.pipe.shutdown();
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn tray_copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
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

#[tauri::command]
pub fn hotkeys_get_status() -> Value {
    json!({ "registered": {}, "conflicts": {} })
}

#[tauri::command]
pub fn tray_get_last_telemetry() -> Value {
    json!({ "tick": null, "ip": null })
}

/// Structured stub command for Stage 2B mutations (Clash WS, PAC, Subscriptions, Speedtest, etc.)
#[tauri::command]
pub fn stage_2b_stub(feature: String) -> Result<Value, String> {
    Err(format!("{STAGE_2B_ERR}: {feature}"))
}

fn build_guard_input(
    cfg: &Value,
    is_connected: bool,
    force: bool,
    reset_to_direct: bool,
) -> GuardEnforceInput {
    let routing_mode = cfg
        .pointer("/network/routingMode")
        .and_then(|v| v.as_str())
        .unwrap_or("system-proxy")
        .to_string();
    let guard_mode = cfg
        .pointer("/network/guardMode")
        .and_then(|v| v.as_str())
        .unwrap_or("coexist")
        .to_string();
    let configured_port = cfg
        .pointer("/network/mixedPort")
        .and_then(|v| v.as_u64())
        .and_then(|n| u16::try_from(n).ok())
        .unwrap_or(12080);

    GuardEnforceInput {
        routing_mode,
        guard_mode,
        configured_port,
        active_port: configured_port,
        is_connected,
        pac_url: None,
        bypass_string: "localhost;127.0.0.1;<local>".to_string(),
        force,
        reset_to_direct,
    }
}
