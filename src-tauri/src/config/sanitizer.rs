use std::path::Path;

use serde_json::{json, Map, Value};
use wdsk_protocol::validation::validate_service_name;

const FORBIDDEN_KEYS: [&str; 3] = ["__proto__", "constructor", "prototype"];
const MAX_PATCH_DEPTH: usize = 16;
const MAX_STRING_LEN: usize = 200_000;

/// Returns a complete default `AppConfig` JSON object matching `src/shared/constants.ts`.
pub fn default_config_value(data_dir: &Path) -> Value {
    let pac_path = data_dir.join("proxy.pac").display().to_string();
    json!({
        "schemaVersion": 1,
        "mode": "core",
        "activeMainServerId": null,
        "defaultGameServerId": null,
        "autoSwitchGameServer": false,
        "gameHud": {
            "enabled": true,
            "syncAccentColor": true,
            "corner": "top-right",
            "durationMs": 4200,
            "showOnAutoConnect": true
        },
        "autoStartMinimized": false,
        "autoConnectOnLaunch": false,
        "minimizeToTrayOnClose": true,
        "onboardingCompleted": false,
        "lastSeenChangelogVersion": null,
        "hotkeys": {
            "enabled": true,
            "bindings": {
                "toggleConnect": "CommandOrControl+Alt+V",
                "nextServer": "CommandOrControl+Alt+N",
                "cycleRoutingMode": "CommandOrControl+Alt+M",
                "toggleWindow": "CommandOrControl+Alt+W",
                "toggleZapret": "CommandOrControl+Alt+Z"
            }
        },
        "uiScale": 1,
        "layout": {
            "layoutVersion": 6,
            "activeProfileId": "builtin-default",
            "profiles": []
        },
        "serverGroups": [],
        "ungroupedServersCollapsed": false,
        "serverCustomizations": {},
        "network": {
            "routingMode": "system-proxy",
            "autoFailoverEnabled": true,
            "mixedPort": 12080,
            "clashApiPort": 19090,
            "happSocksPort": 10808,
            "happExePath": "C:\\Program Files\\FlyFrogLLC\\Happ\\Happ.exe",
            "happAutoStartMinimized": true,
            "singBoxPath": "C:\\Program Files\\FlyFrogLLC\\Happ\\tun\\sing-box.exe",
            "pacFilePath": pac_path,
            "tunEnabled": false,
            "tunStack": "mixed",
            "tunMtu": 1280,
            "guardMode": "coexist",
            "syncChromePolicies": true
        },
        "zapret": {
            "rootDir": "",
            "serviceName": "zapret",
            "userListPath": "",
            "preserveGameFilterPorts": "49152-65535",
            "activeStrategyFile": "general (ALT11).bat"
        },
        "theme": {
            "wallpaper": {
                "type": "none",
                "localPath": null,
                "dualModeEnabled": false,
                "connectedType": "none",
                "connectedLocalPath": null,
                "history": [],
                "connectedHistory": [],
                "dimOpacity": 0.56,
                "blurPx": 0,
                "pauseWhenHidden": true
            },
            "ambilight": {
                "enabled": false,
                "intervalMs": 400,
                "smoothingAlpha": 0.18,
                "manualAccentHex": "#7c5cff",
                "lastLiveAccentHex": null
            },
            "connectButton": {
                "shape": "circle",
                "customSvgPath": null,
                "customImagePath": null,
                "dualModeEnabled": false,
                "connectedImagePath": null,
                "history": [],
                "connectedHistory": [],
                "customImagePulseAutoColor": true,
                "neonGlow": true,
                "pulseRing": true
            },
            "surface": {
                "cleanMode": false,
                "cardOpacity": 62,
                "glassBlur": true,
                "lightEffects": true,
                "animations": true,
                "glowStrength": 62
            },
            "animations": {
                "enabled": true,
                "preset": "dynamic",
                "tabTransition": "fade",
                "tabDurationMs": 220,
                "pulseMode": "ripple",
                "pulseSpeedSec": 2.4,
                "pulseIntensity": 70,
                "pulseWhenDisconnected": false,
                "microInteractions": true,
                "ambientOrbs": true,
                "speedMultiplier": 1.0
            },
            "cursorEffects": {
                "enabled": true,
                "effect": "antigravity",
                "colorMode": "antigravity",
                "layer": "over-ui",
                "intensity": 65,
                "radius": 200,
                "speed": 1.0,
                "size": 1.0,
                "clickBurst": true
            }
        },
        "subscriptions": [],
        "domainRules": [],
        "appTunRules": [],
        "gameRules": []
    })
}

/// Recursively strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
pub fn strip_forbidden_keys(val: &mut Value) {
    match val {
        Value::Object(map) => {
            for bad in FORBIDDEN_KEYS {
                map.remove(bad);
            }
            for v in map.values_mut() {
                strip_forbidden_keys(v);
            }
        }
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                strip_forbidden_keys(item);
            }
        }
        _ => {}
    }
}

/// Safe deep merge preserving all existing keys while ignoring forbidden object keys.
pub fn deep_merge(target: &mut Value, patch: &Value) {
    match (target, patch) {
        (Value::Object(t_map), Value::Object(p_map)) => {
            for (k, v) in p_map {
                if FORBIDDEN_KEYS.contains(&k.as_str()) {
                    continue;
                }
                if v.is_object() {
                    let entry = t_map
                        .entry(k.clone())
                        .or_insert_with(|| Value::Object(Map::new()));
                    if !entry.is_object() {
                        *entry = Value::Object(Map::new());
                    }
                    deep_merge(entry, v);
                } else {
                    t_map.insert(k.clone(), v.clone());
                }
            }
        }
        (t, p) => {
            *t = p.clone();
        }
    }
}

fn is_safe_path_str(s: &str) -> bool {
    s.len() <= 1024 && !s.contains('\0') && !s.starts_with(r"\\") && !s.starts_with("//")
}

fn is_safe_strategy_file(s: &str) -> bool {
    s.len() <= 256
        && !s.contains('\0')
        && !s.starts_with(r"\\")
        && !s.starts_with("//")
        && !s.contains("..")
        && !s
            .chars()
            .any(|c| matches!(c, '&' | '|' | ';' | '<' | '>' | '`' | '\r' | '\n'))
}

/// Strict validation for incoming IPC `config:patch` / `config:import` payloads.
/// Rejects malformed types, out-of-range ports/MTU/uiScale, UNC/NUL paths, invalid service names,
/// and excessive nesting/string sizes.
pub fn validate_config_patch(patch: &Value) -> Result<(), String> {
    let Some(root) = patch.as_object() else {
        return Err("expected a JSON object for config patch".to_string());
    };
    validate_depth_and_strings(patch, 0)?;

    for k in root.keys() {
        if FORBIDDEN_KEYS.contains(&k.as_str()) {
            return Err(format!("forbidden object key: {k}"));
        }
    }

    if let Some(mode) = root.get("mode") {
        if !matches!(mode.as_str(), Some("core" | "happ-bridge")) {
            return Err("invalid mode (expected 'core' or 'happ-bridge')".to_string());
        }
    }
    if let Some(scale) = root.get("uiScale") {
        let Some(v) = scale.as_f64() else {
            return Err("uiScale must be a number".to_string());
        };
        if !(0.5..=2.0).contains(&v) {
            return Err("uiScale must be between 0.5 and 2.0".to_string());
        }
    }

    if let Some(net) = root.get("network") {
        let Some(net_obj) = net.as_object() else {
            return Err("network must be an object".to_string());
        };
        if let Some(rm) = net_obj.get("routingMode") {
            if !matches!(rm.as_str(), Some("hybrid" | "system-proxy" | "tun")) {
                return Err("invalid network.routingMode".to_string());
            }
        }
        if let Some(gm) = net_obj.get("guardMode") {
            if !matches!(gm.as_str(), Some("takeover" | "coexist" | "disabled")) {
                return Err("invalid network.guardMode".to_string());
            }
        }
        if let Some(ts) = net_obj.get("tunStack") {
            if !matches!(ts.as_str(), Some("mixed" | "gvisor" | "system")) {
                return Err("invalid network.tunStack".to_string());
            }
        }
        for port_key in ["mixedPort", "clashApiPort", "happSocksPort"] {
            if let Some(p) = net_obj.get(port_key) {
                let Some(n) = p.as_u64() else {
                    return Err(format!("network.{port_key} must be an integer port"));
                };
                if !(1..=65535).contains(&n) {
                    return Err(format!("network.{port_key} must be in 1..=65535"));
                }
            }
        }
        if let Some(mtu) = net_obj.get("tunMtu") {
            let Some(n) = mtu.as_u64() else {
                return Err("network.tunMtu must be an integer".to_string());
            };
            if !(576..=9000).contains(&n) {
                return Err("network.tunMtu must be in 576..=9000".to_string());
            }
        }
        for path_key in ["happExePath", "singBoxPath", "pacFilePath"] {
            if let Some(pv) = net_obj.get(path_key) {
                let Some(s) = pv.as_str() else {
                    return Err(format!("network.{path_key} must be a string"));
                };
                if !is_safe_path_str(s) {
                    return Err(format!("network.{path_key} contains unsafe path"));
                }
            }
        }
    }

    if let Some(zap) = root.get("zapret") {
        let Some(zap_obj) = zap.as_object() else {
            return Err("zapret must be an object".to_string());
        };
        if let Some(svc) = zap_obj.get("serviceName") {
            let Some(s) = svc.as_str() else {
                return Err("zapret.serviceName must be a string".to_string());
            };
            validate_service_name(s)?;
        }
        for path_key in ["rootDir", "userListPath"] {
            if let Some(pv) = zap_obj.get(path_key) {
                let Some(s) = pv.as_str() else {
                    return Err(format!("zapret.{path_key} must be a string"));
                };
                if !is_safe_path_str(s) {
                    return Err(format!("zapret.{path_key} contains unsafe path"));
                }
            }
        }
        if let Some(sf) = zap_obj.get("activeStrategyFile") {
            if !sf.is_null() {
                let Some(s) = sf.as_str() else {
                    return Err("zapret.activeStrategyFile must be a string or null".to_string());
                };
                if !is_safe_strategy_file(s) {
                    return Err("zapret.activeStrategyFile is unsafe".to_string());
                }
            }
        }
    }

    if let Some(theme) = root.get("theme") {
        if let Some(wp) = theme.get("wallpaper").and_then(|v| v.as_object()) {
            for pk in ["localPath", "connectedLocalPath"] {
                if let Some(v) = wp.get(pk) {
                    if !v.is_null() {
                        let Some(s) = v.as_str() else {
                            return Err(format!("theme.wallpaper.{pk} must be string or null"));
                        };
                        if !is_safe_path_str(s) {
                            return Err(format!("theme.wallpaper.{pk} contains unsafe path"));
                        }
                    }
                }
            }
        }
        if let Some(cb) = theme.get("connectButton").and_then(|v| v.as_object()) {
            for pk in ["customSvgPath", "customImagePath", "connectedImagePath"] {
                if let Some(v) = cb.get(pk) {
                    if !v.is_null() {
                        let Some(s) = v.as_str() else {
                            return Err(format!("theme.connectButton.{pk} must be string or null"));
                        };
                        if !is_safe_path_str(s) {
                            return Err(format!("theme.connectButton.{pk} contains unsafe path"));
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

fn validate_depth_and_strings(val: &Value, depth: usize) -> Result<(), String> {
    if depth > MAX_PATCH_DEPTH {
        return Err("config payload exceeds maximum nesting depth".to_string());
    }
    match val {
        Value::String(s) => {
            if s.len() > MAX_STRING_LEN {
                return Err("config string exceeds maximum allowed length".to_string());
            }
            if s.contains('\0') {
                return Err("config string contains NUL byte".to_string());
            }
        }
        Value::Array(arr) => {
            if arr.len() > 5000 {
                return Err("config array exceeds maximum allowed length".to_string());
            }
            for item in arr {
                validate_depth_and_strings(item, depth + 1)?;
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if FORBIDDEN_KEYS.contains(&k.as_str()) {
                    return Err(format!("forbidden object key: {k}"));
                }
                validate_depth_and_strings(v, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Soft per-field sanitizer for configs loaded from disk (analog of `sanitizeConfigWithSchema` in v2.6.2).
/// Repairs individual corrupted fields back to `defaults` while preserving valid subscriptions,
/// domain/app/game rules, themes, and layout profiles from v2.6.x.
pub fn sanitize_and_migrate_loaded_config(
    raw_loaded: Value,
    data_dir: &Path,
) -> (Value, Vec<String>) {
    let defaults = default_config_value(data_dir);
    let mut cleaned_loaded = raw_loaded;
    strip_forbidden_keys(&mut cleaned_loaded);

    let had_onboarding = cleaned_loaded.get("onboardingCompleted").is_some();

    let mut merged = defaults.clone();
    deep_merge(&mut merged, &cleaned_loaded);

    let mut repaired = Vec::new();

    // Legacy v2.6 migration: existing configs without onboardingCompleted should not re-pop onboarding
    if !had_onboarding {
        if let Some(obj) = merged.as_object_mut() {
            obj.insert("onboardingCompleted".to_string(), Value::Bool(true));
        }
    }

    // Legacy connectButton.customSvgPath -> customImagePath & shape === 'custom' -> 'circle'
    if let Some(cb) = merged
        .pointer_mut("/theme/connectButton")
        .and_then(|v| v.as_object_mut())
    {
        let img_empty = cb
            .get("customImagePath")
            .map(|v| v.is_null() || v.as_str() == Some(""))
            .unwrap_or(true);
        if img_empty {
            if let Some(svg) = cb.get("customSvgPath").cloned() {
                if svg.as_str().map(|s| !s.is_empty()).unwrap_or(false) {
                    cb.insert("customImagePath".to_string(), svg);
                }
            }
        }
        if cb.get("shape").and_then(|v| v.as_str()) == Some("custom") {
            cb.insert("shape".to_string(), Value::String("circle".to_string()));
        }
    }

    // Per-field soft repair
    repair_enum(
        &mut merged,
        &defaults,
        &["mode"],
        &["core", "happ-bridge"],
        &mut repaired,
    );
    repair_f64_range(&mut merged, &defaults, &["uiScale"], 0.5, 2.0, &mut repaired);

    repair_enum(
        &mut merged,
        &defaults,
        &["network", "routingMode"],
        &["hybrid", "system-proxy", "tun"],
        &mut repaired,
    );
    repair_enum(
        &mut merged,
        &defaults,
        &["network", "guardMode"],
        &["takeover", "coexist", "disabled"],
        &mut repaired,
    );
    repair_enum(
        &mut merged,
        &defaults,
        &["network", "tunStack"],
        &["mixed", "gvisor", "system"],
        &mut repaired,
    );
    repair_u64_range(
        &mut merged,
        &defaults,
        &["network", "mixedPort"],
        1,
        65535,
        &mut repaired,
    );
    repair_u64_range(
        &mut merged,
        &defaults,
        &["network", "clashApiPort"],
        1,
        65535,
        &mut repaired,
    );
    repair_u64_range(
        &mut merged,
        &defaults,
        &["network", "happSocksPort"],
        1,
        65535,
        &mut repaired,
    );
    repair_u64_range(
        &mut merged,
        &defaults,
        &["network", "tunMtu"],
        576,
        9000,
        &mut repaired,
    );

    // Ensure pacFilePath is non-empty and safe
    if let Some(net) = merged.get_mut("network").and_then(|v| v.as_object_mut()) {
        let pac_ok = net
            .get("pacFilePath")
            .and_then(|v| v.as_str())
            .map(|s| !s.is_empty() && is_safe_path_str(s))
            .unwrap_or(false);
        if !pac_ok {
            let def_pac = data_dir.join("proxy.pac").display().to_string();
            net.insert("pacFilePath".to_string(), Value::String(def_pac));
            repaired.push("network.pacFilePath".to_string());
        }
        for pk in ["happExePath", "singBoxPath"] {
            let ok = net
                .get(pk)
                .and_then(|v| v.as_str())
                .map(is_safe_path_str)
                .unwrap_or(false);
            if !ok {
                if let Some(def_v) = defaults.get("network").and_then(|n| n.get(pk)).cloned() {
                    net.insert(pk.to_string(), def_v);
                    repaired.push(format!("network.{pk}"));
                }
            }
        }
    }

    // Zapret fields
    if let Some(zap) = merged.get_mut("zapret").and_then(|v| v.as_object_mut()) {
        let svc_ok = zap
            .get("serviceName")
            .and_then(|v| v.as_str())
            .map(|s| validate_service_name(s).is_ok())
            .unwrap_or(false);
        if !svc_ok {
            zap.insert("serviceName".to_string(), Value::String("zapret".to_string()));
            repaired.push("zapret.serviceName".to_string());
        }
        let sf_ok = zap
            .get("activeStrategyFile")
            .map(|v| v.is_null() || v.as_str().map(is_safe_strategy_file).unwrap_or(false))
            .unwrap_or(false);
        if !sf_ok {
            zap.insert("activeStrategyFile".to_string(), Value::Null);
            repaired.push("zapret.activeStrategyFile".to_string());
        }
        for pk in ["rootDir", "userListPath"] {
            let ok = zap
                .get(pk)
                .and_then(|v| v.as_str())
                .map(is_safe_path_str)
                .unwrap_or(false);
            if !ok {
                zap.insert(pk.to_string(), Value::String(String::new()));
                repaired.push(format!("zapret.{pk}"));
            }
        }
    }

    // Ensure arrays remain arrays
    for arr_key in [
        "subscriptions",
        "domainRules",
        "appTunRules",
        "gameRules",
        "serverGroups",
    ] {
        if !merged
            .get(arr_key)
            .map(|v| v.is_array())
            .unwrap_or(false)
        {
            if let Some(obj) = merged.as_object_mut() {
                obj.insert(arr_key.to_string(), Value::Array(vec![]));
                repaired.push(arr_key.to_string());
            }
        }
    }

    (merged, repaired)
}

fn get_nested<'a>(root: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut cur = root;
    for seg in path {
        cur = cur.get(*seg)?;
    }
    Some(cur)
}

fn set_nested(root: &mut Value, path: &[&str], value: Value) {
    let mut cur = root;
    for (i, seg) in path.iter().enumerate() {
        if i + 1 == path.len() {
            if let Some(obj) = cur.as_object_mut() {
                obj.insert((*seg).to_string(), value);
            }
            return;
        }
        if let Some(obj) = cur.as_object_mut() {
            cur = obj
                .entry((*seg).to_string())
                .or_insert_with(|| Value::Object(Map::new()));
        } else {
            return;
        }
    }
}

fn repair_enum(
    merged: &mut Value,
    defaults: &Value,
    path: &[&str],
    allowed: &[&str],
    repaired: &mut Vec<String>,
) {
    let ok = get_nested(merged, path)
        .and_then(|v| v.as_str())
        .map(|s| allowed.contains(&s))
        .unwrap_or(false);
    if !ok {
        if let Some(def) = get_nested(defaults, path).cloned() {
            set_nested(merged, path, def);
            repaired.push(path.join("."));
        }
    }
}

fn repair_u64_range(
    merged: &mut Value,
    defaults: &Value,
    path: &[&str],
    min: u64,
    max: u64,
    repaired: &mut Vec<String>,
) {
    let ok = get_nested(merged, path)
        .and_then(|v| v.as_u64())
        .map(|n| (min..=max).contains(&n))
        .unwrap_or(false);
    if !ok {
        if let Some(def) = get_nested(defaults, path).cloned() {
            set_nested(merged, path, def);
            repaired.push(path.join("."));
        }
    }
}

fn repair_f64_range(
    merged: &mut Value,
    defaults: &Value,
    path: &[&str],
    min: f64,
    max: f64,
    repaired: &mut Vec<String>,
) {
    let ok = get_nested(merged, path)
        .and_then(|v| v.as_f64())
        .map(|n| n.is_finite() && (min..=max).contains(&n))
        .unwrap_or(false);
    if !ok {
        if let Some(def) = get_nested(defaults, path).cloned() {
            set_nested(merged, path, def);
            repaired.push(path.join("."));
        }
    }
}
