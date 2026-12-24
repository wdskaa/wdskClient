use std::collections::HashSet;
use std::io::Write;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tracing::{info, warn};
use wdsk_protocol::dto::TunModeDto;

use crate::core::singbox_config_gen::{normalize_process_name, process_name_key};

const PRESETS_JSON: &str = include_str!("../../../shared/smart-app-presets.json");
pub const PRESETS_REMOTE_URL: &str =
    "https://raw.githubusercontent.com/wdskaa/wdskClient/main/shared/smart-app-presets.json";
const PRESETS_CACHE_FILENAME: &str = "smart-app-presets-cache.json";
const PRESETS_CACHE_VERSION: u32 = 1;
const PRESETS_REFRESH_INTERVAL_SECS: u64 = 24 * 60 * 60;
const MAX_REMOTE_PAYLOAD_BYTES: usize = 512 * 1024;
const MAX_PRESETS_COUNT: usize = 512;

/// Generic multi-tenant CDN suffixes that MUST NEVER be routed via Scoped TUN presets
/// so we never accidentally pull unrelated websites or game traffic into `wdsk-tun`.
const BANNED_GENERIC_CDN_SUFFIXES: &[&str] = &[
    "amazonaws.com",
    "cloudflare.net",
    "cloudflare.com",
    "akamai.net",
    "akamaized.net",
    "akamaihd.net",
    "fastly.net",
    "cloudfront.net",
    "azureedge.net",
    "edgesuite.net",
    "edgekey.net",
    "llnwd.net",
];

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresetsDiskCache {
    version: u32,
    app_version: String,
    fetched_at_unix: u64,
    presets: Vec<SmartAppPreset>,
}

static ACTIVE_PRESETS: OnceLock<RwLock<Vec<SmartAppPreset>>> = OnceLock::new();

fn embedded_presets() -> Vec<SmartAppPreset> {
    serde_json::from_str::<Vec<SmartAppPreset>>(PRESETS_JSON)
        .expect("embedded shared/smart-app-presets.json must be valid JSON")
}

fn active_store() -> &'static RwLock<Vec<SmartAppPreset>> {
    ACTIVE_PRESETS.get_or_init(|| RwLock::new(embedded_presets()))
}

/// Returns a snapshot of the currently active presets catalog
/// (3-tier priority: in-memory/disk cache from GitHub -> embedded fallback).
pub fn all_smart_app_presets() -> Vec<SmartAppPreset> {
    active_store()
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| embedded_presets())
}

pub fn find_preset_for_process(proc_name: &str) -> Option<SmartAppPreset> {
    let key = process_name_key(proc_name);
    if key.is_empty() {
        return None;
    }
    active_store().read().ok().and_then(|g| {
        g.iter()
            .find(|p| p.matches_process(&key))
            .cloned()
    })
}

fn is_valid_domain_suffix(raw: &str) -> bool {
    let d = raw.trim();
    if d.is_empty() || d.len() > 253 || !d.is_ascii() || d.starts_with('.') || d.ends_with('.') {
        return false;
    }
    let low = d.to_ascii_lowercase();
    if low == "localhost"
        || low.ends_with(".local")
        || low.ends_with(".lan")
        || low.ends_with(".ru")
        || low.ends_with(".su")
        || low.ends_with(".xn--p1ai")
    {
        return false;
    }
    if BANNED_GENERIC_CDN_SUFFIXES
        .iter()
        .any(|cdn| low == *cdn || low.ends_with(&format!(".{cdn}")))
    {
        return false;
    }
    let labels: Vec<&str> = low.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    labels.iter().all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

fn is_valid_ipv4_cidr(raw: &str) -> bool {
    let Some((ip, prefix)) = raw.trim().split_once('/') else {
        return false;
    };
    let Ok(addr) = ip.parse::<Ipv4Addr>() else {
        return false;
    };
    let Ok(bits) = prefix.parse::<u8>() else {
        return false;
    };
    let octets = addr.octets();
    let is_fakeip_range = octets[0] == 198 && (octets[1] == 18 || octets[1] == 19);
    (12..=32).contains(&bits)
        && !addr.is_private()
        && !addr.is_loopback()
        && !addr.is_link_local()
        && !addr.is_unspecified()
        && !addr.is_broadcast()
        && !addr.is_multicast()
        && !is_fakeip_range
}

fn is_valid_ipv6_cidr(raw: &str) -> bool {
    let Some((ip, prefix)) = raw.trim().split_once('/') else {
        return false;
    };
    let Ok(addr) = ip.parse::<Ipv6Addr>() else {
        return false;
    };
    let Ok(bits) = prefix.parse::<u8>() else {
        return false;
    };
    let seg0 = addr.segments()[0];
    let is_ula = (seg0 & 0xfe00) == 0xfc00;
    let is_link_local = (seg0 & 0xffc0) == 0xfe80;
    (24..=128).contains(&bits)
        && !addr.is_loopback()
        && !addr.is_unspecified()
        && !addr.is_multicast()
        && !is_ula
        && !is_link_local
}

/// Strictly validates a parsed presets catalog before accepting it from disk or GitHub.
pub fn validate_presets_catalog(presets: &[SmartAppPreset]) -> Result<(), String> {
    if presets.is_empty() || presets.len() > MAX_PRESETS_COUNT {
        return Err(format!("invalid presets count: {}", presets.len()));
    }
    let mut seen_ids = HashSet::new();
    for p in presets {
        let id = p.id.trim();
        if id.is_empty() || !seen_ids.insert(id.to_ascii_lowercase()) {
            return Err(format!("empty or duplicate preset id: '{}'", p.id));
        }
        if p.label.trim().is_empty() {
            return Err(format!("preset '{}' has empty label", p.id));
        }
        if p.executables.is_empty()
            || p.executables
                .iter()
                .any(|e| normalize_process_name(e).is_empty())
        {
            return Err(format!("preset '{}' has invalid executables", p.id));
        }
        if p.mode != "scoped" && p.mode != "full-intercept" {
            return Err(format!("preset '{}' has unsupported mode '{}'", p.id, p.mode));
        }
        if p.is_scoped() && p.domains.is_empty() && p.ipv4_cidrs.is_empty() {
            return Err(format!(
                "scoped preset '{}' must define at least one domain or IPv4 CIDR",
                p.id
            ));
        }
        for d in &p.domains {
            if !is_valid_domain_suffix(d) {
                return Err(format!("preset '{}' has invalid or disallowed domain '{}'", p.id, d));
            }
        }
        for c in &p.ipv4_cidrs {
            if !is_valid_ipv4_cidr(c) {
                return Err(format!("preset '{}' has invalid IPv4 CIDR '{}'", p.id, c));
            }
        }
        for c in &p.ipv6_cidrs {
            if !is_valid_ipv6_cidr(c) {
                return Err(format!("preset '{}' has invalid IPv6 CIDR '{}'", p.id, c));
            }
        }
    }
    Ok(())
}

fn cache_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PRESETS_CACHE_FILENAME)
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_valid_disk_cache(data_dir: &Path) -> Option<PresetsDiskCache> {
    let path = cache_file_path(data_dir);
    let raw = std::fs::read_to_string(&path).ok()?;
    let cache: PresetsDiskCache = serde_json::from_str(&raw).ok()?;
    if cache.version != PRESETS_CACHE_VERSION {
        return None;
    }
    // Never let an older binary's cached catalog downgrade a newer embedded release
    if cache.app_version != env!("CARGO_PKG_VERSION") {
        return None;
    }
    validate_presets_catalog(&cache.presets).ok()?;
    Some(cache)
}

fn write_disk_cache_atomic(data_dir: &Path, presets: &[SmartAppPreset]) -> std::io::Result<()> {
    std::fs::create_dir_all(data_dir)?;
    let cache = PresetsDiskCache {
        version: PRESETS_CACHE_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        fetched_at_unix: now_unix_secs(),
        presets: presets.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&cache)
        .map_err(|e| std::io::Error::other(format!("serialize presets cache: {e}")))?;

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = data_dir.join(format!(".smart-app-presets.{pid}.{nanos}.tmp"));
    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    let dst = cache_file_path(data_dir);
    if let Err(err) = std::fs::rename(&tmp_path, &dst) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

/// Initializes the active preset catalog on boot from `data_dir` cache (Tier 1/2),
/// transparently falling back to the embedded catalog (Tier 3) if absent, stale, or corrupt.
pub fn init_presets_from_disk(data_dir: &Path) {
    if let Some(cache) = read_valid_disk_cache(data_dir) {
        if let Ok(mut guard) = active_store().write() {
            let count = cache.presets.len();
            *guard = cache.presets;
            info!("Loaded {count} Smart App Presets from local cache");
        }
    }
}

async fn fetch_remote_presets_once(proxy_port: Option<u16>) -> Result<Vec<SmartAppPreset>, String> {
    async fn try_fetch(client: &reqwest::Client) -> Result<Vec<SmartAppPreset>, String> {
        let resp = client
            .get(PRESETS_REMOTE_URL)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        if let Some(cl) = resp.content_length() {
            if cl > MAX_REMOTE_PAYLOAD_BYTES as u64 {
                return Err(format!("remote presets too large ({cl} bytes)"));
            }
        }
        let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
        if bytes.len() > MAX_REMOTE_PAYLOAD_BYTES {
            return Err(format!("remote presets too large ({} bytes)", bytes.len()));
        }
        let parsed: Vec<SmartAppPreset> =
            serde_json::from_slice(&bytes).map_err(|e| format!("invalid presets JSON: {e}"))?;
        validate_presets_catalog(&parsed)?;
        Ok(parsed)
    }

    let direct_res = match reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("wdskClient-PresetsUpdater")
        .build()
    {
        Ok(c) => try_fetch(&c).await,
        Err(e) => Err(e.to_string()),
    };
    if direct_res.is_ok() {
        return direct_res;
    }

    if let Some(port) = proxy_port.filter(|&p| p > 0) {
        if let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{port}")) {
            if let Ok(c) = reqwest::Client::builder()
                .timeout(Duration::from_secs(8))
                .user_agent("wdskClient-PresetsUpdater")
                .proxy(proxy)
                .build()
            {
                if let Ok(ok) = try_fetch(&c).await {
                    return Ok(ok);
                }
            }
        }
    }

    direct_res
}

/// Spawns a non-blocking background task that refreshes `smart-app-presets.json` from GitHub
/// on startup (if cache is missing or older than 24h) and every 24 hours thereafter.
pub fn spawn_preset_auto_updater<F, C>(
    data_dir: PathBuf,
    get_proxy_port: F,
    on_updated: C,
) where
    F: Fn() -> Option<u16> + Send + Sync + 'static,
    C: Fn(Vec<SmartAppPreset>) + Send + Sync + 'static,
{
    let get_proxy_port = Arc::new(get_proxy_port);
    let on_updated = Arc::new(on_updated);

    tauri::async_runtime::spawn(async move {
        // Brief startup delay so we never compete with boot-time VPN connection
        tokio::time::sleep(Duration::from_secs(6)).await;

        loop {
            let needs_refresh = match read_valid_disk_cache(&data_dir) {
                Some(cache) => {
                    now_unix_secs().saturating_sub(cache.fetched_at_unix)
                        >= PRESETS_REFRESH_INTERVAL_SECS
                }
                None => true,
            };

            if needs_refresh {
                let proxy_port = get_proxy_port();
                match fetch_remote_presets_once(proxy_port).await {
                    Ok(remote_presets) => {
                        if let Err(err) = write_disk_cache_atomic(&data_dir, &remote_presets) {
                            warn!("Failed to persist updated Smart App Presets cache: {err}");
                        } else {
                            let changed = active_store()
                                .write()
                                .map(|mut g| {
                                    if *g != remote_presets {
                                        *g = remote_presets.clone();
                                        true
                                    } else {
                                        false
                                    }
                                })
                                .unwrap_or(false);
                            info!(
                                "Smart App Presets synced from GitHub ({} presets, changed={changed})",
                                remote_presets.len()
                            );
                            if changed {
                                on_updated(remote_presets);
                            }
                        }
                    }
                    Err(err) => {
                        warn!("Silent Smart App Presets background refresh skipped: {err}");
                    }
                }
            }

            tokio::time::sleep(Duration::from_secs(PRESETS_REFRESH_INTERVAL_SECS)).await;
        }
    });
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
    use crate::config::sanitizer::default_config_value;
    use crate::core::singbox_config_gen::{generate_core_configs, GenerateCoreConfigsInput};
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn embedded_presets_catalog_passes_strict_validation_and_singbox_check() {
        let presets = embedded_presets();
        assert!(presets.len() >= 28, "expected expanded preset catalog");
        validate_presets_catalog(&presets).expect("embedded catalog must pass strict validation");

        // Build a config with EVERY scoped preset enabled and verify sing-box.exe check passes
        let mut all_domains = Vec::new();
        let mut all_v4 = Vec::new();
        let mut all_v6 = Vec::new();
        for p in presets.iter().filter(|p| p.is_scoped()) {
            all_domains.extend(p.domains.iter().cloned());
            all_v4.extend(p.ipv4_cidrs.iter().cloned());
            all_v6.extend(p.ipv6_cidrs.iter().cloned());
        }

        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("hybrid");
        let main_srv = json!({
            "id": "srv-1",
            "name": "DE",
            "protocol": "vless",
            "address": "de.example.net",
            "port": 443,
            "outboundSpec": {
                "type": "vless",
                "server": "de.example.net",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555"
            }
        });
        let all = vec![main_srv.clone()];
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main_srv),
            game_server: None,
            all_servers: &all,
            tun_active: true,
            tun_mode: TunModeDto::Scoped,
            scoped_domains: &all_domains,
            scoped_ipv4_cidrs: &all_v4,
            scoped_ipv6_cidrs: &all_v6,
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &HashMap::new(),
        });

        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_all_presets_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(
                &tmp,
                serde_json::to_vec_pretty(&generated.singbox_config).unwrap(),
            )
            .unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed with all presets: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn rejects_invalid_domains_banned_cdns_and_zero_cidrs() {
        let mut bad_cdn = embedded_presets()[0].clone();
        bad_cdn.domains.push("amazonaws.com".to_string());
        assert!(validate_presets_catalog(&[bad_cdn]).is_err());

        let mut bad_cidr = embedded_presets()[0].clone();
        bad_cidr.ipv4_cidrs.push("0.0.0.0/0".to_string());
        assert!(validate_presets_catalog(&[bad_cidr]).is_err());

        let mut bad_ru = embedded_presets()[0].clone();
        bad_ru.domains.push("yandex.ru".to_string());
        assert!(validate_presets_catalog(&[bad_ru]).is_err());
    }

    #[test]
    fn disk_cache_atomic_roundtrip_and_corrupt_fallback() {
        let dir = std::env::temp_dir().join(format!(
            "wdsk_presets_cache_test_{}_{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        let presets = embedded_presets();
        write_disk_cache_atomic(&dir, &presets).unwrap();
        let loaded = read_valid_disk_cache(&dir).expect("valid cache must load");
        assert_eq!(loaded.presets.len(), presets.len());

        // Corrupt file must be rejected cleanly without panicking
        std::fs::write(cache_file_path(&dir), b"{ broken json").unwrap();
        assert!(read_valid_disk_cache(&dir).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn telegram_and_antigravity_stay_in_scoped_tun() {
        let cfg = json!({
            "network": { "routingMode": "hybrid", "tunEnabled": false },
            "domainRules": [],
            "appTunRules": [
                { "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Antigravity.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Spotify.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
                { "processName": "Яндекс Музыка.exe", "action": "direct_zapret", "enabled": true, "autoActivateTun": false }
            ]
        });
        let active: HashSet<String> = ["telegram.exe", "antigravity.exe", "spotify.exe"]
            .into_iter()
            .map(String::from)
            .collect();
        let plan = resolve_tun_plan(&cfg, None, &active);
        assert_eq!(plan.mode, TunModeDto::Scoped);
        assert!(plan.fallback_process_names.is_empty());
        assert!(plan.scoped_ipv4_cidrs.iter().any(|c| c == "149.154.160.0/20"));
        assert!(plan.scoped_domains.iter().any(|d| d == "googleapis.com"));
        assert!(plan.scoped_domains.iter().any(|d| d == "spotify.com"));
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
