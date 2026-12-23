//! Main window lifecycle manager with Destroy-on-Tray (0 `msedgewebview2.exe` processes when idle).
//!
//! Architecture:
//! - Short `std::sync::Mutex<MainLifecycleInner>` holds the state machine, generation counter,
//!   saved bounds and active UI tab. `on_window_destroyed()` acquires ONLY this short mutex
//!   (never the async `op_lock`) and signals `destroyed_notify` to prevent any deadlock.
//! - `op_lock: tokio::sync::Mutex<()>` serializes async `hide_and_schedule_destroy` and
//!   `show_or_recreate` operations so rapid tray clicks never race with `window.destroy()`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde_json::json;
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{Mutex as AsyncMutex, Notify};

pub const MAIN_DESTROY_GRACE_MS: u64 = 3_500;
const DESTROY_WAIT_TIMEOUT_MS: u64 = 3_000;
const ALLOWED_TABS: [&str; 6] = ["dashboard", "servers", "rules", "speed", "extras", "settings"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainWindowPhase {
    Active,
    HiddenPendingDestroy,
    Destroying,
    Destroyed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SavedWindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for SavedWindowBounds {
    fn default() -> Self {
        Self {
            x: 120,
            y: 80,
            width: 1120,
            height: 740,
            maximized: false,
        }
    }
}

#[derive(Debug)]
struct MainLifecycleInner {
    phase: MainWindowPhase,
    generation: u64,
    bounds: Option<SavedWindowBounds>,
    active_tab: String,
}

pub fn sanitize_nav_tab(raw: &str) -> &'static str {
    ALLOWED_TABS
        .iter()
        .copied()
        .find(|t| *t == raw)
        .unwrap_or("dashboard")
}

pub struct MainWindowManager {
    op_lock: AsyncMutex<()>,
    inner: StdMutex<MainLifecycleInner>,
    destroyed_notify: Arc<Notify>,
    is_quitting: Arc<AtomicBool>,
}

impl Default for MainWindowManager {
    fn default() -> Self {
        Self::new()
    }
}

impl MainWindowManager {
    pub fn new() -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
            inner: StdMutex::new(MainLifecycleInner {
                phase: MainWindowPhase::Destroyed,
                generation: 0,
                bounds: None,
                active_tab: "dashboard".to_string(),
            }),
            destroyed_notify: Arc::new(Notify::new()),
            is_quitting: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn mark_quitting(&self) {
        self.is_quitting.store(true, Ordering::SeqCst);
    }

    pub fn is_quitting(&self) -> bool {
        self.is_quitting.load(Ordering::SeqCst)
    }

    pub fn phase(&self) -> MainWindowPhase {
        self.inner
            .lock()
            .map(|g| g.phase)
            .unwrap_or(MainWindowPhase::Destroyed)
    }

    pub fn active_tab(&self) -> String {
        self.inner
            .lock()
            .map(|g| g.active_tab.clone())
            .unwrap_or_else(|_| "dashboard".to_string())
    }

    pub fn set_active_tab(&self, tab: &str) {
        let clean = sanitize_nav_tab(tab);
        if let Ok(mut g) = self.inner.lock() {
            g.active_tab = clean.to_string();
        }
    }

    pub fn saved_bounds(&self) -> Option<SavedWindowBounds> {
        self.inner.lock().ok().and_then(|g| g.bounds)
    }

    /// Records non-minimized, non-maximized window geometry (guards against Windows `-32000` minimized coords).
    pub fn record_bounds(&self, x: i32, y: i32, width: u32, height: u32, maximized: bool) {
        if let Ok(mut g) = self.inner.lock() {
            if maximized {
                if let Some(prev) = g.bounds.as_mut() {
                    prev.maximized = true;
                } else {
                    g.bounds = Some(SavedWindowBounds {
                        maximized: true,
                        ..SavedWindowBounds::default()
                    });
                }
                return;
            }
            if x <= -10_000 || y <= -10_000 || width < 400 || height < 300 {
                return;
            }
            g.bounds = Some(SavedWindowBounds {
                x,
                y,
                width,
                height,
                maximized: false,
            });
        }
    }

    /// Called synchronously from `WindowEvent::Destroyed` on `"main"`.
    /// Never locks `op_lock` -> guaranteed deadlock-free.
    pub fn on_window_destroyed(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.phase = MainWindowPhase::Destroyed;
        }
        self.destroyed_notify.notify_waiters();
    }

    /// Captures current window geometry into state if the window is alive and not minimized.
    pub fn snapshot_window_bounds(&self, app: &AppHandle) {
        let Some(win) = app.get_webview_window("main") else {
            return;
        };
        let is_min = win.is_minimized().unwrap_or(false);
        let is_max = win.is_maximized().unwrap_or(false);
        if is_min {
            return;
        }
        if is_max {
            self.record_bounds(0, 0, 0, 0, true);
            return;
        }
        if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
            self.record_bounds(pos.x, pos.y, size.width, size.height, false);
        }
    }

    /// Hides the main window immediately and schedules `window.destroy()` after `MAIN_DESTROY_GRACE_MS`
    /// to release all `msedgewebview2.exe` RAM when idling in the tray.
    pub async fn hide_and_schedule_destroy(self: &Arc<Self>, app: AppHandle) {
        let _guard = self.op_lock.lock().await;
        if self.is_quitting() {
            return;
        }

        self.snapshot_window_bounds(&app);
        if let Some(win) = app.get_webview_window("main") {
            let _ = app.emit_to("main", "window:visibility", json!({ "hidden": true }));
            let _ = win.hide();
        } else {
            if let Ok(mut g) = self.inner.lock() {
                g.phase = MainWindowPhase::Destroyed;
            }
            return;
        }

        let target_gen = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.generation = g.generation.wrapping_add(1);
            g.phase = MainWindowPhase::HiddenPendingDestroy;
            g.generation
        };

        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(MAIN_DESTROY_GRACE_MS)).await;
            mgr.execute_scheduled_destroy(&app, target_gen).await;
        });
    }

    async fn execute_scheduled_destroy(&self, app: &AppHandle, expected_gen: u64) {
        let _guard = self.op_lock.lock().await;
        if self.is_quitting() {
            return;
        }
        {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if g.generation != expected_gen || g.phase != MainWindowPhase::HiddenPendingDestroy {
                return;
            }
            g.phase = MainWindowPhase::Destroying;
        }

        let notified = self.destroyed_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(win) = app.get_webview_window("main") {
            if win.is_visible().unwrap_or(false) {
                if let Ok(mut g) = self.inner.lock() {
                    g.phase = MainWindowPhase::Active;
                }
                return;
            }
            if win.destroy().is_err() {
                if let Ok(mut g) = self.inner.lock() {
                    g.phase = MainWindowPhase::Destroyed;
                }
                self.destroyed_notify.notify_waiters();
                return;
            }
            let _ = tokio::time::timeout(
                Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                notified,
            )
            .await;
            if let Ok(mut g) = self.inner.lock() {
                if g.phase == MainWindowPhase::Destroying {
                    g.phase = MainWindowPhase::Destroyed;
                }
            }
        } else if let Ok(mut g) = self.inner.lock() {
            g.phase = MainWindowPhase::Destroyed;
        }
    }

    /// Shows the existing main window or seamlessly recreates it with saved bounds & active tab.
    pub async fn show_or_recreate(
        &self,
        app: &AppHandle,
        tab_opt: Option<&str>,
    ) -> Result<(), String> {
        let _guard = self.op_lock.lock().await;
        if self.is_quitting() {
            return Ok(());
        }

        if let Some(tab) = tab_opt {
            self.set_active_tab(tab);
        }

        // Cancel any pending scheduled destroy and check whether we need to await an in-flight Destroyed
        let need_wait_destroyed = {
            let Ok(mut g) = self.inner.lock() else {
                return Err("main window state mutex poisoned".to_string());
            };
            g.generation = g.generation.wrapping_add(1);
            g.phase == MainWindowPhase::Destroying
        };

        if need_wait_destroyed {
            let notified = self.destroyed_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            // Re-check after registering waiter
            let still_destroying = self
                .inner
                .lock()
                .map(|g| g.phase == MainWindowPhase::Destroying)
                .unwrap_or(false);
            if still_destroying {
                let _ = tokio::time::timeout(
                    Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                    notified,
                )
                .await;
            }
        }

        if let Some(win) = app.get_webview_window("main") {
            if let Ok(mut g) = self.inner.lock() {
                g.phase = MainWindowPhase::Active;
            }
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit_to("main", "window:visibility", json!({ "hidden": false }));
            if let Some(tab) = tab_opt {
                let _ = app.emit_to("main", "ui:navigate", sanitize_nav_tab(tab));
            }
            return Ok(());
        }

        // Recreate main WebView window with preserved bounds & active tab via URL query
        let tab = self.active_tab();
        let saved = self.saved_bounds();
        let url = WebviewUrl::App(format!("index.html?tab={tab}").into());

        let mut builder = WebviewWindowBuilder::new(app, "main", url)
            .title("wdskClient")
            .decorations(false)
            .resizable(true)
            .min_inner_size(780.0, 580.0)
            .background_color(Color(7, 10, 18, 255))
            .visible(true);

        if let Some(b) = saved {
            builder = builder.inner_size(b.width as f64, b.height as f64);
        } else {
            builder = builder.inner_size(1120.0, 740.0).center();
        }

        let win = builder
            .build()
            .map_err(|e| format!("failed to recreate main window: {e}"))?;

        if let Some(b) = saved {
            if b.maximized {
                let _ = win.maximize();
            } else {
                let _ = win.set_size(PhysicalSize::new(b.width, b.height));
                let _ = win.set_position(PhysicalPosition::new(b.x, b.y));
            }
        }

        let _ = win.show();
        let _ = win.set_focus();

        if let Ok(mut g) = self.inner.lock() {
            g.phase = MainWindowPhase::Active;
        }
        Ok(())
    }

    /// Toggles main window visibility (used by tray left-click and `toggleWindow` hotkey).
    pub async fn toggle_main(self: &Arc<Self>, app: AppHandle) -> Result<(), String> {
        let visible_and_unminimized = app
            .get_webview_window("main")
            .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
            .unwrap_or(false);

        if visible_and_unminimized {
            self.hide_and_schedule_destroy(app).await;
            Ok(())
        } else {
            self.show_or_recreate(&app, None).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_nav_tab_accepts_known_and_falls_back_to_dashboard() {
        assert_eq!(sanitize_nav_tab("servers"), "servers");
        assert_eq!(sanitize_nav_tab("rules"), "rules");
        assert_eq!(sanitize_nav_tab("settings"), "settings");
        assert_eq!(sanitize_nav_tab("../evil"), "dashboard");
        assert_eq!(sanitize_nav_tab(""), "dashboard");
    }

    #[test]
    fn record_bounds_ignores_minimized_negative_windows_coords() {
        let mgr = MainWindowManager::new();
        mgr.record_bounds(150, 90, 1200, 800, false);
        assert_eq!(
            mgr.saved_bounds(),
            Some(SavedWindowBounds {
                x: 150,
                y: 90,
                width: 1200,
                height: 800,
                maximized: false,
            })
        );

        // Windows minimized sentinel (-32000, -32000) must NOT overwrite valid bounds
        mgr.record_bounds(-32000, -32000, 160, 28, false);
        assert_eq!(mgr.saved_bounds().unwrap().x, 150);
        assert_eq!(mgr.saved_bounds().unwrap().width, 1200);

        // Maximized preserves previous x/y/w/h and sets maximized = true
        mgr.record_bounds(0, 0, 1920, 1080, true);
        let b = mgr.saved_bounds().unwrap();
        assert!(b.maximized);
        assert_eq!(b.width, 1200);
    }

    #[test]
    fn destroyed_notification_unblocks_waiter_without_deadlock() {
        let mgr = Arc::new(MainWindowManager::new());
        {
            let mut g = mgr.inner.lock().unwrap();
            g.phase = MainWindowPhase::Destroying;
        }
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        rt.block_on(async {
            let mgr_clone = Arc::clone(&mgr);
            let waiter = tokio::spawn(async move {
                let notified = mgr_clone.destroyed_notify.notified();
                notified.await;
                mgr_clone.phase()
            });
            tokio::task::yield_now().await;
            mgr.on_window_destroyed();
            let final_phase = tokio::time::timeout(Duration::from_secs(1), waiter)
                .await
                .expect("waiter timed out")
                .unwrap();
            assert_eq!(final_phase, MainWindowPhase::Destroyed);
        });
    }

    #[test]
    fn active_tab_persists_across_lifecycle() {
        let mgr = MainWindowManager::new();
        assert_eq!(mgr.active_tab(), "dashboard");
        mgr.set_active_tab("rules");
        assert_eq!(mgr.active_tab(), "rules");
        mgr.set_active_tab("unknown-tab");
        assert_eq!(mgr.active_tab(), "dashboard");
    }
}
