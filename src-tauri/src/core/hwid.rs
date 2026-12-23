use std::path::Path;
use std::sync::OnceLock;

use rand::RngCore;
use sha2::{Digest, Sha256};
use winreg::enums::HKEY_LOCAL_MACHINE;
use winreg::RegKey;

const HWID_DOMAIN_PREFIX: &str = "wdskClient:hwid:v1:";
const FALLBACK_HWID_FILE: &str = "device_hwid";

#[derive(Debug, Clone)]
pub struct DeviceHwidProfile {
    pub hwid: String,
    pub device_os: &'static str,
    pub ver_os: String,
    pub device_model: &'static str,
    pub app_version: &'static str,
}

static HWID_CACHE: OnceLock<DeviceHwidProfile> = OnceLock::new();

fn hash_hwid(raw_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(HWID_DOMAIN_PREFIX.as_bytes());
    hasher.update(raw_id.trim().to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(32);
    for b in &digest[..16] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn read_windows_machine_guid() -> Option<String> {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let key = hklm
        .open_subkey("SOFTWARE\\Microsoft\\Cryptography")
        .ok()?;
    let guid: String = key.get_value("MachineGuid").ok()?;
    let trimmed = guid.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn read_windows_os_version() -> String {
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(key) = hklm.open_subkey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion") else {
        return "11".to_string();
    };
    let build_str: Option<String> = key.get_value("CurrentBuildNumber").ok();
    if let Some(build) = build_str.and_then(|s| s.trim().parse::<u32>().ok()) {
        if build >= 22000 {
            return format!("11 (10.0.{build})");
        }
        if build > 0 {
            return format!("10 (10.0.{build})");
        }
    }
    "11".to_string()
}

fn read_or_create_fallback_id(data_dir: Option<&Path>) -> String {
    if let Some(dir) = data_dir {
        let path = dir.join(FALLBACK_HWID_FILE);
        if let Ok(existing) = std::fs::read_to_string(&path) {
            let trimmed = existing.trim();
            if trimmed.len() >= 16 {
                return trimmed.to_string();
            }
        }
        let mut bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut bytes);
        let mut generated = String::with_capacity(32);
        for b in bytes {
            use std::fmt::Write;
            let _ = write!(&mut generated, "{b:02x}");
        }
        let _ = std::fs::create_dir_all(dir);
        let _ = std::fs::write(&path, &generated);
        return generated;
    }

    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut generated = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut generated, "{b:02x}");
    }
    generated
}

fn build_profile_with_stability(data_dir: Option<&Path>) -> (DeviceHwidProfile, bool) {
    let (raw_id, stable) = if let Some(guid) = read_windows_machine_guid() {
        (guid, true)
    } else {
        (read_or_create_fallback_id(data_dir), data_dir.is_some())
    };
    let profile = DeviceHwidProfile {
        hwid: hash_hwid(&raw_id),
        device_os: "Windows",
        ver_os: read_windows_os_version(),
        device_model: "Windows PC",
        app_version: env!("CARGO_PKG_VERSION"),
    };
    (profile, stable)
}

pub fn get_hwid_profile(data_dir: Option<&Path>) -> DeviceHwidProfile {
    if let Some(cached) = HWID_CACHE.get() {
        return cached.clone();
    }
    let (profile, stable) = build_profile_with_stability(data_dir);
    if stable {
        return HWID_CACHE.get_or_init(|| profile).clone();
    }
    profile
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_hwid_is_deterministic_32_char_lowercase_hex() {
        let a = hash_hwid("ABCDEF-1234-5678");
        let b = hash_hwid("  abcdef-1234-5678 \n");
        assert_eq!(a, b);
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    #[test]
    fn profile_is_cached_and_valid() {
        let p1 = get_hwid_profile(None);
        let p2 = get_hwid_profile(None);
        assert_eq!(p1.hwid, p2.hwid);
        assert_eq!(p1.hwid.len(), 32);
        assert_eq!(p1.device_os, "Windows");
        assert_eq!(p1.device_model, "Windows PC");
    }
}
