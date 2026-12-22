pub mod commands;
pub mod config;
pub mod core;
pub mod network;
pub mod pipe_client;
pub mod protocol_media;
pub mod state;
pub mod system;

use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;
use tracing_subscriber::EnvFilter;
use wdsk_protocol::dto::CoreStateDto;
use wdsk_protocol::rpc::{RpcMethod, ServicePushEvent};

use crate::config::store::ConfigStore;
use crate::core::orchestrator::{status_to_frontend_json, VpnOrchestrator};
use crate::network::guard::NetworkGuardService;
use crate::network::latency::ServerLatencyTester;
use crate::network::routing_sync::RoutingSyncService;
use crate::network::speedtest::SpeedtestService;
use crate::network::telemetry::TelemetryService;
use crate::pipe_client::{PipeClient, PipeLifecycleEvent};
use crate::protocol_media::serve_media_request;
use crate::state::AppState;
use crate::system::game_autoswitch::GameAutoSwitchController;
use crate::system::hotkeys::HotkeyManager;
use crate::system::process_watcher::ProcessWatcher;
use crate::system::zapret_doctor::ZapretDoctorService;

pub(crate) fn dispatch_hotkey_action(app: &AppHandle, action: String) {
    let app_h = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(state) = app_h.try_state::<AppState>() else {
            return;
        };
        match action.as_str() {
            "toggleConnect" => {
                let st = state.pipe.cached_core_status();
                if matches!(st.state, CoreStateDto::Connected | CoreStateDto::Reloading) {
                    let _ = state.orchestrator.disconnect().await;
                } else {
                    let _ = state.orchestrator.connect_with_initial_watcher_sync().await;
                }
            }
            "nextServer" => {
                let servers = state.store.get_servers();
                if servers.len() < 2 {
                    return;
                }
                let cfg = state.store.get_config();
                let cur_id = cfg.get("activeMainServerId").and_then(|v| v.as_str());
                let cur_idx = cur_id
                    .and_then(|cid| {
                        servers
                            .iter()
                            .position(|s| s.get("id").and_then(|v| v.as_str()) == Some(cid))
                    })
                    .unwrap_or(0);
                let next = &servers[(cur_idx + 1) % servers.len()];
                if let Some(next_id) = next.get("id").and_then(|v| v.as_str()) {
                    if let Ok(updated) = state
                        .store
                        .patch_config(json!({ "activeMainServerId": next_id }))
                    {
                        let _ = app_h.emit("config:updated", &updated);
                        let _ = state
                            .orchestrator
                            .hot_switch_server("main", next_id, false)
                            .await;
                    }
                }
            }
            "cycleRoutingMode" => {
                let cfg = state.store.get_config();
                let cur = cfg
                    .pointer("/network/routingMode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("hybrid");
                let next = match cur {
                    "hybrid" => "system-proxy",
                    "system-proxy" => "tun",
                    _ => "hybrid",
                };
                if let Ok(updated) = state.store.patch_config(json!({
                    "network": { "routingMode": next, "tunEnabled": next == "tun" }
                })) {
                    let _ = app_h.emit("config:updated", &updated);
                    let st = state.pipe.cached_core_status();
                    if st.state == CoreStateDto::Connected {
                        let _ = state.orchestrator.connect_or_reload(None).await;
                    }
                }
            }
            "toggleZapret" => {
                let service_name = state
                    .store
                    .get_config()
                    .pointer("/zapret/serviceName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("zapret")
                    .to_string();
                if state.pipe.is_service_available() {
                    let _ = state
                        .pipe
                        .call(
                            RpcMethod::ZapretToggleService { service_name },
                            std::time::Duration::from_secs(10),
                        )
                        .await;
                }
            }
            _ => {}
        }
    });
}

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
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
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
            let store = Arc::new(ConfigStore::open(data_dir.clone())?);
            let guard = Arc::new(NetworkGuardService::new(&data_dir));
            let routing_sync = Arc::new(RoutingSyncService::new());
            let process_watcher = Arc::new(ProcessWatcher::new());
            let game_autoswitch = Arc::new(GameAutoSwitchController::new());
            let latency_tester = Arc::new(ServerLatencyTester::new());
            let speedtest = Arc::new(SpeedtestService::new());
            let zapret_doctor = Arc::new(ZapretDoctorService::new());
            let hotkeys = Arc::new(HotkeyManager::new());

            let app_tick = app.handle().clone();
            let app_ip = app.handle().clone();
            let telemetry = Arc::new(TelemetryService::new(
                move |tick| {
                    let _ = app_tick.emit("telemetry:tick", &tick);
                },
                move |ip| {
                    let _ = app_ip.emit("telemetry:ip", &ip);
                },
            ));

            // Non-blocking unbounded channel from PipeClient reader loop -> async lifecycle task
            let (pipe_tx, mut pipe_rx) = mpsc::unbounded_channel::<PipeLifecycleEvent>();
            let pipe_name = PipeClient::resolve_pipe_name();
            let pipe = PipeClient::start_with_lifecycle(pipe_name, move |ev| {
                let _ = pipe_tx.send(ev);
            });

            let orchestrator = Arc::new(VpnOrchestrator::new(
                app.handle().clone(),
                Arc::clone(&store),
                Arc::clone(&pipe),
                Arc::clone(&guard),
                Arc::clone(&routing_sync),
                Arc::clone(&telemetry),
                Arc::clone(&process_watcher),
                Arc::clone(&game_autoswitch),
            ));

            // 1) Pipe lifecycle consumer (rehydrate on Welcome + forward Push events)
            let orch_pipe = Arc::clone(&orchestrator);
            let app_pipe = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(ev) = pipe_rx.recv().await {
                    match ev {
                        PipeLifecycleEvent::Welcome {
                            core_status,
                            clash_secret,
                        } => {
                            orch_pipe
                                .rehydrate_from_service(core_status, clash_secret)
                                .await;
                        }
                        PipeLifecycleEvent::Push(ServicePushEvent::CoreState(st)) => {
                            let payload = status_to_frontend_json(&st, false);
                            let _ = app_pipe.emit("core:state", &payload);
                        }
                        PipeLifecycleEvent::Push(ServicePushEvent::ZapretDoctorLog { line }) => {
                            let _ = app_pipe.emit(
                                "zapret:doctorLog",
                                json!({ "line": line, "progressPct": 0 }),
                            );
                        }
                    }
                }
            });

            // 2) Start native ProcessWatcher loop
            let store_pw = Arc::clone(&store);
            let orch_pw_ev = Arc::clone(&orchestrator);
            let orch_pw_rec = Arc::clone(&orchestrator);
            process_watcher.start(
                move || store_pw.get_config(),
                move |events| {
                    let orch = Arc::clone(&orch_pw_ev);
                    tauri::async_runtime::spawn(async move {
                        orch.handle_process_events(events).await;
                    });
                },
                move |snap| {
                    let orch = Arc::clone(&orch_pw_rec);
                    tauri::async_runtime::spawn(async move {
                        orch.handle_reconcile(snap).await;
                    });
                },
            );

            // 3) Sync global hotkeys
            let initial_cfg = store.get_config();
            let app_hk = app.handle().clone();
            let _ = hotkeys.sync(app.handle(), &initial_cfg, move |action| {
                dispatch_hotkey_action(&app_hk, action);
            });

            app.manage(AppState {
                store,
                pipe,
                guard,
                routing_sync,
                telemetry,
                process_watcher,
                game_autoswitch,
                orchestrator,
                latency_tester,
                speedtest,
                zapret_doctor,
                hotkeys,
                last_live_accent: Mutex::new(None),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::config_get,
            commands::config_patch,
            commands::config_export,
            commands::config_import,
            commands::config_export_theme,
            commands::config_import_theme,
            commands::config_pick_media,
            commands::config_set_auto_start,
            commands::config_open_data_dir,
            commands::core_get_status,
            commands::core_connect,
            commands::core_disconnect,
            commands::core_set_mode,
            commands::core_set_routing_mode,
            commands::core_select_server,
            commands::core_launch_happ,
            commands::servers_list,
            commands::servers_add_subscription,
            commands::servers_upsert_json,
            commands::servers_delete,
            commands::servers_remove_subscription,
            commands::servers_refresh_subscriptions,
            commands::servers_auto_test_all,
            commands::servers_cancel_auto_test,
            commands::routing_upsert_domain_rule,
            commands::routing_delete_domain_rule,
            commands::routing_upsert_app_rule,
            commands::routing_delete_app_rule,
            commands::routing_force_sync_all,
            commands::routing_get_live_connections,
            commands::routing_probe_domain,
            commands::routing_probe_app,
            commands::speedtest_run_full,
            commands::speedtest_cancel,
            commands::speedtest_history,
            commands::speedtest_clear_history,
            commands::extras_guard_now,
            commands::extras_panic_reset,
            commands::extras_zapret_health,
            commands::extras_zapret_service_status,
            commands::extras_zapret_toggle_service,
            commands::extras_detect_or_pick_zapret_dir,
            commands::extras_run_zapret_doctor,
            commands::extras_cancel_zapret_doctor,
            commands::extras_rollback_zapret,
            commands::extras_launch_ai_app,
            commands::diagnostics_run_check,
            commands::diagnostics_open_bin_dir,
            commands::diagnostics_open_logs,
            commands::hotkeys_get_status,
            commands::hotkeys_set_recording_paused,
            commands::hotkeys_reset_defaults,
            commands::window_minimize,
            commands::window_toggle_maximize,
            commands::window_close_to_tray,
            commands::window_quit,
            commands::tray_import_clipboard,
            commands::tray_copy_text,
            commands::tray_get_last_telemetry,
            commands::theme_sync_live_accent,
            commands::updater_get_state,
            commands::updater_open_release_page,
            commands::updater_open_repo_page,
            commands::stage_3_stub,
        ])
        .run(tauri::generate_context!())
        .expect("error while running wdskClient Tauri application");
}
