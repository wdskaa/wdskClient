use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::process::Child;
use wdsk_protocol::dto::{ZapretStatusDto, ZapretStrategyReq, ZapretToggleResultDto};
use wdsk_protocol::validation::{
    validate_port_range_spec, validate_service_name, validate_zapret_strategy_filename,
};
use windows::core::PCWSTR;
use windows::Win32::System::Services::{
    ChangeServiceConfigW, CloseServiceHandle, ControlService, OpenSCManagerW, OpenServiceW,
    QueryServiceConfigW, QueryServiceStatusEx, StartServiceW, QUERY_SERVICE_CONFIGW,
    SC_STATUS_PROCESS_INFO, SC_HANDLE, SC_MANAGER_CONNECT, SERVICE_CHANGE_CONFIG,
    SERVICE_CONTROL_STOP, SERVICE_NO_CHANGE, SERVICE_QUERY_CONFIG, SERVICE_QUERY_STATUS,
    SERVICE_RUNNING, SERVICE_START, SERVICE_STATUS, SERVICE_STATUS_PROCESS, SERVICE_STOP,
    SERVICE_STOPPED,
};

use crate::job::JobObject;
use crate::runtime_fs::{
    atomic_write_bytes, default_zapret_backup_dir, ensure_no_reparse_points, prepare_secure_dir,
    to_wide_null,
};

const ALLOWED_FLAG_PREFIXES: &[&str] = &[
    "--wf-",
    "--filter-",
    "--hostlist",
    "--ipset",
    "--dpi-desync",
    "--dup",
    "--orig-",
    "--new",
    "--wssize",
    "--out-range",
    "--in-range",
    "--payload",
];

const FORBIDDEN_SHELL_CHARS: &[char] = &['|', '&', '>', '<', ';', '`', '\r', '\n', '\0'];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedZapretStrategy {
    pub args: Vec<String>,
    pub raw_command: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ZapretBackup {
    timestamp: u64,
    service_name: String,
    binary_path_name: String,
}

struct ScHandleGuard(SC_HANDLE);
impl Drop for ScHandleGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = CloseServiceHandle(self.0);
            }
        }
    }
}

struct ActiveTempWinws {
    _job: JobObject,
    _child: Child,
}

pub struct ZapretManager {
    backup_dir: PathBuf,
    restrict_backup_acl: bool,
    op_lock: tokio::sync::Mutex<()>,
    temp_winws: Mutex<Option<ActiveTempWinws>>,
}

impl ZapretManager {
    pub fn new(backup_dir: Option<PathBuf>, restrict_backup_acl: bool) -> Self {
        Self {
            backup_dir: backup_dir.unwrap_or_else(default_zapret_backup_dir),
            restrict_backup_acl,
            op_lock: tokio::sync::Mutex::new(()),
            temp_winws: Mutex::new(None),
        }
    }

    pub fn cancel_test(&self) {
        if let Ok(mut guard) = self.temp_winws.lock() {
            // Dropping ActiveTempWinws drops JobObject -> TerminateJobObject kills winws.exe
            let _ = guard.take();
        }
    }

    pub fn query_status(&self, service_name: &str) -> Result<ZapretStatusDto, String> {
        let svc_name = validate_service_name(service_name)?;
        let Some((running, bin_path)) = scm_query_service(svc_name)? else {
            return Ok(ZapretStatusDto {
                installed: false,
                running: false,
                detected_root_dir: None,
            });
        };

        let detected_root_dir = bin_path
            .as_deref()
            .and_then(extract_zapret_root_from_bin_path)
            .map(|p| p.display().to_string());

        Ok(ZapretStatusDto {
            installed: true,
            running,
            detected_root_dir,
        })
    }

    pub async fn toggle_service(&self, service_name: &str) -> Result<ZapretToggleResultDto, String> {
        let _guard = self.op_lock.lock().await;
        let svc_name = validate_service_name(service_name)?.to_string();
        let before = {
            let s = svc_name.clone();
            tokio::task::spawn_blocking(move || query_status_blocking(&s))
                .await
                .map_err(|e| e.to_string())??
        };
        if !before.installed {
            return Ok(ZapretToggleResultDto {
                installed: false,
                running: false,
                detected_root_dir: None,
                error: Some(format!("Служба «{svc_name}» не установлена в Windows")),
            });
        }
        if before.detected_root_dir.is_none() {
            return Err(format!(
                "Служба «{svc_name}» не относится к Zapret (winws.exe)"
            ));
        }

        let op_res = if before.running {
            scm_stop_service(&svc_name).await
        } else {
            scm_start_service(&svc_name).await
        };

        let after = {
            let s = svc_name.clone();
            tokio::task::spawn_blocking(move || query_status_blocking(&s))
                .await
                .map_err(|e| e.to_string())??
        };
        Ok(ZapretToggleResultDto {
            installed: after.installed,
            running: after.running,
            detected_root_dir: after.detected_root_dir,
            error: op_res.err(),
        })
    }

    /// Stops the Zapret service, parses `strategy_filename` safely inside `wdsk-service`,
    /// and launches a temporary `winws.exe` inside a dedicated `JobObject` for probing.
    pub async fn start_strategy_test(&self, req: &ZapretStrategyReq) -> Result<(), String> {
        let _guard = self.op_lock.lock().await;
        let svc_name = validate_service_name(&req.service_name)?.to_string();
        let strat_file = validate_zapret_strategy_filename(&req.strategy_filename)?.to_string();
        let game_ports = match &req.preserve_game_filter_ports {
            Some(p) if !p.trim().is_empty() => validate_port_range_spec(p)?.to_string(),
            _ => "49152-65535".to_string(),
        };

        // Security gate: service MUST already exist and point to winws.exe
        let svc_for_verify = svc_name.clone();
        let (root_dir, winws_exe, current_bin_path) =
            tokio::task::spawn_blocking(move || verify_existing_zapret_service(&svc_for_verify))
                .await
                .map_err(|e| e.to_string())??;
        self.save_backup(&svc_name, &current_bin_path)?;

        let bat_path = root_dir.join(&strat_file);
        ensure_no_reparse_points(&bat_path).map_err(|e| e.to_string())?;
        let content = std::fs::read_to_string(&bat_path)
            .map_err(|e| format!("failed to read {}: {e}", bat_path.display()))?;

        let parsed = parse_zapret_bat_content(&content, &root_dir, &game_ports)?;

        self.cancel_test();
        let _ = scm_stop_service(&svc_name).await;

        let job = JobObject::new().map_err(|e| format!("JobObject creation failed: {e}"))?;
        let child = job
            .spawn_child(&winws_exe, &parsed.args, Some(&root_dir), &[], false)
            .map_err(|e| format!("failed to spawn winws.exe: {e}"))?;

        if let Ok(mut guard) = self.temp_winws.lock() {
            *guard = Some(ActiveTempWinws {
                _job: job,
                _child: child,
            });
        }
        Ok(())
    }

    /// Applies `strategy_filename` to the existing Zapret Windows service via `ChangeServiceConfigW`
    /// and starts the service.
    pub async fn apply_strategy(&self, req: &ZapretStrategyReq) -> Result<bool, String> {
        let _guard = self.op_lock.lock().await;
        let svc_name = validate_service_name(&req.service_name)?.to_string();
        let strat_file = validate_zapret_strategy_filename(&req.strategy_filename)?.to_string();
        let game_ports = match &req.preserve_game_filter_ports {
            Some(p) if !p.trim().is_empty() => validate_port_range_spec(p)?.to_string(),
            _ => "49152-65535".to_string(),
        };

        let svc_for_verify = svc_name.clone();
        let (root_dir, winws_exe, current_bin_path) =
            tokio::task::spawn_blocking(move || verify_existing_zapret_service(&svc_for_verify))
                .await
                .map_err(|e| e.to_string())??;
        self.save_backup(&svc_name, &current_bin_path)?;

        let bat_path = root_dir.join(&strat_file);
        ensure_no_reparse_points(&bat_path).map_err(|e| e.to_string())?;
        let content = std::fs::read_to_string(&bat_path)
            .map_err(|e| format!("failed to read {}: {e}", bat_path.display()))?;

        let parsed = parse_zapret_bat_content(&content, &root_dir, &game_ports)?;
        let full_bin_path = format!("\"{}\" {}", winws_exe.display(), parsed.raw_command);

        self.cancel_test();
        let _ = scm_stop_service(&svc_name).await;
        let svc_for_cfg = svc_name.clone();
        tokio::task::spawn_blocking(move || scm_change_bin_path(&svc_for_cfg, &full_bin_path))
            .await
            .map_err(|e| e.to_string())??;
        scm_start_service(&svc_name).await?;

        let svc_for_q = svc_name.clone();
        let st = tokio::task::spawn_blocking(move || query_status_blocking(&svc_for_q))
            .await
            .map_err(|e| e.to_string())??;
        Ok(st.running)
    }

    /// Restores the last saved `ImagePath` backup for the Zapret service and restarts it.
    /// Strictly validates that the backup binary matches the existing `winws.exe` canonical path
    /// AND that all restored arguments pass `validate_winws_tokens` (anti-LPE).
    pub async fn rollback(&self, service_name: &str) -> Result<bool, String> {
        let _guard = self.op_lock.lock().await;
        let svc_name = validate_service_name(service_name)?.to_string();
        let svc_for_verify = svc_name.clone();
        let (root_dir, expected_winws, _) =
            tokio::task::spawn_blocking(move || verify_existing_zapret_service(&svc_for_verify))
                .await
                .map_err(|e| e.to_string())??;

        let latest = self.backup_dir.join("latest-backup.json");
        ensure_no_reparse_points(&latest).map_err(|e| e.to_string())?;
        let raw = std::fs::read_to_string(&latest)
            .map_err(|e| format!("no zapret backup available: {e}"))?;
        let backup: ZapretBackup =
            serde_json::from_str(&raw).map_err(|e| format!("corrupted zapret backup: {e}"))?;
        if backup.service_name != svc_name {
            return Err("backup service name mismatch".to_string());
        }

        // Anti-LPE: verify backup exe is the exact same canonical winws.exe AND args are safe
        let (backup_exe_str, backup_args_str) = split_bin_path_exe_and_args(&backup.binary_path_name)
            .ok_or_else(|| "invalid backup binary_path_name format".to_string())?;
        let backup_exe_path = Path::new(backup_exe_str);
        ensure_no_reparse_points(backup_exe_path).map_err(|e| e.to_string())?;
        let canon_backup = std::fs::canonicalize(backup_exe_path)
            .map_err(|e| format!("failed to canonicalize backup exe: {e}"))?;
        let canon_expected = std::fs::canonicalize(&expected_winws)
            .map_err(|e| format!("failed to canonicalize expected winws.exe: {e}"))?;
        if canon_backup != canon_expected {
            return Err("backup binary path does not match installed winws.exe".to_string());
        }
        let tokens = tokenize_quoted(backup_args_str)?;
        validate_winws_tokens(&tokens, &root_dir)?;
        let safe_bin_path = format!(
            "\"{}\" {}",
            expected_winws.display(),
            format_winws_command(&tokens)
        );

        self.cancel_test();
        let _ = scm_stop_service(&svc_name).await;
        let svc_for_cfg = svc_name.clone();
        tokio::task::spawn_blocking(move || scm_change_bin_path(&svc_for_cfg, &safe_bin_path))
            .await
            .map_err(|e| e.to_string())??;
        scm_start_service(&svc_name).await?;
        let svc_for_q = svc_name.clone();
        let st = tokio::task::spawn_blocking(move || query_status_blocking(&svc_for_q))
            .await
            .map_err(|e| e.to_string())??;
        Ok(st.running)
    }

    pub async fn restart_if_running(&self, service_name: &str) -> Option<bool> {
        let _guard = self.op_lock.lock().await;
        let svc_name = validate_service_name(service_name).ok()?.to_string();
        let svc_for_q = svc_name.clone();
        let st = tokio::task::spawn_blocking(move || query_status_blocking(&svc_for_q))
            .await
            .ok()?
            .ok()?;
        if !st.installed || !st.running || st.detected_root_dir.is_none() {
            return None;
        }
        self.cancel_test();
        let _ = scm_stop_service(&svc_name).await;
        match scm_start_service(&svc_name).await {
            Ok(()) => Some(true),
            Err(_) => Some(false),
        }
    }

    fn save_backup(&self, service_name: &str, binary_path_name: &str) -> Result<(), String> {
        prepare_secure_dir(&self.backup_dir, self.restrict_backup_acl).map_err(|e| e.to_string())?;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let backup = ZapretBackup {
            timestamp: ts,
            service_name: service_name.to_string(),
            binary_path_name: binary_path_name.to_string(),
        };
        let bytes = serde_json::to_vec_pretty(&backup).map_err(|e| e.to_string())?;
        let latest = self.backup_dir.join("latest-backup.json");
        atomic_write_bytes(&latest, &bytes).map_err(|e| e.to_string())?;
        Ok(())
    }
}

fn query_status_blocking(service_name: &str) -> Result<ZapretStatusDto, String> {
    let svc_name = validate_service_name(service_name)?;
    let Some((running, bin_path)) = scm_query_service(svc_name)? else {
        return Ok(ZapretStatusDto {
            installed: false,
            running: false,
            detected_root_dir: None,
        });
    };
    let detected_root_dir = bin_path
        .as_deref()
        .and_then(extract_zapret_root_from_bin_path)
        .map(|p| p.display().to_string());
    Ok(ZapretStatusDto {
        installed: true,
        running,
        detected_root_dir,
    })
}

fn split_bin_path_exe_and_args(raw: &str) -> Option<(&str, &str)> {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        Some((&rest[..end], rest[end + 1..].trim()))
    } else {
        match trimmed.split_once(char::is_whitespace) {
            Some((exe, args)) => Some((exe, args.trim())),
            None if !trimmed.is_empty() => Some((trimmed, "")),
            None => None,
        }
    }
}

/// Validates a service `BINARY_PATH_NAME` string and returns `(root_dir, winws_exe_path)`
/// after checking absolute drive path, exact `winws.exe` filename, no reparse points, and file existence.
fn verify_winws_bin_path(raw_bin_path: &str) -> Result<(PathBuf, PathBuf), String> {
    let (exe_path, root_dir) = extract_zapret_exe_and_root(raw_bin_path)
        .ok_or_else(|| "service does not point to a valid winws.exe installation".to_string())?;
    ensure_no_reparse_points(&root_dir).map_err(|e| e.to_string())?;
    ensure_no_reparse_points(&exe_path).map_err(|e| e.to_string())?;
    if !exe_path.is_file() {
        return Err(format!("winws.exe not found at {}", exe_path.display()));
    }
    Ok((root_dir, exe_path))
}

/// Verifies that `service_name` exists in SCM, its current `BINARY_PATH_NAME` points to `winws.exe`,
/// and neither the root dir nor `winws.exe` uses reparse points.
fn verify_existing_zapret_service(service_name: &str) -> Result<(PathBuf, PathBuf, String), String> {
    let Some((_, Some(bin_path))) = scm_query_service(service_name)? else {
        return Err(format!("service '{service_name}' not found"));
    };
    let (root_dir, winws_exe) = verify_winws_bin_path(&bin_path)?;
    Ok((root_dir, winws_exe, bin_path))
}

/// Extracts `(winws_exe_path, zapret_root_dir)` from a Windows service `BINARY_PATH_NAME`.
/// Enforces:
/// - non-empty, no NUL, no UNC (`\\` / `//`), no `..` traversal
/// - absolute path with drive prefix (e.g. `C:\...`)
/// - exact filename `winws.exe` (case-insensitive)
/// - root directory and `winws.exe` file exist on disk
fn extract_zapret_exe_and_root(raw_bin_path: &str) -> Option<(PathBuf, PathBuf)> {
    let (exe_str, _) = split_bin_path_exe_and_args(raw_bin_path)?;
    if exe_str.is_empty()
        || exe_str.contains('\0')
        || exe_str.starts_with(r"\\")
        || exe_str.starts_with("//")
    {
        return None;
    }
    let exe_path = Path::new(exe_str);
    if !exe_path.is_absolute() {
        return None;
    }
    let mut components = exe_path.components();
    if !matches!(components.next(), Some(Component::Prefix(_))) {
        return None;
    }
    if exe_path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return None;
    }
    let is_winws = exe_path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("winws.exe"));
    if !is_winws {
        return None;
    }
    let bin_dir = exe_path.parent()?;
    let is_bin = bin_dir
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("bin"))
        .unwrap_or(false);
    let root = if is_bin { bin_dir.parent()? } else { bin_dir };
    if root.exists() && exe_path.is_file() {
        Some((exe_path.to_path_buf(), root.to_path_buf()))
    } else {
        None
    }
}

/// Extracts the Zapret root directory from a Windows service `BINARY_PATH_NAME` pointing to `winws.exe`.
pub fn extract_zapret_root_from_bin_path(raw_bin_path: &str) -> Option<PathBuf> {
    extract_zapret_exe_and_root(raw_bin_path).map(|(_, root)| root)
}

/// Declaratively parses a Zapret `general*.bat` file WITHOUT executing `cmd.exe`.
/// Enforces a strict argument allowlist, rejects shell metacharacters, `--lua-*` execution flags,
/// and path traversal outside `root_dir`.
pub fn parse_zapret_bat_content(
    content: &str,
    root_dir: &Path,
    preserve_game_filter_ports: &str,
) -> Result<ParsedZapretStrategy, String> {
    if !preserve_game_filter_ports.is_empty() {
        validate_port_range_spec(preserve_game_filter_ports)?;
    }

    // Join Windows batch line continuations (`^` at end of line)
    let mut joined = String::with_capacity(content.len());
    for line in content.lines() {
        let trimmed_end = line.trim_end();
        if let Some(without_caret) = trimmed_end.strip_suffix('^') {
            joined.push_str(without_caret);
            joined.push(' ');
        } else {
            joined.push_str(line);
            joined.push('\n');
        }
    }

    let winws_line = joined
        .lines()
        .find(|line| {
            let low = line.trim_start().to_ascii_lowercase();
            low.contains("winws.exe") && !low.starts_with("rem ") && !low.starts_with("::")
        })
        .ok_or_else(|| "winws.exe invocation not found in strategy file".to_string())?;

    let lower_line = winws_line.to_ascii_lowercase();
    let idx = lower_line
        .find("winws.exe")
        .ok_or_else(|| "winws.exe marker missing".to_string())?;
    let mut after_exe = winws_line[idx + "winws.exe".len()..].trim();
    if let Some(rest) = after_exe.strip_prefix('"') {
        after_exe = rest.trim();
    }

    // Reject shell metacharacters / command chaining / redirection before expansion
    if after_exe.chars().any(|c| FORBIDDEN_SHELL_CHARS.contains(&c)) {
        return Err("strategy line contains forbidden shell metacharacters".to_string());
    }

    let bin_dir = format!("{}\\", root_dir.join("bin").display());
    let lists_dir = format!("{}\\", root_dir.join("lists").display());

    let mut expanded = replace_case_insensitive(after_exe, "%BIN%", &bin_dir);
    expanded = replace_case_insensitive(&expanded, "%LISTS%", &lists_dir);
    expanded = replace_case_insensitive(&expanded, "%GameFilter%", preserve_game_filter_ports);
    expanded = replace_case_insensitive(&expanded, "%GameFilterTCP%", "12");
    expanded = replace_case_insensitive(&expanded, "%GameFilterUDP%", preserve_game_filter_ports);
    expanded = replace_case_insensitive(&expanded, "%GameFilterStatus%", "enabled");

    // Reject any remaining unexpanded environment variables (`%...%`)
    if expanded.contains('%') {
        return Err("strategy contains unexpanded environment variables".to_string());
    }

    // Ensure --wf-udp includes preserve_game_filter_ports (e.g. 49152-65535 for Roblox)
    if !preserve_game_filter_ports.is_empty() && !expanded.contains(preserve_game_filter_ports) {
        let mut tokens = tokenize_quoted(&expanded)?;
        for tok in &mut tokens {
            let low = tok.to_ascii_lowercase();
            if low.starts_with("--wf-udp=") {
                tok.push(',');
                tok.push_str(preserve_game_filter_ports);
            }
        }
        let base_excl = root_dir.join("lists").join("ipset-exclude.txt");
        let user_excl = root_dir.join("lists").join("ipset-exclude-user.txt");
        let fake_udp = root_dir.join("bin").join("quic_initial_dbankcloud_ru.bin");

        tokens.extend([
            "--new".to_string(),
            format!("--filter-udp={preserve_game_filter_ports}"),
            format!("--ipset-exclude={}", base_excl.display()),
            format!("--ipset-exclude={}", user_excl.display()),
            "--dpi-desync=fake".to_string(),
            "--dpi-desync-repeats=6".to_string(),
            "--dpi-desync-any-protocol=1".to_string(),
            format!("--dpi-desync-fake-unknown-udp={}", fake_udp.display()),
            "--dpi-desync-cutoff=n4".to_string(),
        ]);
        validate_winws_tokens(&tokens, root_dir)?;
        let raw_command = format_winws_command(&tokens);
        return Ok(ParsedZapretStrategy {
            args: tokens,
            raw_command,
        });
    }

    let tokens = tokenize_quoted(&expanded)?;
    validate_winws_tokens(&tokens, root_dir)?;
    let raw_command = format_winws_command(&tokens);
    Ok(ParsedZapretStrategy {
        args: tokens,
        raw_command,
    })
}

fn validate_winws_tokens(tokens: &[String], root_dir: &Path) -> Result<(), String> {
    if tokens.is_empty() {
        return Err("parsed winws.exe arguments are empty".to_string());
    }
    let norm_root = root_dir
        .display()
        .to_string()
        .to_ascii_lowercase()
        .trim_end_matches('\\')
        .to_string();

    for tok in tokens {
        if tok.chars().any(|c| FORBIDDEN_SHELL_CHARS.contains(&c)) {
            return Err(format!("forbidden character in argument: {tok}"));
        }
        if tok.contains("..") {
            return Err(format!("path traversal rejected in argument: {tok}"));
        }
        let low = tok.to_ascii_lowercase();
        if low.starts_with("--lua") {
            return Err("lua execution flags are forbidden".to_string());
        }
        if !ALLOWED_FLAG_PREFIXES.iter().any(|p| low.starts_with(p)) {
            return Err(format!("disallowed winws.exe flag: {tok}"));
        }
        // If argument references a path (`--hostlist=...`, `--ipset=...`, `--dpi-desync-fake-*=...`),
        // strip leading `@`, normalize `/` -> `\`, and ensure any drive/UNC path stays inside `root_dir`.
        if let Some((_, val)) = tok.split_once('=') {
            let val_clean = val.trim_matches('"').trim_start_matches('@');
            let normalized = val_clean.replace('/', "\\");
            if normalized.contains(':') || normalized.starts_with("\\\\") {
                let low_val = normalized.to_lowercase();
                if !low_val.starts_with(&format!("{norm_root}\\")) {
                    return Err(format!(
                        "argument path escapes zapret root directory: {val_clean}"
                    ));
                }
            }
        }
    }
    Ok(())
}

fn tokenize_quoted(input: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;

    for ch in input.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
            }
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if in_quotes {
        return Err("unclosed double quote in strategy line".to_string());
    }
    if !current.is_empty() {
        out.push(current);
    }
    Ok(out)
}

fn format_winws_command(tokens: &[String]) -> String {
    tokens
        .iter()
        .map(|t| {
            if t.contains(' ') {
                format!("\"{t}\"")
            } else {
                t.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn replace_case_insensitive(haystack: &str, needle: &str, replacement: &str) -> String {
    let low_hay = haystack.to_ascii_lowercase();
    let low_needle = needle.to_ascii_lowercase();
    let mut result = String::with_capacity(haystack.len());
    let mut last = 0;
    for (idx, _) in low_hay.match_indices(&low_needle) {
        result.push_str(&haystack[last..idx]);
        result.push_str(replacement);
        last = idx + needle.len();
    }
    result.push_str(&haystack[last..]);
    result
}

/// Queries `lpBinaryPathName` via `QueryServiceConfigW` on an already-opened `SC_HANDLE`.
unsafe fn query_service_bin_path_on_handle(svc: SC_HANDLE) -> Option<String> {
    let mut cfg_needed = 0u32;
    let _ = QueryServiceConfigW(svc, None, 0, &mut cfg_needed);
    let min_cfg = std::mem::size_of::<QUERY_SERVICE_CONFIGW>();
    if (cfg_needed as usize) < min_cfg {
        return None;
    }
    let word_len = (cfg_needed as usize).div_ceil(std::mem::size_of::<usize>());
    let mut buf = vec![0usize; word_len];
    let byte_len = (buf.len() * std::mem::size_of::<usize>()) as u32;
    if QueryServiceConfigW(
        svc,
        Some(buf.as_mut_ptr() as *mut QUERY_SERVICE_CONFIGW),
        byte_len,
        &mut cfg_needed,
    )
    .is_ok()
    {
        let cfg = &*(buf.as_ptr() as *const QUERY_SERVICE_CONFIGW);
        if !cfg.lpBinaryPathName.is_null() {
            cfg.lpBinaryPathName.to_string().ok()
        } else {
            None
        }
    } else {
        None
    }
}

/// Verifies on the ALREADY-OPENED `SC_HANDLE` that the service's `lpBinaryPathName`
/// points to an allowed, non-reparse `winws.exe` binary. Eliminates arbitrary-service
/// start/stop/reconfig and TOCTOU windows.
unsafe fn verify_winws_on_open_handle(svc: SC_HANDLE, service_name: &str) -> Result<(), String> {
    let bin_path = query_service_bin_path_on_handle(svc).ok_or_else(|| {
        format!("cannot query lpBinaryPathName for service '{service_name}'")
    })?;
    verify_winws_bin_path(&bin_path).map_err(|e| {
        format!("refusing SCM operation on non-zapret service '{service_name}': {e}")
    })?;
    Ok(())
}

/// Queries service existence, running state, and `BINARY_PATH_NAME` via Win32 SCM.
fn scm_query_service(service_name: &str) -> Result<Option<(bool, Option<String>)>, String> {
    unsafe {
        let scm = OpenSCManagerW(None, None, SC_MANAGER_CONNECT)
            .map_err(|e| format!("OpenSCManagerW failed: {e}"))?;
        let _scm_guard = ScHandleGuard(scm);

        let name_wide = to_wide_null(std::ffi::OsStr::new(service_name));
        let Ok(svc) = OpenServiceW(
            scm,
            PCWSTR(name_wide.as_ptr()),
            SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG,
        ) else {
            return Ok(None);
        };
        let _svc_guard = ScHandleGuard(svc);

        let mut ssp = SERVICE_STATUS_PROCESS::default();
        let mut needed = 0u32;
        let ssp_bytes = std::slice::from_raw_parts_mut(
            &mut ssp as *mut SERVICE_STATUS_PROCESS as *mut u8,
            std::mem::size_of::<SERVICE_STATUS_PROCESS>(),
        );
        QueryServiceStatusEx(svc, SC_STATUS_PROCESS_INFO, Some(ssp_bytes), &mut needed)
            .map_err(|e| format!("QueryServiceStatusEx failed: {e}"))?;
        let running = ssp.dwCurrentState == SERVICE_RUNNING;
        let bin_path = query_service_bin_path_on_handle(svc);

        Ok(Some((running, bin_path)))
    }
}

async fn scm_start_service(service_name: &str) -> Result<(), String> {
    let svc_name = service_name.to_string();
    tokio::task::spawn_blocking(move || unsafe {
        let scm = OpenSCManagerW(None, None, SC_MANAGER_CONNECT)
            .map_err(|e| format!("OpenSCManagerW failed: {e}"))?;
        let _scm_guard = ScHandleGuard(scm);

        let name_wide = to_wide_null(std::ffi::OsStr::new(&svc_name));
        let svc = OpenServiceW(
            scm,
            PCWSTR(name_wide.as_ptr()),
            SERVICE_START | SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG,
        )
        .map_err(|e| format!("OpenServiceW failed: {e}"))?;
        let _svc_guard = ScHandleGuard(svc);

        verify_winws_on_open_handle(svc, &svc_name)?;
        StartServiceW(svc, None).map_err(|e| format!("StartServiceW failed: {e}"))?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())??;

    for _ in 0..12 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(Some((true, _))) = scm_query_service(service_name) {
            return Ok(());
        }
    }
    Ok(())
}

async fn scm_stop_service(service_name: &str) -> Result<(), String> {
    let svc_name = service_name.to_string();
    tokio::task::spawn_blocking(move || unsafe {
        let scm = OpenSCManagerW(None, None, SC_MANAGER_CONNECT)
            .map_err(|e| format!("OpenSCManagerW failed: {e}"))?;
        let _scm_guard = ScHandleGuard(scm);

        let name_wide = to_wide_null(std::ffi::OsStr::new(&svc_name));
        let svc = OpenServiceW(
            scm,
            PCWSTR(name_wide.as_ptr()),
            SERVICE_STOP | SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG,
        )
        .map_err(|e| format!("OpenServiceW failed: {e}"))?;
        let _svc_guard = ScHandleGuard(svc);

        verify_winws_on_open_handle(svc, &svc_name)?;
        let mut status = SERVICE_STATUS::default();
        let _ = ControlService(svc, SERVICE_CONTROL_STOP, &mut status);
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())??;

    for _ in 0..16 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(Some((false, _))) = scm_query_service(service_name) {
            // Double check it's actually stopped
            if is_service_stopped(service_name) {
                return Ok(());
            }
        }
    }
    Ok(())
}

fn is_service_stopped(service_name: &str) -> bool {
    unsafe {
        let Ok(scm) = OpenSCManagerW(None, None, SC_MANAGER_CONNECT) else {
            return false;
        };
        let _scm_guard = ScHandleGuard(scm);
        let name_wide = to_wide_null(std::ffi::OsStr::new(service_name));
        let Ok(svc) = OpenServiceW(scm, PCWSTR(name_wide.as_ptr()), SERVICE_QUERY_STATUS) else {
            return false;
        };
        let _svc_guard = ScHandleGuard(svc);
        let mut ssp = SERVICE_STATUS_PROCESS::default();
        let mut needed = 0u32;
        let ssp_bytes = std::slice::from_raw_parts_mut(
            &mut ssp as *mut SERVICE_STATUS_PROCESS as *mut u8,
            std::mem::size_of::<SERVICE_STATUS_PROCESS>(),
        );
        QueryServiceStatusEx(svc, SC_STATUS_PROCESS_INFO, Some(ssp_bytes), &mut needed).is_ok()
            && ssp.dwCurrentState == SERVICE_STOPPED
    }
}

fn scm_change_bin_path(service_name: &str, bin_path: &str) -> Result<(), String> {
    unsafe {
        let scm = OpenSCManagerW(None, None, SC_MANAGER_CONNECT)
            .map_err(|e| format!("OpenSCManagerW failed: {e}"))?;
        let _scm_guard = ScHandleGuard(scm);

        let name_wide = to_wide_null(std::ffi::OsStr::new(service_name));
        let svc = OpenServiceW(
            scm,
            PCWSTR(name_wide.as_ptr()),
            SERVICE_CHANGE_CONFIG | SERVICE_QUERY_CONFIG,
        )
        .map_err(|e| format!("OpenServiceW failed: {e}"))?;
        let _svc_guard = ScHandleGuard(svc);

        verify_winws_on_open_handle(svc, service_name)?;

        let bin_wide = to_wide_null(std::ffi::OsStr::new(bin_path));
        ChangeServiceConfigW(
            svc,
            windows::Win32::System::Services::ENUM_SERVICE_TYPE(SERVICE_NO_CHANGE),
            windows::Win32::System::Services::SERVICE_START_TYPE(SERVICE_NO_CHANGE),
            windows::Win32::System::Services::SERVICE_ERROR(SERVICE_NO_CHANGE),
            PCWSTR(bin_wide.as_ptr()),
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .map_err(|e| format!("ChangeServiceConfigW failed: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_general_bat_with_continuations_and_game_filter() {
        let bat = r#"
@echo off
set BIN=%~dp0bin\
start "zapret" /min "%BIN%winws.exe" --wf-tcp=80,443 --wf-udp=443 ^
  --filter-tcp=443 --hostlist="%LISTS%list-general.txt" --dpi-desync=fake --dpi-desync-repeats=6 ^
  --new --filter-udp=443 --dpi-desync=fake --dpi-desync-fake-quic="%BIN%quic_initial_www_google_com.bin"
"#;
        let root = Path::new(r"C:\zapret");
        let parsed = parse_zapret_bat_content(bat, root, "49152-65535").unwrap();
        assert!(parsed.args.iter().any(|a| a == "--wf-udp=443,49152-65535"));
        assert!(parsed
            .args
            .iter()
            .any(|a| a == r"--hostlist=C:\zapret\lists\list-general.txt"));
        assert!(parsed.args.iter().any(|a| a == "--filter-udp=49152-65535"));
    }

    #[test]
    fn rejects_shell_injection_redirection_lua_and_traversal() {
        let root = Path::new(r"C:\zapret");

        let cmd_chain = r#"winws.exe --wf-tcp=443 & calc.exe"#;
        assert!(parse_zapret_bat_content(cmd_chain, root, "49152-65535").is_err());

        let redirect = r#"winws.exe --wf-tcp=443 > C:\pwn.txt"#;
        assert!(parse_zapret_bat_content(redirect, root, "49152-65535").is_err());

        let lua_flag = r#"winws.exe --wf-tcp=443 --lua-init="os.execute('calc')" "#;
        assert!(parse_zapret_bat_content(lua_flag, root, "49152-65535").is_err());

        let traversal = r#"winws.exe --wf-tcp=443 --hostlist="%LISTS%..\..\Windows\win.ini""#;
        assert!(parse_zapret_bat_content(traversal, root, "49152-65535").is_err());

        let foreign_path = r#"winws.exe --wf-tcp=443 --hostlist="C:\Users\Evil\list.txt""#;
        assert!(parse_zapret_bat_content(foreign_path, root, "49152-65535").is_err());

        let forward_slash_escape = r#"winws.exe --wf-tcp=443 --hostlist="C:/Users/Evil/list.txt""#;
        assert!(parse_zapret_bat_content(forward_slash_escape, root, "49152-65535").is_err());

        let debug_overwrite = r#"winws.exe --wf-tcp=443 --debug=@C:\Windows\System32\evil.log"#;
        assert!(parse_zapret_bat_content(debug_overwrite, root, "49152-65535").is_err());

        let unknown_flag = r#"winws.exe --wf-tcp=443 --exec-hook=evil.exe"#;
        assert!(parse_zapret_bat_content(unknown_flag, root, "49152-65535").is_err());
    }

    #[test]
    fn extract_zapret_root_enforces_exact_winws_exe_and_absolute_drive_path() {
        let tmp = std::env::temp_dir().join(format!(
            "wdsk_zapret_binpath_test_{}",
            std::process::id()
        ));
        let bin_dir = tmp.join("bin");
        let _ = std::fs::create_dir_all(&bin_dir);
        let winws = bin_dir.join("winws.exe");
        let evil_winws = bin_dir.join("evilwinws.exe");
        std::fs::write(&winws, b"stub").unwrap();
        std::fs::write(&evil_winws, b"stub").unwrap();

        let valid_cmd = format!("\"{}\" --wf-tcp=80,443", winws.display());
        assert_eq!(
            extract_zapret_root_from_bin_path(&valid_cmd).as_deref(),
            Some(tmp.as_path())
        );

        let evil_cmd = format!("\"{}\" --wf-tcp=80", evil_winws.display());
        assert!(extract_zapret_root_from_bin_path(&evil_cmd).is_none());

        assert!(extract_zapret_root_from_bin_path(r"winws.exe --wf-tcp=80").is_none());
        assert!(extract_zapret_root_from_bin_path(r"\bin\winws.exe --wf-tcp=80").is_none());
        assert!(
            extract_zapret_root_from_bin_path(r"\\server\share\bin\winws.exe --wf-tcp=80")
                .is_none()
        );
        assert!(
            extract_zapret_root_from_bin_path(r"C:\Windows\System32\svchost.exe -k netsvcs")
                .is_none()
        );
        let traversal = format!(r#""{}\..\bin\winws.exe" --wf-tcp=80"#, bin_dir.display());
        assert!(extract_zapret_root_from_bin_path(&traversal).is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn toggle_and_restart_reject_non_zapret_windows_service() {
        let mgr = ZapretManager::new(None, false);
        // EventLog is a standard Windows service (svchost.exe), never winws.exe
        let toggle_res = mgr.toggle_service("EventLog").await;
        assert!(
            toggle_res.is_err(),
            "toggle_service must reject non-winws Windows service, got {toggle_res:?}"
        );
        assert_eq!(mgr.restart_if_running("EventLog").await, None);
    }
}
