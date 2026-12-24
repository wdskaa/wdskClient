use serde::de::DeserializeOwned;
use serde::Serialize;
use thiserror::Error;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::MAX_FRAME_SIZE;

#[derive(Debug, Error)]
pub enum FramingError {
    #[error("frame length {0} is invalid (must be 1..={MAX_FRAME_SIZE})")]
    InvalidFrameLength(usize),

    #[error("invalid JSON payload: {0}")]
    InvalidJson(#[from] serde_json::Error),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Reads a single `[u32 LE length][UTF-8 JSON]` frame.
/// Returns `Ok(None)` on clean EOF right at a frame boundary.
/// Rejects `len == 0` and `len > MAX_FRAME_SIZE` BEFORE allocating any payload buffer.
pub async fn read_frame<R, T>(reader: &mut R) -> Result<Option<T>, FramingError>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len_buf = [0u8; 4];
    let mut read_so_far = 0usize;
    while read_so_far < 4 {
        let n = reader.read(&mut len_buf[read_so_far..]).await?;
        if n == 0 {
            if read_so_far == 0 {
                return Ok(None);
            }
            return Err(FramingError::Io(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "truncated frame length header",
            )));
        }
        read_so_far += n;
    }

    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > MAX_FRAME_SIZE {
        return Err(FramingError::InvalidFrameLength(len));
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload).await?;
    let parsed = serde_json::from_slice(&payload)?;
    Ok(Some(parsed))
}

/// Serializes `msg` as UTF-8 JSON and writes `[u32 LE length][payload]`, then flushes.
pub async fn write_frame<W, T>(writer: &mut W, msg: &T) -> Result<(), FramingError>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let payload = serde_json::to_vec(msg)?;
    if payload.is_empty() || payload.len() > MAX_FRAME_SIZE {
        return Err(FramingError::InvalidFrameLength(payload.len()));
    }
    let len_bytes = (payload.len() as u32).to_le_bytes();
    writer.write_all(&len_bytes).await?;
    writer.write_all(&payload).await?;
    writer.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::pin::Pin;
    use std::task::{Context, Poll};

    use tokio::io::{AsyncRead, ReadBuf};

    use super::*;
    use crate::dto::{
        ChromePolicySpec, CoreModeDto, CoreStartSpec, CoreStateDto, CoreStatusDto,
        DpiConflictDto, PanicServiceReportDto, ServiceDiagnosticsDto, TunStackDto,
        ZapretStatusDto, ZapretStrategyReq, ZapretToggleResultDto,
    };
    use crate::rpc::{PipeEnvelope, RpcError, RpcErrorCode, RpcMethod, RpcValue, ServicePushEvent};
    use crate::PROTOCOL_VERSION;

    /// Reader that yields at most `chunk_size` bytes per `poll_read` to test partial reads.
    struct ChunkedReader {
        data: Vec<u8>,
        pos: usize,
        chunk_size: usize,
    }

    impl AsyncRead for ChunkedReader {
        fn poll_read(
            mut self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<std::io::Result<()>> {
            if self.pos >= self.data.len() {
                return Poll::Ready(Ok(()));
            }
            let remaining = self.data.len() - self.pos;
            let to_copy = remaining.min(self.chunk_size).min(buf.remaining());
            buf.put_slice(&self.data[self.pos..self.pos + to_copy]);
            self.pos += to_copy;
            Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn roundtrip_all_envelopes_and_coalesced_frames() {
        let envelopes = vec![
            PipeEnvelope::Hello {
                protocol_version: PROTOCOL_VERSION,
                client_version: "3.0.0".to_string(),
            },
            PipeEnvelope::Welcome {
                protocol_version: PROTOCOL_VERSION,
                service_version: "3.0.0".to_string(),
                core_status: CoreStatusDto::default(),
                clash_secret: Some("deadbeef".to_string()),
            },
            PipeEnvelope::Request {
                id: 1,
                method: RpcMethod::Ping,
            },
            PipeEnvelope::Request {
                id: 2,
                method: RpcMethod::CoreStart(Box::new(CoreStartSpec {
                    mode: CoreModeDto::Core,
                    tun_active: true,
                    tun_mode: crate::dto::TunModeDto::Scoped,
                    enable_dns_guard: true,
                    fallback_process_names: vec![],
                    tun_stack: TunStackDto::System,
                    mixed_port: 12080,
                    clash_api_port: 19090,
                    active_main_server_id: Some("srv-1".to_string()),
                    active_game_server_id: None,
                    singbox_config: serde_json::json!({"log": {"level": "info"}}),
                    xray_config: None,
                    xray_bridge_ports: vec![],
                })),
            },
            PipeEnvelope::Request {
                id: 3,
                method: RpcMethod::SyncChromePolicies(ChromePolicySpec::PacScript {
                    pac_url: "http://127.0.0.1:12081/proxy.pac?v=1".to_string(),
                }),
            },
            PipeEnvelope::Request {
                id: 4,
                method: RpcMethod::ZapretTestStrategy(ZapretStrategyReq {
                    service_name: "zapret".to_string(),
                    strategy_filename: "general (ALT).bat".to_string(),
                    preserve_game_filter_ports: Some("49152-65535".to_string()),
                }),
            },
            PipeEnvelope::Response {
                id: 1,
                result: Ok(RpcValue::Pong {
                    service_version: "3.0.0".to_string(),
                    uptime_sec: 42,
                }),
            },
            PipeEnvelope::Response {
                id: 2,
                result: Ok(RpcValue::CoreStarted {
                    status: CoreStatusDto {
                        state: CoreStateDto::Connected,
                        ..CoreStatusDto::default()
                    },
                    clash_secret: "secret".to_string(),
                }),
            },
            PipeEnvelope::Response {
                id: 3,
                result: Ok(RpcValue::ZapretStatus(ZapretStatusDto {
                    installed: true,
                    running: true,
                    detected_root_dir: Some(r"C:\zapret".to_string()),
                })),
            },
            PipeEnvelope::Response {
                id: 4,
                result: Ok(RpcValue::ZapretToggleResult(ZapretToggleResultDto {
                    installed: true,
                    running: false,
                    detected_root_dir: None,
                    error: None,
                })),
            },
            PipeEnvelope::Response {
                id: 5,
                result: Ok(RpcValue::PanicReport(PanicServiceReportDto {
                    killed_processes: 1,
                    dns_flushed: true,
                    zapret_restarted: Some(true),
                    errors: vec![],
                })),
            },
            PipeEnvelope::Response {
                id: 6,
                result: Ok(RpcValue::Diagnostics(ServiceDiagnosticsDto {
                    service_version: "3.0.0".to_string(),
                    bin_dir: r"C:\Program Files\wdskClient\bin".to_string(),
                    missing_binaries: vec![],
                    conflicting_dpi_processes: vec![DpiConflictDto {
                        pid: 1234,
                        name: "goodbyedpi.exe".to_string(),
                        path: r"C:\dpi\goodbyedpi.exe".to_string(),
                    }],
                })),
            },
            PipeEnvelope::Response {
                id: 7,
                result: Err(RpcError::new(RpcErrorCode::InvalidInput, "bad input")),
            },
            PipeEnvelope::Event {
                event: ServicePushEvent::CoreState(CoreStatusDto::default()),
            },
            PipeEnvelope::Event {
                event: ServicePushEvent::ZapretDoctorLog {
                    line: "testing...".to_string(),
                },
            },
        ];

        // Write all frames coalesced into a single buffer
        let mut wire = Vec::new();
        for env in &envelopes {
            write_frame(&mut wire, env).await.unwrap();
        }

        // Read back with 3-byte chunks to force partial header & partial payload reads
        let mut reader = ChunkedReader {
            data: wire,
            pos: 0,
            chunk_size: 3,
        };
        for expected in &envelopes {
            let decoded: Option<PipeEnvelope> = read_frame(&mut reader).await.unwrap();
            assert_eq!(decoded.as_ref(), Some(expected));
        }

        // Clean EOF after last frame
        let eof: Option<PipeEnvelope> = read_frame(&mut reader).await.unwrap();
        assert!(eof.is_none());
    }

    #[tokio::test]
    async fn rejects_zero_and_oversized_frame_lengths() {
        let mut zero_buf: &[u8] = &0u32.to_le_bytes();
        let err = read_frame::<_, PipeEnvelope>(&mut zero_buf)
            .await
            .unwrap_err();
        assert!(matches!(err, FramingError::InvalidFrameLength(0)));

        let too_big = (MAX_FRAME_SIZE + 1) as u32;
        let mut big_buf: &[u8] = &too_big.to_le_bytes();
        let err = read_frame::<_, PipeEnvelope>(&mut big_buf)
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            FramingError::InvalidFrameLength(n) if n == MAX_FRAME_SIZE + 1
        ));
    }

    #[tokio::test]
    async fn rejects_corrupted_utf8_and_json_and_truncated_header() {
        let bad_bytes = vec![0xFF, 0xFE, 0xFD];
        let mut wire = (bad_bytes.len() as u32).to_le_bytes().to_vec();
        wire.extend_from_slice(&bad_bytes);
        let mut slice: &[u8] = &wire;
        let err = read_frame::<_, PipeEnvelope>(&mut slice).await.unwrap_err();
        assert!(matches!(err, FramingError::InvalidJson(_)));

        let mut trunc: &[u8] = &[1u8, 2u8];
        let err = read_frame::<_, PipeEnvelope>(&mut trunc).await.unwrap_err();
        assert!(matches!(err, FramingError::Io(_)));
    }
}
