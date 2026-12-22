use crate::dto::ChromePolicySpec;

/// Validates a Windows service name (`^[a-zA-Z0-9._-]{1,64}$`).
pub fn validate_service_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("service name must be 1..=64 characters".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("service name contains disallowed characters".to_string());
    }
    Ok(trimmed)
}

/// Validates a process executable name (e.g. `Telegram.exe`, `RocketLeague.exe`).
pub fn validate_process_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return Err("process name must be 1..=96 characters".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("process name must not contain path separators".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b' '))
    {
        return Err("process name contains disallowed characters".to_string());
    }
    let normalized = if trimmed.to_ascii_lowercase().ends_with(".exe") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.exe")
    };
    Ok(normalized)
}

/// Validates a Zapret strategy `.bat` filename (filename only, no path traversal, starts with `general`).
pub fn validate_zapret_strategy_filename(filename: &str) -> Result<&str, String> {
    let trimmed = filename.trim();
    if trimmed.is_empty() || trimmed.len() > 96 {
        return Err("strategy filename must be 1..=96 characters".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("strategy filename must not contain path separators or traversal".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("general") || !lower.ends_with(".bat") {
        return Err("strategy filename must match general*.bat".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'_' | b'-' | b'.' | b'(' | b')'))
    {
        return Err("strategy filename contains disallowed characters".to_string());
    }
    Ok(trimmed)
}

/// Validates `preserve_game_filter_ports` (e.g. `49152-65535` or `1024-65535,443`).
pub fn validate_port_range_spec(spec: &str) -> Result<&str, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("port range spec must be 1..=64 characters".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'-' | b','))
    {
        return Err("port range spec must contain only digits, '-' and ','".to_string());
    }
    Ok(trimmed)
}

/// Validates Chrome HKLM policy spec so only local loopback proxy/PAC targets are ever written.
pub fn validate_chrome_policy(spec: &ChromePolicySpec) -> Result<(), String> {
    match spec {
        ChromePolicySpec::Clear => Ok(()),
        ChromePolicySpec::FixedServers {
            proxy_server,
            bypass_list,
        } => {
            let port_str = proxy_server
                .strip_prefix("127.0.0.1:")
                .ok_or_else(|| "proxy_server must start with 127.0.0.1:".to_string())?;
            let port: u16 = port_str
                .parse()
                .map_err(|_| "proxy_server port is invalid".to_string())?;
            if port == 0 {
                return Err("proxy_server port must be >= 1".to_string());
            }
            if bypass_list.len() > 4096 || bypass_list.contains('\0') {
                return Err("bypass_list is invalid".to_string());
            }
            Ok(())
        }
        ChromePolicySpec::PacScript { pac_url } => {
            let rest = pac_url
                .strip_prefix("http://127.0.0.1:")
                .ok_or_else(|| "pac_url must start with http://127.0.0.1:".to_string())?;
            let (port_str, path) = rest
                .split_once('/')
                .ok_or_else(|| "pac_url missing path".to_string())?;
            let port: u16 = port_str
                .parse()
                .map_err(|_| "pac_url port is invalid".to_string())?;
            if port == 0 {
                return Err("pac_url port must be >= 1".to_string());
            }
            if !path.starts_with("proxy.pac") || pac_url.len() > 256 || pac_url.contains('\0') {
                return Err("pac_url path must start with /proxy.pac".to_string());
            }
            Ok(())
        }
    }
}

/// Normalizes a Windows path for case-insensitive comparison:
/// strips `\\?\` verbatim prefix and lowercases (Unicode-aware).
pub fn normalize_windows_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix(r"\\?\")
        .unwrap_or(trimmed);
    stripped.to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_service_names() {
        assert!(validate_service_name("zapret").is_ok());
        assert!(validate_service_name("wdsk-service_1.0").is_ok());
        assert!(validate_service_name("").is_err());
        assert!(validate_service_name("zapret & calc").is_err());
        assert!(validate_service_name(r"..\zapret").is_err());
    }

    #[test]
    fn validates_strategy_filenames() {
        assert!(validate_zapret_strategy_filename("general.bat").is_ok());
        assert!(validate_zapret_strategy_filename("general (ALT2).bat").is_ok());
        assert!(validate_zapret_strategy_filename(r"..\general.bat").is_err());
        assert!(validate_zapret_strategy_filename("general.bat & calc").is_err());
        assert!(validate_zapret_strategy_filename("evil.bat").is_err());
        assert!(validate_zapret_strategy_filename("general.exe").is_err());
    }

    #[test]
    fn validates_chrome_policies() {
        assert!(validate_chrome_policy(&ChromePolicySpec::Clear).is_ok());
        assert!(validate_chrome_policy(&ChromePolicySpec::FixedServers {
            proxy_server: "127.0.0.1:12080".into(),
            bypass_list: "localhost;127.0.0.1;<local>".into(),
        })
        .is_ok());
        assert!(validate_chrome_policy(&ChromePolicySpec::FixedServers {
            proxy_server: "192.168.1.1:8080".into(),
            bypass_list: "".into(),
        })
        .is_err());
        assert!(validate_chrome_policy(&ChromePolicySpec::PacScript {
            pac_url: "http://127.0.0.1:12081/proxy.pac?v=3".into(),
        })
        .is_ok());
        assert!(validate_chrome_policy(&ChromePolicySpec::PacScript {
            pac_url: "https://evil.example/proxy.pac".into(),
        })
        .is_err());
    }

    #[test]
    fn normalizes_windows_paths() {
        assert_eq!(
            normalize_windows_path(r"\\?\C:\Program Files\wdskClient\wdskClient.exe"),
            r"c:\program files\wdskclient\wdskclient.exe"
        );
    }
}
