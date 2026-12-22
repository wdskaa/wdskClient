use std::sync::{Arc, Mutex};

use crate::config::store::ConfigStore;
use crate::core::orchestrator::VpnOrchestrator;
use crate::network::guard::NetworkGuardService;
use crate::network::latency::ServerLatencyTester;
use crate::network::routing_sync::RoutingSyncService;
use crate::network::speedtest::SpeedtestService;
use crate::network::telemetry::TelemetryService;
use crate::pipe_client::PipeClient;
use crate::system::game_autoswitch::GameAutoSwitchController;
use crate::system::hotkeys::HotkeyManager;
use crate::system::process_watcher::ProcessWatcher;
use crate::system::zapret_doctor::ZapretDoctorService;

#[derive(Debug, Clone)]
pub struct LiveAccent {
    pub hex: String,
    pub rgb: String,
}

pub struct AppState {
    pub store: Arc<ConfigStore>,
    pub pipe: Arc<PipeClient>,
    pub guard: Arc<NetworkGuardService>,
    pub routing_sync: Arc<RoutingSyncService>,
    pub telemetry: Arc<TelemetryService>,
    pub process_watcher: Arc<ProcessWatcher>,
    pub game_autoswitch: Arc<GameAutoSwitchController>,
    pub orchestrator: Arc<VpnOrchestrator>,
    pub latency_tester: Arc<ServerLatencyTester>,
    pub speedtest: Arc<SpeedtestService>,
    pub zapret_doctor: Arc<ZapretDoctorService>,
    pub hotkeys: Arc<HotkeyManager>,
    pub last_live_accent: Mutex<Option<LiveAccent>>,
}
