pub mod commands;
pub mod config;
pub mod network;
pub mod pipe_client;
pub mod protocol_media;
pub mod state;
pub mod system;

use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager};
use tracing_subscriber::EnvFilter;
use wdsk_protocol::rpc::ServicePushEvent;

use crate::config::store::ConfigStore;
use crate::network::guard::NetworkGuardService;
use crate::pipe_client::PipeClient;
use crate::protocol_media::serve_media_request;
use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .register_asynchronous_uri_scheme_protocol("wdsk-media", |_ctx, request, responder| {
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok())
                .map(String::from);

            tauri::async_runtime::spawn(async move {
                let resp = serve_media_request(&uri, range.as_deref()).await;
                responder.respond(resp.into_http_response());
            });
        })
        .setup(|app| {
            let data_dir = ConfigStore::default_data_dir();
            let store = ConfigStore::open(data_dir.clone())?;
            let guard = Arc::new(NetworkGuardService::new(&data_dir));

            let app_handle = app.handle().clone();
            let pipe_name = PipeClient::resolve_pipe_name();
            let pipe = PipeClient::start(pipe_name, move |ev| match ev {
                ServicePushEvent::CoreState(st) => {
                    let _ = app_handle.emit("core:state", &st);
                }
                ServicePushEvent::ZapretDoctorLog { line } => {
                    let _ = app_handle.emit(
                        "zapret:doctorLog",
                        serde_json::json!({ "line": line, "progressPct": 0 }),
                    );
                }
            });

            app.manage(AppState {
                store,
                pipe,
                guard,
                last_live_accent: Mutex::new(None),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config_get,
            commands::config_patch,
            commands::config_export,
            commands::config_import,
            commands::config_pick_media,
            commands::config_set_auto_start,
            commands::config_open_data_dir,
            commands::core_get_status,
            commands::core_disconnect,
            commands::extras_guard_now,
            commands::extras_panic_reset,
            commands::extras_zapret_service_status,
            commands::extras_zapret_toggle_service,
            commands::diagnostics_run_check,
            commands::diagnostics_open_logs,
            commands::servers_list,
            commands::speedtest_history,
            commands::speedtest_clear_history,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close_to_tray,
            commands::window_quit,
            commands::tray_copy_text,
            commands::theme_sync_live_accent,
            commands::updater_get_state,
            commands::updater_open_release_page,
            commands::updater_open_repo_page,
            commands::hotkeys_get_status,
            commands::tray_get_last_telemetry,
            commands::stage_2b_stub,
        ])
        .run(tauri::generate_context!())
        .expect("error while running wdskClient Tauri application");
}
