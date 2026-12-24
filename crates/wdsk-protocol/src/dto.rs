use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CoreModeDto {
    Core,
    HappBridge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CoreStateDto {
    Disconnected,
    Connecting,
    Connected,
    Reloading,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TunStackDto {
    Mixed,
    System,
    Gvisor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum TunModeDto {
    #[default]
    Off,
    Scoped,
    FullIntercept,
    FullSystem,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreStatusDto {
    pub state: CoreStateDto,
    pub mode: CoreModeDto,
    pub tun_active: bool,
    #[serde(default)]
    pub tun_mode: TunModeDto,
    #[serde(default)]
    pub dns_guard_active: bool,
    #[serde(default)]
    pub fallback_process_names: Vec<String>,
    pub mixed_port: u16,
    pub clash_api_port: u16,
    pub active_main_server_id: Option<String>,
    pub active_game_server_id: Option<String>,
    pub started_at: Option<u64>,
    pub error: Option<String>,
}

impl Default for CoreStatusDto {
    fn default() -> Self {
        Self {
            state: CoreStateDto::Disconnected,
            mode: CoreModeDto::Core,
            tun_active: false,
            tun_mode: TunModeDto::Off,
            dns_guard_active: false,
            fallback_process_names: Vec::new(),
            mixed_port: 12080,
            clash_api_port: 19090,
            active_main_server_id: None,
            active_game_server_id: None,
            started_at: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreStartSpec {
    pub mode: CoreModeDto,
    pub tun_active: bool,
    #[serde(default)]
    pub tun_mode: TunModeDto,
    #[serde(default)]
    pub enable_dns_guard: bool,
    #[serde(default)]
    pub fallback_process_names: Vec<String>,
    pub tun_stack: TunStackDto,
    pub mixed_port: u16,
    pub clash_api_port: u16,
    pub active_main_server_id: Option<String>,
    pub active_game_server_id: Option<String>,
    /// Declarative sing-box JSON config; service injects its own CSPRNG clash_api.secret.
    pub singbox_config: Value,
    /// Optional Xray JSON config for xray-json server nodes.
    pub xray_config: Option<Value>,
    /// Local loopback ports that xray.exe listens on (for readiness probe).
    #[serde(default)]
    pub xray_bridge_ports: Vec<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum ChromePolicySpec {
    Clear,
    FixedServers {
        proxy_server: String,
        bypass_list: String,
    },
    PacScript {
        pac_url: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZapretStatusDto {
    pub installed: bool,
    pub running: bool,
    pub detected_root_dir: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZapretToggleResultDto {
    pub installed: bool,
    pub running: bool,
    pub detected_root_dir: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZapretStrategyReq {
    pub service_name: String,
    /// Filename only (e.g. `general (ALT).bat`), resolved relative to the existing Zapret service root.
    pub strategy_filename: String,
    pub preserve_game_filter_ports: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanicServiceReportDto {
    pub killed_processes: u32,
    pub dns_flushed: bool,
    pub zapret_restarted: Option<bool>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DpiConflictDto {
    pub pid: u32,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceDiagnosticsDto {
    pub service_version: String,
    pub bin_dir: String,
    pub missing_binaries: Vec<String>,
    pub conflicting_dpi_processes: Vec<DpiConflictDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceLogsBundleDto {
    pub service_log: String,
    pub core_log: String,
    pub truncated: bool,
}
