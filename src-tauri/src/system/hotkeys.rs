use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tracing::debug;

const HOTKEY_ACTIONS: &[&str] = &[
    "toggleConnect",
    "nextServer",
    "cycleRoutingMode",
    "toggleWindow",
    "toggleZapret",
];

pub fn default_hotkeys_config() -> Value {
    json!({
        "enabled": true,
        "bindings": {
            "toggleConnect": "CommandOrControl+Alt+V",
            "nextServer": "CommandOrControl+Alt+N",
            "cycleRoutingMode": "CommandOrControl+Alt+M",
            "toggleWindow": "CommandOrControl+Alt+W",
            "toggleZapret": "CommandOrControl+Alt+Z"
        }
    })
}

fn normalize_accelerator(raw: &str) -> String {
    raw.trim()
        .replace("CommandOrControl", "CmdOrCtrl")
        .replace("Command", "Super")
}

struct HotkeyInner {
    paused: bool,
    last_status: Value,
    registered_shortcuts: Vec<Shortcut>,
}

/// Manages global desktop shortcuts via `tauri-plugin-global-shortcut` with clean unregister
/// on config change, recording pause, and application exit.
pub struct HotkeyManager {
    inner: Mutex<HotkeyInner>,
}

impl Default for HotkeyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl HotkeyManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HotkeyInner {
                paused: false,
                last_status: json!({ "registered": {}, "conflicts": {} }),
                registered_shortcuts: Vec::new(),
            }),
        }
    }

    pub fn get_status(&self) -> Value {
        self.inner
            .lock()
            .map(|g| g.last_status.clone())
            .unwrap_or_else(|_| json!({ "registered": {}, "conflicts": {} }))
    }

    pub fn unregister_all(&self, app: &AppHandle) {
        if let Ok(mut guard) = self.inner.lock() {
            for sc in guard.registered_shortcuts.drain(..) {
                let _ = app.global_shortcut().unregister(sc);
            }
        }
    }

    pub fn set_recording_paused<F>(&self, app: &AppHandle, paused: bool, cfg: &Value, on_action: F)
    where
        F: Fn(String) + Send + Sync + Clone + 'static,
    {
        if let Ok(mut guard) = self.inner.lock() {
            guard.paused = paused;
        }
        if paused {
            self.unregister_all(app);
        } else {
            let _ = self.sync(app, cfg, on_action);
        }
    }

    pub fn sync<F>(&self, app: &AppHandle, cfg: &Value, on_action: F) -> Value
    where
        F: Fn(String) + Send + Sync + Clone + 'static,
    {
        self.unregister_all(app);

        let paused = self.inner.lock().map(|g| g.paused).unwrap_or(false);
        let enabled = cfg
            .pointer("/hotkeys/enabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);

        if paused || !enabled {
            let empty = json!({ "registered": {}, "conflicts": {} });
            if let Ok(mut guard) = self.inner.lock() {
                guard.last_status = empty.clone();
            }
            return empty;
        }

        let bindings = cfg
            .pointer("/hotkeys/bindings")
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();

        let mut registered: HashMap<String, bool> = HashMap::new();
        let mut conflicts: HashMap<String, String> = HashMap::new();
        let mut newly_registered: Vec<Shortcut> = Vec::new();

        for &action in HOTKEY_ACTIONS {
            let Some(accel_raw) = bindings
                .get(action)
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let normalized = normalize_accelerator(accel_raw);
            let Ok(shortcut) = normalized.parse::<Shortcut>() else {
                registered.insert(action.to_string(), false);
                conflicts.insert(
                    action.to_string(),
                    format!("Некорректное сочетание клавиш: {accel_raw}"),
                );
                continue;
            };

            let action_name = action.to_string();
            let cb = on_action.clone();
            match app.global_shortcut().on_shortcut(shortcut, move |app_h, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    if action_name == "toggleWindow" {
                        if let Some(win) = app_h.get_webview_window("main") {
                            let visible = win.is_visible().unwrap_or(false);
                            if visible {
                                let _ = win.hide();
                            } else {
                                let _ = win.unminimize();
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    } else {
                        cb(action_name.clone());
                    }
                }
            }) {
                Ok(_) => {
                    registered.insert(action.to_string(), true);
                    newly_registered.push(shortcut);
                }
                Err(err) => {
                    debug!("Failed to register global shortcut {accel_raw} for {action}: {err}");
                    registered.insert(action.to_string(), false);
                    conflicts.insert(
                        action.to_string(),
                        format!("Сочетание {accel_raw} уже занято системой или другой программой"),
                    );
                }
            }
        }

        let status = json!({
            "registered": registered,
            "conflicts": conflicts
        });

        if let Ok(mut guard) = self.inner.lock() {
            guard.registered_shortcuts = newly_registered;
            guard.last_status = status.clone();
        }
        status
    }
}
