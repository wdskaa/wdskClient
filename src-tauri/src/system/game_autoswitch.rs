use std::collections::HashSet;
use std::sync::Mutex;

use serde_json::{json, Value};
use wdsk_protocol::dto::{CoreModeDto, CoreStateDto, CoreStatusDto};

use crate::core::app_presets::resolve_tun_plan;
use crate::core::singbox_config_gen::process_name_key;
use crate::system::process_watcher::{ProcessKind, ProcessStateEvent};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameSwitchSnapshot {
    pub prev_main_server_id: Option<String>,
    pub was_connected: bool,
    pub game_server_id: String,
    pub process_name: String,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GameSwitchAction {
    None,
    ConnectOrReload {
        force_tun: bool,
    },
    HotSwapOrReload {
        server_id: String,
        force_tun: bool,
        set_main_server: Option<String>,
    },
    Disconnect {
        restore_main_server: Option<Option<String>>,
    },
}

#[derive(Debug, Clone)]
pub struct GameSwitchPlan {
    pub action: GameSwitchAction,
    pub set_active_main_server: Option<Option<String>>,
    pub game_detected_event: Option<Value>,
    pub notice: Option<Value>,
}

struct InnerState {
    snapshot: Option<GameSwitchSnapshot>,
    active_game_process: Option<String>,
    active_app_processes: HashSet<String>,
}

/// Pure state machine for Game Auto-Switch + Per-App TUN transitions.
/// Never holds its `Mutex` across `.await`; computes a `GameSwitchPlan` that `Orchestrator` executes.
pub struct GameAutoSwitchController {
    inner: Mutex<InnerState>,
}

impl Default for GameAutoSwitchController {
    fn default() -> Self {
        Self::new()
    }
}

impl GameAutoSwitchController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(InnerState {
                snapshot: None,
                active_game_process: None,
                active_app_processes: HashSet::new(),
            }),
        }
    }

    pub fn get_snapshot(&self) -> Option<GameSwitchSnapshot> {
        self.inner.lock().ok().and_then(|g| g.snapshot.clone())
    }

    pub fn sync_active_apps(&self, apps: &[String]) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.active_app_processes = apps
                .iter()
                .map(|a| process_name_key(a))
                .filter(|k| !k.is_empty())
                .collect();
        }
    }

    /// Called when VPN is explicitly connected (`connectWithInitialWatcherSync`),
    /// so closing an already-running game restores the main server via Hot-Swap instead of disconnecting VPN.
    pub fn mark_user_connected(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(ref mut snap) = guard.snapshot {
                snap.was_connected = true;
            }
        }
    }

    /// Evaluates a process state transition (`game` or `app`) and returns the exact action plan.
    pub fn plan_transition(
        &self,
        ev: &ProcessStateEvent,
        cfg: &Value,
        servers: &[Value],
        status: &CoreStatusDto,
    ) -> GameSwitchPlan {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());

        let is_active_core = matches!(
            status.state,
            CoreStateDto::Connected | CoreStateDto::Connecting | CoreStateDto::Reloading
        );
        let routing_mode = cfg
            .pointer("/network/routingMode")
            .and_then(|v| v.as_str())
            .unwrap_or("hybrid");
        let tun_enabled = cfg
            .pointer("/network/tunEnabled")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if ev.kind == ProcessKind::App {
            let key = process_name_key(&ev.process_name);
            if !key.is_empty() {
                if ev.active {
                    guard.active_app_processes.insert(key);
                } else {
                    guard.active_app_processes.remove(&key);
                }
            }
            let desired_plan = resolve_tun_plan(
                cfg,
                guard.active_game_process.as_deref(),
                &guard.active_app_processes,
            );
            let tun_switched = is_active_core
                && (status.tun_mode != desired_plan.mode
                    || status.fallback_process_names != desired_plan.fallback_process_names);
            return GameSwitchPlan {
                action: if tun_switched {
                    GameSwitchAction::ConnectOrReload {
                        force_tun: desired_plan.tun_active(),
                    }
                } else {
                    GameSwitchAction::None
                },
                set_active_main_server: None,
                game_detected_event: None,
                notice: None,
            };
        }

        // ProcessKind::Game
        guard.active_game_process = if ev.active {
            Some(ev.process_name.clone())
        } else {
            None
        };

        let resolve_name = |sid: Option<&str>| -> String {
            let Some(id) = sid else {
                return "не выбран".to_string();
            };
            if let Some(custom) = cfg
                .get("serverCustomizations")
                .and_then(|m| m.get(id))
                .and_then(|o| o.get("customName"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                return custom.to_string();
            }
            servers
                .iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
                .and_then(|s| s.get("name").and_then(|v| v.as_str()))
                .unwrap_or("прежний сервер")
                .to_string()
        };

        let active_main_id = cfg
            .get("activeMainServerId")
            .and_then(|v| v.as_str())
            .map(String::from);

        if ev.active {
            let auto_switch = cfg
                .get("autoSwitchGameServer")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let default_game_id = cfg
                .get("defaultGameServerId")
                .and_then(|v| v.as_str())
                .map(String::from);
            let game_srv = default_game_id.as_deref().and_then(|gid| {
                servers
                    .iter()
                    .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(gid))
            });
            let matched_display = cfg
                .get("gameRules")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|r| {
                        r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false)
                            && process_name_key(
                                r.get("processName").and_then(|v| v.as_str()).unwrap_or(""),
                            ) == process_name_key(&ev.process_name)
                    })
                })
                .and_then(|r| r.get("displayName").and_then(|v| v.as_str()))
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| {
                    ev.process_name
                        .trim_end_matches(".exe")
                        .trim_end_matches(".EXE")
                        .to_string()
                });

            let desired_tun = true;

            if auto_switch {
                if let Some(gsrv) = game_srv {
                    let game_id = gsrv
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let game_label = resolve_name(Some(&game_id));
                    let needs_server_change = active_main_id.as_deref() != Some(game_id.as_str())
                        || status.mode != CoreModeDto::Core;
                    let already_on_game =
                        is_active_core && !needs_server_change && guard.snapshot.is_none();

                    if already_on_game {
                        let tun_needs_raise = status.tun_active != desired_tun;
                        return GameSwitchPlan {
                            action: if tun_needs_raise {
                                GameSwitchAction::ConnectOrReload {
                                    force_tun: desired_tun,
                                }
                            } else {
                                GameSwitchAction::None
                            },
                            set_active_main_server: None,
                            game_detected_event: Some(json!({
                                "processName": ev.process_name,
                                "active": true,
                                "tunSwitched": tun_needs_raise
                            })),
                            notice: Some(json!({
                                "level": "info",
                                "title": format!("{matched_display} · Актуальный сервер"),
                                "message": format!("Уже активен игровой сервер «{game_label}»")
                            })),
                        };
                    }

                    if guard.snapshot.is_none() {
                        guard.snapshot = Some(GameSwitchSnapshot {
                            prev_main_server_id: active_main_id.clone(),
                            was_connected: is_active_core,
                            game_server_id: game_id.clone(),
                            process_name: ev.process_name.clone(),
                            display_name: matched_display.clone(),
                        });
                    }

                    let needs_reconnect =
                        !is_active_core || needs_server_change || status.tun_active != desired_tun;
                    let action = if !needs_reconnect {
                        GameSwitchAction::None
                    } else if is_active_core
                        && status.mode == CoreModeDto::Core
                        && status.tun_active == desired_tun
                        && needs_server_change
                    {
                        GameSwitchAction::HotSwapOrReload {
                            server_id: game_id.clone(),
                            force_tun: desired_tun,
                            set_main_server: Some(game_id.clone()),
                        }
                    } else {
                        GameSwitchAction::ConnectOrReload {
                            force_tun: desired_tun,
                        }
                    };

                    return GameSwitchPlan {
                        action,
                        set_active_main_server: if needs_server_change {
                            Some(Some(game_id.clone()))
                        } else {
                            None
                        },
                        game_detected_event: Some(json!({
                            "processName": ev.process_name,
                            "active": true,
                            "tunSwitched": status.tun_active != desired_tun || needs_reconnect
                        })),
                        notice: Some(json!({
                            "level": "info",
                            "title": format!("Игровой режим: {matched_display}"),
                            "message": format!("Активен игровой сервер «{game_label}»")
                        })),
                    };
                }
            }

            let tun_switched = is_active_core && status.tun_active != desired_tun;
            return GameSwitchPlan {
                action: if tun_switched {
                    GameSwitchAction::ConnectOrReload {
                        force_tun: desired_tun,
                    }
                } else {
                    GameSwitchAction::None
                },
                set_active_main_server: None,
                game_detected_event: Some(json!({
                    "processName": ev.process_name,
                    "active": true,
                    "tunSwitched": tun_switched
                })),
                notice: None,
            };
        }

        // Game closed (ev.active == false)
        let normal_tun =
            !guard.active_app_processes.is_empty() || routing_mode == "tun" || tun_enabled;

        if let Some(snap) = guard.snapshot.take() {
            let prev_exists = snap.prev_main_server_id.as_deref().is_none_or(|pid| {
                servers
                    .iter()
                    .any(|s| s.get("id").and_then(|v| v.as_str()) == Some(pid))
            });
            let restore_id = if prev_exists {
                snap.prev_main_server_id.clone()
            } else {
                active_main_id.clone()
            };
            let set_main = if restore_id != active_main_id {
                Some(restore_id.clone())
            } else {
                None
            };
            let restored_name = resolve_name(restore_id.as_deref());
            let game_display = if snap.display_name.is_empty() {
                ev.process_name.clone()
            } else {
                snap.display_name.clone()
            };

            if snap.was_connected {
                let same_server = restore_id.as_deref() == Some(snap.game_server_id.as_str());
                let action = if status.state == CoreStateDto::Connected
                    && status.tun_active == normal_tun
                {
                    if same_server {
                        GameSwitchAction::None
                    } else if let Some(ref rid) = restore_id {
                        GameSwitchAction::HotSwapOrReload {
                            server_id: rid.clone(),
                            force_tun: normal_tun,
                            set_main_server: Some(rid.clone()),
                        }
                    } else {
                        GameSwitchAction::ConnectOrReload {
                            force_tun: normal_tun,
                        }
                    }
                } else {
                    GameSwitchAction::ConnectOrReload {
                        force_tun: normal_tun,
                    }
                };

                return GameSwitchPlan {
                    action,
                    set_active_main_server: set_main,
                    game_detected_event: Some(json!({
                        "processName": ev.process_name,
                        "active": false,
                        "tunSwitched": status.tun_active != normal_tun
                    })),
                    notice: Some(json!({
                        "level": "info",
                        "title": format!("Игра закрыта ({game_display})"),
                        "message": format!("Возвращён прежний сервер «{restored_name}» — VPN активен.")
                    })),
                };
            }

            return GameSwitchPlan {
                action: GameSwitchAction::Disconnect {
                    restore_main_server: set_main.clone(),
                },
                set_active_main_server: set_main,
                game_detected_event: Some(json!({
                    "processName": ev.process_name,
                    "active": false,
                    "tunSwitched": true
                })),
                notice: Some(json!({
                    "level": "info",
                    "title": format!("Игра закрыта ({game_display})"),
                    "message": format!("Возвращён сервер «{restored_name}» — VPN отключён.")
                })),
            };
        }

        let tun_switched = is_active_core && status.tun_active != normal_tun;
        GameSwitchPlan {
            action: if tun_switched {
                GameSwitchAction::ConnectOrReload {
                    force_tun: normal_tun,
                }
            } else {
                GameSwitchAction::None
            },
            set_active_main_server: None,
            game_detected_event: Some(json!({
                "processName": ev.process_name,
                "active": false,
                "tunSwitched": tun_switched
            })),
            notice: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_cfg_and_servers() -> (Value, Vec<Value>) {
        let cfg = json!({
            "activeMainServerId": "srv-main",
            "defaultGameServerId": "srv-game",
            "autoSwitchGameServer": true,
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "gameRules": [
                { "id": "g1", "processName": "RocketLeague.exe", "displayName": "Rocket League", "enabled": true }
            ]
        });
        let servers = vec![
            json!({ "id": "srv-main", "name": "NL Main", "countryCode": "NL" }),
            json!({ "id": "srv-game", "name": "DE Game", "countryCode": "DE" }),
        ];
        (cfg, servers)
    }

    #[test]
    fn game_enter_and_exit_hot_swaps_in_both_directions_when_tun_unchanged() {
        let (mut cfg, servers) = sample_cfg_and_servers();
        let ctrl = GameAutoSwitchController::new();
        // Telegram already keeps TUN active
        ctrl.sync_active_apps(&["Telegram.exe".to_string()]);

        let connected_tun = CoreStatusDto {
            state: CoreStateDto::Connected,
            mode: CoreModeDto::Core,
            tun_active: true,
            ..Default::default()
        };

        let enter_ev = ProcessStateEvent {
            kind: ProcessKind::Game,
            process_name: "RocketLeague.exe".to_string(),
            active: true,
        };
        let enter_plan = ctrl.plan_transition(&enter_ev, &cfg, &servers, &connected_tun);
        assert_eq!(
            enter_plan.action,
            GameSwitchAction::HotSwapOrReload {
                server_id: "srv-game".to_string(),
                force_tun: true,
                set_main_server: Some("srv-game".to_string()),
            }
        );

        // Apply config update and exit game -> must Hot-Swap back to srv-main (NOT disconnect!)
        cfg["activeMainServerId"] = json!("srv-game");
        let exit_ev = ProcessStateEvent {
            kind: ProcessKind::Game,
            process_name: "RocketLeague.exe".to_string(),
            active: false,
        };
        let exit_plan = ctrl.plan_transition(&exit_ev, &cfg, &servers, &connected_tun);
        assert_eq!(
            exit_plan.action,
            GameSwitchAction::HotSwapOrReload {
                server_id: "srv-main".to_string(),
                force_tun: true,
                set_main_server: Some("srv-main".to_string()),
            }
        );
    }

    #[test]
    fn mark_user_connected_prevents_disconnect_when_already_running_game_closes() {
        let (mut cfg, servers) = sample_cfg_and_servers();
        let ctrl = GameAutoSwitchController::new();
        let disconnected = CoreStatusDto::default();

        // Game detected while VPN was disconnected -> snapshot.was_connected = false
        let enter_ev = ProcessStateEvent {
            kind: ProcessKind::Game,
            process_name: "RocketLeague.exe".to_string(),
            active: true,
        };
        let _ = ctrl.plan_transition(&enter_ev, &cfg, &servers, &disconnected);
        assert!(!ctrl.get_snapshot().unwrap().was_connected);

        // User explicitly clicks Connect (connectWithInitialWatcherSync) -> mark_user_connected()
        ctrl.mark_user_connected();
        assert!(ctrl.get_snapshot().unwrap().was_connected);

        cfg["activeMainServerId"] = json!("srv-game");
        let connected = CoreStatusDto {
            state: CoreStateDto::Connected,
            mode: CoreModeDto::Core,
            tun_active: true,
            ..Default::default()
        };
        let exit_ev = ProcessStateEvent {
            kind: ProcessKind::Game,
            process_name: "RocketLeague.exe".to_string(),
            active: false,
        };
        let exit_plan = ctrl.plan_transition(&exit_ev, &cfg, &servers, &connected);
        // Must reload/restore to srv-main, NOT disconnect!
        assert!(matches!(
            exit_plan.action,
            GameSwitchAction::ConnectOrReload { force_tun: false }
        ));
        assert_eq!(
            exit_plan.set_active_main_server,
            Some(Some("srv-main".to_string()))
        );
    }
}
