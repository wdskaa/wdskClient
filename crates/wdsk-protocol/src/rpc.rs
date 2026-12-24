use serde::{Deserialize, Serialize};

use crate::dto::{
    ChromePolicySpec, CoreStartSpec, CoreStatusDto, PanicServiceReportDto, ServiceDiagnosticsDto,
    ServiceLogsBundleDto, ZapretStatusDto, ZapretStrategyReq, ZapretToggleResultDto,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RpcErrorCode {
    ProtocolMismatch,
    Unauthorized,
    InvalidInput,
    NotFound,
    Busy,
    CoreStartFailed,
    ServiceError,
    Internal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcError {
    pub code: RpcErrorCode,
    pub message: String,
}

impl RpcError {
    pub fn new(code: RpcErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(RpcErrorCode::InvalidInput, message)
    }

    pub fn service_error(message: impl Into<String>) -> Self {
        Self::new(RpcErrorCode::ServiceError, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(RpcErrorCode::Internal, message)
    }
}

/// Strictly closed allowlist of privileged operations exposed by `wdsk-service`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "snake_case")]
pub enum RpcMethod {
    Ping,
    CoreStart(Box<CoreStartSpec>),
    CoreStop,
    CoreGetStatus,
    CoreGetLogs {
        tail: usize,
    },
    ResetTcp {
        process_names: Vec<String>,
        flush_dns: bool,
    },
    FlushDns,
    CleanupGhostWintun,
    SyncChromePolicies(ChromePolicySpec),
    ZapretQueryStatus {
        service_name: String,
    },
    ZapretToggleService {
        service_name: String,
    },
    ZapretTestStrategy(ZapretStrategyReq),
    ZapretCancelTest,
    ZapretApplyStrategy(ZapretStrategyReq),
    ZapretRollback {
        service_name: String,
    },
    PanicReset {
        zapret_service_name: String,
    },
    DiagnosticsProbe {
        zapret_root_dir: Option<String>,
    },
    DiagnosticsGetServiceLogs {
        max_bytes_per_file: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum RpcValue {
    Unit,
    Pong {
        service_version: String,
        uptime_sec: u64,
    },
    CoreStarted {
        status: CoreStatusDto,
        clash_secret: String,
    },
    CoreStatus(CoreStatusDto),
    Logs(Vec<String>),
    TcpResetCount(u32),
    WintunRemovedCount(u32),
    ZapretStatus(ZapretStatusDto),
    ZapretToggleResult(ZapretToggleResultDto),
    ZapretApplied {
        applied: bool,
    },
    PanicReport(PanicServiceReportDto),
    Diagnostics(ServiceDiagnosticsDto),
    ServiceLogs(ServiceLogsBundleDto),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "event", content = "payload", rename_all = "snake_case")]
pub enum ServicePushEvent {
    CoreState(CoreStatusDto),
    ZapretDoctorLog { line: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PipeEnvelope {
    Hello {
        protocol_version: u16,
        client_version: String,
    },
    Welcome {
        protocol_version: u16,
        service_version: String,
        core_status: CoreStatusDto,
        clash_secret: Option<String>,
    },
    Request {
        id: u64,
        #[serde(flatten)]
        method: RpcMethod,
    },
    Response {
        id: u64,
        result: Result<RpcValue, RpcError>,
    },
    Event {
        #[serde(flatten)]
        event: ServicePushEvent,
    },
}
