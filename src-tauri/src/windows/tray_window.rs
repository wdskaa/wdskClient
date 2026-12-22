//! Lazy `#tray` popup window manager with anchor positioning, DPI scaling, and 35s idle reap.

use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{Mutex as AsyncMutex, Notify};

use crate::windows::win32_display::{
    get_cursor_pos_px, get_monitor_work_area_for_point, set_window_pos_topmost, MonitorWorkArea,
    RectPx,
};

pub const TRAY_POPUP_WIDTH_LOGICAL: i32 = 332;
pub const TRAY_MIN_HEIGHT_LOGICAL: i32 = 180;
pub const TRAY_DEFAULT_HEIGHT_LOGICAL: i32 = 430;
const EDGE_MARGIN_LOGICAL: i32 = 2;
const BLUR_DEBOUNCE_MS: u64 = 280;
const IGNORE_BLUR_MS: u64 = 220;
pub const TRAY_IDLE_REAP_MS: u64 = 35_000;
const DESTROY_WAIT_TIMEOUT_MS: u64 = 3_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnchorEdge {
    Bottom,
    Top,
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrayAnchor {
    pub edge: AnchorEdge,
    pub center_x_px: i32,
    pub anchor_y_px: i32,
    pub monitor: MonitorWorkArea,
}

/// Pure anchor calculation against monitor workArea & cursor/tray position (handles Win11 overflow).
pub fn compute_tray_anchor(
    tray_rect_px: Option<RectPx>,
    cursor_px: (i32, i32),
    monitor: MonitorWorkArea,
) -> TrayAnchor {
    let tray_valid = tray_rect_px
        .map(|r| r.width > 0 && r.height > 0 && !(r.x == 0 && r.y == 0))
        .unwrap_or(false);

    let (ref_x, ref_y) = if let (true, Some(r)) = (tray_valid, tray_rect_px) {
        (r.x + r.width / 2, r.y + r.height / 2)
    } else {
        cursor_px
    };

    let b = monitor.bounds;
    let w = monitor.work_area;
    let edge = if w.y > b.y {
        AnchorEdge::Top
    } else if w.x > b.x {
        AnchorEdge::Left
    } else if w.x + w.width < b.x + b.width {
        AnchorEdge::Right
    } else {
        AnchorEdge::Bottom
    };

    let margin_px = ((EDGE_MARGIN_LOGICAL as f64) * monitor.scale_factor).round() as i32;
    let overflow_margin_px = (24.0 * monitor.scale_factor).round() as i32;
    let in_overflow =
        !tray_valid && edge == AnchorEdge::Bottom && cursor_px.1 < w.y + w.height - overflow_margin_px;

    let anchor_y_px = match edge {
        AnchorEdge::Top => w.y + margin_px,
        AnchorEdge::Left | AnchorEdge::Right => ref_y,
        AnchorEdge::Bottom => {
            if in_overflow {
                (cursor_px.1 + (12.0 * monitor.scale_factor).round() as i32)
                    .min(w.y + w.height - margin_px)
            } else {
                w.y + w.height - margin_px
            }
        }
    };

    TrayAnchor {
        edge,
        center_x_px: ref_x,
        anchor_y_px,
        monitor,
    }
}

/// Pure physical-pixel rectangle calculation for the `#tray` popup clamped inside monitor workArea.
pub fn compute_tray_rect_px(anchor: TrayAnchor, logical_height: i32) -> RectPx {
    let scale = anchor.monitor.scale_factor.max(1.0);
    let w_area = anchor.monitor.work_area;
    let margin_px = ((EDGE_MARGIN_LOGICAL as f64) * scale).round() as i32;

    let width_px = ((TRAY_POPUP_WIDTH_LOGICAL as f64) * scale).round() as i32;
    let raw_h_px = ((logical_height.max(TRAY_MIN_HEIGHT_LOGICAL) as f64) * scale).round() as i32;
    let max_h_px = (w_area.height - margin_px * 2).max(180);
    let height_px = raw_h_px.min(max_h_px);

    let min_x = w_area.x + margin_px;
    let max_x = (w_area.x + w_area.width - width_px - margin_px).max(min_x);
    let min_y = w_area.y + margin_px;
    let max_y = (w_area.y + w_area.height - height_px - margin_px).max(min_y);

    let (x, y) = match anchor.edge {
        AnchorEdge::Bottom => (
            (anchor.center_x_px - width_px / 2).clamp(min_x, max_x),
            (anchor.anchor_y_px - height_px).clamp(min_y, max_y),
        ),
        AnchorEdge::Top => (
            (anchor.center_x_px - width_px / 2).clamp(min_x, max_x),
            anchor.anchor_y_px.clamp(min_y, max_y),
        ),
        AnchorEdge::Left => (
            min_x,
            (anchor.anchor_y_px - height_px / 2).clamp(min_y, max_y),
        ),
        AnchorEdge::Right => (
            max_x,
            (anchor.anchor_y_px - height_px / 2).clamp(min_y, max_y),
        ),
    };

    RectPx {
        x,
        y,
        width: width_px,
        height: height_px,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayPhase {
    Destroyed,
    Hidden,
    Visible,
    Destroying,
}

#[derive(Debug)]
struct TrayInner {
    phase: TrayPhase,
    generation: u64,
    current_height: i32,
    anchor: Option<TrayAnchor>,
    last_blur_hide_at: Option<Instant>,
    ignore_blur_until: Option<Instant>,
}

pub struct TrayWindowManager {
    op_lock: AsyncMutex<()>,
    inner: StdMutex<TrayInner>,
    destroyed_notify: Arc<Notify>,
}

impl Default for TrayWindowManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TrayWindowManager {
    pub fn new() -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
            inner: StdMutex::new(TrayInner {
                phase: TrayPhase::Destroyed,
                generation: 0,
                current_height: TRAY_DEFAULT_HEIGHT_LOGICAL,
                anchor: None,
                last_blur_hide_at: None,
                ignore_blur_until: None,
            }),
            destroyed_notify: Arc::new(Notify::new()),
        }
    }

    pub fn on_window_destroyed(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.phase = TrayPhase::Destroyed;
        }
        self.destroyed_notify.notify_waiters();
    }

    pub fn on_focus_lost(self: &Arc<Self>, app: AppHandle) {
        let should_hide = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if let Some(until) = g.ignore_blur_until {
                if Instant::now() < until {
                    return;
                }
            }
            if g.phase == TrayPhase::Visible {
                g.last_blur_hide_at = Some(Instant::now());
                true
            } else {
                false
            }
        };
        if should_hide {
            let mgr = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                mgr.hide(&app).await;
            });
        }
    }

    pub async fn toggle(self: &Arc<Self>, app: AppHandle, tray_rect_px: Option<RectPx>) {
        let _guard = self.op_lock.lock().await;

        let (already_visible, in_blur_debounce, need_wait_destroyed) = {
            let Ok(g) = self.inner.lock() else {
                return;
            };
            let debounced = g
                .last_blur_hide_at
                .map(|t| t.elapsed() < Duration::from_millis(BLUR_DEBOUNCE_MS))
                .unwrap_or(false);
            (
                g.phase == TrayPhase::Visible,
                debounced,
                g.phase == TrayPhase::Destroying,
            )
        };

        if already_visible {
            drop(_guard);
            self.hide(&app).await;
            return;
        }

        if in_blur_debounce {
            return;
        }

        if need_wait_destroyed {
            let notified = self.destroyed_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let still_destroying = self
                .inner
                .lock()
                .map(|g| g.phase == TrayPhase::Destroying)
                .unwrap_or(false);
            if still_destroying {
                let _ = tokio::time::timeout(
                    Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                    notified,
                )
                .await;
            }
        }

        let cursor = get_cursor_pos_px();
        let ref_pt = tray_rect_px
            .filter(|r| r.width > 0 && r.height > 0 && !(r.x == 0 && r.y == 0))
            .map(|r| (r.x + r.width / 2, r.y + r.height / 2))
            .unwrap_or(cursor);
        let monitor = get_monitor_work_area_for_point(ref_pt.0, ref_pt.1);
        let anchor = compute_tray_anchor(tray_rect_px, cursor, monitor);

        let target_height = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.generation = g.generation.wrapping_add(1);
            g.anchor = Some(anchor);
            g.current_height
        };

        let win = match app.get_webview_window("tray") {
            Some(existing) => existing,
            None => {
                match WebviewWindowBuilder::new(&app, "tray", WebviewUrl::App("index.html#tray".into()))
                    .title("wdskClient Tray")
                    .inner_size(TRAY_POPUP_WIDTH_LOGICAL as f64, target_height as f64)
                    .transparent(true)
                    .decorations(false)
                    .shadow(false)
                    .resizable(false)
                    .skip_taskbar(true)
                    .always_on_top(true)
                    .visible(false)
                    .background_color(Color(0, 0, 0, 0))
                    .build()
                {
                    Ok(w) => w,
                    Err(_) => return,
                }
            }
        };

        let rect = compute_tray_rect_px(anchor, target_height);
        if let Ok(hwnd) = win.hwnd() {
            set_window_pos_topmost(hwnd.0 as isize, rect, false);
        }

        if let Ok(mut g) = self.inner.lock() {
            g.phase = TrayPhase::Visible;
            g.ignore_blur_until = Some(Instant::now() + Duration::from_millis(IGNORE_BLUR_MS));
        }

        let _ = app.emit_to("tray", "tray:opened", json!({ "resetToMain": true }));
        let _ = win.show();
        let _ = win.set_focus();
    }

    pub async fn hide(self: &Arc<Self>, app: &AppHandle) {
        let _guard = self.op_lock.lock().await;
        let Some(win) = app.get_webview_window("tray") else {
            if let Ok(mut g) = self.inner.lock() {
                g.phase = TrayPhase::Destroyed;
            }
            return;
        };

        let _ = app.emit_to(
            "tray",
            "tray:opened",
            json!({ "resetToMain": true, "skipSync": true }),
        );
        let _ = win.hide();

        let target_gen = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.generation = g.generation.wrapping_add(1);
            g.phase = TrayPhase::Hidden;
            g.generation
        };

        let mgr = Arc::clone(self);
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(TRAY_IDLE_REAP_MS)).await;
            mgr.reap_if_idle(&app_clone, target_gen).await;
        });
    }

    async fn reap_if_idle(&self, app: &AppHandle, expected_gen: u64) {
        let _guard = self.op_lock.lock().await;
        {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if g.generation != expected_gen || g.phase != TrayPhase::Hidden {
                return;
            }
            g.phase = TrayPhase::Destroying;
        }

        let notified = self.destroyed_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(win) = app.get_webview_window("tray") {
            if win.is_visible().unwrap_or(false) {
                if let Ok(mut g) = self.inner.lock() {
                    g.phase = TrayPhase::Visible;
                }
                return;
            }
            let _ = win.destroy();
            let _ = tokio::time::timeout(
                Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                notified,
            )
            .await;
            if let Ok(mut g) = self.inner.lock() {
                if g.phase == TrayPhase::Destroying {
                    g.phase = TrayPhase::Destroyed;
                }
            }
        } else if let Ok(mut g) = self.inner.lock() {
            g.phase = TrayPhase::Destroyed;
        }
    }

    pub fn resize(&self, app: &AppHandle, raw_height: f64) {
        if !raw_height.is_finite() {
            return;
        }
        let next_h = (raw_height.ceil() as i32).max(TRAY_MIN_HEIGHT_LOGICAL);
        let anchor = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if (next_h - g.current_height).abs() < 2 {
                return;
            }
            g.current_height = next_h;
            g.anchor
        };
        if let (Some(anchor), Some(win)) = (anchor, app.get_webview_window("tray")) {
            let rect = compute_tray_rect_px(anchor, next_h);
            if let Ok(hwnd) = win.hwnd() {
                set_window_pos_topmost(hwnd.0 as isize, rect, false);
            }
        }
    }

    pub fn destroy_now(&self, app: &AppHandle) {
        if let Ok(mut g) = self.inner.lock() {
            g.generation = g.generation.wrapping_add(1);
            g.phase = TrayPhase::Destroyed;
        }
        if let Some(win) = app.get_webview_window("tray") {
            let _ = win.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_anchor_and_rect_clamp_for_bottom_taskbar_and_dpi() {
        let monitor = MonitorWorkArea {
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 2560,
                height: 1440,
            },
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 2560,
                height: 1380,
            },
            scale_factor: 1.5,
        };
        let anchor = compute_tray_anchor(None, (2500, 1410), monitor);
        assert_eq!(anchor.edge, AnchorEdge::Bottom);

        let rect = compute_tray_rect_px(anchor, 420);
        assert_eq!(rect.width, (332.0 * 1.5_f64).round() as i32);
        assert!(rect.x + rect.width <= monitor.work_area.width);
        assert!(rect.y + rect.height <= monitor.work_area.height);
        assert!(rect.y >= 0);
    }

    #[test]
    fn tray_anchor_handles_top_taskbar() {
        let monitor = MonitorWorkArea {
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: RectPx {
                x: 0,
                y: 48,
                width: 1920,
                height: 1032,
            },
            scale_factor: 1.0,
        };
        let anchor = compute_tray_anchor(None, (1800, 20), monitor);
        assert_eq!(anchor.edge, AnchorEdge::Top);
        let rect = compute_tray_rect_px(anchor, 400);
        assert_eq!(rect.y, 50);
    }
}
