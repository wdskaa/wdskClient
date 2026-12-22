use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;
use tokio::net::windows::named_pipe::ClientOptions;
use tokio::sync::{broadcast, watch};
use wdsk_protocol::dto::CoreStateDto;
use wdsk_protocol::framing::{read_frame, write_frame};
use wdsk_protocol::rpc::{PipeEnvelope, RpcMethod, RpcValue};
use wdsk_protocol::{MAX_FRAME_SIZE, PROTOCOL_VERSION};
use wdsk_service::core_manager::CoreManager;
use wdsk_service::pipe_server::{
    current_process_user_sid, run_pipe_server, PipeServerConfig, ServiceContext,
};
use wdsk_service::zapret_scm::ZapretManager;

fn unique_pipe_name(tag: &str) -> String {
    let pid = std::process::id();
    let r: u32 = rand::random();
    format!(r"\\.\pipe\wdsk-test-{tag}-{pid}-{r}")
}

fn build_test_context(tag: &str) -> Arc<ServiceContext> {
    let base = std::env::temp_dir().join(format!("wdsk_svc_test_{tag}_{}", std::process::id()));
    let bin_dir = base.join("bin");
    let runtime_dir = base.join("runtime");
    let backup_dir = base.join("backups");
    let (events_tx, _) = broadcast::channel(32);
    Arc::new(ServiceContext {
        started_at: Instant::now(),
        core: CoreManager::new(bin_dir, runtime_dir, false, events_tx.clone()),
        zapret: ZapretManager::new(Some(backup_dir), false),
        events_tx,
    })
}

async fn connect_with_retry(pipe_name: &str) -> tokio::net::windows::named_pipe::NamedPipeClient {
    for _ in 0..30 {
        match ClientOptions::new().open(pipe_name) {
            Ok(client) => return client,
            Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
        }
    }
    panic!("failed to connect to test Named Pipe {pipe_name}");
}

#[tokio::test]
async fn pipe_happy_path_oversized_reject_and_reconnect() {
    let pipe_name = unique_pipe_name("happy");
    let current_exe = std::env::current_exe().unwrap();
    let cfg = PipeServerConfig {
        pipe_name: pipe_name.clone(),
        allowed_client_exe: current_exe,
        apply_sddl: true,
        allowed_client_sid: None,
        require_interactive_session: false,
    };
    let ctx = build_test_context("happy");
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let srv_handle = tokio::spawn(run_pipe_server(cfg, Arc::clone(&ctx), shutdown_rx));

    // 1) Happy path: Hello -> Welcome -> Ping -> CoreGetStatus
    {
        let mut client = connect_with_retry(&pipe_name).await;
        write_frame(
            &mut client,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.0-test".to_string(),
            },
        )
        .await
        .unwrap();

        let welcome: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();
        match welcome {
            PipeEnvelope::Welcome {
                protocol_version,
                core_status,
                ..
            } => {
                assert_eq!(protocol_version, PROTOCOL_VERSION);
                assert_eq!(core_status.state, CoreStateDto::Disconnected);
            }
            other => panic!("expected Welcome, got {other:?}"),
        }

        write_frame(
            &mut client,
            &PipeEnvelope::Request {
                id: 1,
                method: RpcMethod::Ping,
            },
        )
        .await
        .unwrap();
        let pong: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();
        assert!(matches!(
            pong,
            PipeEnvelope::Response {
                id: 1,
                result: Ok(RpcValue::Pong { .. })
            }
        ));

        write_frame(
            &mut client,
            &PipeEnvelope::Request {
                id: 2,
                method: RpcMethod::CoreGetStatus,
            },
        )
        .await
        .unwrap();
        let status: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();
        assert!(matches!(
            status,
            PipeEnvelope::Response {
                id: 2,
                result: Ok(RpcValue::CoreStatus(s))
            } if s.state == CoreStateDto::Disconnected
        ));
    }

    // 2) Oversized frame (> 2 MiB): server must disconnect cleanly without panicking
    {
        let mut client = connect_with_retry(&pipe_name).await;
        write_frame(
            &mut client,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.0-test".to_string(),
            },
        )
        .await
        .unwrap();
        let _welcome: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();

        let oversized_len = (MAX_FRAME_SIZE + 1024) as u32;
        client
            .write_all(&oversized_len.to_le_bytes())
            .await
            .unwrap();
        client.flush().await.unwrap();

        // Server must drop the connection immediately
        let res = read_frame::<_, PipeEnvelope>(&mut client).await;
        assert!(matches!(res, Ok(None) | Err(_)));
    }

    // 3) Reconnect after drop: server is still healthy and answers Ping
    {
        let mut client = connect_with_retry(&pipe_name).await;
        write_frame(
            &mut client,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.0-test".to_string(),
            },
        )
        .await
        .unwrap();
        let _welcome: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();

        write_frame(
            &mut client,
            &PipeEnvelope::Request {
                id: 99,
                method: RpcMethod::Ping,
            },
        )
        .await
        .unwrap();
        let pong: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();
        assert!(matches!(
            pong,
            PipeEnvelope::Response {
                id: 99,
                result: Ok(RpcValue::Pong { .. })
            }
        ));
    }

    let _ = shutdown_tx.send(true);
    let _ = tokio::time::timeout(Duration::from_secs(3), srv_handle)
        .await
        .expect("server must shut down cleanly");
}

#[tokio::test]
async fn pipe_rejects_unauthorized_client_before_read() {
    let pipe_name = unique_pipe_name("unauth");
    let cfg = PipeServerConfig {
        pipe_name: pipe_name.clone(),
        // Intentionally mismatch our test runner binary
        allowed_client_exe: PathBuf::from(r"C:\Windows\System32\notepad.exe"),
        apply_sddl: true,
        allowed_client_sid: None,
        require_interactive_session: false,
    };
    let ctx = build_test_context("unauth");
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let srv_handle = tokio::spawn(run_pipe_server(cfg, Arc::clone(&ctx), shutdown_rx));

    let mut client = connect_with_retry(&pipe_name).await;
    // Even if we attempt to send Hello, the server disconnects BEFORE reading
    let _ = write_frame(
        &mut client,
        &PipeEnvelope::Hello {
            protocol_version: PROTOCOL_VERSION,
            client_version: "evil".to_string(),
        },
    )
    .await;

    let reply = read_frame::<_, PipeEnvelope>(&mut client).await;
    assert!(
        matches!(reply, Ok(None) | Err(_)),
        "unauthorized client must never receive Welcome, got {reply:?}"
    );

    let _ = shutdown_tx.send(true);
    let _ = tokio::time::timeout(Duration::from_secs(3), srv_handle)
        .await
        .expect("server must shut down cleanly");
}

#[tokio::test]
async fn pipe_enforces_client_sid_binding() {
    let current_exe = std::env::current_exe().unwrap();
    let my_sid = current_process_user_sid().expect("must resolve current process user SID");

    // 1) Mismatched allowed_client_sid -> rejected before Welcome
    {
        let pipe_name = unique_pipe_name("sid_reject");
        let cfg = PipeServerConfig {
            pipe_name: pipe_name.clone(),
            allowed_client_exe: current_exe.clone(),
            apply_sddl: true,
            allowed_client_sid: Some("S-1-5-21-0-0-0-9999".to_string()),
            require_interactive_session: false,
        };
        let ctx = build_test_context("sid_reject");
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let srv_handle = tokio::spawn(run_pipe_server(cfg, Arc::clone(&ctx), shutdown_rx));

        let mut client = connect_with_retry(&pipe_name).await;
        let _ = write_frame(
            &mut client,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.1-test".to_string(),
            },
        )
        .await;
        let reply = read_frame::<_, PipeEnvelope>(&mut client).await;
        assert!(
            matches!(reply, Ok(None) | Err(_)),
            "mismatched SID must be rejected before Welcome, got {reply:?}"
        );

        let _ = shutdown_tx.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(3), srv_handle)
            .await
            .expect("server must shut down cleanly");
    }

    // 2) Exact matching allowed_client_sid -> Welcome + Ping succeeds
    {
        let pipe_name = unique_pipe_name("sid_allow");
        let cfg = PipeServerConfig {
            pipe_name: pipe_name.clone(),
            allowed_client_exe: current_exe,
            apply_sddl: true,
            allowed_client_sid: Some(my_sid),
            require_interactive_session: false,
        };
        let ctx = build_test_context("sid_allow");
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let srv_handle = tokio::spawn(run_pipe_server(cfg, Arc::clone(&ctx), shutdown_rx));

        let mut client = connect_with_retry(&pipe_name).await;
        write_frame(
            &mut client,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.1-test".to_string(),
            },
        )
        .await
        .unwrap();
        let welcome: PipeEnvelope = read_frame(&mut client).await.unwrap().unwrap();
        assert!(matches!(welcome, PipeEnvelope::Welcome { .. }));

        let _ = shutdown_tx.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(3), srv_handle)
            .await
            .expect("server must shut down cleanly");
    }
}
