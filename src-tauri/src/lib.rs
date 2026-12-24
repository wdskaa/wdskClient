pub mod commands;
pub mod config;
pub mod core;
pub mod network;
pub mod pipe_client;
pub mod protocol_media;
pub mod state;
pub mod system;
pub mod windows;

use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tokio::sync::mpsc;
use tracing_subscriber::EnvFilter;
use wdsk_protocol::dto::{CoreModeDto, CoreStateDto, CoreStatusDto};
use wdsk_protocol::rpc::{RpcMethod, ServicePushEvent};

use crate::config::store::ConfigStore;
use crate::core::orchestrator::{status_to_frontend_json, VpnOrchestrator};
use crate::network::guard::NetworkGuardService;
use crate::network::latency::ServerLatencyTester;
use crate::network::routing_sync::RoutingSyncService;
use crate::network::speedtest::SpeedtestService;
use crate::network::telemetry::TelemetryService;
use crate::pipe_client::{PipeClient, PipeLifecycleEvent};
use crate::protocol_media::serve_media_request_with_cors;
use crate::state::AppState;
use crate::system::game_autoswitch::GameAutoSwitchController;
use crate::system::hotkeys::HotkeyManager;
use crate::system::process_watcher::ProcessWatcher;
use crate::system::updater::UpdaterService;
use crate::system::zapret_doctor::ZapretDoctorService;
use crate::windows::hud_window::GameHudManager;
use crate::windows::main_window::MainWindowManager;
use crate::windows::tray_icon::{setup_tray_icon, update_tray_status};
use crate::windows::tray_window::TrayWindowManager;

pub(crate) fn resolve_active_server_name(store: &ConfigStore, status: &CoreStatusDto) -> Option<String> {
    if status.mode == CoreModeDto::HappBridge {
        return Some("Happ Bridge".to_string());
    }
    let cfg = store.get_config();
    let target_id = status
        .active_main_server_id
        .as_deref()
        .or_else(|| cfg.get("activeMainServerId").and_then(|v| v.as_str()))?;
    let custom_name = cfg
        .get("serverCustomizations")
        .and_then(|m| m.get(target_id))
        .and_then(|c| c.get("customName"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty());
    if let Some(custom) = custom_name {
        return Some(custom.to_string());
    }
    store
        .get_servers()
        .into_iter()
        .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(target_id))
        .and_then(|s| s.get("name").and_then(|v| v.as_str()).map(String::from))
}

/// Shared graceful teardown used by both `window_quit` and `updater_download_and_install`
/// (before NSIS replaces `wintun.dll` / `wdsk-service.exe`).
pub(crate) async fn run_graceful_teardown(app: &AppHandle, state: &AppState) {
    state.main_window.mark_quitting();
    state.tray_window.destroy_now(app);
    state.hud_window.destroy_now(app);
    state.hotkeys.unregister_all(app);
    state.process_watcher.stop();
    state.routing_sync.stop_pac_server();
    let _ = state.orchestrator.disconnect().await;
    state.pipe.shutdown();
}

pub(crate) fn dispatch_hotkey_action(app: &AppHandle, action: String) {
    let app_h = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(state) = app_h.try_state::<AppState>() else {
            return;
        };
        match action.as_str() {
            "toggleWindow" => {
                let tray_mgr = Arc::clone(&state.tray_window);
                let main_mgr = Arc::clone(&state.main_window);
                tray_mgr.hide(&app_h).await;
                let _ = main_mgr.toggle_main(app_h.clone()).await;
            }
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

fn init_client_logging() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let log_path = ConfigStore::default_data_dir().join("logs").join("app.log");
    match wdsk_protocol::logging::RotatingFileWriter::open(
        log_path,
        wdsk_protocol::logging::DEFAULT_MAX_LOG_BYTES,
        wdsk_protocol::logging::DEFAULT_MAX_BACKUPS,
    ) {
        Ok(file_writer) => {
            wdsk_protocol::logging::install_panic_hook(file_writer.clone(), "wdskClient");
            let make_writer =
                wdsk_protocol::logging::DualMakeWriter::new(file_writer, cfg!(debug_assertions));
            let _ = tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(false)
                .with_writer(make_writer)
                .try_init();
        }
        Err(_) => {
            let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
        }
    }
    tracing::info!(
        "wdskClient v{} started (pid={})",
        env!("CARGO_PKG_VERSION"),
        std::process::id()
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_client_logging();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let app_h = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(state) = app_h.try_state::<AppState>() {
                    let main_mgr = Arc::clone(&state.main_window);
                    let _ = main_mgr.show_or_recreate(&app_h, None).await;
                }
            });
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("wdsk-media", |_ctx, request, responder| {
            let method = request.method().as_str().to_string();
            let uri = request.uri().to_string();
            let range = request
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok())
                .map(String::from);
            let origin = request
                .headers()
                .get("origin")
                .and_then(|v| v.to_str().ok())
                .map(String::from);

            tauri::async_runtime::spawn(async move {
                let resp = serve_media_request_with_cors(
                    &method,
                    &uri,
                    range.as_deref(),
                    origin.as_deref(),
                )
                .await;
                responder.respond(resp.into_http_response());
            });
        })
        .on_window_event(|window, event| {
            let label = window.label();
            let app = window.app_handle().clone();
            let Some(state) = app.try_state::<AppState>() else {
                return;
            };

            match label {
                "main" => match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if state.main_window.is_quitting() {
                            return;
                        }
                        let minimize_to_tray = state
                            .store
                            .get_config()
                            .get("minimizeToTrayOnClose")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true);
                        if minimize_to_tray {
                            api.prevent_close();
                            let mgr = Arc::clone(&state.main_window);
                            let app_h = app.clone();
                            tauri::async_runtime::spawn(async move {
                                mgr.hide_and_schedule_destroy(app_h).await;
                            });
                        } else {
                            api.prevent_close();
                            let app_h = app.clone();
                            tauri::async_runtime::spawn(async move {
                                if let Some(st) = app_h.try_state::<AppState>() {
                                    run_graceful_teardown(&app_h, &st).await;
                                }
                                app_h.exit(0);
                            });
                        }
                    }
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        state.main_window.snapshot_window_bounds(&app);
                    }
                    WindowEvent::Destroyed => {
                        state.main_window.on_window_destroyed();
                    }
                    _ => {}
                },
                "tray" => match event {
                    WindowEvent::Focused(false) => {
                        state.tray_window.on_focus_lost(app.clone());
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        if !state.main_window.is_quitting() {
                            api.prevent_close();
                            let mgr = Arc::clone(&state.tray_window);
                            let app_h = app.clone();
                            tauri::async_runtime::spawn(async move {
                                mgr.hide(&app_h).await;
                            });
                        }
                    }
                    WindowEvent::Destroyed => {
                        state.tray_window.on_window_destroyed();
                    }
                    _ => {}
                },
                "hud" => match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if !state.main_window.is_quitting() {
                            api.prevent_close();
                            if let Ok(hwnd) = window.hwnd() {
                                crate::windows::win32_display::hide_window_native(hwnd.0 as isize);
                            }
                        }
                    }
                    WindowEvent::Destroyed => {
                        state.hud_window.on_window_destroyed();
                    }
                    _ => {}
                },
                _ => {}
            }
        })
        .setup(|app| {
            let data_dir = ConfigStore::default_data_dir();
            crate::core::app_presets::init_presets_from_disk(&data_dir);
            let store = Arc::new(ConfigStore::open(data_dir.clone())?);
            let guard = Arc::new(NetworkGuardService::new(&data_dir));
            let routing_sync = Arc::new(RoutingSyncService::new());
            let process_watcher = Arc::new(ProcessWatcher::new());
            let game_autoswitch = Arc::new(GameAutoSwitchController::new());
            let latency_tester = Arc::new(ServerLatencyTester::new());
            let speedtest = Arc::new(SpeedtestService::new());
            let zapret_doctor = Arc::new(ZapretDoctorService::new());
            let hotkeys = Arc::new(HotkeyManager::new());
            let main_window = Arc::new(MainWindowManager::new());
            let tray_window = Arc::new(TrayWindowManager::new());
            let hud_window = Arc::new(GameHudManager::new());
            let updater = Arc::new(UpdaterService::new());

            // Emit telemetry only when target windows exist and are visible (0 idle overhead)
            let app_tick = app.handle().clone();
            let app_ip = app.handle().clone();
            let telemetry = Arc::new(TelemetryService::new(
                move |tick| {
                    for label in ["main", "tray"] {
                        if let Some(w) = app_tick.get_webview_window(label) {
                            if w.is_visible().unwrap_or(false) {
                                let _ = app_tick.emit_to(label, "telemetry:tick", &tick);
                            }
                        }
                    }
                },
                move |ip| {
                    for label in ["main", "tray"] {
                        if app_ip.get_webview_window(label).is_some() {
                            let _ = app_ip.emit_to(label, "telemetry:ip", &ip);
                        }
                    }
                },
            ));

            // 0) Setup native System Tray icon BEFORE starting PipeClient so the very first
            //    `PipeLifecycleEvent::Welcome` (e.g. reconnecting to an already-active tunnel)
            //    always updates the tray icon & tooltip immediately.
            let _ = setup_tray_icon(app.handle());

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

            // 0b) Silent background 24h Smart App Presets refresh from GitHub (non-blocking)
            {
                let pipe_presets = Arc::clone(&pipe);
                let orch_presets = Arc::clone(&orchestrator);
                let app_presets = app.handle().clone();
                crate::core::app_presets::spawn_preset_auto_updater(
                    data_dir.clone(),
                    move || {
                        let st = pipe_presets.cached_core_status();
                        if st.state == CoreStateDto::Connected && st.mixed_port > 0 {
                            Some(st.mixed_port)
                        } else {
                            None
                        }
                    },
                    move |presets| {
                        let _ = app_presets.emit_to("main", "presets:updated", &presets);
                        let orch = Arc::clone(&orch_presets);
                        tauri::async_runtime::spawn(async move {
                            let _ = orch.reload_if_spec_changed(None).await;
                        });
                    },
                );
            }

            // 1) Pipe lifecycle consumer (rehydrate on Welcome + forward Push events + tray icon)
            let orch_pipe = Arc::clone(&orchestrator);
            let store_pipe = Arc::clone(&store);
            let app_pipe = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(ev) = pipe_rx.recv().await {
                    match ev {
                        PipeLifecycleEvent::Welcome {
                            core_status,
                            clash_secret,
                        } => {
                            let welcome_status = core_status.clone();
                            let srv_name = resolve_active_server_name(&store_pipe, &core_status);
                            update_tray_status(&app_pipe, &core_status, srv_name.as_deref());
                            orch_pipe
                                .rehydrate_from_service(core_status, clash_secret)
                                .await;
                            orch_pipe.maybe_spawn_startup_autoconnect(&welcome_status);
                        }
                        PipeLifecycleEvent::Push(ServicePushEvent::CoreState(st)) => {
                            let srv_name = resolve_active_server_name(&store_pipe, &st);
                            update_tray_status(&app_pipe, &st, srv_name.as_deref());
                            let payload = status_to_frontend_json(&st, false);
                            let _ = app_pipe.emit("core:state", &payload);
                        }
                        PipeLifecycleEvent::Push(ServicePushEvent::ZapretDoctorLog { line }) => {
                            let _ = app_pipe.emit_to(
                                "main",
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

            // 3) Sync global hotkeys and reconcile HKCU Run autostart (e.g. after 2.6.x -> 3.0 migration)
            let initial_cfg = store.get_config();
            let auto_start = initial_cfg
                .get("autoStartMinimized")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if let Err(err) = crate::system::autostart::sync_user_autostart_on_boot(auto_start) {
                tracing::warn!("Failed to sync user autostart on boot: {err}");
            }
            let app_hk = app.handle().clone();
            let _ = hotkeys.sync(app.handle(), &initial_cfg, move |action| {
                dispatch_hotkey_action(&app_hk, action);
            });

            // 4) Sync tray icon once more with current cached status (belt-and-suspenders)
            let cur_st = pipe.cached_core_status();
            let cur_srv = resolve_active_server_name(&store, &cur_st);
            update_tray_status(app.handle(), &cur_st, cur_srv.as_deref());

            // 5) Main window creation: stay completely silent (0 WebView2 processes, no flash)
            //    when launched with `--minimized`; otherwise create, show, and focus `"main"`.
            let start_minimized = std::env::args().any(|a| a.eq_ignore_ascii_case("--minimized"));
            if !start_minimized {
                let mgr_show = Arc::clone(&main_window);
                let app_show = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(err) = mgr_show.show_or_recreate(&app_show, None).await {
                        tracing::error!("Failed to create initial main window: {err}");
                    }
                });
            }

            // Hydrate cached Live Ambilight accent from persisted config so #hud matches
            // even before the main window runs its first canvas sample (or after destroy-on-tray).
            let initial_live_accent = initial_cfg
                .pointer("/theme/ambilight/lastLiveAccentHex")
                .and_then(|v| v.as_str())
                .and_then(crate::windows::hud_window::parse_hex_to_rgb);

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
                main_window,
                tray_window,
                hud_window,
                updater,
                last_live_accent: Mutex::new(initial_live_accent),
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
            commands::window_set_active_tab,
            commands::tray_hide,
            commands::tray_resize,
            commands::tray_open_tab,
            commands::tray_import_clipboard,
            commands::tray_copy_text,
            commands::tray_get_last_telemetry,
            commands::hud_test,
            commands::hud_ready,
            commands::theme_sync_live_accent,
            commands::updater_get_state,
            commands::updater_check,
            commands::updater_download_and_install,
            commands::updater_cancel,
            commands::updater_open_release_page,
            commands::updater_open_repo_page,
        ])
        .build(tauri::generate_context!())
        .expect("error while building wdskClient Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let allow_exit = app_handle
                .try_state::<AppState>()
                .map(|s| s.main_window.is_quitting())
                .unwrap_or(true);
            if !allow_exit {
                api.prevent_exit();
            }
        }
    });
}
