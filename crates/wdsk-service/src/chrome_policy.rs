use wdsk_protocol::dto::ChromePolicySpec;
use wdsk_protocol::validation::validate_chrome_policy;
use winreg::enums::HKEY_LOCAL_MACHINE;
use winreg::RegKey;

const CHROME_POLICY_SUBKEY: &str = r"SOFTWARE\Policies\Google\Chrome";

/// Synchronizes `HKLM\SOFTWARE\Policies\Google\Chrome` strictly for local loopback targets
/// (used only when `guardMode === 'takeover'` and `syncChromePolicies === true`).
pub fn sync_hklm_chrome_policies(spec: &ChromePolicySpec) -> Result<(), String> {
    validate_chrome_policy(spec)?;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let (key, _) = hklm
        .create_subkey(CHROME_POLICY_SUBKEY)
        .map_err(|e| format!("failed to open HKLM Chrome policy key: {e}"))?;

    key.set_value("QuicAllowed", &0u32)
        .map_err(|e| format!("failed to set QuicAllowed: {e}"))?;

    match spec {
        ChromePolicySpec::Clear => {
            let _ = key.delete_value("ProxyMode");
            let _ = key.delete_value("ProxyServer");
            let _ = key.delete_value("ProxyBypassList");
            let _ = key.delete_value("ProxyPacUrl");
        }
        ChromePolicySpec::FixedServers {
            proxy_server,
            bypass_list,
        } => {
            key.set_value("ProxyMode", &"fixed_servers")
                .map_err(|e| format!("failed to set ProxyMode: {e}"))?;
            key.set_value("ProxyServer", proxy_server)
                .map_err(|e| format!("failed to set ProxyServer: {e}"))?;
            key.set_value("ProxyBypassList", bypass_list)
                .map_err(|e| format!("failed to set ProxyBypassList: {e}"))?;
            let _ = key.delete_value("ProxyPacUrl");
        }
        ChromePolicySpec::PacScript { pac_url } => {
            key.set_value("ProxyMode", &"pac_script")
                .map_err(|e| format!("failed to set ProxyMode: {e}"))?;
            key.set_value("ProxyPacUrl", pac_url)
                .map_err(|e| format!("failed to set ProxyPacUrl: {e}"))?;
            let _ = key.delete_value("ProxyServer");
            let _ = key.delete_value("ProxyBypassList");
        }
    }

    Ok(())
}
