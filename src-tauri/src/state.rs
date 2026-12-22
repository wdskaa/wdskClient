use std::sync::{Arc, Mutex};

use crate::config::store::ConfigStore;
use crate::network::guard::NetworkGuardService;
use crate::pipe_client::PipeClient;

#[derive(Debug, Clone)]
pub struct LiveAccent {
    pub hex: String,
    pub rgb: String,
}

pub struct AppState {
    pub store: ConfigStore,
    pub pipe: Arc<PipeClient>,
    pub guard: Arc<NetworkGuardService>,
    pub last_live_accent: Mutex<Option<LiveAccent>>,
}
