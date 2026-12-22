use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
use winreg::RegKey;

const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE_NAME: &str = "wdskClient";

/// Configures standard-user autostart via `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
/// (replaces elevated `schtasks /RL HIGHEST` from Electron v2.6.x).
pub fn set_user_autostart(enabled: bool) -> Result<bool, String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey_with_flags(RUN_SUBKEY, KEY_WRITE)
        .map_err(|e| format!("failed to open HKCU Run key: {e}"))?;

    if !enabled {
        let _ = key.delete_value(VALUE_NAME);
        return Ok(true);
    }

    let exe = std::env::current_exe()
        .map_err(|e| format!("failed to resolve current exe path: {e}"))?;
    let cmd = format!("\"{}\" --minimized", exe.display());
    key.set_value(VALUE_NAME, &cmd)
        .map_err(|e| format!("failed to write HKCU Run value: {e}"))?;
    Ok(true)
}
