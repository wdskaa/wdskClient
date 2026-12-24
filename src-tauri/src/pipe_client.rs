use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::{mpsc, oneshot, watch, Mutex};
use tracing::{debug, info, warn};
use wdsk_protocol::dto::CoreStatusDto;
use wdsk_protocol::framing::{read_frame, write_frame};
use wdsk_protocol::rpc::{
    PipeEnvelope, RpcError, RpcErrorCode, RpcMethod, RpcValue, ServicePushEvent,
};
use wdsk_protocol::{PIPE_NAME, PROTOCOL_VERSION};

/// Non-blocking lifecycle events emitted by `PipeClient` reader loop.
#[derive(Debug, Clone)]
pub enum PipeLifecycleEvent {
    Welcome {
        core_status: CoreStatusDto,
        clash_secret: Option<String>,
    },
    Push(ServicePushEvent),
}

struct PendingCall {
    id: u64,
    method: RpcMethod,
    reply_tx: oneshot::Sender<Result<RpcValue, RpcError>>,
}

struct CachedServiceState {
    service_available: bool,
    service_version: Option<String>,
    core_status: CoreStatusDto,
    clash_secret: Option<String>,
}

/// Async Named Pipe client connecting `wdskClient` (user-space) to `wdsk-service` (Session 0 SYSTEM).
/// Supports automatic reconnect with exponential backoff, degraded operation when service is offline,
/// request/response multiplexing, and push event forwarding.
pub struct PipeClient {
    pipe_name: String,
    req_id: AtomicU64,
    connected: Arc<AtomicBool>,
    state: Arc<StdMutex<CachedServiceState>>,
    outgoing_tx: Arc<Mutex<Option<mpsc::Sender<PendingCall>>>>,
    shutdown_tx: watch::Sender<bool>,
}

impl PipeClient {
    pub fn resolve_pipe_name() -> String {
        #[cfg(any(debug_assertions, test))]
        if let Ok(override_name) = std::env::var("WDSK_DEV_PIPE_NAME") {
            let trimmed = override_name.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        PIPE_NAME.to_string()
    }

    pub fn start<F>(pipe_name: String, on_event: F) -> Arc<Self>
    where
        F: Fn(ServicePushEvent) + Send + Sync + 'static,
    {
        Self::start_with_lifecycle(pipe_name, move |ev| match ev {
            PipeLifecycleEvent::Welcome { core_status, .. } => {
                on_event(ServicePushEvent::CoreState(core_status));
            }
            PipeLifecycleEvent::Push(push) => on_event(push),
        })
    }

    pub fn start_with_lifecycle<F>(pipe_name: String, on_lifecycle: F) -> Arc<Self>
    where
        F: Fn(PipeLifecycleEvent) + Send + Sync + 'static,
    {
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let client = Arc::new(Self {
            pipe_name: pipe_name.clone(),
            req_id: AtomicU64::new(1),
            connected: Arc::new(AtomicBool::new(false)),
            state: Arc::new(StdMutex::new(CachedServiceState {
                service_available: false,
                service_version: None,
                core_status: CoreStatusDto::default(),
                clash_secret: None,
            })),
            outgoing_tx: Arc::new(Mutex::new(None)),
            shutdown_tx,
        });

        let bg_client = Arc::clone(&client);
        let cb: Arc<dyn Fn(PipeLifecycleEvent) + Send + Sync> = Arc::new(on_lifecycle);
        tauri::async_runtime::spawn(async move {
            bg_client.connection_loop(shutdown_rx, cb).await;
        });

        client
    }

    pub fn pipe_name(&self) -> &str {
        &self.pipe_name
    }

    pub fn is_service_available(&self) -> bool {
        self.connected.load(Ordering::SeqCst)
    }

    pub fn cached_core_status(&self) -> CoreStatusDto {
        self.state
            .lock()
            .map(|s| s.core_status.clone())
            .unwrap_or_default()
    }

    pub fn cached_clash_secret(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|s| s.clash_secret.clone())
    }

    pub fn cached_service_version(&self) -> Option<String> {
        self.state
            .lock()
            .ok()
            .and_then(|s| s.service_version.clone())
    }

    pub fn shutdown(&self) {
        let _ = self.shutdown_tx.send(true);
    }

    /// Sends a typed RPC request to `wdsk-service`.
    /// Returns `RpcErrorCode::ServiceError` with `"serviceUnavailable"` if the service is offline.
    pub async fn call(&self, method: RpcMethod, timeout: Duration) -> Result<RpcValue, RpcError> {
        let tx = {
            let guard = self.outgoing_tx.lock().await;
            guard.clone()
        };
        let Some(tx) = tx else {
            return Err(RpcError::new(
                RpcErrorCode::ServiceError,
                "serviceUnavailable: wdsk-service is not connected",
            ));
        };

        let id = self.req_id.fetch_add(1, Ordering::SeqCst);
        let (reply_tx, reply_rx) = oneshot::channel();
        tx.send(PendingCall {
            id,
            method,
            reply_tx,
        })
        .await
        .map_err(|_| {
            RpcError::new(
                RpcErrorCode::ServiceError,
                "serviceUnavailable: pipe channel closed",
            )
        })?;

        let started = std::time::Instant::now();
        let res = match tokio::time::timeout(timeout, reply_rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(RpcError::new(
                RpcErrorCode::ServiceError,
                "serviceUnavailable: pipe disconnected while awaiting response",
            )),
            Err(_) => Err(RpcError::new(
                RpcErrorCode::ServiceError,
                "RPC request to wdsk-service timed out",
            )),
        };
        if let Err(ref err) = res {
            warn!(
                "Pipe RPC failed (id={}, elapsed_ms={}, code={:?}): {}",
                id,
                started.elapsed().as_millis(),
                err.code,
                err.message
            );
        }
        res
    }

    async fn connection_loop(
        &self,
        mut shutdown_rx: watch::Receiver<bool>,
        on_event: Arc<dyn Fn(PipeLifecycleEvent) + Send + Sync>,
    ) {
        let mut backoff_ms = 250u64;

        loop {
            if *shutdown_rx.borrow() {
                break;
            }

            match ClientOptions::new().open(&self.pipe_name) {
                Ok(pipe) => {
                    backoff_ms = 250;
                    let session_start = std::time::Instant::now();
                    if let Err(err) = self
                        .run_connected_session(pipe, &mut shutdown_rx, &on_event)
                        .await
                    {
                        warn!(
                            "Named Pipe session ended after {}ms: {err}",
                            session_start.elapsed().as_millis()
                        );
                    }
                    self.mark_disconnected();
                }
                Err(err) => {
                    self.mark_disconnected();
                    debug!(
                        "wdsk-service pipe '{}' unavailable ({err}); retry in {backoff_ms}ms",
                        self.pipe_name
                    );
                }
            }

            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(backoff_ms)) => {}
            }
            backoff_ms = (backoff_ms * 2).min(5_000);
        }

        self.mark_disconnected();
    }

    fn mark_disconnected(&self) {
        self.connected.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.state.lock() {
            guard.service_available = false;
        }
    }

    async fn run_connected_session(
        &self,
        mut pipe: NamedPipeClient,
        shutdown_rx: &mut watch::Receiver<bool>,
        on_event: &Arc<dyn Fn(PipeLifecycleEvent) + Send + Sync>,
    ) -> Result<(), String> {
        // 1) Handshake: send Hello -> await Welcome
        write_frame(
            &mut pipe,
            &PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: env!("CARGO_PKG_VERSION").to_string(),
            },
        )
        .await
        .map_err(|e| format!("failed to send Hello: {e}"))?;

        let welcome = tokio::time::timeout(
            Duration::from_secs(5),
            read_frame::<_, PipeEnvelope>(&mut pipe),
        )
        .await
        .map_err(|_| "Welcome handshake timed out".to_string())?
        .map_err(|e| format!("Welcome read failed: {e}"))?
        .ok_or_else(|| "pipe closed before Welcome".to_string())?;

        // Create outgoing channel BEFORE publishing `connected = true` / `on_event`
        let (tx, mut rx) = mpsc::channel::<PendingCall>(64);

        match welcome {
            PipeEnvelope::Welcome {
                protocol_version,
                service_version,
                core_status,
                clash_secret,
            } => {
                if protocol_version != PROTOCOL_VERSION {
                    return Err(format!(
                        "protocol version mismatch: service={protocol_version}, client={PROTOCOL_VERSION}"
                    ));
                }
                info!(
                    "Connected to wdsk-service v{service_version} (state={:?})",
                    core_status.state
                );
                {
                    let mut guard = self.outgoing_tx.lock().await;
                    *guard = Some(tx);
                }
                if let Ok(mut guard) = self.state.lock() {
                    guard.service_available = true;
                    guard.service_version = Some(service_version);
                    guard.core_status = core_status.clone();
                    guard.clash_secret = clash_secret.clone();
                }
                self.connected.store(true, Ordering::SeqCst);
                on_event(PipeLifecycleEvent::Welcome {
                    core_status,
                    clash_secret,
                });
            }
            other => {
                return Err(format!("expected Welcome frame, got {other:?}"));
            }
        }

        // 2) Active multiplexed loop
        let mut pending: HashMap<u64, oneshot::Sender<Result<RpcValue, RpcError>>> = HashMap::new();
        let mut session_err = Ok(());

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
                maybe_call = rx.recv() => {
                    match maybe_call {
                        Some(call) => {
                            let env = PipeEnvelope::Request {
                                id: call.id,
                                method: call.method,
                            };
                            if let Err(err) = write_frame(&mut pipe, &env).await {
                                let _ = call.reply_tx.send(Err(RpcError::service_error(format!(
                                    "pipe write failed: {err}"
                                ))));
                                session_err = Err(format!("pipe write error: {err}"));
                                break;
                            }
                            // Reap timed-out callers before inserting a new pending slot
                            pending.retain(|_, reply_tx| !reply_tx.is_closed());
                            pending.insert(call.id, call.reply_tx);
                        }
                        None => break,
                    }
                }
                frame_res = read_frame::<_, PipeEnvelope>(&mut pipe) => {
                    match frame_res {
                        Ok(Some(PipeEnvelope::Response { id, result })) => {
                            if let Ok(RpcValue::CoreStarted { ref status, ref clash_secret }) = result {
                                if let Ok(mut guard) = self.state.lock() {
                                    guard.core_status = status.clone();
                                    guard.clash_secret = Some(clash_secret.clone());
                                }
                            } else if let Ok(RpcValue::CoreStatus(ref status)) = result {
                                if let Ok(mut guard) = self.state.lock() {
                                    guard.core_status = status.clone();
                                }
                            }
                            if let Some(reply_tx) = pending.remove(&id) {
                                let _ = reply_tx.send(result);
                            }
                        }
                        Ok(Some(PipeEnvelope::Event { event })) => {
                            if let ServicePushEvent::CoreState(ref st) = event {
                                if let Ok(mut guard) = self.state.lock() {
                                    guard.core_status = st.clone();
                                }
                            }
                            on_event(PipeLifecycleEvent::Push(event));
                        }
                        Ok(Some(_)) => {
                            warn!("Ignoring unexpected envelope from wdsk-service");
                        }
                        Ok(None) => {
                            session_err = Err("wdsk-service closed pipe".to_string());
                            break;
                        }
                        Err(err) => {
                            session_err = Err(format!("pipe read error: {err}"));
                            break;
                        }
                    }
                }
            }
        }

        // Clear outgoing channel and fail any in-flight callers cleanly
        {
            let mut guard = self.outgoing_tx.lock().await;
            *guard = None;
        }
        for (_, reply_tx) in pending.drain() {
            let _ = reply_tx.send(Err(RpcError::service_error(
                "serviceUnavailable: pipe disconnected",
            )));
        }

        session_err
    }
}

#[cfg(test)]
mod tests {
    use tokio::net::windows::named_pipe::ServerOptions;
    use wdsk_protocol::dto::CoreStatusDto;

    use super::*;

    #[tokio::test]
    async fn pipe_client_handles_degraded_connect_ping_and_reconnect() {
        let pipe_name = format!(
            r"\\.\pipe\wdsk-client-test-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        );

        // 1) Start client BEFORE server exists -> must operate in degraded mode without crashing
        let client = PipeClient::start(pipe_name.clone(), |_| {});
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(!client.is_service_available());
        let err = client
            .call(RpcMethod::Ping, Duration::from_secs(1))
            .await
            .unwrap_err();
        assert!(err.message.contains("serviceUnavailable"));

        // 2) Start lightweight mock PipeServer using wdsk-protocol -> client auto-reconnects and Ping succeeds
        let srv_pipe_name = pipe_name.clone();
        let srv_handle = tokio::spawn(async move {
            let mut srv = ServerOptions::new()
                .first_pipe_instance(true)
                .create(&srv_pipe_name)
                .unwrap();
            srv.connect().await.unwrap();

            let hello: PipeEnvelope = read_frame(&mut srv).await.unwrap().unwrap();
            assert!(matches!(hello, PipeEnvelope::Hello { .. }));

            write_frame(
                &mut srv,
                &PipeEnvelope::Welcome {
                    protocol_version: PROTOCOL_VERSION,
                    service_version: "3.0.0-mock".to_string(),
                    core_status: CoreStatusDto::default(),
                    clash_secret: Some("mock-secret".to_string()),
                },
            )
            .await
            .unwrap();

            if let Ok(Some(PipeEnvelope::Request {
                id,
                method: RpcMethod::Ping,
            })) = read_frame::<_, PipeEnvelope>(&mut srv).await
            {
                let _ = write_frame(
                    &mut srv,
                    &PipeEnvelope::Response {
                        id,
                        result: Ok(RpcValue::Pong {
                            service_version: "3.0.0-mock".to_string(),
                            uptime_sec: 1,
                        }),
                    },
                )
                .await;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        });

        // Wait up to 3s for client auto-reconnect
        let mut connected = false;
        for _ in 0..30 {
            if client.is_service_available() {
                connected = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(connected, "PipeClient must auto-reconnect to PipeServer");
        assert_eq!(client.cached_clash_secret().as_deref(), Some("mock-secret"));

        let pong = client
            .call(RpcMethod::Ping, Duration::from_secs(2))
            .await
            .expect("Ping must succeed");
        assert!(matches!(pong, RpcValue::Pong { .. }));

        client.shutdown();
        let _ = tokio::time::timeout(Duration::from_secs(3), srv_handle).await;
    }

    #[test]
    fn pipe_client_starts_outside_tokio_runtime() {
        let pipe_name = format!(
            r"\\.\pipe\wdsk-client-sync-test-{}-{}",
            std::process::id(),
            rand::random::<u32>()
        );

        let handle = std::thread::spawn(move || {
            assert!(
                tokio::runtime::Handle::try_current().is_err(),
                "test thread must not have an active Tokio runtime"
            );
            let client = PipeClient::start(pipe_name, |_| {});
            std::thread::sleep(Duration::from_millis(50));
            assert!(!client.is_service_available());
            client.shutdown();
        });

        handle
            .join()
            .expect("PipeClient::start must not panic outside a Tokio runtime");
    }
}
