//! Native Tauri v2 System Tray icon with status-aware icons and click handlers.

use std::sync::Arc;

use tauri::image::Image;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};
use wdsk_protocol::dto::{CoreModeDto, CoreStateDto, CoreStatusDto};

use crate::state::AppState;
use crate::windows::win32_display::RectPx;

pub const TRAY_ID: &str = "wdsk-tray";

const ICON_IDLE_PNG: &[u8] = include_bytes!("../../../resources/icons/tray-idle.png");
const ICON_ACTIVE_PNG: &[u8] = include_bytes!("../../../resources/icons/tray-active.png");
const ICON_BRIDGE_PNG: &[u8] = include_bytes!("../../../resources/icons/tray-bridge.png");

pub fn setup_tray_icon(app: &AppHandle) -> Result<(), String> {
    let icon = Image::from_bytes(ICON_IDLE_PNG).map_err(|e| format!("tray icon decode: {e}"))?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("wdskClient — Отключено")
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle().clone();
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => {
                    tauri::async_runtime::spawn(async move {
                        let Some(state) = app.try_state::<AppState>() else {
                            return;
                        };
                        let tray_mgr = Arc::clone(&state.tray_window);
                        let main_mgr = Arc::clone(&state.main_window);
                        tray_mgr.hide(&app).await;
                        let _ = main_mgr.toggle_main(app.clone()).await;
                    });
                }
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    rect,
                    ..
                } => {
                    let tray_rect = match (rect.position, rect.size) {
                        (tauri::Position::Physical(p), tauri::Size::Physical(s)) => Some(RectPx {
                            x: p.x,
                            y: p.y,
                            width: s.width as i32,
                            height: s.height as i32,
                        }),
                        _ => None,
                    };
                    tauri::async_runtime::spawn(async move {
                        let Some(state) = app.try_state::<AppState>() else {
                            return;
                        };
                        let tray_mgr = Arc::clone(&state.tray_window);
                        tray_mgr.toggle(app.clone(), tray_rect).await;
                    });
                }
                _ => {}
            }
        })
        .build(app)
        .map_err(|e| format!("tray icon build failed: {e}"))?;

    Ok(())
}

pub fn update_tray_status(app: &AppHandle, status: &CoreStatusDto, server_name: Option<&str>) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };

    let bytes = match status.state {
        CoreStateDto::Connected => {
            if status.mode == CoreModeDto::HappBridge {
                ICON_BRIDGE_PNG
            } else {
                ICON_ACTIVE_PNG
            }
        }
        _ => ICON_IDLE_PNG,
    };
    if let Ok(img) = Image::from_bytes(bytes) {
        let _ = tray.set_icon(Some(img));
    }

    let suffix = server_name
        .filter(|s| !s.trim().is_empty())
        .map(|s| format!(" · {s}"))
        .unwrap_or_default();

    let tooltip = match status.state {
        CoreStateDto::Connected => format!("wdskClient — Подключено{suffix}"),
        CoreStateDto::Connecting | CoreStateDto::Reloading => {
            format!("wdskClient — Подключение{suffix}...")
        }
        CoreStateDto::Error => format!("wdskClient — Ошибка подключения{suffix}"),
        CoreStateDto::Disconnected => "wdskClient — Отключено".to_string(),
    };
    let _ = tray.set_tooltip(Some(tooltip));
}
