use std::collections::HashSet;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use wdsk_protocol::dto::TunModeDto;

use crate::core::singbox_config_gen::{normalize_process_name, process_name_key};

const PRESETS_JSON: &str = include_str!("../../../shared/smart-app-presets.json");

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartAppPreset {
    pub id: String,
    pub label: String,
    pub executables: Vec<String>,
    #[serde(default)]
    pub companions: Vec<String>,
    /// `"scoped"` (FakeIP + CIDRs, 0ms for games) | `"full-intercept"` (requires 0.0.0.0/0 process TUN)
    pub mode: String,
    #[serde(default)]
    pub domains: Vec<String>,
    #[serde(default)]
    pub ipv4_cidrs: Vec<String>,
    #[serde(default)]
    pub ipv6_cidrs: Vec<String>,
    #[serde(default)]
    pub note: String,
}

impl SmartAppPreset {
    pub fn is_scoped(&self) -> bool {
        self.mode == "scoped"
    }

    pub fn matches_process(&self, proc_name: &str) -> bool {
        let key = process_name_key(proc_name);
        if key.is_empty() {
            return false;
        }
        self.executables
            .iter()
            .chain(self.companions.iter())
            .any(|e| process_name_key(e) == key)
    }
}

static PRESETS_CACHE: OnceLock<Vec<SmartAppPreset>> = OnceLock::new();

pub fn all_smart_app_presets() -> &'static [SmartAppPreset] {
    PRESETS_CACHE.get_or_init(|| {
        serde_json::from_str::<Vec<SmartAppPreset>>(PRESETS_JSON)
            .expect("embedded shared/smart-app-presets.json must be valid JSON")
    })
}

pub fn find_preset_for_process(proc_name: &str) -> Option<&'static SmartAppPreset> {
    all_smart_app_presets()
        .iter()
        .find(|p| p.matches_process(proc_name))
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ResolvedTunPlan {
    pub mode: TunModeDto,
    pub fallback_process_names: Vec<String>,
    pub scoped_domains: Vec<String>,
    pub scoped_ipv4_cidrs: Vec<String>,
    pub scoped_ipv6_cidrs: Vec<String>,
}

impl ResolvedTunPlan {
    pub fn tun_active(&self) -> bool {
        self.mode != TunModeDto::Off
    }

    pub fn enable_dns_guard(&self) -> bool {
        self.mode == TunModeDto::Scoped
    }
}

fn has_enabled_vpn_domain_rules(cfg: &Value) -> bool {
    cfg.get("domainRules")
        .and_then(|v| v.as_array())
        .map(|rules| {
            rules.iter().any(|r| {
                r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false)
                    && r.get("action").and_then(|v| v.as_str()) == Some("vpn")
                    && !r
                        .get("pattern")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .is_empty()
            })
        })
        .unwrap_or(false)
}

/// Resolves the effective TUN mode (`Off` / `Scoped` / `FullIntercept` / `FullSystem`)
/// and collects Scoped TUN domains + targeted CIDRs from enabled Smart App Presets.
///
/// - In `tun` routing mode -> `FullSystem` (full PC VPN).
/// - In `hybrid` routing mode:
///   - `direct_zapret` apps never trigger Full TUN.
///   - Enabled `vpn` apps covered by `scoped` presets (Telegram, Antigravity, Gemini) stay in
///     `Scoped` mode (FakeIP `198.18.0.0/15` + targeted CIDRs -> 0 packets from games in TUN).
///   - Active game from `gameRules`, `tunEnabled == true`, or an enabled `vpn` app that is NOT
///     covered by a `scoped` preset (e.g. unknown `.exe` or `Discord.exe` in VPN mode) and is
///     either currently running or has `autoActivateTun == false` triggers `FullIntercept`.
pub fn resolve_tun_plan(
    cfg: &Value,
    active_game: Option<&str>,
    active_apps: &HashSet<String>,
) -> ResolvedTunPlan {
    let routing_mode = cfg
        .pointer("/network/routingMode")
        .and_then(|v| v.as_str())
        .unwrap_or("hybrid");
    let tun_enabled = cfg
        .pointer("/network/tunEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if routing_mode == "tun" {
        return ResolvedTunPlan {
            mode: TunModeDto::FullSystem,
            ..Default::default()
        };
    }

    let mut scoped_domains = Vec::new();
    let mut scoped_domain_seen = HashSet::new();
    let mut scoped_ipv4 = Vec::new();
    let mut scoped_v4_seen = HashSet::new();
    let mut scoped_ipv6 = Vec::new();
    let mut scoped_v6_seen = HashSet::new();
    let mut fallback_procs = Vec::new();
    let mut fallback_seen = HashSet::new();

    if let Some(apps) = cfg.get("appTunRules").and_then(|v| v.as_array()) {
        for r in apps {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("vpn");
            if action != "vpn" {
                continue;
            }
            let Some(raw_pn) = r.get("processName").and_then(|v| v.as_str()) else {
                continue;
            };
            let norm_pn = normalize_process_name(raw_pn);
            let key = process_name_key(&norm_pn);
            if key.is_empty() {
                continue;
            }

            if let Some(preset) = find_preset_for_process(&norm_pn) {
                if preset.is_scoped() {
                    for dom in &preset.domains {
                        if scoped_domain_seen.insert(dom.to_ascii_lowercase()) {
                            scoped_domains.push(dom.clone());
                        }
                    }
                    for cidr in &preset.ipv4_cidrs {
                        if scoped_v4_seen.insert(cidr.clone()) {
                            scoped_ipv4.push(cidr.clone());
                        }
                    }
                    for cidr in &preset.ipv6_cidrs {
                        if scoped_v6_seen.insert(cidr.clone()) {
                            scoped_ipv6.push(cidr.clone());
                        }
                    }
                    continue;
                }
            }

            // Non-scoped preset (e.g. Discord UDP Voice) or unknown custom `.exe`:
            // triggers FullIntercept when the app is running (if autoActivateTun) or always (if !autoActivateTun).
            let auto_activate = r
                .get("autoActivateTun")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            if (!auto_activate || active_apps.contains(&key)) && fallback_seen.insert(key) {
                fallback_procs.push(norm_pn);
            }
        }
    }

    if let Some(game) = active_game {
        let norm_game = normalize_process_name(game);
        let key = process_name_key(&norm_game);
        if !key.is_empty() && fallback_seen.insert(key) {
            fallback_procs.push(norm_game);
        }
    }

    if tun_enabled || active_game.is_some() || !fallback_procs.is_empty() {
        return ResolvedTunPlan {
            mode: TunModeDto::FullIntercept,
            fallback_process_names: fallback_procs,
            scoped_domains,
            scoped_ipv4_cidrs: scoped_ipv4,
            scoped_ipv6_cidrs: scoped_ipv6,
        };
    }

    if routing_mode == "hybrid"
        && (has_enabled_vpn_domain_rules(cfg)
            || !scoped_domains.is_empty()
            || !scoped_ipv4.is_empty())
    {
        return ResolvedTunPlan {
            mode: TunModeDto::Scoped,
            fallback_process_names: Vec::new(),
            scoped_domains,
            scoped_ipv4_cidrs: scoped_ipv4,
            scoped_ipv6_cidrs: scoped_ipv6,
        };
    }

    ResolvedTunPlan {
        mode: TunModeDto::Off,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn telegram_and_antigravity_stay_in_scoped_tun() {
        let cfg = json!({
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "domainRules": [],
            "appTunRules": [
                { "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Antigravity.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Яндекс Музыка.exe", "action": "direct_zapret", "enabled": true, "autoActivateTun": false }
            ]
        });
        let active: HashSet<String> = ["telegram.exe", "antigravity.exe"]
            .into_iter()
            .map(String::from)
            .collect();
        let plan = resolve_tun_plan(&cfg, None, &active);
        assert_eq!(plan.mode, TunModeDto::Scoped);
        assert!(plan.fallback_process_names.is_empty());
        assert!(plan.scoped_ipv4_cidrs.iter().any(|c| c == "149.154.160.0/20"));
        assert!(plan.scoped_domains.iter().any(|d| d == "googleapis.com"));
        assert!(plan.scoped_domains.iter().any(|d| d == "telegram.org"));
    }

    #[test]
    fn discord_vpn_active_falls_back_to_full_intercept() {
        let cfg = json!({
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "appTunRules": [
                { "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Discord.exe", "action": "vpn", "enabled": true, "autoActivateTun": true }
            ]
        });
        let active: HashSet<String> = ["discord.exe".to_string()].into_iter().collect();
        let plan = resolve_tun_plan(&cfg, None, &active);
        assert_eq!(plan.mode, TunModeDto::FullIntercept);
        assert_eq!(plan.fallback_process_names, vec!["Discord.exe"]);
    }

    #[test]
    fn unknown_exe_vpn_active_falls_back_to_full_intercept() {
        let cfg = json!({
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "appTunRules": [
                { "processName": "CustomClient.exe", "action": "vpn", "enabled": true, "autoActivateTun": true }
            ]
        });
        let active: HashSet<String> = ["customclient.exe".to_string()].into_iter().collect();
        let plan = resolve_tun_plan(&cfg, None, &active);
        assert_eq!(plan.mode, TunModeDto::FullIntercept);
        assert_eq!(plan.fallback_process_names, vec!["CustomClient.exe"]);

        // When CustomClient.exe is NOT running (and autoActivateTun=true), does not trigger FullIntercept
        let plan_idle = resolve_tun_plan(&cfg, None, &HashSet::new());
        assert_eq!(plan_idle.mode, TunModeDto::Off);
    }

    #[test]
    fn active_game_triggers_full_intercept() {
        let cfg = json!({
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "appTunRules": [
                { "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true }
            ]
        });
        let plan = resolve_tun_plan(&cfg, Some("RocketLeague.exe"), &HashSet::new());
        assert_eq!(plan.mode, TunModeDto::FullIntercept);
        assert_eq!(plan.fallback_process_names, vec!["RocketLeague.exe"]);
    }
}
