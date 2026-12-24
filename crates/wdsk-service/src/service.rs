use std::ffi::OsString;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::{broadcast, watch};
use tracing::{error, info};
use wdsk_protocol::SERVICE_NAME;
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};

use crate::core_manager::CoreManager;
use crate::pipe_server::{run_pipe_server, PipeServerConfig, ServiceContext};
use crate::runtime_fs::{default_bin_dir, default_runtime_dir};
use crate::zapret_scm::ZapretManager;

define_windows_service!(ffi_service_main, windows_service_main);

/// Entrypoint for Windows Service Control Manager (SCM) mode.
pub fn run_as_windows_service() -> windows_service::Result<()> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main)
}

/// Entrypoint for `--console` mode (local debugging / manual verification).
pub fn run_in_console(pipe_override: Option<String>) -> std::io::Result<()> {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;

    rt.block_on(async move {
        let mut cfg = PipeServerConfig::production()?;
        if let Some(name) = pipe_override {
            cfg.pipe_name = name;
        }
        #[cfg(any(debug_assertions, test))]
        {
            if let Ok(dev_exe) = std::env::var("WDSK_DEV_ALLOWED_CLIENT_EXE") {
                if !dev_exe.trim().is_empty() {
                    cfg.allowed_client_exe = std::path::PathBuf::from(dev_exe);
                }
            }
            if std::env::var("WDSK_DEV_SKIP_SDDL").ok().as_deref() == Some("1") {
                cfg.apply_sddl = false;
            }
        }

        let ctx = build_default_context(false)?;
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        let server_ctx = Arc::clone(&ctx);
        let server_task = tokio::spawn(async move {
            if let Err(err) = run_pipe_server(cfg, server_ctx, shutdown_rx).await {
                error!("Pipe server terminated with error: {err}");
            }
        });

        info!("wdsk-service running in --console mode. Press Ctrl+C to stop.");
        let _ = tokio::signal::ctrl_c().await;
        info!("Ctrl+C received, shutting down gracefully...");
        let _ = shutdown_tx.send(true);
        let _ = server_task.await;

        ctx.zapret.cancel_test();
        let _ = ctx.core.stop().await;
        ctx.core.restore_dns_guard();
        info!("wdsk-service console shutdown complete.");
        Ok(())
    })
}

fn build_default_context(restrict_runtime_acl: bool) -> std::io::Result<Arc<ServiceContext>> {
    let bin_dir = default_bin_dir()?;
    let runtime_dir = default_runtime_dir();
    let (events_tx, _) = broadcast::channel(64);
    let core = CoreManager::new(bin_dir, runtime_dir, restrict_runtime_acl, events_tx.clone());
    core.reconcile_dns_guard_on_boot();
    Ok(Arc::new(ServiceContext {
        started_at: Instant::now(),
        core,
        zapret: ZapretManager::new(None, restrict_runtime_acl),
        events_tx,
    }))
}

fn windows_service_main(_arguments: Vec<OsString>) {
    if let Err(err) = run_service_inner() {
        error!("wdsk-service fatal error: {err}");
    }
}

fn run_service_inner() -> Result<(), Box<dyn std::error::Error>> {
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let tx_for_handler = shutdown_tx.clone();

    let status_handle =
        service_control_handler::register(SERVICE_NAME, move |control_event| match control_event {
            ServiceControl::Stop | ServiceControl::Shutdown => {
                let _ = tx_for_handler.send(true);
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            _ => ServiceControlHandlerResult::NotImplemented,
        })?;

    set_service_state(&status_handle, ServiceState::StartPending, 0)?;

    let init_res = (|| -> Result<_, Box<dyn std::error::Error>> {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()?;
        let cfg = PipeServerConfig::production()?;
        let ctx = build_default_context(true)?;
        Ok((rt, cfg, ctx))
    })();

    let (rt, cfg, ctx) = match init_res {
        Ok(v) => v,
        Err(err) => {
            error!("wdsk-service initialization failed: {err}");
            let _ = set_service_state(&status_handle, ServiceState::Stopped, 1);
            return Err(err);
        }
    };

    set_service_state(&status_handle, ServiceState::Running, 0)?;

    rt.block_on(async move {
        if let Err(err) = run_pipe_server(cfg, Arc::clone(&ctx), shutdown_rx).await {
            error!("Named Pipe server error: {err}");
        }
        let _ = set_service_state(&status_handle, ServiceState::StopPending, 0);
        ctx.zapret.cancel_test();
        let _ = ctx.core.stop().await;
        ctx.core.restore_dns_guard();
        let _ = set_service_state(&status_handle, ServiceState::Stopped, 0);
    });

    Ok(())
}

fn set_service_state(
    handle: &service_control_handler::ServiceStatusHandle,
    state: ServiceState,
    exit_code: u32,
) -> windows_service::Result<()> {
    let controls_accepted = if state == ServiceState::Running {
        ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
    } else {
        ServiceControlAccept::empty()
    };

    handle.set_service_status(ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted,
        exit_code: ServiceExitCode::Win32(exit_code),
        checkpoint: 0,
        wait_hint: Duration::from_secs(10),
        process_id: None,
    })
}
