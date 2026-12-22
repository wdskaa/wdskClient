use std::ffi::{c_void, OsStr};
use std::os::windows::io::AsRawHandle;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::{broadcast, watch};
use tracing::{debug, info, warn};
use wdsk_protocol::dto::PanicServiceReportDto;
use wdsk_protocol::framing::{read_frame, write_frame};
use wdsk_protocol::rpc::{
    PipeEnvelope, RpcError, RpcErrorCode, RpcMethod, RpcValue, ServicePushEvent,
};
use wdsk_protocol::validation::normalize_windows_path;
use wdsk_protocol::{PIPE_NAME, PROTOCOL_VERSION};
use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;

use crate::chrome_policy::sync_hklm_chrome_policies;
use crate::core_manager::CoreManager;
use crate::diagnostics::{kill_stuck_core_processes, probe_diagnostics, query_process_image_path};
use crate::runtime_fs::{to_wide_null, LocalFreeGuard};
use crate::tcp_reset::{flush_dns_cache, reset_external_tcp_connections};
use crate::wintun_cleanup::cleanup_ghost_wintun_adapters;
use crate::zapret_scm::ZapretManager;

/// Protected SDDL for the service Named Pipe:
/// - `SY` (SYSTEM): Generic All
/// - `BA` (Administrators): Generic All
/// - `IU` (Interactive Users): Generic Read + Generic Write
pub const PIPE_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)";

#[derive(Debug, Clone)]
pub struct PipeServerConfig {
    pub pipe_name: String,
    pub allowed_client_exe: PathBuf,
    pub apply_sddl: bool,
    #[cfg(any(debug_assertions, test))]
    pub require_interactive_session: bool,
}

impl PipeServerConfig {
    /// Production configuration: listens on `\\.\pipe\wdsk-client-service-v1` and allows
    /// ONLY `<install_dir>\wdskClient.exe` running in an interactive user session (`SessionId != 0`).
    pub fn production() -> std::io::Result<Self> {
        let exe = std::env::current_exe()?;
        let install_dir = exe
            .parent()
            .ok_or_else(|| std::io::Error::other("cannot determine service install dir"))?;
        Ok(Self {
            pipe_name: PIPE_NAME.to_string(),
            allowed_client_exe: install_dir.join("wdskClient.exe"),
            apply_sddl: true,
            #[cfg(any(debug_assertions, test))]
            require_interactive_session: true,
        })
    }
}

pub struct ServiceContext {
    pub started_at: Instant,
    pub core: CoreManager,
    pub zapret: ZapretManager,
    pub events_tx: broadcast::Sender<ServicePushEvent>,
}

/// Runs the async Named Pipe accept loop until `shutdown_rx` signals `true`.
pub async fn run_pipe_server(
    cfg: PipeServerConfig,
    ctx: Arc<ServiceContext>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> std::io::Result<()> {
    let mut server = create_pipe_instance(&cfg, true)?;
    info!("Named Pipe server listening on {}", cfg.pipe_name);

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    info!("Named Pipe server stopping on shutdown signal");
                    break;
                }
            }
            connect_res = server.connect() => {
                match connect_res {
                    Ok(()) => {
                        let connected_pipe = server;
                        // Authenticate client BEFORE spawning or allocating another pipe instance
                        // so unauthorized callers cannot exhaust `max_instances` (local DoS).
                        match verify_pipe_client(&connected_pipe, &cfg) {
                            Ok(pid) => {
                                debug!("Verified Named Pipe client PID {pid}");
                                let client_ctx = Arc::clone(&ctx);
                                let client_shutdown = shutdown_rx.clone();
                                tokio::spawn(async move {
                                    handle_client(connected_pipe, client_ctx, client_shutdown).await;
                                });
                            }
                            Err(reason) => {
                                warn!("Rejecting Named Pipe client before read: {reason}");
                                let _ = connected_pipe.disconnect();
                                drop(connected_pipe);
                            }
                        }
                        server = match create_next_pipe_with_backoff(&cfg, &mut shutdown_rx).await {
                            Some(next) => next,
                            None => break,
                        };
                    }
                    Err(err) => {
                        warn!("Named Pipe connect error: {err}");
                        server = match create_next_pipe_with_backoff(&cfg, &mut shutdown_rx).await {
                            Some(next) => next,
                            None => break,
                        };
                    }
                }
            }
        }
    }

    Ok(())
}

/// Creates the next Named Pipe instance, retrying on `ERROR_PIPE_BUSY` (231) with 50ms backoff
/// so max-instance saturation never terminates the service. Returns `None` on shutdown.
async fn create_next_pipe_with_backoff(
    cfg: &PipeServerConfig,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> Option<NamedPipeServer> {
    const ERROR_PIPE_BUSY: i32 = 231;
    loop {
        match create_pipe_instance(cfg, false) {
            Ok(pipe) => return Some(pipe),
            Err(err) => {
                if err.raw_os_error() == Some(ERROR_PIPE_BUSY) {
                    debug!("Named Pipe max_instances reached (ERROR_PIPE_BUSY); waiting 50ms");
                } else {
                    warn!("Transient create_pipe_instance error: {err}; retrying in 200ms");
                }
                let delay = if err.raw_os_error() == Some(ERROR_PIPE_BUSY) {
                    Duration::from_millis(50)
                } else {
                    Duration::from_millis(200)
                };
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            return None;
                        }
                    }
                    _ = tokio::time::sleep(delay) => {}
                }
            }
        }
    }
}

fn create_pipe_instance(cfg: &PipeServerConfig, is_first: bool) -> std::io::Result<NamedPipeServer> {
    let mut opts = ServerOptions::new();
    opts.first_pipe_instance(is_first)
        .reject_remote_clients(true)
        .in_buffer_size(65_536)
        .out_buffer_size(65_536)
        .max_instances(4);

    if cfg.apply_sddl {
        unsafe {
            let sddl_wide = to_wide_null(OsStr::new(PIPE_SDDL));
            let mut sd = PSECURITY_DESCRIPTOR::default();
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl_wide.as_ptr()),
                SDDL_REVISION_1,
                &mut sd,
                None,
            )
            .map_err(|e| std::io::Error::other(format!("SDDL parse failed: {e}")))?;
            let _sd_guard = LocalFreeGuard(sd.0);

            let mut sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd.0,
                bInheritHandle: false.into(),
            };
            opts.create_with_security_attributes_raw(
                &cfg.pipe_name,
                &mut sa as *mut SECURITY_ATTRIBUTES as *mut c_void,
            )
        }
    } else {
        opts.create(&cfg.pipe_name)
    }
}

/// Verifies client PID, SessionId, and full image path BEFORE reading a single byte from the pipe.
fn verify_pipe_client(pipe: &NamedPipeServer, cfg: &PipeServerConfig) -> Result<u32, String> {
    let raw = pipe.as_raw_handle();
    let handle = HANDLE(raw);
    let mut client_pid = 0u32;

    unsafe {
        GetNamedPipeClientProcessId(handle, &mut client_pid)
            .map_err(|e| format!("GetNamedPipeClientProcessId failed: {e}"))?;
    }
    if client_pid == 0 {
        return Err("client PID is 0".to_string());
    }

    #[cfg(any(debug_assertions, test))]
    let check_session = cfg.require_interactive_session;
    #[cfg(not(any(debug_assertions, test)))]
    let check_session = true;

    if check_session {
        let mut session_id = 0u32;
        unsafe {
            ProcessIdToSessionId(client_pid, &mut session_id)
                .map_err(|e| format!("ProcessIdToSessionId failed: {e}"))?;
        }
        if session_id == 0 {
            return Err(format!("rejected Session 0 client PID {client_pid}"));
        }
    }

    let actual_path = query_process_image_path(client_pid)
        .ok_or_else(|| format!("cannot query image path for PID {client_pid}"))?;

    // Fail-closed canonicalization: both client binary and expected target must resolve cleanly.
    let canon_actual = std::fs::canonicalize(&actual_path)
        .map_err(|e| format!("failed to canonicalize client path '{actual_path}': {e}"))?;
    let canon_expected = std::fs::canonicalize(&cfg.allowed_client_exe).map_err(|e| {
        format!(
            "failed to canonicalize expected client path '{}': {e}",
            cfg.allowed_client_exe.display()
        )
    })?;

    let norm_actual = normalize_windows_path(&canon_actual.to_string_lossy());
    let norm_expected = normalize_windows_path(&canon_expected.to_string_lossy());

    if norm_actual != norm_expected {
        return Err(format!(
            "unauthorized client image '{}' (expected '{}')",
            norm_actual, norm_expected
        ));
    }

    Ok(client_pid)
}

async fn handle_client(
    mut pipe: NamedPipeServer,
    ctx: Arc<ServiceContext>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    // Handshake with 5s timeout: expect Hello -> reply Welcome with live CoreStatus + clash_secret
    let hello_res = tokio::time::timeout(
        Duration::from_secs(5),
        read_frame::<_, PipeEnvelope>(&mut pipe),
    )
    .await;
    match hello_res {
        Ok(Ok(Some(PipeEnvelope::Hello {
            protocol_version,
            client_version,
        }))) => {
            if protocol_version != PROTOCOL_VERSION {
                warn!(
                    "Protocol mismatch from client {client_version}: got {protocol_version}, expected {PROTOCOL_VERSION}"
                );
                let _ = write_frame(
                    &mut pipe,
                    &PipeEnvelope::Response {
                        id: 0,
                        result: Err(RpcError::new(
                            RpcErrorCode::ProtocolMismatch,
                            format!(
                                "protocol version {protocol_version} unsupported (expected {PROTOCOL_VERSION})"
                            ),
                        )),
                    },
                )
                .await;
                let _ = pipe.disconnect();
                return;
            }
            let welcome = PipeEnvelope::Welcome {
                protocol_version: PROTOCOL_VERSION,
                service_version: env!("CARGO_PKG_VERSION").to_string(),
                core_status: ctx.core.get_status(),
                clash_secret: ctx.core.get_clash_secret(),
            };
            if let Err(err) = write_frame(&mut pipe, &welcome).await {
                warn!("Failed to send Welcome: {err}");
                let _ = pipe.disconnect();
                return;
            }
        }
        Ok(Ok(_)) => {
            warn!("Expected Hello frame as first message; disconnecting");
            let _ = pipe.disconnect();
            return;
        }
        Ok(Err(err)) => {
            warn!("Handshake read error: {err}");
            let _ = pipe.disconnect();
            return;
        }
        Err(_) => {
            warn!("Handshake timed out after 5s; disconnecting");
            let _ = pipe.disconnect();
            return;
        }
    }

    let mut events_rx = ctx.events_tx.subscribe();

    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            ev = events_rx.recv() => {
                match ev {
                    Ok(event) => {
                        if write_frame(&mut pipe, &PipeEnvelope::Event { event }).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            frame = read_frame::<_, PipeEnvelope>(&mut pipe) => {
                match frame {
                    Ok(Some(PipeEnvelope::Request { id, method })) => {
                        let result = dispatch_rpc(&ctx, method).await;
                        if write_frame(&mut pipe, &PipeEnvelope::Response { id, result }).await.is_err() {
                            break;
                        }
                    }
                    Ok(Some(_)) => {
                        warn!("Unexpected non-Request frame from client; disconnecting");
                        break;
                    }
                    Ok(None) => {
                        debug!("Named Pipe client disconnected cleanly");
                        break;
                    }
                    Err(err) => {
                        warn!("Named Pipe frame error (disconnecting): {err}");
                        break;
                    }
                }
            }
        }
    }

    let _ = pipe.disconnect();
}

async fn dispatch_rpc(ctx: &Arc<ServiceContext>, method: RpcMethod) -> Result<RpcValue, RpcError> {
    match method {
        RpcMethod::Ping => Ok(RpcValue::Pong {
            service_version: env!("CARGO_PKG_VERSION").to_string(),
            uptime_sec: ctx.started_at.elapsed().as_secs(),
        }),
        RpcMethod::CoreStart(spec) => match ctx.core.start(*spec).await {
            Ok((status, clash_secret)) => Ok(RpcValue::CoreStarted {
                status,
                clash_secret,
            }),
            Err(msg) => Err(RpcError::new(RpcErrorCode::CoreStartFailed, msg)),
        },
        RpcMethod::CoreStop => {
            let status = ctx.core.stop().await;
            Ok(RpcValue::CoreStatus(status))
        }
        RpcMethod::CoreGetStatus => Ok(RpcValue::CoreStatus(ctx.core.get_status())),
        RpcMethod::CoreGetLogs { tail } => Ok(RpcValue::Logs(ctx.core.get_recent_logs(tail))),
        RpcMethod::ResetTcp {
            process_names,
            flush_dns,
        } => {
            let count = tokio::task::spawn_blocking(move || {
                reset_external_tcp_connections(&process_names, flush_dns)
            })
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?;
            Ok(RpcValue::TcpResetCount(count))
        }
        RpcMethod::FlushDns => {
            let _ = tokio::task::spawn_blocking(flush_dns_cache).await;
            Ok(RpcValue::Unit)
        }
        RpcMethod::CleanupGhostWintun => {
            let count = tokio::task::spawn_blocking(cleanup_ghost_wintun_adapters)
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?;
            Ok(RpcValue::WintunRemovedCount(count))
        }
        RpcMethod::SyncChromePolicies(spec) => {
            tokio::task::spawn_blocking(move || sync_hklm_chrome_policies(&spec))
                .await
                .map_err(|e| RpcError::internal(e.to_string()))?
                .map_err(RpcError::invalid_input)?;
            Ok(RpcValue::Unit)
        }
        RpcMethod::ZapretQueryStatus { service_name } => {
            let st = ctx
                .zapret
                .query_status(&service_name)
                .map_err(RpcError::invalid_input)?;
            Ok(RpcValue::ZapretStatus(st))
        }
        RpcMethod::ZapretToggleService { service_name } => {
            let res = ctx
                .zapret
                .toggle_service(&service_name)
                .await
                .map_err(RpcError::service_error)?;
            Ok(RpcValue::ZapretToggleResult(res))
        }
        RpcMethod::ZapretTestStrategy(req) => {
            ctx.zapret
                .start_strategy_test(&req)
                .await
                .map_err(RpcError::service_error)?;
            Ok(RpcValue::Unit)
        }
        RpcMethod::ZapretCancelTest => {
            ctx.zapret.cancel_test();
            Ok(RpcValue::Unit)
        }
        RpcMethod::ZapretApplyStrategy(req) => {
            let applied = ctx
                .zapret
                .apply_strategy(&req)
                .await
                .map_err(RpcError::service_error)?;
            Ok(RpcValue::ZapretApplied { applied })
        }
        RpcMethod::ZapretRollback { service_name } => {
            let applied = ctx
                .zapret
                .rollback(&service_name)
                .await
                .map_err(RpcError::service_error)?;
            Ok(RpcValue::ZapretApplied { applied })
        }
        RpcMethod::PanicReset {
            zapret_service_name,
        } => {
            let mut errors = Vec::new();
            let _ = ctx.core.stop().await;
            ctx.zapret.cancel_test();

            let bin_dir = ctx.core.bin_dir().to_path_buf();
            let killed_processes =
                tokio::task::spawn_blocking(move || kill_stuck_core_processes(&bin_dir))
                    .await
                    .unwrap_or_else(|e| {
                        errors.push(format!("kill_stuck_core_processes: {e}"));
                        0
                    });

            let dns_flushed = tokio::task::spawn_blocking(flush_dns_cache)
                .await
                .unwrap_or(false);

            let zapret_restarted = if zapret_service_name.trim().is_empty() {
                None
            } else {
                ctx.zapret.restart_if_running(&zapret_service_name).await
            };

            Ok(RpcValue::PanicReport(PanicServiceReportDto {
                killed_processes,
                dns_flushed,
                zapret_restarted,
                errors,
            }))
        }
        RpcMethod::DiagnosticsProbe { zapret_root_dir } => {
            let bin_dir = ctx.core.bin_dir().to_path_buf();
            let diag = tokio::task::spawn_blocking(move || {
                probe_diagnostics(&bin_dir, zapret_root_dir.as_deref())
            })
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?;
            Ok(RpcValue::Diagnostics(diag))
        }
    }
}
