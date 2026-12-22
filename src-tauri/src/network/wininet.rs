use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;

use serde::{Deserialize, Serialize};
use windows::core::PWSTR;
use windows::Win32::Networking::WinInet::{
    InternetSetOptionW, INTERNET_OPTION_PER_CONNECTION_OPTION, INTERNET_OPTION_REFRESH,
    INTERNET_OPTION_SETTINGS_CHANGED, INTERNET_PER_CONN_AUTOCONFIG_URL, INTERNET_PER_CONN_FLAGS,
    INTERNET_PER_CONN_OPTIONW, INTERNET_PER_CONN_OPTIONW_0, INTERNET_PER_CONN_OPTION_LISTW,
    INTERNET_PER_CONN_PROXY_BYPASS, INTERNET_PER_CONN_PROXY_SERVER, PROXY_TYPE_AUTO_PROXY_URL,
    PROXY_TYPE_DIRECT, PROXY_TYPE_PROXY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

const INET_SETTINGS_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
const INET_CONNECTIONS_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Internet Settings\Connections";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WinInetRegistryState {
    pub proxy_enable: bool,
    pub proxy_server: Option<String>,
    pub proxy_override: Option<String>,
    pub auto_config_url: Option<String>,
    /// true if `Connections\DefaultConnectionSettings[8]` has bit `0x04` set
    pub auto_config_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinInetProxySpec {
    Direct,
    Pac { pac_url: String },
    Proxy { server: String, bypass: String },
}

impl WinInetProxySpec {
    pub fn signature(&self) -> String {
        match self {
            Self::Direct => "direct".to_string(),
            Self::Pac { pac_url } => format!("pac:{pac_url}"),
            Self::Proxy { server, bypass } => format!("proxy:{server}:{bypass}"),
        }
    }
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Atomically applies Windows WinINet proxy / PAC settings via native `InternetSetOptionW(75)`,
/// notifies WinINet (`SETTINGS_CHANGED` + `REFRESH`), broadcasts `WM_SETTINGCHANGE`, and cleans
/// stale HKCU registry values. Zero PowerShell spawns (< 1 ms).
pub fn apply_wininet_proxy_native(spec: &WinInetProxySpec) -> Result<(), String> {
    let (flags, mut server_w, mut bypass_w, mut pac_w) = match spec {
        WinInetProxySpec::Direct => (PROXY_TYPE_DIRECT, None, None, None),
        WinInetProxySpec::Pac { pac_url } => (
            PROXY_TYPE_DIRECT | PROXY_TYPE_AUTO_PROXY_URL,
            None,
            None,
            Some(to_wide_null(pac_url)),
        ),
        WinInetProxySpec::Proxy { server, bypass } => (
            PROXY_TYPE_DIRECT | PROXY_TYPE_PROXY,
            Some(to_wide_null(server)),
            Some(to_wide_null(bypass)),
            None,
        ),
    };

    let server_ptr = server_w
        .as_mut()
        .map(|v| PWSTR(v.as_mut_ptr()))
        .unwrap_or(PWSTR::null());
    let bypass_ptr = bypass_w
        .as_mut()
        .map(|v| PWSTR(v.as_mut_ptr()))
        .unwrap_or(PWSTR::null());
    let pac_ptr = pac_w
        .as_mut()
        .map(|v| PWSTR(v.as_mut_ptr()))
        .unwrap_or(PWSTR::null());

    let mut options = [
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_FLAGS,
            Value: INTERNET_PER_CONN_OPTIONW_0 { dwValue: flags },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_PROXY_SERVER,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                pszValue: server_ptr,
            },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_PROXY_BYPASS,
            Value: INTERNET_PER_CONN_OPTIONW_0 {
                pszValue: bypass_ptr,
            },
        },
        INTERNET_PER_CONN_OPTIONW {
            dwOption: INTERNET_PER_CONN_AUTOCONFIG_URL,
            Value: INTERNET_PER_CONN_OPTIONW_0 { pszValue: pac_ptr },
        },
    ];

    let mut list = INTERNET_PER_CONN_OPTION_LISTW {
        dwSize: std::mem::size_of::<INTERNET_PER_CONN_OPTION_LISTW>() as u32,
        pszConnection: PWSTR::null(),
        dwOptionCount: options.len() as u32,
        dwOptionError: 0,
        pOptions: options.as_mut_ptr(),
    };

    unsafe {
        InternetSetOptionW(
            None,
            INTERNET_OPTION_PER_CONNECTION_OPTION,
            Some(&mut list as *mut _ as *mut std::ffi::c_void),
            list.dwSize,
        )
        .map_err(|e| format!("InternetSetOptionW(PER_CONNECTION_OPTION) failed: {e}"))?;

        let _ = InternetSetOptionW(None, INTERNET_OPTION_SETTINGS_CHANGED, None, 0);
        let _ = InternetSetOptionW(None, INTERNET_OPTION_REFRESH, None, 0);
    }

    // Keep HKCU Internet Settings tidy (remove stale keys from previous modes)
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey_with_flags(INET_SETTINGS_SUBKEY, KEY_WRITE) {
        match spec {
            WinInetProxySpec::Direct => {
                let _ = key.delete_value("ProxyServer");
                let _ = key.delete_value("AutoConfigURL");
            }
            WinInetProxySpec::Pac { .. } => {
                let _ = key.delete_value("ProxyServer");
            }
            WinInetProxySpec::Proxy { .. } => {
                let _ = key.delete_value("AutoConfigURL");
            }
        }
    }

    broadcast_environment_change();
    Ok(())
}

/// Reads actual Windows WinINet proxy/PAC state from `HKCU\...\Internet Settings`
/// and `Connections\DefaultConnectionSettings[8] & 0x04`.
pub fn read_wininet_proxy_state_native() -> Result<WinInetRegistryState, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey_with_flags(INET_SETTINGS_SUBKEY, KEY_READ)
        .map_err(|e| format!("failed to open HKCU Internet Settings: {e}"))?;

    let proxy_enable = key
        .get_value::<u32, _>("ProxyEnable")
        .map(|v| v != 0)
        .unwrap_or(false);
    let proxy_server = key
        .get_value::<String, _>("ProxyServer")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let proxy_override = key
        .get_value::<String, _>("ProxyOverride")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let auto_config_url = key
        .get_value::<String, _>("AutoConfigURL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let auto_config_enabled = hkcu
        .open_subkey_with_flags(INET_CONNECTIONS_SUBKEY, KEY_READ)
        .ok()
        .and_then(|conn| conn.get_raw_value("DefaultConnectionSettings").ok())
        .map(|raw| {
            if raw.bytes.len() >= 9 {
                (raw.bytes[8] & 0x04) != 0
            } else {
                auto_config_url.is_some()
            }
        })
        .unwrap_or_else(|| auto_config_url.is_some());

    Ok(WinInetRegistryState {
        proxy_enable,
        proxy_server,
        proxy_override,
        auto_config_url,
        auto_config_enabled,
    })
}

/// Removes stale global proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`)
/// from `HKCU\Environment` and broadcasts `WM_SETTINGCHANGE` if anything was removed.
pub fn clean_hkcu_proxy_env_vars() -> Result<bool, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE)
        .map_err(|e| format!("failed to open HKCU\\Environment: {e}"))?;

    let mut changed = false;
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] {
        if key.get_raw_value(name).is_ok() && key.delete_value(name).is_ok() {
            changed = true;
        }
    }

    if changed {
        broadcast_environment_change();
    }
    Ok(changed)
}

pub fn broadcast_environment_change() {
    let env_w = to_wide_null("Environment");
    unsafe {
        let mut _result: usize = 0;
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            windows::Win32::Foundation::WPARAM(0),
            windows::Win32::Foundation::LPARAM(env_w.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            1000,
            Some(&mut _result),
        );
    }
}
