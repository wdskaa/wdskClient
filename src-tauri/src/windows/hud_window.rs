//! Lazy `#hud` desktop overlay window manager with native Win32 non-activating click-through styles:
//! `WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`.
//! Never calls `win.show()` or `win.set_focus()`, so fullscreen/borderless games never lose focus.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::{Mutex as AsyncMutex, Notify};

use crate::state::LiveAccent;
use crate::windows::win32_display::{
    apply_hud_ex_styles, get_primary_monitor_work_area, hide_window_native, show_hud_no_activate,
    MonitorWorkArea, RectPx,
};

pub const HUD_WIDTH_LOGICAL: i32 = 384;
pub const HUD_HEIGHT_LOGICAL: i32 = 104;
pub const HUD_EDGE_OFFSET_LOGICAL: i32 = 4; // 20px visual margin - 16px glow padding
pub const HUD_EXIT_ANIM_MS: u64 = 340;
pub const HUD_IDLE_REAP_MS: u64 = 20_000;
const DESTROY_WAIT_TIMEOUT_MS: u64 = 3_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameHudPayload {
    pub id: i64,
    pub kind: String,
    pub corner: String,
    pub duration_ms: u64,
    pub title_line: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtitle_prefix: Option<String>,
    pub server_name: String,
    pub country_code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge_text: Option<String>,
    pub accent_hex: String,
    pub accent_rgb: String,
    pub use_brand_gradient: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_disconnected: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedHudAccent {
    pub accent_hex: String,
    pub accent_rgb: String,
    pub use_brand_gradient: bool,
}

impl Default for ResolvedHudAccent {
    fn default() -> Self {
        Self {
            accent_hex: "#7c5cff".to_string(),
            accent_rgb: "124, 92, 255".to_string(),
            use_brand_gradient: true,
        }
    }
}

pub fn parse_hex_to_rgb(raw: &str) -> Option<LiveAccent> {
    let clean = raw.trim().trim_start_matches('#');
    if clean.len() != 6 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some(LiveAccent {
        hex: format!("#{}", clean.to_ascii_lowercase()),
        rgb: format!("{r}, {g}, {b}"),
    })
}

pub fn ensure_readable_accent(color: &LiveAccent) -> LiveAccent {
    let parts: Vec<u8> = color
        .rgb
        .split(',')
        .filter_map(|p| p.trim().parse::<u8>().ok())
        .collect();
    if parts.len() != 3 {
        return color.clone();
    }
    let (r, g, b) = (parts[0], parts[1], parts[2]);
    let peak = r.max(g).max(b);
    if peak >= 130 {
        return color.clone();
    }
    let (nr, ng, nb) = if peak > 0 {
        let boost = 155.0 / (peak as f64);
        (
            ((r as f64) * boost).round().min(255.0) as u8,
            ((g as f64) * boost).round().min(255.0) as u8,
            ((b as f64) * boost).round().min(255.0) as u8,
        )
    } else {
        (124, 92, 255)
    };
    LiveAccent {
        hex: format!("#{nr:02x}{ng:02x}{nb:02x}"),
        rgb: format!("{nr}, {ng}, {nb}"),
    }
}

pub fn accent_color_delta(a: Option<&LiveAccent>, b: &LiveAccent) -> u16 {
    let Some(a) = a else {
        return u16::MAX;
    };
    let parse_rgb = |s: &str| -> Option<(u16, u16, u16)> {
        let p: Vec<u16> = s
            .split(',')
            .filter_map(|v| v.trim().parse::<u16>().ok())
            .collect();
        if p.len() == 3 {
            Some((p[0], p[1], p[2]))
        } else {
            None
        }
    };
    let (Some((ar, ag, ab)), Some((br, bg, bb))) = (parse_rgb(&a.rgb), parse_rgb(&b.rgb)) else {
        return u16::MAX;
    };
    ar.abs_diff(br) + ag.abs_diff(bg) + ab.abs_diff(bb)
}

pub fn resolve_hud_accent(cfg: &Value, last_live: Option<&LiveAccent>) -> ResolvedHudAccent {
    let sync_color = cfg
        .pointer("/gameHud/syncAccentColor")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if !sync_color {
        return ResolvedHudAccent::default();
    }

    let ambilight_enabled = cfg
        .pointer("/theme/ambilight/enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if ambilight_enabled {
        let effective_live = last_live.cloned().or_else(|| {
            cfg.pointer("/theme/ambilight/lastLiveAccentHex")
                .and_then(|v| v.as_str())
                .and_then(parse_hex_to_rgb)
        });
        if let Some(live) = effective_live {
            let readable = ensure_readable_accent(&live);
            return ResolvedHudAccent {
                accent_hex: readable.hex,
                accent_rgb: readable.rgb,
                use_brand_gradient: false,
            };
        }
    }

    if let Some(manual_hex) = cfg
        .pointer("/theme/ambilight/manualAccentHex")
        .and_then(|v| v.as_str())
    {
        if let Some(parsed) = parse_hex_to_rgb(manual_hex) {
            let readable = ensure_readable_accent(&parsed);
            return ResolvedHudAccent {
                accent_hex: readable.hex,
                accent_rgb: readable.rgb,
                use_brand_gradient: false,
            };
        }
    }

    ResolvedHudAccent::default()
}

/// Pure corner positioning against monitor workArea with multi-monitor DPI scaling.
pub fn compute_hud_rect_px(corner: &str, monitor: MonitorWorkArea) -> RectPx {
    let scale = monitor.scale_factor.max(1.0);
    let w_px = ((HUD_WIDTH_LOGICAL as f64) * scale).round() as i32;
    let h_px = ((HUD_HEIGHT_LOGICAL as f64) * scale).round() as i32;
    let offset_px = ((HUD_EDGE_OFFSET_LOGICAL as f64) * scale).round() as i32;

    let wa = monitor.work_area;
    let is_left = corner == "top-left" || corner == "bottom-left";
    let is_bottom = corner == "bottom-left" || corner == "bottom-right";

    let x = if is_left {
        wa.x + offset_px
    } else {
        wa.x + wa.width - w_px - offset_px
    };

    let y = if is_bottom {
        wa.y + wa.height - h_px - offset_px
    } else {
        wa.y + offset_px
    };

    RectPx {
        x,
        y,
        width: w_px,
        height: h_px,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HudPhase {
    Destroyed,
    Hidden,
    Visible,
    Destroying,
}

#[derive(Debug)]
struct HudInner {
    phase: HudPhase,
    seq_id: i64,
    generation: u64,
    pending_payload: Option<GameHudPayload>,
}

pub struct GameHudManager {
    op_lock: AsyncMutex<()>,
    hud_ready: AtomicBool,
    inner: StdMutex<HudInner>,
    destroyed_notify: Arc<Notify>,
}

impl Default for GameHudManager {
    fn default() -> Self {
        Self::new()
    }
}

impl GameHudManager {
    pub fn new() -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
            hud_ready: AtomicBool::new(false),
            inner: StdMutex::new(HudInner {
                phase: HudPhase::Destroyed,
                seq_id: 0,
                generation: 0,
                pending_payload: None,
            }),
            destroyed_notify: Arc::new(Notify::new()),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.hud_ready.load(Ordering::SeqCst)
    }

    pub fn on_window_destroyed(&self) {
        self.hud_ready.store(false, Ordering::SeqCst);
        if let Ok(mut g) = self.inner.lock() {
            g.phase = HudPhase::Destroyed;
        }
        self.destroyed_notify.notify_waiters();
    }

    /// Shows a HUD notification card without stealing focus or mouse clicks.
    pub async fn show(self: &Arc<Self>, app: AppHandle, mut payload: GameHudPayload) {
        let _guard = self.op_lock.lock().await;

        let need_wait_destroyed = self
            .inner
            .lock()
            .map(|g| g.phase == HudPhase::Destroying)
            .unwrap_or(false);
        if need_wait_destroyed {
            let notified = self.destroyed_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let still_destroying = self
                .inner
                .lock()
                .map(|g| g.phase == HudPhase::Destroying)
                .unwrap_or(false);
            if still_destroying {
                let _ = tokio::time::timeout(
                    Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                    notified,
                )
                .await;
            }
        }

        let (id, gen_id, already_ready) = {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            g.seq_id += 1;
            g.generation = g.generation.wrapping_add(1);
            payload.id = g.seq_id;
            let ready =
                self.hud_ready.load(Ordering::SeqCst) && app.get_webview_window("hud").is_some();
            if !ready {
                g.pending_payload = Some(payload.clone());
            } else {
                g.pending_payload = None;
            }
            (payload.id, g.generation, ready)
        };

        let win = match app.get_webview_window("hud") {
            Some(existing) => existing,
            None => {
                match WebviewWindowBuilder::new(&app, "hud", WebviewUrl::App("index.html#hud".into()))
                    .title("wdskClient HUD")
                    .inner_size(HUD_WIDTH_LOGICAL as f64, HUD_HEIGHT_LOGICAL as f64)
                    .transparent(true)
                    .decorations(false)
                    .shadow(false)
                    .resizable(false)
                    .skip_taskbar(true)
                    .focused(false)
                    .visible(false)
                    .always_on_top(true)
                    .background_color(Color(0, 0, 0, 0))
                    .build()
                {
                    Ok(w) => {
                        let _ = w.set_ignore_cursor_events(true);
                        if let Ok(hwnd) = w.hwnd() {
                            apply_hud_ex_styles(hwnd.0 as isize);
                        }
                        w
                    }
                    Err(_) => return,
                }
            }
        };

        if already_ready {
            self.deliver_and_schedule_hide(&app, &win, payload, id, gen_id);
        }
    }

    /// Called when `#hud` WebView finishes mounting and registering its `hud:show` / `hud:hide`
    /// listeners. Marks `hud_ready = true`, takes any pending payload, shows the overlay without
    /// stealing focus, and returns the payload directly to the caller as a race-free handshake.
    pub fn mark_ready(self: &Arc<Self>, app: AppHandle) -> Option<GameHudPayload> {
        let pending = {
            let Ok(mut g) = self.inner.lock() else {
                return None;
            };
            self.hud_ready.store(true, Ordering::SeqCst);
            g.pending_payload.take().map(|p| (p, g.generation))
        };

        if let (Some((payload, gen_id)), Some(win)) = (pending, app.get_webview_window("hud")) {
            let id = payload.id;
            self.deliver_and_schedule_hide(&app, &win, payload.clone(), id, gen_id);
            return Some(payload);
        }
        None
    }

    fn deliver_and_schedule_hide(
        self: &Arc<Self>,
        app: &AppHandle,
        win: &tauri::WebviewWindow,
        payload: GameHudPayload,
        id: i64,
        gen_id: u64,
    ) {
        let monitor = get_primary_monitor_work_area();
        let rect = compute_hud_rect_px(&payload.corner, monitor);
        let duration_ms = payload.duration_ms.clamp(1500, 15000);

        let _ = win.set_ignore_cursor_events(true);
        if let Ok(hwnd) = win.hwnd() {
            apply_hud_ex_styles(hwnd.0 as isize);
            show_hud_no_activate(hwnd.0 as isize, rect);
        }

        if let Ok(mut g) = self.inner.lock() {
            g.phase = HudPhase::Visible;
        }
        let _ = app.emit_to("hud", "hud:show", &payload);

        let mgr = Arc::clone(self);
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(duration_ms)).await;
            let still_current = mgr
                .inner
                .lock()
                .map(|g| g.generation == gen_id)
                .unwrap_or(false);
            if !still_current {
                return;
            }
            let _ = app_clone.emit_to("hud", "hud:hide", json!({ "id": id }));
            tokio::time::sleep(Duration::from_millis(HUD_EXIT_ANIM_MS)).await;

            mgr.hide_and_schedule_reap(&app_clone, gen_id).await;
        });
    }

    async fn hide_and_schedule_reap(self: &Arc<Self>, app: &AppHandle, expected_gen: u64) {
        {
            let _guard = self.op_lock.lock().await;
            let still_current = self
                .inner
                .lock()
                .map(|g| g.generation == expected_gen)
                .unwrap_or(false);
            if !still_current {
                return;
            }
            if let Some(win) = app.get_webview_window("hud") {
                if let Ok(hwnd) = win.hwnd() {
                    hide_window_native(hwnd.0 as isize);
                } else {
                    let _ = win.hide();
                }
            }
            if let Ok(mut g) = self.inner.lock() {
                g.phase = HudPhase::Hidden;
            }
        }

        tokio::time::sleep(Duration::from_millis(HUD_IDLE_REAP_MS)).await;
        self.reap_if_idle(app, expected_gen).await;
    }

    async fn reap_if_idle(&self, app: &AppHandle, expected_gen: u64) {
        let _guard = self.op_lock.lock().await;
        {
            let Ok(mut g) = self.inner.lock() else {
                return;
            };
            if g.generation != expected_gen || g.phase != HudPhase::Hidden || g.pending_payload.is_some()
            {
                return;
            }
            g.phase = HudPhase::Destroying;
            self.hud_ready.store(false, Ordering::SeqCst);
        }

        let notified = self.destroyed_notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if let Some(win) = app.get_webview_window("hud") {
            let _ = win.destroy();
            let _ = tokio::time::timeout(
                Duration::from_millis(DESTROY_WAIT_TIMEOUT_MS),
                notified,
            )
            .await;
            if let Ok(mut g) = self.inner.lock() {
                if g.phase == HudPhase::Destroying {
                    g.phase = HudPhase::Destroyed;
                }
            }
        } else if let Ok(mut g) = self.inner.lock() {
            g.phase = HudPhase::Destroyed;
        }
    }

    pub fn destroy_now(&self, app: &AppHandle) {
        self.hud_ready.store(false, Ordering::SeqCst);
        if let Ok(mut g) = self.inner.lock() {
            g.generation = g.generation.wrapping_add(1);
            g.phase = HudPhase::Destroyed;
            g.pending_payload = None;
        }
        if let Some(win) = app.get_webview_window("hud") {
            let _ = win.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_hud_rect_px_positions_all_four_corners_with_dpi() {
        let monitor = MonitorWorkArea {
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1040,
            },
            scale_factor: 1.25,
        };
        let tl = compute_hud_rect_px("top-left", monitor);
        let tr = compute_hud_rect_px("top-right", monitor);
        let bl = compute_hud_rect_px("bottom-left", monitor);
        let br = compute_hud_rect_px("bottom-right", monitor);

        assert_eq!(tl.x, 5);
        assert_eq!(tl.y, 5);
        assert_eq!(tr.x + tr.width + 5, 1920);
        assert_eq!(bl.y + bl.height + 5, 1040);
        assert_eq!(br.x, tr.x);
        assert_eq!(br.y, bl.y);
    }

    #[test]
    fn resolve_hud_accent_prefers_live_ambilight_then_manual_then_brand() {
        let cfg = json!({
            "gameHud": { "syncAccentColor": true },
            "theme": { "ambilight": { "enabled": true, "manualAccentHex": "#ff0000" } }
        });
        let live = LiveAccent {
            hex: "#102030".to_string(),
            rgb: "16, 32, 48".to_string(),
        };
        let r1 = resolve_hud_accent(&cfg, Some(&live));
        assert!(!r1.use_brand_gradient);
        // Dark live accent is boosted for readability
        assert_ne!(r1.accent_hex, "#102030");

        let cfg_brand = json!({ "gameHud": { "syncAccentColor": false } });
        let r2 = resolve_hud_accent(&cfg_brand, Some(&live));
        assert!(r2.use_brand_gradient);
        assert_eq!(r2.accent_hex, "#7c5cff");

        // When main window is destroyed in tray and RAM cache is empty, falls back to persisted lastLiveAccentHex
        let cfg_persisted = json!({
            "gameHud": { "syncAccentColor": true },
            "theme": {
                "ambilight": {
                    "enabled": true,
                    "lastLiveAccentHex": "#22d3ee",
                    "manualAccentHex": "#ff0000"
                }
            }
        });
        let r3 = resolve_hud_accent(&cfg_persisted, None);
        assert!(!r3.use_brand_gradient);
        assert_eq!(r3.accent_hex, "#22d3ee");
        assert_eq!(r3.accent_rgb, "34, 211, 238");

        // Color delta helper detects meaningful accent shifts
        let c1 = parse_hex_to_rgb("#22d3ee").unwrap();
        let c2 = parse_hex_to_rgb("#24d4ef").unwrap();
        let c3 = parse_hex_to_rgb("#f43f5e").unwrap();
        assert!(accent_color_delta(Some(&c1), &c2) < 24);
        assert!(accent_color_delta(Some(&c1), &c3) >= 24);
    }
}
