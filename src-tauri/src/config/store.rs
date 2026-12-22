use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tracing::{info, warn};

use crate::config::sanitizer::{
    deep_merge, default_config_value, sanitize_and_migrate_loaded_config, strip_forbidden_keys,
    validate_config_patch,
};

struct StoreInner {
    config: Value,
    servers: Vec<Value>,
    speed_history: Vec<Value>,
}

/// Manages `%APPDATA%\wdskClient\{config.json, servers.json, speedtest-history.json}`
/// with 100% compatibility for v2.6.x configs, atomic writes, and `.corrupt.<ts>.bak` recovery.
pub struct ConfigStore {
    data_dir: PathBuf,
    config_path: PathBuf,
    servers_path: PathBuf,
    history_path: PathBuf,
    inner: Mutex<StoreInner>,
}

impl ConfigStore {
    pub fn default_data_dir() -> PathBuf {
        let app_data = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::temp_dir().join("wdskClient-appdata"));
        app_data.join("wdskClient")
    }

    pub fn open(data_dir: PathBuf) -> std::io::Result<Self> {
        std::fs::create_dir_all(&data_dir)?;
        let config_path = data_dir.join("config.json");
        let servers_path = data_dir.join("servers.json");
        let history_path = data_dir.join("speedtest-history.json");

        let config = Self::load_or_init_config(&data_dir, &config_path)?;
        let servers = Self::load_json_array(&servers_path);
        let speed_history = Self::load_json_array(&history_path);

        Ok(Self {
            data_dir,
            config_path,
            servers_path,
            history_path,
            inner: Mutex::new(StoreInner {
                config,
                servers,
                speed_history,
            }),
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn get_config(&self) -> Value {
        self.inner
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_else(|_| default_config_value(&self.data_dir))
    }

    pub fn patch_config(&self, mut patch: Value) -> Result<Value, String> {
        validate_config_patch(&patch)?;
        strip_forbidden_keys(&mut patch);

        // Hold lock across atomic write so concurrent patches never reorder on disk
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "config store lock poisoned".to_string())?;
        let mut candidate = guard.config.clone();
        deep_merge(&mut candidate, &patch);
        if let Some(sc) = patch.get("serverCustomizations") {
            if sc.is_object() {
                if let Some(obj) = candidate.as_object_mut() {
                    obj.insert("serverCustomizations".to_string(), sc.clone());
                }
            }
        }
        atomic_write_json(&self.config_path, &candidate)
            .map_err(|e| format!("failed to persist config.json: {e}"))?;
        guard.config = candidate.clone();
        Ok(candidate)
    }

    pub fn import_config(&self, raw_imported: Value) -> Result<Value, String> {
        validate_config_patch(&raw_imported)?;
        let Some(obj) = raw_imported.as_object() else {
            return Err("imported config must be a JSON object".to_string());
        };
        const KNOWN_TOP_KEYS: &[&str] = &[
            "schemaVersion",
            "mode",
            "network",
            "zapret",
            "theme",
            "layout",
            "subscriptions",
            "domainRules",
            "appTunRules",
            "gameRules",
            "hotkeys",
            "gameHud",
        ];
        if !KNOWN_TOP_KEYS.iter().any(|k| obj.contains_key(*k)) {
            return Err("imported JSON does not look like a wdskClient config".to_string());
        }
        let (sanitized, _repaired) = sanitize_and_migrate_loaded_config(raw_imported, &self.data_dir);
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "config store lock poisoned".to_string())?;
        atomic_write_json(&self.config_path, &sanitized)
            .map_err(|e| format!("failed to persist imported config.json: {e}"))?;
        guard.config = sanitized.clone();
        Ok(sanitized)
    }

    pub fn get_servers(&self) -> Vec<Value> {
        self.inner
            .lock()
            .map(|g| g.servers.clone())
            .unwrap_or_default()
    }

    pub fn set_servers(&self, servers: Vec<Value>) -> std::io::Result<Vec<Value>> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| std::io::Error::other("config store lock poisoned"))?;
        atomic_write_json(&self.servers_path, &Value::Array(servers.clone()))?;
        guard.servers = servers.clone();
        Ok(servers)
    }

    pub fn get_speed_history(&self) -> Vec<Value> {
        self.inner
            .lock()
            .map(|g| g.speed_history.clone())
            .unwrap_or_default()
    }

    pub fn clear_speed_history(&self) -> std::io::Result<()> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| std::io::Error::other("config store lock poisoned"))?;
        atomic_write_json(&self.history_path, &Value::Array(vec![]))?;
        guard.speed_history.clear();
        Ok(())
    }

    pub fn append_speed_history(&self, item: Value) -> std::io::Result<Vec<Value>> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| std::io::Error::other("config store lock poisoned"))?;
        guard.speed_history.insert(0, item);
        guard.speed_history.truncate(50);
        atomic_write_json(&self.history_path, &Value::Array(guard.speed_history.clone()))?;
        Ok(guard.speed_history.clone())
    }

    fn load_or_init_config(data_dir: &Path, config_path: &Path) -> std::io::Result<Value> {
        if !config_path.exists() {
            let fresh = default_config_value(data_dir);
            atomic_write_json(config_path, &fresh)?;
            return Ok(fresh);
        }

        let raw_text = match std::fs::read_to_string(config_path) {
            Ok(s) => s,
            Err(err) => {
                warn!("Failed to read config.json ({err}); backing up and resetting to defaults");
                backup_corrupt_file(config_path);
                let fresh = default_config_value(data_dir);
                atomic_write_json(config_path, &fresh)?;
                return Ok(fresh);
            }
        };

        let parsed: Value = match serde_json::from_str::<Value>(&raw_text) {
            Ok(v) if v.is_object() => v,
            _ => {
                warn!("Corrupted config.json detected; creating .corrupt.bak and restoring defaults");
                backup_corrupt_file(config_path);
                let fresh = default_config_value(data_dir);
                atomic_write_json(config_path, &fresh)?;
                return Ok(fresh);
            }
        };

        let (sanitized, repaired) = sanitize_and_migrate_loaded_config(parsed, data_dir);
        if !repaired.is_empty() {
            info!("Sanitized config fields on load: {:?}", repaired);
            atomic_write_json(config_path, &sanitized)?;
        }
        Ok(sanitized)
    }

    fn load_json_array(path: &Path) -> Vec<Value> {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Vec::new();
        };
        match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Array(arr)) => arr,
            _ => Vec::new(),
        }
    }
}

fn backup_corrupt_file(path: &Path) {
    if !path.exists() {
        return;
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let bak = path.with_extension(format!("json.corrupt.{ts}.bak"));
    let _ = std::fs::copy(path, bak);
}

/// Atomically writes JSON to `target_path` via a uniquely named `create_new` temp file + `sync_all` + `rename`.
pub fn atomic_write_json(target_path: &Path, value: &Value) -> std::io::Result<()> {
    let parent = target_path
        .parent()
        .ok_or_else(|| std::io::Error::other("config path has no parent"))?;
    std::fs::create_dir_all(parent)?;

    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| std::io::Error::other(format!("JSON serialize failed: {e}")))?;

    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".{}.{}.{}.tmp",
        target_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("config"),
        pid,
        nanos
    );
    let tmp_path = parent.join(tmp_name);

    {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }

    if let Err(err) = std::fs::rename(&tmp_path, target_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn temp_store_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wdsk_cfg_test_{tag}_{}_{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn migrates_v261_fixture_preserving_profiles_rules_and_repairing_bad_fields() {
        let dir = temp_store_dir("v261");
        let fixture = json!({
            "schemaVersion": 1,
            "mode": "core",
            "activeMainServerId": "srv-de-1",
            "uiScale": 1.15,
            "layout": {
                "layoutVersion": 4,
                "activeProfileId": "custom-neon",
                "profiles": [
                    { "id": "custom-neon", "name": "My Neon Layout", "pages": {} }
                ]
            },
            "network": {
                "routingMode": "hybrid",
                "mixedPort": "not-a-number",
                "clashApiPort": 19090,
                "tunMtu": 1400,
                "guardMode": "coexist"
            },
            "zapret": {
                "rootDir": "C:\\zapret",
                "serviceName": "zapret & calc",
                "activeStrategyFile": "general (ALT2).bat"
            },
            "theme": {
                "connectButton": {
                    "shape": "custom",
                    "customSvgPath": "C:\\icons\\orb.svg",
                    "customImagePath": null
                }
            },
            "subscriptions": [
                { "id": "sub-1", "name": "Main Sub", "url": "https://example.com/sub" }
            ],
            "domainRules": [
                { "id": "r-1", "pattern": "claude.ai", "matchType": "domain_suffix", "action": "vpn", "enabled": true, "syncToZapret": false }
            ],
            "__proto__": { "polluted": true }
        });
        std::fs::write(
            dir.join("config.json"),
            serde_json::to_string_pretty(&fixture).unwrap(),
        )
        .unwrap();

        let store = ConfigStore::open(dir.clone()).unwrap();
        let cfg = store.get_config();

        // User data preserved
        assert_eq!(cfg["activeMainServerId"], "srv-de-1");
        assert_eq!(cfg["layout"]["activeProfileId"], "custom-neon");
        assert_eq!(cfg["layout"]["profiles"][0]["name"], "My Neon Layout");
        assert_eq!(cfg["subscriptions"][0]["id"], "sub-1");
        assert_eq!(cfg["domainRules"][0]["pattern"], "claude.ai");

        // Legacy migrations applied
        assert_eq!(cfg["onboardingCompleted"], true);
        assert_eq!(cfg["theme"]["connectButton"]["shape"], "circle");
        assert_eq!(
            cfg["theme"]["connectButton"]["customImagePath"],
            "C:\\icons\\orb.svg"
        );

        // Corrupted fields repaired back to defaults without losing valid data
        assert_eq!(cfg["network"]["mixedPort"], 12080);
        assert_eq!(cfg["network"]["tunMtu"], 1400);
        assert_eq!(cfg["zapret"]["serviceName"], "zapret");
        assert!(cfg.get("__proto__").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_patches_and_backs_up_corrupt_config() {
        let dir = temp_store_dir("invalid");
        std::fs::write(dir.join("config.json"), "{ broken json !!!").unwrap();

        let store = ConfigStore::open(dir.clone()).unwrap();
        // Backup file must exist
        let has_bak = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains(".corrupt."));
        assert!(has_bak, "corrupt config.json must be backed up");

        // Reject out-of-range port
        assert!(store
            .patch_config(json!({ "network": { "mixedPort": 99999 } }))
            .is_err());
        // Reject UNC path
        assert!(store
            .patch_config(json!({ "network": { "happExePath": r"\\evil\share\happ.exe" } }))
            .is_err());
        // Reject invalid Zapret service name
        assert!(store
            .patch_config(json!({ "zapret": { "serviceName": "bad;cmd" } }))
            .is_err());
        // Valid patch persists atomically
        let updated = store
            .patch_config(json!({ "uiScale": 1.25, "network": { "mixedPort": 12085 } }))
            .unwrap();
        assert_eq!(updated["uiScale"], 1.25);
        assert_eq!(updated["network"]["mixedPort"], 12085);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn preserves_v26_custom_wallpaper_and_connect_button_media_paths() {
        let dir = temp_store_dir("v26_media");
        let fixture = json!({
            "schemaVersion": 1,
            "mode": "core",
            "onboardingCompleted": true,
            "theme": {
                "wallpaper": {
                    "type": "video",
                    "localPath": r"C:\Users\Админ\Мои обои\cyber city 4K.mp4",
                    "dualModeEnabled": true,
                    "connectedType": "gif",
                    "connectedLocalPath": r"D:\Media (2026)\connected #1.gif",
                    "history": [
                        { "path": r"C:\Users\Админ\Мои обои\cyber city 4K.mp4", "type": "video" }
                    ],
                    "connectedHistory": [
                        { "path": r"D:\Media (2026)\connected #1.gif", "type": "gif" }
                    ],
                    "dimOpacity": 0.42,
                    "blurPx": 4,
                    "pauseWhenHidden": true
                },
                "connectButton": {
                    "shape": "circle",
                    "customSvgPath": null,
                    "customImagePath": r"C:\Users\Админ\Картинки\кнопка + анимация.gif",
                    "dualModeEnabled": true,
                    "connectedImagePath": r"C:\Users\Админ\Картинки\активная кнопка.png",
                    "history": [r"C:\Users\Админ\Картинки\кнопка + анимация.gif"],
                    "connectedHistory": [r"C:\Users\Админ\Картинки\активная кнопка.png"],
                    "customImagePulseAutoColor": true,
                    "neonGlow": true,
                    "pulseRing": true
                }
            }
        });
        std::fs::write(
            dir.join("config.json"),
            serde_json::to_string_pretty(&fixture).unwrap(),
        )
        .unwrap();

        let store = ConfigStore::open(dir.clone()).unwrap();
        let cfg = store.get_config();

        assert_eq!(cfg["theme"]["wallpaper"]["type"], "video");
        assert_eq!(
            cfg["theme"]["wallpaper"]["localPath"],
            r"C:\Users\Админ\Мои обои\cyber city 4K.mp4"
        );
        assert_eq!(cfg["theme"]["wallpaper"]["dualModeEnabled"], true);
        assert_eq!(cfg["theme"]["wallpaper"]["connectedType"], "gif");
        assert_eq!(
            cfg["theme"]["wallpaper"]["connectedLocalPath"],
            r"D:\Media (2026)\connected #1.gif"
        );
        assert_eq!(
            cfg["theme"]["connectButton"]["customImagePath"],
            r"C:\Users\Админ\Картинки\кнопка + анимация.gif"
        );
        assert_eq!(
            cfg["theme"]["connectButton"]["connectedImagePath"],
            r"C:\Users\Админ\Картинки\активная кнопка.png"
        );

        // Patching media paths with spaces/Cyrillic must also pass strict validation
        let patched = store
            .patch_config(json!({
                "theme": {
                    "wallpaper": {
                        "localPath": r"C:\Users\Админ\Новые обои\bg.webp"
                    },
                    "connectButton": {
                        "customImagePath": r"C:\Users\Админ\Иконки\btn.gif"
                    }
                }
            }))
            .unwrap();
        assert_eq!(
            patched["theme"]["wallpaper"]["localPath"],
            r"C:\Users\Админ\Новые обои\bg.webp"
        );
        assert_eq!(
            patched["theme"]["connectButton"]["customImagePath"],
            r"C:\Users\Админ\Иконки\btn.gif"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
