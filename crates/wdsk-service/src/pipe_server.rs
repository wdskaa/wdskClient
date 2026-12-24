use std::ffi::{c_void, OsStr};
use std::os::windows::io::AsRawHandle;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::{broadcast, watch};
use tracing::{debug, info, warn};
use wdsk_protocol::dto::{PanicServiceReportDto, ServiceLogsBundleDto};
use wdsk_protocol::framing::{read_frame, write_frame};
use wdsk_protocol::logging::{read_tail_merged, redact_secrets, MAX_RPC_LOG_BYTES_PER_FILE};
use wdsk_protocol::rpc::{
    PipeEnvelope, RpcError, RpcErrorCode, RpcMethod, RpcValue, ServicePushEvent,
};
use wdsk_protocol::validation::normalize_windows_path;
use wdsk_protocol::{PIPE_NAME, PROTOCOL_VERSION};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, IsValidSid,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, SID_AND_ATTRIBUTES, TOKEN_ELEVATION_TYPE,
    TOKEN_GROUPS, TOKEN_INFORMATION_CLASS, TOKEN_LINKED_TOKEN, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    TOKEN_USER, TokenElevationType, TokenElevationTypeLimited, TokenGroups, TokenIntegrityLevel,
    TokenIsAppContainer, TokenLinkedToken, TokenSessionId, TokenUser,
};
use windows::Win32::System::Pipes::GetNamedPipeClientProcessId;
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

use crate::chrome_policy::sync_hklm_chrome_policies;
use crate::core_manager::CoreManager;
use crate::diagnostics::{kill_stuck_core_processes, probe_diagnostics};
use crate::runtime_fs::{to_wide_null, LocalFreeGuard};
use crate::tcp_reset::{flush_dns_cache, reset_external_tcp_connections};
use crate::wintun_cleanup::cleanup_ghost_wintun_adapters;
use crate::zapret_scm::ZapretManager;

/// Protected SDDL for the service Named Pipe:
/// - `SY` (SYSTEM): Generic All
/// - `BA` (Administrators): Generic All
/// - `IU` (Interactive Users): Generic Read + Generic Write
pub const PIPE_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)";

/// Minimum mandatory integrity level required for pipe clients (`Medium` = `0x2000`).
/// Rejects Untrusted (`0x0000`) and Low (`0x1000`) integrity processes while allowing
/// standard interactive users (`0x2000`), Medium+ (`0x2100`), and elevated admins (`0x3000`).
pub const MIN_CLIENT_INTEGRITY_RID: u32 = 0x2000;

/// Built-in Windows groups authorized to control `wdsk-service` (WireGuard / OpenVPN Interactive Service model):
/// - `BUILTIN\Administrators` (`S-1-5-32-544`)
/// - `BUILTIN\Network Configuration Operators` (`S-1-5-32-556`)
pub const BUILTIN_ADMINISTRATORS_SID: &str = "S-1-5-32-544";
pub const BUILTIN_NETWORK_CONFIG_OPERATORS_SID: &str = "S-1-5-32-556";

/// WinNT `SID_AND_ATTRIBUTES.Attributes` flags for `TokenGroups`.
pub const SE_GROUP_ENABLED: u32 = 0x0000_0004;
pub const SE_GROUP_USE_FOR_DENY_ONLY: u32 = 0x0000_0010;

#[derive(Debug, Clone)]
pub struct PipeServerConfig {
    pub pipe_name: String,
    pub allowed_client_exe: PathBuf,
    pub apply_sddl: bool,
    /// Optional explicit owner SID binding (e.g. `"S-1-5-21-..."`).
    /// `None` in production allows any non-system interactive user on the machine
    /// (required for `perMachine` Windows service serving standard users).
    pub allowed_client_sid: Option<String>,
    #[cfg(any(debug_assertions, test))]
    pub require_interactive_session: bool,
}

impl PipeServerConfig {
    /// Production configuration: listens on `\\.\pipe\wdsk-client-service-v1` and allows
    /// ONLY `<install_dir>\wdskClient.exe` running in an interactive user session (`SessionId != 0`)
    /// under a non-system, non-AppContainer user token with at least Medium integrity.
    pub fn production() -> std::io::Result<Self> {
        let exe = std::env::current_exe()?;
        let install_dir = exe
            .parent()
            .ok_or_else(|| std::io::Error::other("cannot determine service install dir"))?;
        Ok(Self {
            pipe_name: PIPE_NAME.to_string(),
            allowed_client_exe: install_dir.join("wdskClient.exe"),
            apply_sddl: true,
            allowed_client_sid: None,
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
                            Ok((pid, sid)) => {
                                debug!("Verified Named Pipe client PID {pid} (SID {sid})");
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

struct HandleGuard(HANDLE);
impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenGroupEntry {
    pub sid: String,
    pub attributes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientTokenInfo {
    pub user_sid: String,
    pub session_id: u32,
    pub integrity_rid: u32,
    pub is_app_container: bool,
    pub primary_groups: Vec<TokenGroupEntry>,
    pub is_uac_limited: bool,
    pub linked_groups: Option<Vec<TokenGroupEntry>>,
}

/// Returns `true` if `sid` is `BUILTIN\Administrators` (`S-1-5-32-544`) or
/// `BUILTIN\Network Configuration Operators` (`S-1-5-32-556`).
pub fn is_privileged_group_sid(sid: &str) -> bool {
    let u = sid.trim().to_ascii_uppercase();
    matches!(
        u.as_str(),
        BUILTIN_ADMINISTRATORS_SID | BUILTIN_NETWORK_CONFIG_OPERATORS_SID
    )
}

/// Returns `true` if `groups` contains an active (enabled and NOT deny-only) entry
/// for `BUILTIN\Administrators` or `BUILTIN\Network Configuration Operators`.
pub fn has_enabled_privileged_group(groups: &[TokenGroupEntry]) -> bool {
    groups.iter().any(|g| {
        is_privileged_group_sid(&g.sid)
            && (g.attributes & SE_GROUP_ENABLED) != 0
            && (g.attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0
    })
}

/// Returns `true` if `sid` belongs to a built-in service, system, anonymous, or virtual account
/// that must never act as an interactive desktop UI client.
pub fn is_disallowed_user_sid(sid: &str) -> bool {
    let u = sid.trim().to_ascii_uppercase();
    if u.is_empty() {
        return true;
    }
    matches!(
        u.as_str(),
        "S-1-0-0"   // Null SID
        | "S-1-1-0" // Everyone
        | "S-1-5-7" // Anonymous Logon
        | "S-1-5-18" // LocalSystem
        | "S-1-5-19" // LocalService
        | "S-1-5-20" // NetworkService
    ) || u.starts_with("S-1-5-80-") // NT SERVICE\*
        || u.starts_with("S-1-5-90-") // Window Manager
        || u.starts_with("S-1-5-96-") // Font Driver Host
}

/// Pure policy validation for a pipe client's token metadata (unit-testable without Win32).
pub fn validate_client_token_info(
    info: &ClientTokenInfo,
    require_interactive_session: bool,
    allowed_client_sid: Option<&str>,
) -> Result<(), String> {
    if require_interactive_session && info.session_id == 0 {
        return Err("rejected Session 0 client token".to_string());
    }
    if info.is_app_container {
        return Err(format!(
            "rejected AppContainer client token (SID {})",
            info.user_sid
        ));
    }
    if info.integrity_rid < MIN_CLIENT_INTEGRITY_RID {
        return Err(format!(
            "rejected low-integrity client token (RID 0x{:x} < 0x{:x}, SID {})",
            info.integrity_rid, MIN_CLIENT_INTEGRITY_RID, info.user_sid
        ));
    }
    if is_disallowed_user_sid(&info.user_sid) {
        return Err(format!(
            "rejected non-interactive/system client SID '{}'",
            info.user_sid
        ));
    }
    if let Some(expected_sid) = allowed_client_sid {
        if !info.user_sid.eq_ignore_ascii_case(expected_sid.trim()) {
            return Err(format!(
                "unauthorized client SID '{}' (expected '{}')",
                info.user_sid, expected_sid
            ));
        }
    }

    let authorized_by_group = has_enabled_privileged_group(&info.primary_groups)
        || (info.is_uac_limited
            && info
                .linked_groups
                .as_deref()
                .is_some_and(has_enabled_privileged_group));
    if !authorized_by_group {
        return Err(
            "access denied: user must be a member of BUILTIN\\Administrators or BUILTIN\\Network Configuration Operators"
                .to_string(),
        );
    }

    Ok(())
}

/// Returns the string SID of the current process token (useful for diagnostics and tests).
pub fn current_process_user_sid() -> Result<String, String> {
    let info = unsafe { query_token_info_from_process_handle(GetCurrentProcess())? };
    Ok(info.user_sid)
}

unsafe fn sid_to_string(sid: PSID) -> Result<String, String> {
    if !IsValidSid(sid).as_bool() {
        return Err("SID is invalid".to_string());
    }
    let mut sid_pwstr = PWSTR::null();
    ConvertSidToStringSidW(sid, &mut sid_pwstr)
        .map_err(|e| format!("ConvertSidToStringSidW failed: {e}"))?;
    let _sid_guard = LocalFreeGuard(sid_pwstr.0 as *mut c_void);
    sid_pwstr
        .to_string()
        .map_err(|e| format!("ConvertSidToStringSidW UTF-16 decode failed: {e}"))
}

unsafe fn query_token_groups(token: HANDLE) -> Result<Vec<TokenGroupEntry>, String> {
    let (buf, byte_len) = query_token_buffer(token, TokenGroups)?;
    let groups_offset = std::mem::offset_of!(TOKEN_GROUPS, Groups);
    if byte_len < groups_offset {
        return Err("TokenGroups buffer too small".to_string());
    }
    let group_count = *(buf.as_ptr() as *const u32) as usize;
    let max_entries = byte_len.saturating_sub(groups_offset) / std::mem::size_of::<SID_AND_ATTRIBUTES>();
    if group_count > max_entries {
        return Err("TokenGroups buffer smaller than GroupCount".to_string());
    }

    let groups_ptr = (buf.as_ptr() as *const u8).add(groups_offset) as *const SID_AND_ATTRIBUTES;
    let slice = std::slice::from_raw_parts(groups_ptr, group_count);
    let mut out = Vec::with_capacity(group_count);
    for entry in slice {
        if !IsValidSid(entry.Sid).as_bool() {
            continue;
        }
        if let Ok(sid) = sid_to_string(entry.Sid) {
            out.push(TokenGroupEntry {
                sid,
                attributes: entry.Attributes,
            });
        }
    }
    Ok(out)
}

unsafe fn query_token_buffer(
    token: HANDLE,
    class: TOKEN_INFORMATION_CLASS,
) -> Result<(Vec<usize>, usize), String> {
    let mut needed = 0u32;
    let _ = GetTokenInformation(token, class, None, 0, &mut needed);
    if needed == 0 {
        return Err(format!("GetTokenInformation({:?}) returned size 0", class));
    }
    let word_len = (needed as usize).div_ceil(std::mem::size_of::<usize>());
    let mut buf = vec![0usize; word_len];
    let byte_len = buf.len() * std::mem::size_of::<usize>();
    GetTokenInformation(
        token,
        class,
        Some(buf.as_mut_ptr() as *mut c_void),
        byte_len as u32,
        &mut needed,
    )
    .map_err(|e| format!("GetTokenInformation({:?}) failed: {e}", class))?;
    Ok((buf, byte_len))
}

unsafe fn query_token_info_from_process_handle(proc_handle: HANDLE) -> Result<ClientTokenInfo, String> {
    let mut token = HANDLE::default();
    OpenProcessToken(proc_handle, TOKEN_QUERY, &mut token)
        .map_err(|e| format!("OpenProcessToken failed: {e}"))?;
    let _token_guard = HandleGuard(token);

    // 1) TokenSessionId (u32)
    let mut session_id = 0u32;
    let mut ret_len = 0u32;
    GetTokenInformation(
        token,
        TokenSessionId,
        Some(&mut session_id as *mut u32 as *mut c_void),
        std::mem::size_of::<u32>() as u32,
        &mut ret_len,
    )
    .map_err(|e| format!("GetTokenInformation(TokenSessionId) failed: {e}"))?;

    // 2) TokenIsAppContainer (u32)
    let mut is_app_container_raw = 0u32;
    let mut ac_len = 0u32;
    GetTokenInformation(
        token,
        TokenIsAppContainer,
        Some(&mut is_app_container_raw as *mut u32 as *mut c_void),
        std::mem::size_of::<u32>() as u32,
        &mut ac_len,
    )
    .map_err(|e| format!("GetTokenInformation(TokenIsAppContainer) failed: {e}"))?;

    // 3) TokenIntegrityLevel -> final sub-authority RID
    let (il_buf, il_bytes) = query_token_buffer(token, TokenIntegrityLevel)?;
    if il_bytes < std::mem::size_of::<TOKEN_MANDATORY_LABEL>() {
        return Err("TokenIntegrityLevel buffer too small".to_string());
    }
    let tml = &*(il_buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
    if !IsValidSid(tml.Label.Sid).as_bool() {
        return Err("TokenIntegrityLevel SID is invalid".to_string());
    }
    let count_ptr = GetSidSubAuthorityCount(tml.Label.Sid);
    if count_ptr.is_null() || *count_ptr == 0 {
        return Err("TokenIntegrityLevel SID has no sub-authorities".to_string());
    }
    let last_idx = (*count_ptr - 1) as u32;
    let rid_ptr = GetSidSubAuthority(tml.Label.Sid, last_idx);
    if rid_ptr.is_null() {
        return Err("GetSidSubAuthority returned null".to_string());
    }
    let integrity_rid = *rid_ptr;

    // 4) TokenUser -> ConvertSidToStringSidW
    let (user_buf, user_bytes) = query_token_buffer(token, TokenUser)?;
    if user_bytes < std::mem::size_of::<TOKEN_USER>() {
        return Err("TokenUser buffer too small".to_string());
    }
    let tu = &*(user_buf.as_ptr() as *const TOKEN_USER);
    let user_sid = sid_to_string(tu.User.Sid)?;

    // 5) TokenGroups on primary token; if not yet authorized, inspect UAC split-token linked token
    let primary_groups = query_token_groups(token)?;
    let mut is_uac_limited = false;
    let mut linked_groups = None;

    if !has_enabled_privileged_group(&primary_groups) {
        let mut elev_type = TOKEN_ELEVATION_TYPE::default();
        let mut elev_len = 0u32;
        if GetTokenInformation(
            token,
            TokenElevationType,
            Some(&mut elev_type as *mut TOKEN_ELEVATION_TYPE as *mut c_void),
            std::mem::size_of::<TOKEN_ELEVATION_TYPE>() as u32,
            &mut elev_len,
        )
        .is_ok()
            && elev_type == TokenElevationTypeLimited
        {
            is_uac_limited = true;
            let mut linked = TOKEN_LINKED_TOKEN::default();
            let mut linked_len = 0u32;
            if GetTokenInformation(
                token,
                TokenLinkedToken,
                Some(&mut linked as *mut TOKEN_LINKED_TOKEN as *mut c_void),
                std::mem::size_of::<TOKEN_LINKED_TOKEN>() as u32,
                &mut linked_len,
            )
            .is_ok()
                && !linked.LinkedToken.is_invalid()
            {
                let _linked_guard = HandleGuard(linked.LinkedToken);
                linked_groups = Some(query_token_groups(linked.LinkedToken)?);
            }
        }
    }

    Ok(ClientTokenInfo {
        user_sid,
        session_id,
        integrity_rid,
        is_app_container: is_app_container_raw != 0,
        primary_groups,
        is_uac_limited,
        linked_groups,
    })
}

unsafe fn query_image_path_from_handle(proc_handle: HANDLE) -> Result<String, String> {
    let mut buf = vec![0u16; 1024];
    let mut size = buf.len() as u32;
    QueryFullProcessImageNameW(
        proc_handle,
        PROCESS_NAME_WIN32,
        PWSTR(buf.as_mut_ptr()),
        &mut size,
    )
    .map_err(|e| format!("QueryFullProcessImageNameW failed: {e}"))?;
    Ok(String::from_utf16_lossy(&buf[..size as usize]))
}

/// Verifies client PID, process token (SID, SessionId, IntegrityLevel, non-AppContainer),
/// and full image path on a single pinned `OpenProcess` HANDLE BEFORE reading a single byte.
fn verify_pipe_client(
    pipe: &NamedPipeServer,
    cfg: &PipeServerConfig,
) -> Result<(u32, String), String> {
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

    // Open a single process HANDLE and re-verify pipe client PID to eliminate PID reuse races.
    let proc_handle = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, client_pid)
            .map_err(|e| format!("OpenProcess({client_pid}) failed: {e}"))?
    };
    let _proc_guard = HandleGuard(proc_handle);

    let mut pid_recheck = 0u32;
    unsafe {
        GetNamedPipeClientProcessId(handle, &mut pid_recheck)
            .map_err(|e| format!("GetNamedPipeClientProcessId recheck failed: {e}"))?;
    }
    if pid_recheck != client_pid {
        return Err(format!(
            "client PID changed during verification ({client_pid} -> {pid_recheck})"
        ));
    }

    #[cfg(any(debug_assertions, test))]
    let check_session = cfg.require_interactive_session;
    #[cfg(not(any(debug_assertions, test)))]
    let check_session = true;

    let token_info = unsafe { query_token_info_from_process_handle(proc_handle)? };
    validate_client_token_info(
        &token_info,
        check_session,
        cfg.allowed_client_sid.as_deref(),
    )?;

    let actual_path = unsafe { query_image_path_from_handle(proc_handle)? };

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

    Ok((client_pid, token_info.user_sid))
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
            ctx.core.restore_dns_guard();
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
        RpcMethod::DiagnosticsGetServiceLogs { max_bytes_per_file } => {
            let cap = max_bytes_per_file.clamp(1024, MAX_RPC_LOG_BYTES_PER_FILE);
            let logs_dir = ctx.core.runtime_dir().join("logs");
            let bundle = tokio::task::spawn_blocking(move || -> Result<ServiceLogsBundleDto, String> {
                crate::runtime_fs::ensure_no_reparse_points(&logs_dir)
                    .map_err(|e| format!("unsafe logs dir: {e}"))?;
                let (svc_raw, svc_trunc) = read_tail_merged(&logs_dir.join("service.log"), cap)
                    .unwrap_or_else(|e| (format!("[failed to read service.log: {e}]\n"), false));
                let (core_raw, core_trunc) = read_tail_merged(&logs_dir.join("core.log"), cap)
                    .unwrap_or_else(|e| (format!("[failed to read core.log: {e}]\n"), false));
                let mut service_log = redact_secrets(&svc_raw).into_owned();
                let mut core_log = redact_secrets(&core_raw).into_owned();
                let mut truncated = svc_trunc || core_trunc;

                // Guarantee the serialized JSON payload stays safely below the 2 MiB RPC frame cap
                // even after JSON escaping (\r\n, \\, \", \u001b ANSI codes) and redaction expansion.
                const SAFE_JSON_BUDGET: usize = 1_750 * 1024;
                let trim_front = |s: &mut String, target_bytes: usize| {
                    if s.len() <= target_bytes {
                        return;
                    }
                    let mut start = s.len().saturating_sub(target_bytes);
                    while start < s.len() && !s.is_char_boundary(start) {
                        start += 1;
                    }
                    if let Some(nl) = s[start..].find('\n') {
                        start = (start + nl + 1).min(s.len());
                    }
                    s.drain(..start);
                };
                for _ in 0..4 {
                    let est_len = serde_json::to_string(&service_log)
                        .map(|s| s.len())
                        .unwrap_or(service_log.len())
                        + serde_json::to_string(&core_log)
                            .map(|s| s.len())
                            .unwrap_or(core_log.len());
                    if est_len <= SAFE_JSON_BUDGET {
                        break;
                    }
                    truncated = true;
                    let half = (service_log.len().max(core_log.len()) / 2).max(16 * 1024);
                    trim_front(&mut service_log, half);
                    trim_front(&mut core_log, half);
                }

                Ok(ServiceLogsBundleDto {
                    service_log,
                    core_log,
                    truncated,
                })
            })
            .await
            .map_err(|e| RpcError::internal(e.to_string()))?
            .map_err(RpcError::service_error)?;
            Ok(RpcValue::ServiceLogs(bundle))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(sid: &str, attributes: u32) -> TokenGroupEntry {
        TokenGroupEntry {
            sid: sid.to_string(),
            attributes,
        }
    }

    fn elevated_admin_token() -> ClientTokenInfo {
        ClientTokenInfo {
            user_sid: "S-1-5-21-3623811015-3361044348-30300820-1001".to_string(),
            session_id: 1,
            integrity_rid: 0x3000, // High IL
            is_app_container: false,
            primary_groups: vec![
                group("S-1-5-32-545", SE_GROUP_ENABLED),
                group(BUILTIN_ADMINISTRATORS_SID, SE_GROUP_ENABLED),
            ],
            is_uac_limited: false,
            linked_groups: None,
        }
    }

    #[test]
    fn allows_elevated_admin_uac_split_admin_and_netops_in_primary_or_linked() {
        // 1) Elevated admin (Administrators enabled in primary token)
        let admin = elevated_admin_token();
        assert!(validate_client_token_info(&admin, true, None).is_ok());
        assert!(validate_client_token_info(
            &admin,
            true,
            Some("s-1-5-21-3623811015-3361044348-30300820-1001")
        )
        .is_ok());

        // 2) UAC split-token admin (Medium IL, deny-only in primary, enabled in linked token)
        let uac_admin = ClientTokenInfo {
            user_sid: "S-1-12-1-123456789-987654321-111111111-222222222".to_string(),
            session_id: 2,
            integrity_rid: 0x2000,
            is_app_container: false,
            primary_groups: vec![
                group("S-1-5-32-545", SE_GROUP_ENABLED),
                group(BUILTIN_ADMINISTRATORS_SID, SE_GROUP_USE_FOR_DENY_ONLY),
            ],
            is_uac_limited: true,
            linked_groups: Some(vec![group(BUILTIN_ADMINISTRATORS_SID, SE_GROUP_ENABLED)]),
        };
        assert!(validate_client_token_info(&uac_admin, true, None).is_ok());

        // 3) Network Configuration Operators active in primary token
        let netops_primary = ClientTokenInfo {
            primary_groups: vec![group(
                BUILTIN_NETWORK_CONFIG_OPERATORS_SID,
                SE_GROUP_ENABLED,
            )],
            integrity_rid: 0x2000,
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&netops_primary, true, None).is_ok());

        // 4) Network Configuration Operators via UAC split-token (filtered to deny-only in primary)
        let netops_linked = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group(
                BUILTIN_NETWORK_CONFIG_OPERATORS_SID,
                SE_GROUP_USE_FOR_DENY_ONLY,
            )],
            is_uac_limited: true,
            linked_groups: Some(vec![group(
                BUILTIN_NETWORK_CONFIG_OPERATORS_SID,
                SE_GROUP_ENABLED,
            )]),
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&netops_linked, true, None).is_ok());
    }

    #[test]
    fn rejects_standard_unprivileged_user_and_deny_only_without_linked_token() {
        // 1) Ordinary standard user (only BUILTIN\Users)
        let standard_user = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group("S-1-5-32-545", SE_GROUP_ENABLED)],
            is_uac_limited: false,
            linked_groups: None,
            ..elevated_admin_token()
        };
        let err = validate_client_token_info(&standard_user, true, None).unwrap_err();
        assert!(
            err.contains("Administrators") && err.contains("Network Configuration Operators"),
            "unexpected error message: {err}"
        );

        // 2) Deny-only Administrators without linked token
        let deny_only_no_link = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group(
                BUILTIN_ADMINISTRATORS_SID,
                SE_GROUP_USE_FOR_DENY_ONLY,
            )],
            is_uac_limited: false,
            linked_groups: None,
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&deny_only_no_link, true, None).is_err());

        // 3) Deny-only + SE_GROUP_ENABLED bit simultaneously (must be rejected)
        let deny_and_enabled = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group(
                BUILTIN_ADMINISTRATORS_SID,
                SE_GROUP_ENABLED | SE_GROUP_USE_FOR_DENY_ONLY,
            )],
            is_uac_limited: false,
            linked_groups: None,
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&deny_and_enabled, true, None).is_err());

        // 4) UAC limited flag set, but linked token also lacks privileged groups
        let limited_unpriv = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group("S-1-5-32-545", SE_GROUP_ENABLED)],
            is_uac_limited: true,
            linked_groups: Some(vec![group("S-1-5-32-545", SE_GROUP_ENABLED)]),
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&limited_unpriv, true, None).is_err());

        // 5) Disabled group (SE_GROUP_ENABLED not set)
        let disabled_admin = ClientTokenInfo {
            integrity_rid: 0x2000,
            primary_groups: vec![group(BUILTIN_ADMINISTRATORS_SID, 0)],
            is_uac_limited: false,
            linked_groups: None,
            ..elevated_admin_token()
        };
        assert!(validate_client_token_info(&disabled_admin, true, None).is_err());
    }

    #[test]
    fn rejects_system_service_anonymous_appcontainer_low_il_and_sid_mismatch() {
        for bad_sid in [
            "S-1-5-18",
            "S-1-5-19",
            "S-1-5-20",
            "S-1-5-7",
            "S-1-0-0",
            "S-1-1-0",
            "S-1-5-80-12345-67890",
            "S-1-5-90-0",
            "S-1-5-96-0-0",
            "",
        ] {
            let mut tok = elevated_admin_token();
            tok.user_sid = bad_sid.to_string();
            assert!(
                validate_client_token_info(&tok, true, None).is_err(),
                "expected SID '{bad_sid}' to be rejected"
            );
        }

        let mut low_il = elevated_admin_token();
        low_il.integrity_rid = 0x1000;
        assert!(validate_client_token_info(&low_il, true, None).is_err());

        let mut app_container = elevated_admin_token();
        app_container.is_app_container = true;
        assert!(validate_client_token_info(&app_container, true, None).is_err());

        let mut session0 = elevated_admin_token();
        session0.session_id = 0;
        assert!(validate_client_token_info(&session0, true, None).is_err());
        assert!(validate_client_token_info(&session0, false, None).is_ok());

        let admin = elevated_admin_token();
        assert!(validate_client_token_info(&admin, true, Some("S-1-5-21-0-0-0-9999")).is_err());
    }
}
