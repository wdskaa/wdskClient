use std::path::Path;

use winreg::enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_WRITE};
use winreg::RegKey;

const RUN_SUBKEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const VALUE_NAME: &str = "wdskClient";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AutostartAction {
    Noop,
    Set(String),
    Delete,
}

pub fn format_autostart_command(exe: &Path) -> String {
    format!("\"{}\" --minimized", exe.display())
}

pub fn compute_autostart_action(
    enabled: bool,
    current: Option<&str>,
    expected_cmd: &str,
) -> AutostartAction {
    match (enabled, current) {
        (true, Some(cur)) if cur.trim().eq_ignore_ascii_case(expected_cmd.trim()) => {
            AutostartAction::Noop
        }
        (true, _) => AutostartAction::Set(expected_cmd.to_string()),
        (false, None) => AutostartAction::Noop,
        (false, Some(_)) => AutostartAction::Delete,
    }
}

/// Idempotently synchronizes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\wdskClient`
/// with `enabled`. Reads with `KEY_QUERY_VALUE` first and only opens `KEY_WRITE` when an
/// actual change is needed. Returns `Ok(true)` if the registry was modified, `Ok(false)` on noop.
pub fn sync_user_autostart(enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("failed to resolve current exe path: {e}"))?;
    let expected_cmd = format_autostart_command(&exe);

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let current = hkcu
        .open_subkey_with_flags(RUN_SUBKEY, KEY_QUERY_VALUE)
        .ok()
        .and_then(|k| k.get_value::<String, _>(VALUE_NAME).ok());

    let action = compute_autostart_action(enabled, current.as_deref(), &expected_cmd);
    match action {
        AutostartAction::Noop => Ok(false),
        AutostartAction::Set(cmd) => {
            let (key, _) = hkcu
                .create_subkey(RUN_SUBKEY)
                .map_err(|e| format!("failed to open/create HKCU Run key: {e}"))?;
            key.set_value(VALUE_NAME, &cmd)
                .map_err(|e| format!("failed to write HKCU Run value: {e}"))?;
            Ok(true)
        }
        AutostartAction::Delete => {
            let key = hkcu
                .open_subkey_with_flags(RUN_SUBKEY, KEY_WRITE)
                .map_err(|e| format!("failed to open HKCU Run key: {e}"))?;
            let _ = key.delete_value(VALUE_NAME);
            Ok(true)
        }
    }
}

/// Boot/import reconciliation wrapper: in release builds restores missing `HKCU\...\Run`
/// entries after `2.6.x -> 3.0` migration (where NSIS removed the legacy scheduled task).
/// In debug builds, skips writing `target\debug\wdskClient.exe` when `enabled == true`
/// so local development does not clobber a production installation's Run key.
pub fn sync_user_autostart_on_boot(enabled: bool) -> Result<bool, String> {
    #[cfg(debug_assertions)]
    if enabled {
        tracing::debug!("Skipping HKCU Run autostart write in debug build");
        return Ok(false);
    }
    sync_user_autostart(enabled)
}

/// Configures standard-user autostart via `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
/// (replaces elevated `schtasks /RL HIGHEST` from Electron v2.6.x).
pub fn set_user_autostart(enabled: bool) -> Result<bool, String> {
    sync_user_autostart(enabled).map(|_| true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_autostart_command_with_minimized_flag() {
        let cmd = format_autostart_command(Path::new(r"C:\Program Files\wdskClient\wdskClient.exe"));
        assert_eq!(cmd, r#""C:\Program Files\wdskClient\wdskClient.exe" --minimized"#);
    }

    #[test]
    fn computes_idempotent_autostart_actions() {
        let expected = r#""C:\Program Files\wdskClient\wdskClient.exe" --minimized"#;

        // Migration case: flag enabled in config.json, Run key missing after NSIS deleted schtask
        assert_eq!(
            compute_autostart_action(true, None, expected),
            AutostartAction::Set(expected.to_string())
        );

        // Stale path (e.g. moved install dir) -> update
        assert_eq!(
            compute_autostart_action(
                true,
                Some(r#""C:\Users\User\AppData\Local\Programs\wdskClient\wdskClient.exe" --minimized"#),
                expected
            ),
            AutostartAction::Set(expected.to_string())
        );

        // Exact match (case-insensitive on Windows) -> Noop
        assert_eq!(
            compute_autostart_action(
                true,
                Some(r#""c:\program files\wdskclient\wdskclient.exe" --minimized"#),
                expected
            ),
            AutostartAction::Noop
        );

        // Disabled & missing -> Noop
        assert_eq!(
            compute_autostart_action(false, None, expected),
            AutostartAction::Noop
        );

        // Disabled & present -> Delete
        assert_eq!(
            compute_autostart_action(false, Some(expected), expected),
            AutostartAction::Delete
        );
    }
}
