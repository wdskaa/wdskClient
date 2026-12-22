use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio_util::sync::CancellationToken;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};

use crate::core::singbox_config_gen::{normalize_process_name, process_name_key};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProcessKind {
    Game,
    App,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessStateEvent {
    pub kind: ProcessKind,
    pub process_name: String,
    pub active: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProcessPollSnapshot {
    pub active_game: Option<String>,
    pub active_apps: Vec<String>,
}

/// Native WinAPI process list via `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)` (<0.5ms, 0 PowerShell/tasklist).
/// Returns lowercase `.exe` names.
pub fn list_running_process_names() -> HashSet<String> {
    let mut names = HashSet::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return names;
        };
        struct SnapGuard(windows::Win32::Foundation::HANDLE);
        impl Drop for SnapGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let _guard = SnapGuard(snap);

        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                let key = process_name_key(&name);
                if !key.is_empty() {
                    names.insert(key);
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
    }
    names
}

/// Returns PIDs of all running processes matching `process_name` (case-insensitive).
pub fn list_running_process_pids(process_name: &str) -> Vec<u32> {
    let target = process_name_key(process_name);
    if target.is_empty() {
        return Vec::new();
    }
    let mut pids = Vec::new();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return pids;
        };
        struct SnapGuard(windows::Win32::Foundation::HANDLE);
        impl Drop for SnapGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let _guard = SnapGuard(snap);

        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if process_name_key(&name) == target {
                    pids.push(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
    }
    pids
}

struct WatcherState {
    active_game: Option<String>,
    active_apps: HashMap<String, String>,
    cancel: Option<CancellationToken>,
}

/// Evaluates `running` process set against `config`, updating `WatcherState` and returning
/// `(snapshot, edge_events)`. Pure & testable without spawning threads or touching WinAPI.
fn evaluate_snapshot(
    state: &mut WatcherState,
    cfg: &Value,
    running: &HashSet<String>,
    silent: bool,
    silent_apps: bool,
) -> (ProcessPollSnapshot, Vec<ProcessStateEvent>) {
    let is_full_tun = cfg
        .pointer("/network/routingMode")
        .and_then(|v| v.as_str())
        == Some("tun");

    let game_rules: Vec<String> = cfg
        .get("gameRules")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|r| r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false))
                .filter_map(|r| r.get("processName").and_then(|v| v.as_str()))
                .map(normalize_process_name)
                .filter(|n| !n.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let app_rules: Vec<String> = if is_full_tun {
        Vec::new()
    } else {
        cfg.get("appTunRules")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|r| {
                        r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false)
                            && r.get("action").and_then(|v| v.as_str()).unwrap_or("vpn") == "vpn"
                            && r.get("autoActivateTun")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(true)
                    })
                    .filter_map(|r| r.get("processName").and_then(|v| v.as_str()))
                    .map(normalize_process_name)
                    .filter(|n| !n.is_empty())
                    .collect()
            })
            .unwrap_or_default()
    };

    let mut events = Vec::new();

    if game_rules.is_empty() && app_rules.is_empty() {
        if let Some(prev) = state.active_game.take() {
            if !silent {
                events.push(ProcessStateEvent {
                    kind: ProcessKind::Game,
                    process_name: prev,
                    active: false,
                });
            }
        }
        if !state.active_apps.is_empty() {
            let prev_apps: Vec<String> = state.active_apps.drain().map(|(_, v)| v).collect();
            if !silent && !silent_apps {
                for prev in prev_apps {
                    events.push(ProcessStateEvent {
                        kind: ProcessKind::App,
                        process_name: prev,
                        active: false,
                    });
                }
            }
        }
        return (
            ProcessPollSnapshot {
                active_game: state.active_game.clone(),
                active_apps: state.active_apps.values().cloned().collect(),
            },
            events,
        );
    }

    // Guard against transient empty snapshot
    if running.is_empty() {
        return (
            ProcessPollSnapshot {
                active_game: state.active_game.clone(),
                active_apps: state.active_apps.values().cloned().collect(),
            },
            events,
        );
    }

    // 1) Games
    let next_game = game_rules
        .iter()
        .find(|n| running.contains(&n.to_ascii_lowercase()))
        .cloned();
    let prev_game_key = state
        .active_game
        .as_deref()
        .map(process_name_key)
        .unwrap_or_default();
    let next_game_key = next_game
        .as_deref()
        .map(process_name_key)
        .unwrap_or_default();

    if let Some(ref ng) = next_game {
        if prev_game_key != next_game_key {
            state.active_game = Some(ng.clone());
            if !silent {
                events.push(ProcessStateEvent {
                    kind: ProcessKind::Game,
                    process_name: ng.clone(),
                    active: true,
                });
            }
        }
    } else if let Some(prev) = state.active_game.take() {
        if !silent {
            events.push(ProcessStateEvent {
                kind: ProcessKind::Game,
                process_name: prev,
                active: false,
            });
        }
    }

    // 2) Regular VPN apps
    let mut next_apps = HashMap::new();
    for norm in app_rules {
        let key = norm.to_ascii_lowercase();
        if running.contains(&key) {
            next_apps.entry(key).or_insert(norm);
        }
    }

    let mut added = Vec::new();
    let mut removed = Vec::new();
    for (k, v) in &next_apps {
        if !state.active_apps.contains_key(k) {
            added.push(v.clone());
        }
    }
    for (k, v) in &state.active_apps {
        if !next_apps.contains_key(k) {
            removed.push(v.clone());
        }
    }
    state.active_apps = next_apps;

    if !silent && !silent_apps {
        for name in added {
            events.push(ProcessStateEvent {
                kind: ProcessKind::App,
                process_name: name,
                active: true,
            });
        }
        for name in removed {
            events.push(ProcessStateEvent {
                kind: ProcessKind::App,
                process_name: name,
                active: false,
            });
        }
    }

    (
        ProcessPollSnapshot {
            active_game: state.active_game.clone(),
            active_apps: state.active_apps.values().cloned().collect(),
        },
        events,
    )
}

/// Native WinAPI process watcher (no PowerShell / `tasklist.exe`).
/// Strict lock invariant: `sync_now_silent` never invokes callbacks and never acquires `Orchestrator` lock.
pub struct ProcessWatcher {
    state: Arc<Mutex<WatcherState>>,
}

impl Default for ProcessWatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl ProcessWatcher {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(WatcherState {
                active_game: None,
                active_apps: HashMap::new(),
                cancel: None,
            })),
        }
    }

    pub fn snapshot(&self) -> ProcessPollSnapshot {
        self.state
            .lock()
            .map(|g| ProcessPollSnapshot {
                active_game: g.active_game.clone(),
                active_apps: g.active_apps.values().cloned().collect(),
            })
            .unwrap_or_default()
    }

    pub fn is_app_or_game_active(&self) -> bool {
        self.state
            .lock()
            .map(|g| g.active_game.is_some() || !g.active_apps.is_empty())
            .unwrap_or(false)
    }

    /// Synchronously polls the OS process list without invoking callbacks (`silent = true`),
    /// safe to call while holding `Orchestrator::op_lock` (prevents AB-BA deadlocks).
    pub fn sync_now_silent(&self, cfg: &Value) -> ProcessPollSnapshot {
        let running = list_running_process_names();
        if let Ok(mut guard) = self.state.lock() {
            let (snap, _) = evaluate_snapshot(&mut guard, cfg, &running, true, true);
            snap
        } else {
            ProcessPollSnapshot::default()
        }
    }

    /// Evaluates a poll and returns `(snapshot, edge_events)` without running callbacks under lock.
    pub fn poll_once(&self, cfg: &Value, silent_apps: bool) -> (ProcessPollSnapshot, Vec<ProcessStateEvent>) {
        let running = list_running_process_names();
        if let Ok(mut guard) = self.state.lock() {
            evaluate_snapshot(&mut guard, cfg, &running, false, silent_apps)
        } else {
            (ProcessPollSnapshot::default(), Vec::new())
        }
    }

    pub fn start<FC, FE, FR>(&self, get_config: FC, on_events: FE, on_reconcile: FR)
    where
        FC: Fn() -> Value + Send + Sync + 'static,
        FE: Fn(Vec<ProcessStateEvent>) + Send + Sync + 'static,
        FR: Fn(ProcessPollSnapshot) + Send + Sync + 'static,
    {
        self.stop();
        let token = CancellationToken::new();
        if let Ok(mut guard) = self.state.lock() {
            guard.cancel = Some(token.clone());
        }

        let state = Arc::clone(&self.state);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(3500));
            interval.tick().await;
            loop {
                tokio::select! {
                    _ = token.cancelled() => break,
                    _ = interval.tick() => {
                        let cfg = get_config();
                        let running = tokio::task::spawn_blocking(list_running_process_names)
                            .await
                            .unwrap_or_default();
                        let (snap, events) = if let Ok(mut guard) = state.lock() {
                            evaluate_snapshot(&mut guard, &cfg, &running, false, false)
                        } else {
                            continue;
                        };
                        if !events.is_empty() {
                            on_events(events);
                        } else {
                            on_reconcile(snap);
                        }
                    }
                }
            }
        });
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(cancel) = guard.cancel.take() {
                cancel.cancel();
            }
            guard.active_game = None;
            guard.active_apps.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn process_watcher_detects_game_and_app_transitions_and_supports_silent_sync() {
        let cfg = json!({
            "network": { "routingMode": "hybrid" },
            "gameRules": [
                { "id": "g1", "processName": "RocketLeague.exe", "displayName": "Rocket League", "enabled": true }
            ],
            "appTunRules": [
                { "id": "a1", "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true }
            ]
        });

        let mut st = WatcherState {
            active_game: None,
            active_apps: HashMap::new(),
            cancel: None,
        };

        // 1) Silent sync while game + app are already running -> updates snapshot, emits 0 events
        let mut running = HashSet::new();
        running.insert("rocketleague.exe".to_string());
        running.insert("telegram.exe".to_string());
        let (snap, events) = evaluate_snapshot(&mut st, &cfg, &running, true, true);
        assert_eq!(snap.active_game.as_deref(), Some("RocketLeague.exe"));
        assert_eq!(snap.active_apps, vec!["Telegram.exe".to_string()]);
        assert!(events.is_empty());

        // 2) Game closes -> emits game active=false while keeping Telegram active
        running.remove("rocketleague.exe");
        let (snap2, events2) = evaluate_snapshot(&mut st, &cfg, &running, false, false);
        assert!(snap2.active_game.is_none());
        assert_eq!(snap2.active_apps, vec!["Telegram.exe".to_string()]);
        assert_eq!(
            events2,
            vec![ProcessStateEvent {
                kind: ProcessKind::Game,
                process_name: "RocketLeague.exe".to_string(),
                active: false,
            }]
        );

        // 3) Empty running set is ignored (transient failure guard)
        let empty = HashSet::new();
        let (snap3, events3) = evaluate_snapshot(&mut st, &cfg, &empty, false, false);
        assert_eq!(snap3.active_apps, vec!["Telegram.exe".to_string()]);
        assert!(events3.is_empty());
    }
}
