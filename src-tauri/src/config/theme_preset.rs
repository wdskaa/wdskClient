use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::config::sanitizer::{deep_merge, default_config_value, strip_forbidden_keys};

const VALID_CURSOR_EFFECTS: &[&str] = &[
    "antigravity",
    "orb-follow",
    "particles-trail",
    "ribbon",
    "constellation",
    "gravity-grid",
    "hearts",
    "sparkles",
];
const VALID_CURSOR_COLORS: &[&str] = &["accent", "antigravity", "rainbow"];

fn strip_theme_paths(theme: &mut Value) {
    if let Some(wp) = theme.get_mut("wallpaper").and_then(|v| v.as_object_mut()) {
        wp.insert("localPath".into(), Value::Null);
        wp.insert("type".into(), json!("none"));
        wp.insert("connectedLocalPath".into(), Value::Null);
        wp.insert("connectedType".into(), json!("none"));
        wp.insert("history".into(), json!([]));
        wp.insert("connectedHistory".into(), json!([]));
    }
    if let Some(cb) = theme
        .get_mut("connectButton")
        .and_then(|v| v.as_object_mut())
    {
        cb.insert("customSvgPath".into(), Value::Null);
        cb.insert("customImagePath".into(), Value::Null);
        cb.insert("connectedImagePath".into(), Value::Null);
        cb.insert("history".into(), json!([]));
        cb.insert("connectedHistory".into(), json!([]));
    }
    if let Some(amb) = theme.get_mut("ambilight").and_then(|v| v.as_object_mut()) {
        amb.insert("lastLiveAccentHex".into(), Value::Null);
    }
}

fn sanitize_cursor_effects(raw: Option<&Value>, fallback: &Value) -> Value {
    let mut out = fallback.clone();
    let Some(r) = raw.and_then(|v| v.as_object()) else {
        return out;
    };
    let Some(obj) = out.as_object_mut() else {
        return out;
    };

    if let Some(b) = r.get("enabled").and_then(|v| v.as_bool()) {
        obj.insert("enabled".into(), Value::Bool(b));
    }
    if let Some(s) = r.get("effect").and_then(|v| v.as_str()) {
        if VALID_CURSOR_EFFECTS.contains(&s) {
            obj.insert("effect".into(), json!(s));
        }
    }
    if let Some(s) = r.get("colorMode").and_then(|v| v.as_str()) {
        if VALID_CURSOR_COLORS.contains(&s) {
            obj.insert("colorMode".into(), json!(s));
        }
    }
    if let Some(s) = r.get("layer").and_then(|v| v.as_str()) {
        if s == "behind-ui" || s == "over-ui" {
            obj.insert("layer".into(), json!(s));
        }
    }
    let clamp = |key: &str, min: f64, max: f64, obj: &mut serde_json::Map<String, Value>| {
        if let Some(n) = r.get(key).and_then(|v| v.as_f64()) {
            if n.is_finite() {
                obj.insert(key.into(), json!(n.clamp(min, max)));
            }
        }
    };
    clamp("intensity", 20.0, 100.0, obj);
    clamp("radius", 80.0, 360.0, obj);
    clamp("speed", 0.3, 2.5, obj);
    clamp("size", 0.5, 2.0, obj);
    if let Some(b) = r.get("clickBurst").and_then(|v| v.as_bool()) {
        obj.insert("clickBurst".into(), Value::Bool(b));
    }
    out
}

/// Produces a privacy-safe `WdskThemePreset` without subscriptions, server keys,
/// routing rules, hotkeys, or private local media paths.
pub fn sanitize_theme_for_export(config: &Value) -> Value {
    let mut theme = config.get("theme").cloned().unwrap_or_else(|| json!({}));
    strip_forbidden_keys(&mut theme);
    strip_theme_paths(&mut theme);

    let mut layout = config.get("layout").cloned().unwrap_or_else(|| {
        json!({
            "layoutVersion": 6,
            "activeProfileId": "builtin-default",
            "profiles": []
        })
    });
    strip_forbidden_keys(&mut layout);

    if let Some(profiles) = layout.get_mut("profiles").and_then(|v| v.as_array_mut()) {
        for profile in profiles.iter_mut() {
            if let Some(snap) = profile.get_mut("themeSnapshot") {
                strip_theme_paths(snap);
            }
            if let Some(tabs) = profile.get_mut("tabs").and_then(|v| v.as_object_mut()) {
                for tab in tabs.values_mut() {
                    if let Some(widgets) = tab.get_mut("widgets").and_then(|v| v.as_array_mut()) {
                        widgets.retain(|w| {
                            let wtype = w.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            let has_srv_id = w
                                .get("props")
                                .and_then(|p| p.get("serverId"))
                                .map(|v| !v.is_null() && v.as_str() != Some(""))
                                .unwrap_or(false);
                            wtype != "server-pill" && wtype != "custom-media" && !has_srv_id
                        });
                        for w in widgets.iter_mut() {
                            if let Some(props) =
                                w.get_mut("props").and_then(|p| p.as_object_mut())
                            {
                                if props.contains_key("serverIds") {
                                    props.insert("serverIds".into(), json!([]));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let ui_scale = config
        .get("uiScale")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
        .unwrap_or(1.0);

    json!({
        "kind": "wdsk-theme-preset",
        "version": 1,
        "exportedAt": now_ms,
        "uiScale": ui_scale,
        "theme": theme,
        "layout": layout
    })
}

/// Validates and merges an imported `WdskThemePreset` into `current_config`,
/// preserving the user's local media paths, history, subscriptions, servers, and rules.
pub fn validate_and_merge_theme_preset(
    raw: Value,
    current_config: &Value,
    data_dir: &Path,
) -> Result<Value, String> {
    let mut cleaned = raw;
    strip_forbidden_keys(&mut cleaned);

    let Some(obj) = cleaned.as_object() else {
        return Err("Файл пресета повреждён или не является JSON-объектом".to_string());
    };
    if obj.get("kind").and_then(|v| v.as_str()) != Some("wdsk-theme-preset")
        || obj.get("version").and_then(|v| v.as_u64()) != Some(1)
        || !obj.get("theme").map(|v| v.is_object()).unwrap_or(false)
        || !obj
            .get("layout")
            .and_then(|l| l.get("profiles"))
            .map(|p| p.is_array())
            .unwrap_or(false)
    {
        return Err("Неверный формат файла — ожидается пресет темы wdskClient".to_string());
    }

    let defaults = default_config_value(data_dir);
    let def_theme = defaults.get("theme").cloned().unwrap_or_else(|| json!({}));
    let raw_theme = obj.get("theme").cloned().unwrap_or_else(|| json!({}));

    let mut merged_theme = def_theme.clone();
    deep_merge(&mut merged_theme, &raw_theme);
    let safe_cursor = sanitize_cursor_effects(
        raw_theme.get("cursorEffects"),
        def_theme.get("cursorEffects").unwrap_or(&json!({})),
    );
    if let Some(mt) = merged_theme.as_object_mut() {
        mt.insert("cursorEffects".into(), safe_cursor);
    }

    let ui_scale = obj
        .get("uiScale")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && (0.75..=1.3).contains(v))
        .unwrap_or_else(|| {
            current_config
                .get("uiScale")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0)
        });

    let sanitized_preset = sanitize_theme_for_export(&json!({
        "uiScale": ui_scale,
        "theme": merged_theme,
        "layout": obj.get("layout").cloned().unwrap_or_else(|| json!({}))
    }));

    let mut final_theme = sanitized_preset
        .get("theme")
        .cloned()
        .unwrap_or(merged_theme);

    // Preserve current user's local media paths & history
    if let Some(cur_wp) = current_config.pointer("/theme/wallpaper") {
        if let Some(dst_wp) = final_theme
            .get_mut("wallpaper")
            .and_then(|v| v.as_object_mut())
        {
            for key in [
                "type",
                "localPath",
                "connectedType",
                "connectedLocalPath",
                "history",
                "connectedHistory",
            ] {
                if let Some(val) = cur_wp.get(key) {
                    dst_wp.insert(key.into(), val.clone());
                }
            }
        }
    }
    if let Some(cur_accent) = current_config.pointer("/theme/ambilight/lastLiveAccentHex") {
        if let Some(dst_amb) = final_theme
            .get_mut("ambilight")
            .and_then(|v| v.as_object_mut())
        {
            dst_amb.insert("lastLiveAccentHex".into(), cur_accent.clone());
        }
    }
    if let Some(cur_cb) = current_config.pointer("/theme/connectButton") {
        if let Some(dst_cb) = final_theme
            .get_mut("connectButton")
            .and_then(|v| v.as_object_mut())
        {
            for key in [
                "customImagePath",
                "connectedImagePath",
                "customSvgPath",
                "history",
                "connectedHistory",
            ] {
                if let Some(val) = cur_cb.get(key) {
                    dst_cb.insert(key.into(), val.clone());
                }
            }
        }
    }

    let mut next_cfg = current_config.clone();
    if let Some(obj) = next_cfg.as_object_mut() {
        obj.insert("uiScale".into(), json!(ui_scale));
        obj.insert("theme".into(), final_theme);
        if let Some(layout) = sanitized_preset.get("layout") {
            obj.insert("layout".into(), layout.clone());
        }
    }

    Ok(next_cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_strips_private_media_and_server_widgets_and_import_preserves_local_paths() {
        let dir = std::env::temp_dir();
        let mut cfg = default_config_value(&dir);
        cfg["theme"]["wallpaper"]["type"] = json!("video");
        cfg["theme"]["wallpaper"]["localPath"] = json!(r"C:\Users\Admin\secret.mp4");
        cfg["theme"]["ambilight"]["lastLiveAccentHex"] = json!("#112233");
        cfg["theme"]["connectButton"]["customImagePath"] = json!(r"C:\Users\Admin\btn.gif");
        cfg["layout"]["profiles"] = json!([{
            "id": "p1",
            "name": "Custom",
            "tabs": {
                "dashboard": {
                    "widgets": [
                        { "id": "w1", "type": "custom-media", "props": { "mediaPath": "C:\\x.png" } },
                        { "id": "w2", "type": "server-pill", "props": { "serverId": "srv-1" } },
                        { "id": "w3", "type": "connect-button", "props": {} }
                    ]
                }
            }
        }]);

        let exported = sanitize_theme_for_export(&cfg);
        assert_eq!(exported["kind"], "wdsk-theme-preset");
        assert!(exported["theme"]["wallpaper"]["localPath"].is_null());
        assert!(exported["theme"]["connectButton"]["customImagePath"].is_null());
        assert!(exported["theme"]["ambilight"]["lastLiveAccentHex"].is_null());
        assert!(exported.get("subscriptions").is_none());
        let widgets = exported["layout"]["profiles"][0]["tabs"]["dashboard"]["widgets"]
            .as_array()
            .unwrap();
        assert_eq!(widgets.len(), 1);
        assert_eq!(widgets[0]["type"], "connect-button");

        let merged = validate_and_merge_theme_preset(exported, &cfg, &dir).unwrap();
        assert_eq!(
            merged["theme"]["wallpaper"]["localPath"],
            r"C:\Users\Admin\secret.mp4"
        );
        assert_eq!(
            merged["theme"]["connectButton"]["customImagePath"],
            r"C:\Users\Admin\btn.gif"
        );
    }
}
