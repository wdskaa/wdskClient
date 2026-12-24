pub mod dto;
pub mod framing;
pub mod logging;
pub mod rpc;
pub mod validation;

pub const PROTOCOL_VERSION: u16 = 1;
pub const PIPE_NAME: &str = r"\\.\pipe\wdsk-client-service-v1";
pub const SERVICE_NAME: &str = "wdsk-service";
pub const MAX_FRAME_SIZE: usize = 2 * 1024 * 1024; // 2 MiB
