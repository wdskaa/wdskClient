use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tracing::{error, info, warn};

use crate::network::wininet::{
    apply_wininet_proxy_native, clean_hkcu_proxy_env_vars, read_wininet_proxy_state_native,
    WinInetProxySpec, WinInetRegistryState,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedNetworkGuardState {
    pub version: u8,
    pub mode: String, // "proxy" | "pac"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pac_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bypass: Option<String>,
    pub applied_at: u64,
    pub previous: Option<WinInetRegistryState>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardEnforceResult {
    pub win_inet_clean: bool,
    pub env_clean: bool,
    pub legacy_guard_killed: bool,
}

#[derive(Debug, Clone)]
pub struct GuardEnforceInput {
    pub routing_mode: String,
    pub guard_mode: String,
    pub configured_port: u16,
    pub active_port: u16,
    pub is_connected: bool,
    pub pac_url: Option<String>,
    pub bypass_string: String,
    pub force: bool,
    pub reset_to_direct: bool,
}

/// Abstraction over OS WinINet + state persistence for deterministic unit testing
/// (especially proving fail-closed behavior when `write_persisted_state` fails).
pub trait GuardBackend: Send + Sync {
    fn read_wininet(&self) -> Result<WinInetRegistryState, String>;
    fn apply_wininet(&self, spec: &WinInetProxySpec) -> Result<(), String>;
    fn clean_env(&self) -> Result<bool, String>;
    fn write_state(&self, path: &Path, state: &PersistedNetworkGuardState) -> std::io::Result<()>;
    fn read_state(&self, path: &Path) -> (bool, Option<PersistedNetworkGuardState>);
    fn remove_state(&self, path: &Path);
}

pub struct NativeGuardBackend;

impl GuardBackend for NativeGuardBackend {
    fn read_wininet(&self) -> Result<WinInetRegistryState, String> {
        read_wininet_proxy_state_native()
    }

    fn apply_wininet(&self, spec: &WinInetProxySpec) -> Result<(), String> {
        apply_wininet_proxy_native(spec)
    }

    fn clean_env(&self) -> Result<bool, String> {
        clean_hkcu_proxy_env_vars()
    }

    fn write_state(&self, path: &Path, state: &PersistedNetworkGuardState) -> std::io::Result<()> {
        let parent = path
            .parent()
            .ok_or_else(|| std::io::Error::other("state path has no parent"))?;
        std::fs::create_dir_all(parent)?;
        let bytes = serde_json::to_vec_pretty(state)
            .map_err(|e| std::io::Error::other(format!("serialize guard state failed: {e}")))?;

        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_path = parent.join(format!(".network-guard-state.{pid}.{nanos}.tmp"));
        {
            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        if let Err(err) = std::fs::rename(&tmp_path, path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(err);
        }
        Ok(())
    }

    fn read_state(&self, path: &Path) -> (bool, Option<PersistedNetworkGuardState>) {
        if !path.exists() {
            return (false, None);
        }
        let Ok(raw) = std::fs::read_to_string(path) else {
            return (true, None);
        };
        let parsed = serde_json::from_str::<PersistedNetworkGuardState>(&raw)
            .ok()
            .filter(|s| {
                s.version == 1
                    && ((s.mode == "proxy"
                        && s.server.as_deref().map(|v| !v.trim().is_empty()).unwrap_or(false))
                        || (s.mode == "pac"
                            && s.pac_url
                                .as_deref()
                                .map(|v| !v.trim().is_empty())
                                .unwrap_or(false)))
            });
        (true, parsed)
    }

    fn remove_state(&self, path: &Path) {
        let _ = std::fs::remove_file(path);
    }
}

struct GuardInner {
    system_proxy_applied: bool,
    hybrid_pac_applied: bool,
    last_applied_signature: String,
    startup_reconciled: bool,
    startup_reconcile_attempts: u8,
    persisted_state: Option<PersistedNetworkGuardState>,
}

/// Fail-closed user-space NetworkGuard:
/// - Write-Ahead persistence of `network-guard-state.json` BEFORE mutating WinINet.
/// - If persisting backup state fails, WinINet is NEVER mutated (returns `win_inet_clean: false`).
/// - Preserves foreign user proxies (Happ, Clash, corporate) and recovers stale wdsk settings after crash/taskkill.
pub struct NetworkGuardService<B: GuardBackend = NativeGuardBackend> {
    state_path: PathBuf,
    backend: B,
    inner: Mutex<GuardInner>,
}

impl NetworkGuardService<NativeGuardBackend> {
    pub fn new(data_dir: &Path) -> Self {
        Self::with_backend(data_dir, NativeGuardBackend)
    }
}

impl<B: GuardBackend> NetworkGuardService<B> {
    pub fn with_backend(data_dir: &Path, backend: B) -> Self {
        Self {
            state_path: data_dir.join("network-guard-state.json"),
            backend,
            inner: Mutex::new(GuardInner {
                system_proxy_applied: false,
                hybrid_pac_applied: false,
                last_applied_signature: String::new(),
                startup_reconciled: false,
                startup_reconcile_attempts: 0,
                persisted_state: None,
            }),
        }
    }

    pub fn enforce_once(&self, input: &GuardEnforceInput) -> GuardEnforceResult {
        let Ok(mut st) = self.inner.lock() else {
            return GuardEnforceResult {
                win_inet_clean: false,
                env_clean: false,
                legacy_guard_killed: false,
            };
        };

        let want_system_proxy = input.is_connected && input.routing_mode == "system-proxy";
        let want_hybrid_pac = input.is_connected
            && input.routing_mode == "hybrid"
            && input
                .pac_url
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);

        let configured_port = if input.configured_port > 0 {
            input.configured_port
        } else {
            12080
        };
        let port = if input.active_port > 0 {
            input.active_port
        } else {
            configured_port
        };

        let mut wininet_already_handled = false;
        let mut startup_wininet_ok = true;

        // 1) One-time startup reconciliation (recovers stale WinINet left behind after crash / taskkill /F)
        if !st.startup_reconciled {
            let (file_exists, disk_state) = self.backend.read_state(&self.state_path);
            if want_system_proxy || want_hybrid_pac {
                if let Some(ds) = disk_state {
                    st.persisted_state = Some(ds);
                }
                st.startup_reconciled = true;
            } else {
                match self.backend.read_wininet() {
                    Err(err) => {
                        warn!("Startup WinINet read failed ({err}); skipping mutation");
                        st.startup_reconcile_attempts =
                            st.startup_reconcile_attempts.saturating_add(1);
                        if st.startup_reconcile_attempts >= 2 {
                            st.startup_reconciled = true;
                        }
                        if !input.force && input.guard_mode != "takeover" {
                            return GuardEnforceResult {
                                win_inet_clean: false,
                                env_clean: true,
                                legacy_guard_killed: false,
                            };
                        }
                    }
                    Ok(reg) => {
                        st.startup_reconciled = true;
                        let owned =
                            is_wdsk_owned_wininet(&reg, disk_state.as_ref(), configured_port);
                        if owned {
                            let restore_spec = if input.reset_to_direct {
                                WinInetProxySpec::Direct
                            } else {
                                previous_state_to_proxy_spec(
                                    disk_state.as_ref().and_then(|d| d.previous.as_ref()),
                                    configured_port,
                                )
                            };
                            let ok = self.backend.apply_wininet(&restore_spec).is_ok();
                            startup_wininet_ok = ok;
                            wininet_already_handled = true;
                            if ok {
                                self.backend.remove_state(&self.state_path);
                                st.persisted_state = None;
                                st.last_applied_signature = restore_spec.signature();
                                st.system_proxy_applied = false;
                                st.hybrid_pac_applied = false;
                            } else {
                                st.persisted_state = disk_state;
                            }
                            if !input.force && input.guard_mode != "takeover" {
                                return GuardEnforceResult {
                                    win_inet_clean: ok,
                                    env_clean: true,
                                    legacy_guard_killed: false,
                                };
                            }
                        } else {
                            if file_exists {
                                self.backend.remove_state(&self.state_path);
                                st.persisted_state = None;
                            }
                            if !input.force && input.guard_mode != "takeover" {
                                return GuardEnforceResult {
                                    win_inet_clean: true,
                                    env_clean: true,
                                    legacy_guard_killed: false,
                                };
                            }
                        }
                    }
                }
            }
        }

        // 2) Idle fast-path: 0 OS calls when VPN is off in coexist/disabled mode
        if !input.force
            && input.guard_mode != "takeover"
            && !want_system_proxy
            && !want_hybrid_pac
            && !st.system_proxy_applied
            && !st.hybrid_pac_applied
            && st.persisted_state.is_none()
        {
            return GuardEnforceResult {
                win_inet_clean: true,
                env_clean: true,
                legacy_guard_killed: false,
            };
        }

        let target_spec = if want_system_proxy {
            WinInetProxySpec::Proxy {
                server: format!("127.0.0.1:{port}"),
                bypass: input.bypass_string.clone(),
            }
        } else if want_hybrid_pac {
            WinInetProxySpec::Pac {
                pac_url: input.pac_url.clone().unwrap_or_default(),
            }
        } else if input.reset_to_direct {
            WinInetProxySpec::Direct
        } else {
            previous_state_to_proxy_spec(
                st.persisted_state.as_ref().and_then(|p| p.previous.as_ref()),
                configured_port,
            )
        };
        let signature = target_spec.signature();

        let mut wininet_ok = startup_wininet_ok;
        if !wininet_already_handled {
            let has_wdsk_state =
                st.system_proxy_applied || st.hybrid_pac_applied || st.persisted_state.is_some();
            let allow_off_reset =
                input.reset_to_direct || input.guard_mode == "takeover" || has_wdsk_state;

            let needs_apply = if want_system_proxy || want_hybrid_pac {
                input.force || signature != st.last_applied_signature
            } else {
                allow_off_reset
                    && (input.force
                        || signature != st.last_applied_signature
                        || st.persisted_state.is_some())
            };

            if needs_apply {
                if want_system_proxy || want_hybrid_pac {
                    let prev_persisted = st
                        .persisted_state
                        .clone()
                        .or_else(|| self.backend.read_state(&self.state_path).1);
                    let previous_foreign = match &prev_persisted {
                        Some(p) => p.previous.clone(),
                        None => match self.backend.read_wininet() {
                            Ok(cur) => extract_foreign_previous_state(&cur, configured_port),
                            Err(err) => {
                                error!("Failed to read WinINet before mutation ({err}); aborting fail-closed");
                                return GuardEnforceResult {
                                    win_inet_clean: false,
                                    env_clean: true,
                                    legacy_guard_killed: false,
                                };
                            }
                        },
                    };

                    let now_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);

                    let next_state = match &target_spec {
                        WinInetProxySpec::Proxy { server, bypass } => PersistedNetworkGuardState {
                            version: 1,
                            mode: "proxy".to_string(),
                            server: Some(server.clone()),
                            pac_url: None,
                            bypass: Some(bypass.clone()),
                            applied_at: now_ms,
                            previous: previous_foreign,
                        },
                        WinInetProxySpec::Pac { pac_url } => PersistedNetworkGuardState {
                            version: 1,
                            mode: "pac".to_string(),
                            server: None,
                            pac_url: Some(pac_url.clone()),
                            bypass: None,
                            applied_at: now_ms,
                            previous: previous_foreign,
                        },
                        WinInetProxySpec::Direct => unreachable!(),
                    };

                    // FAIL-CLOSED WRITE-AHEAD:
                    // If persisting `network-guard-state.json` fails, DO NOT mutate WinINet!
                    if let Err(err) = self.backend.write_state(&self.state_path, &next_state) {
                        error!(
                            "Write-Ahead persist of network-guard-state.json failed ({err}); aborting WinINet mutation"
                        );
                        return GuardEnforceResult {
                            win_inet_clean: false,
                            env_clean: true,
                            legacy_guard_killed: false,
                        };
                    }
                    st.persisted_state = Some(next_state);

                    match self.backend.apply_wininet(&target_spec) {
                        Ok(()) => {
                            wininet_ok = true;
                            st.last_applied_signature = signature;
                            info!("Applied WinINet state: {}", st.last_applied_signature);
                        }
                        Err(err) => {
                            warn!("apply_wininet failed: {err}");
                            wininet_ok = false;
                            if let Some(prev) = prev_persisted {
                                let _ = self.backend.write_state(&self.state_path, &prev);
                                st.persisted_state = Some(prev);
                            } else if !st.system_proxy_applied && !st.hybrid_pac_applied {
                                self.backend.remove_state(&self.state_path);
                                st.persisted_state = None;
                            }
                        }
                    }
                } else {
                    match self.backend.apply_wininet(&target_spec) {
                        Ok(()) => {
                            wininet_ok = true;
                            st.last_applied_signature = signature;
                            self.backend.remove_state(&self.state_path);
                            st.persisted_state = None;
                        }
                        Err(err) => {
                            warn!("WinINet restore failed: {err}");
                            wininet_ok = false;
                        }
                    }
                }
            }
        }

        let env_clean = if input.guard_mode == "takeover" || input.force {
            self.backend.clean_env().is_ok()
        } else {
            true
        };

        if wininet_ok {
            st.system_proxy_applied = want_system_proxy;
            st.hybrid_pac_applied = want_hybrid_pac;
        }

        GuardEnforceResult {
            win_inet_clean: wininet_ok,
            env_clean,
            legacy_guard_killed: false,
        }
    }
}

fn matches_proxy_endpoint(proxy_server: &str, expected: &str) -> bool {
    let trimmed = proxy_server.trim().to_ascii_lowercase();
    let target = expected.trim().to_ascii_lowercase();
    if trimmed.is_empty() || target.is_empty() {
        return false;
    }
    if trimmed == target {
        return true;
    }
    for seg in trimmed.split(';') {
        let part = seg.trim();
        if part.is_empty() {
            continue;
        }
        let endpoint = part
            .split_once('=')
            .map(|(_, rhs)| rhs.trim())
            .unwrap_or(part);
        if endpoint == target {
            return true;
        }
    }
    false
}

fn is_wdsk_pac_url(pac: &str) -> bool {
    let low = pac.trim().to_ascii_lowercase();
    let Some(rest) = low.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    let Some((port_str, path)) = rest.split_once('/') else {
        return false;
    };
    if port_str.parse::<u16>().is_err() {
        return false;
    }
    path == "proxy.pac" || path.starts_with("proxy.pac?v=")
}

pub fn is_wdsk_owned_wininet(
    reg: &WinInetRegistryState,
    persisted: Option<&PersistedNetworkGuardState>,
    configured_port: u16,
) -> bool {
    let srv = reg.proxy_server.as_deref().unwrap_or("").trim();
    let pac = reg.auto_config_url.as_deref().unwrap_or("").trim();

    if let Some(p) = persisted {
        if p.mode == "proxy" && reg.proxy_enable {
            if let Some(ps) = &p.server {
                if matches_proxy_endpoint(srv, ps) {
                    return true;
                }
            }
        }
        if p.mode == "pac" && (reg.auto_config_enabled || !reg.proxy_enable) {
            if let Some(pp) = &p.pac_url {
                if pac.eq_ignore_ascii_case(pp.trim()) {
                    return true;
                }
            }
        }
    }

    if reg.auto_config_enabled && !pac.is_empty() && is_wdsk_pac_url(pac) {
        return true;
    }
    if reg.proxy_enable
        && !srv.is_empty()
        && configured_port > 0
        && matches_proxy_endpoint(srv, &format!("127.0.0.1:{configured_port}"))
    {
        return true;
    }
    false
}

pub fn extract_foreign_previous_state(
    reg: &WinInetRegistryState,
    configured_port: u16,
) -> Option<WinInetRegistryState> {
    if is_wdsk_owned_wininet(reg, None, configured_port) {
        return None;
    }
    let has_foreign_proxy = reg.proxy_enable
        && reg
            .proxy_server
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
    let has_foreign_pac = reg.auto_config_enabled
        && reg
            .auto_config_url
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
    if !has_foreign_proxy && !has_foreign_pac {
        return None;
    }
    Some(WinInetRegistryState {
        proxy_enable: has_foreign_proxy,
        proxy_server: if has_foreign_proxy {
            reg.proxy_server.as_ref().map(|s| s.trim().to_string())
        } else {
            None
        },
        proxy_override: if has_foreign_proxy {
            reg.proxy_override
                .as_ref()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        } else {
            None
        },
        auto_config_url: if has_foreign_pac {
            reg.auto_config_url.as_ref().map(|s| s.trim().to_string())
        } else {
            None
        },
        auto_config_enabled: has_foreign_pac,
    })
}

pub fn previous_state_to_proxy_spec(
    prev: Option<&WinInetRegistryState>,
    configured_port: u16,
) -> WinInetProxySpec {
    let Some(valid) = prev.and_then(|p| extract_foreign_previous_state(p, configured_port)) else {
        return WinInetProxySpec::Direct;
    };
    if valid.proxy_enable {
        if let Some(server) = valid.proxy_server {
            return WinInetProxySpec::Proxy {
                server,
                bypass: valid.proxy_override.unwrap_or_else(|| "<local>".to_string()),
            };
        }
    }
    if valid.auto_config_enabled {
        if let Some(pac_url) = valid.auto_config_url {
            return WinInetProxySpec::Pac { pac_url };
        }
    }
    WinInetProxySpec::Direct
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use super::*;

    struct MockBackend {
        current_reg: Mutex<WinInetRegistryState>,
        disk_state: Mutex<Option<PersistedNetworkGuardState>>,
        fail_write_state: bool,
        apply_calls: Arc<AtomicUsize>,
    }

    impl GuardBackend for MockBackend {
        fn read_wininet(&self) -> Result<WinInetRegistryState, String> {
            Ok(self.current_reg.lock().unwrap().clone())
        }

        fn apply_wininet(&self, spec: &WinInetProxySpec) -> Result<(), String> {
            self.apply_calls.fetch_add(1, Ordering::SeqCst);
            let mut reg = self.current_reg.lock().unwrap();
            match spec {
                WinInetProxySpec::Direct => {
                    reg.proxy_enable = false;
                    reg.proxy_server = None;
                    reg.auto_config_url = None;
                    reg.auto_config_enabled = false;
                }
                WinInetProxySpec::Proxy { server, bypass } => {
                    reg.proxy_enable = true;
                    reg.proxy_server = Some(server.clone());
                    reg.proxy_override = Some(bypass.clone());
                    reg.auto_config_enabled = false;
                }
                WinInetProxySpec::Pac { pac_url } => {
                    reg.proxy_enable = false;
                    reg.auto_config_url = Some(pac_url.clone());
                    reg.auto_config_enabled = true;
                }
            }
            Ok(())
        }

        fn clean_env(&self) -> Result<bool, String> {
            Ok(false)
        }

        fn write_state(
            &self,
            _path: &Path,
            state: &PersistedNetworkGuardState,
        ) -> std::io::Result<()> {
            if self.fail_write_state {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "simulated disk full / AV lock",
                ));
            }
            *self.disk_state.lock().unwrap() = Some(state.clone());
            Ok(())
        }

        fn read_state(&self, _path: &Path) -> (bool, Option<PersistedNetworkGuardState>) {
            let st = self.disk_state.lock().unwrap().clone();
            (st.is_some(), st)
        }

        fn remove_state(&self, _path: &Path) {
            *self.disk_state.lock().unwrap() = None;
        }
    }

    #[test]
    fn fail_closed_does_not_mutate_wininet_when_state_write_fails() {
        let apply_calls = Arc::new(AtomicUsize::new(0));
        let backend = MockBackend {
            current_reg: Mutex::new(WinInetRegistryState {
                proxy_enable: true,
                proxy_server: Some("10.0.0.2:8080".to_string()),
                proxy_override: Some("<local>".to_string()),
                auto_config_url: None,
                auto_config_enabled: false,
            }),
            disk_state: Mutex::new(None),
            fail_write_state: true,
            apply_calls: Arc::clone(&apply_calls),
        };

        let guard = NetworkGuardService::with_backend(Path::new(r"C:\tmp"), backend);
        let res = guard.enforce_once(&GuardEnforceInput {
            routing_mode: "system-proxy".to_string(),
            guard_mode: "coexist".to_string(),
            configured_port: 12080,
            active_port: 12080,
            is_connected: true,
            pac_url: None,
            bypass_string: "localhost;<local>".to_string(),
            force: false,
            reset_to_direct: false,
        });

        assert!(!res.win_inet_clean);
        assert_eq!(
            apply_calls.load(Ordering::SeqCst),
            0,
            "WinINet MUST NOT be mutated when write_persisted_state fails"
        );
    }

    #[test]
    fn preserves_and_restores_foreign_proxy_across_connect_and_disconnect() {
        let apply_calls = Arc::new(AtomicUsize::new(0));
        let backend = MockBackend {
            current_reg: Mutex::new(WinInetRegistryState {
                proxy_enable: true,
                proxy_server: Some("127.0.0.1:10808".to_string()), // foreign Happ proxy
                proxy_override: Some("<local>".to_string()),
                auto_config_url: None,
                auto_config_enabled: false,
            }),
            disk_state: Mutex::new(None),
            fail_write_state: false,
            apply_calls: Arc::clone(&apply_calls),
        };

        let guard = NetworkGuardService::with_backend(Path::new(r"C:\tmp"), backend);
        // Connect in hybrid PAC mode
        let r1 = guard.enforce_once(&GuardEnforceInput {
            routing_mode: "hybrid".to_string(),
            guard_mode: "coexist".to_string(),
            configured_port: 12080,
            active_port: 12080,
            is_connected: true,
            pac_url: Some("http://127.0.0.1:12081/proxy.pac?v=1".to_string()),
            bypass_string: String::new(),
            force: false,
            reset_to_direct: false,
        });
        assert!(r1.win_inet_clean);

        // Disconnect -> must restore foreign 127.0.0.1:10808 proxy!
        let r2 = guard.enforce_once(&GuardEnforceInput {
            routing_mode: "hybrid".to_string(),
            guard_mode: "coexist".to_string(),
            configured_port: 12080,
            active_port: 12080,
            is_connected: false,
            pac_url: None,
            bypass_string: String::new(),
            force: false,
            reset_to_direct: false,
        });
        assert!(r2.win_inet_clean);
        let reg = guard.backend.read_wininet().unwrap();
        assert!(reg.proxy_enable);
        assert_eq!(reg.proxy_server.as_deref(), Some("127.0.0.1:10808"));
    }
}
