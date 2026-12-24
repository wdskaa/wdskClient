use std::borrow::Cow;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;

use tracing_subscriber::fmt::MakeWriter;

pub const DEFAULT_MAX_LOG_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB
pub const DEFAULT_MAX_BACKUPS: usize = 2; // .1, .2
pub const MAX_RPC_LOG_BYTES_PER_FILE: usize = 512 * 1024; // 512 KiB per file (safe with JSON escaping < 2 MiB)

#[cfg(windows)]
const WIN_SHARE_ALL: u32 = 0x0000_0001 | 0x0000_0002 | 0x0000_0004; // READ | WRITE | DELETE

/// Formats current UTC time as `YYYY-MM-DDTHH:MM:SS.mmmZ` without external crates.
pub fn format_utc_timestamp() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_ms_utc(dur.as_secs(), dur.subsec_millis())
}

fn format_unix_ms_utc(secs: u64, millis: u32) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{millis:03}Z")
}

fn open_append_shared(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(windows)]
    {
        opts.share_mode(WIN_SHARE_ALL);
    }
    opts.open(path)
}

fn open_truncate_shared(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(windows)]
    {
        opts.share_mode(WIN_SHARE_ALL);
    }
    opts.open(path)
}

fn open_read_shared(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        opts.share_mode(WIN_SHARE_ALL);
    }
    opts.open(path)
}

fn backup_path(base: &Path, index: usize) -> PathBuf {
    let mut os = base.as_os_str().to_os_string();
    os.push(format!(".{index}"));
    PathBuf::from(os)
}

struct RotatingState {
    file: Option<File>,
    current_size: u64,
    max_bytes: u64,
    max_backups: usize,
}

/// Thread-safe, size-rotated file writer with Windows share_mode(7) and automatic secret redaction.
/// Never calls `tracing::*` internally to avoid recursive mutex deadlocks.
#[derive(Clone)]
pub struct RotatingFileWriter {
    path: Arc<PathBuf>,
    inner: Arc<Mutex<RotatingState>>,
}

impl RotatingFileWriter {
    pub fn open(path: PathBuf, max_bytes: u64, max_backups: usize) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let file = open_append_shared(&path)?;
        let current_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self {
            path: Arc::new(path),
            inner: Arc::new(Mutex::new(RotatingState {
                file: Some(file),
                current_size,
                max_bytes: max_bytes.max(1024),
                max_backups,
            })),
        })
    }

    pub fn path(&self) -> &Path {
        self.path.as_path()
    }

    pub fn write_redacted(&self, bytes: &[u8]) -> io::Result<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        let text = String::from_utf8_lossy(bytes);
        let redacted = redact_secrets(&text);
        let out_bytes = redacted.as_bytes();

        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };

        if guard.current_size.saturating_add(out_bytes.len() as u64) > guard.max_bytes
            && guard.current_size > 0
        {
            self.rotate_locked(&mut guard);
        }

        if guard.file.is_none() {
            guard.file = open_append_shared(&self.path).ok();
            guard.current_size = guard
                .file
                .as_ref()
                .and_then(|f| f.metadata().ok())
                .map(|m| m.len())
                .unwrap_or(0);
        }

        if let Some(ref mut f) = guard.file {
            f.write_all(out_bytes)?;
            let _ = f.flush();
            guard.current_size = guard.current_size.saturating_add(out_bytes.len() as u64);
        }
        Ok(())
    }

    pub fn write_line_with_ts(&self, source: &str, line: &str) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return;
        }
        let formatted = format!("{} [{}] {}\n", format_utc_timestamp(), source, trimmed);
        let _ = self.write_redacted(formatted.as_bytes());
    }

    pub fn flush_now(&self) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(ref mut f) = guard.file {
            let _ = f.flush();
        }
    }

    fn rotate_locked(&self, state: &mut RotatingState) {
        if let Some(ref mut f) = state.file {
            let _ = f.flush();
        }
        // Release our own handle before renaming on Windows.
        state.file = None;

        if state.max_backups == 0 {
            if let Ok(f) = open_truncate_shared(&self.path) {
                state.file = Some(f);
                state.current_size = 0;
            }
            return;
        }

        let oldest = backup_path(&self.path, state.max_backups);
        let _ = std::fs::remove_file(&oldest);

        for idx in (1..state.max_backups).rev() {
            let src = backup_path(&self.path, idx);
            let dst = backup_path(&self.path, idx + 1);
            if src.exists() {
                // On Windows, std::fs::rename uses ReplaceIfExists and avoids DELETE_PENDING races.
                let _ = std::fs::rename(&src, &dst);
            }
        }

        let first_backup = backup_path(&self.path, 1);

        match std::fs::rename(&*self.path, &first_backup) {
            Ok(()) => {
                if let Ok(f) = open_append_shared(&self.path) {
                    state.file = Some(f);
                    state.current_size = 0;
                }
            }
            Err(_) => {
                // Fallback if an external process locked the file without FILE_SHARE_DELETE:
                // truncate in place so disk usage stays bounded and logging continues.
                if let Ok(f) = open_truncate_shared(&self.path) {
                    state.file = Some(f);
                    state.current_size = 0;
                }
            }
        }
    }
}

/// `tracing_subscriber::fmt::MakeWriter` that writes redacted events to `RotatingFileWriter`
/// and optionally mirrors raw output to `stderr` (for `--console` or debug builds).
#[derive(Clone)]
pub struct DualMakeWriter {
    file: RotatingFileWriter,
    mirror_stderr: bool,
}

impl DualMakeWriter {
    pub fn new(file: RotatingFileWriter, mirror_stderr: bool) -> Self {
        Self {
            file,
            mirror_stderr,
        }
    }
}

pub struct DualWriterGuard<'a> {
    owner: &'a DualMakeWriter,
    buf: Vec<u8>,
}

impl Write for DualWriterGuard<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for DualWriterGuard<'_> {
    fn drop(&mut self) {
        if self.buf.is_empty() {
            return;
        }
        let text = String::from_utf8_lossy(&self.buf);
        let redacted = redact_secrets(&text);
        let out_bytes = redacted.as_bytes();
        let _ = self.owner.file.write_redacted(out_bytes);
        if self.owner.mirror_stderr {
            let mut stderr = io::stderr().lock();
            let _ = stderr.write_all(out_bytes);
        }
    }
}

impl<'a> MakeWriter<'a> for DualMakeWriter {
    type Writer = DualWriterGuard<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        DualWriterGuard {
            owner: self,
            buf: Vec::with_capacity(256),
        }
    }
}

/// Installs a panic hook that persists the panic message + location into `writer` before delegating
/// to the previous panic hook.
pub fn install_panic_hook(writer: RotatingFileWriter, component: &'static str) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string panic payload>".to_string()
        };
        let line = format!(
            "{} [PANIC][{}] at {}: {}\n",
            format_utc_timestamp(),
            component,
            location,
            payload
        );
        let _ = writer.write_redacted(line.as_bytes());
        writer.flush_now();
        prev(info);
    }));
}

fn read_file_tail_bytes(path: &Path, max_bytes: usize) -> io::Result<(Vec<u8>, bool)> {
    let meta = std::fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "refusing to read symlink log file",
        ));
    }
    let mut file = open_read_shared(path)?;
    let len = file.metadata()?.len();
    let max_u64 = max_bytes as u64;
    let truncated = len > max_u64;
    let to_read = len.min(max_u64) as usize;
    if truncated {
        // Use SeekFrom::Start instead of SeekFrom::End(-n) so concurrent in-place truncation
        // cannot fail with Windows ERROR_NEGATIVE_SEEK (os error 131).
        file.seek(SeekFrom::Start(len - to_read as u64))?;
    }
    let mut buf = vec![0u8; to_read];
    let mut offset = 0;
    while offset < to_read {
        let n = file.read(&mut buf[offset..])?;
        if n == 0 {
            break;
        }
        offset += n;
    }
    buf.truncate(offset);
    Ok((buf, truncated))
}

fn bytes_to_clean_utf8(raw: &[u8], drop_partial_first_line: bool) -> String {
    let slice = if drop_partial_first_line {
        match raw.iter().position(|&b| b == b'\n') {
            Some(pos) if pos + 1 < raw.len() => &raw[pos + 1..],
            _ => raw,
        }
    } else {
        raw
    };
    String::from_utf8_lossy(slice).into_owned()
}

/// Reads up to `max_bytes` from the tail of `base_path`, prepending from `base_path.1`
/// if the current file is smaller than `max_bytes`. Safe against concurrent writes/rotations
/// and multi-byte UTF-8 boundaries.
pub fn read_tail_merged(base_path: &Path, max_bytes: usize) -> io::Result<(String, bool)> {
    if max_bytes == 0 {
        return Ok((String::new(), false));
    }

    let cur_exists = base_path.exists();
    let bak1 = backup_path(base_path, 1);
    let bak1_exists = bak1.exists();

    if !cur_exists && !bak1_exists {
        return Ok((String::new(), false));
    }

    let (cur_bytes, cur_truncated) = if cur_exists {
        match read_file_tail_bytes(base_path, max_bytes) {
            Ok(res) => res,
            Err(err)
                if matches!(
                    err.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                ) =>
            {
                std::thread::sleep(std::time::Duration::from_millis(15));
                match read_file_tail_bytes(base_path, max_bytes) {
                    Ok(res) => res,
                    Err(e)
                        if matches!(
                            e.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                        ) =>
                    {
                        (Vec::new(), false)
                    }
                    Err(e) => return Err(e),
                }
            }
            Err(err) => return Err(err),
        }
    } else {
        (Vec::new(), false)
    };

    if cur_truncated || cur_bytes.len() >= max_bytes || !bak1_exists {
        let text = bytes_to_clean_utf8(&cur_bytes, cur_truncated);
        return Ok((text, cur_truncated || bak1_exists));
    }

    let remaining = max_bytes.saturating_sub(cur_bytes.len());
    let (bak_bytes, bak_truncated) = match read_file_tail_bytes(&bak1, remaining) {
        Ok(res) => res,
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
            ) =>
        {
            (Vec::new(), false)
        }
        Err(err) => return Err(err),
    };
    let bak2_exists = backup_path(base_path, 2).exists();
    let was_truncated = bak_truncated || bak2_exists;

    let mut merged = Vec::with_capacity(bak_bytes.len() + cur_bytes.len());
    merged.extend_from_slice(&bak_bytes);
    merged.extend_from_slice(&cur_bytes);

    let text = bytes_to_clean_utf8(&merged, bak_truncated);
    Ok((text, was_truncated))
}

const SECRET_KEYS: &[&str] = &[
    "clash_secret",
    "private_key",
    "privatekey",
    "authorization",
    "set-cookie",
    "password",
    "short_id",
    "shortid",
    "api_key",
    "apikey",
    "cookie",
    "passwd",
    "secret",
    "token",
    "uuid",
    "x-hwid",
    "hwid",
];

const FULL_REDACT_SCHEMES: &[&str] = &[
    "hysteria2://",
    "vless://",
    "vmess://",
    "trojan://",
    "happ://",
    "tuic://",
    "hy2://",
    "ssr://",
    "ss://",
];

const CRED_OR_SUB_SCHEMES: &[&str] = &[
    "socks5h://",
    "socks5://",
    "socks4a://",
    "socks4://",
    "socks://",
    "https://",
    "http://",
];

fn is_token_delim(b: u8) -> bool {
    b.is_ascii_whitespace()
        || matches!(
            b,
            b'"' | b'\'' | b',' | b';' | b')' | b']' | b'}' | b'>' | b'<'
        )
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn starts_with_ignore_ascii_case(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.len() >= needle.len() && haystack[..needle.len()].eq_ignore_ascii_case(needle)
}

fn scan_until_delim(bytes: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < bytes.len() && !is_token_delim(bytes[i]) {
        i += 1;
    }
    i
}

fn looks_like_subscription_url(rest: &str) -> bool {
    let lower = rest.to_ascii_lowercase();
    lower.contains("/sub/")
        || lower.contains("/subscription/")
        || lower.contains("/subscribe/")
        || lower.contains("/link/")
        || lower.contains("token=")
        || lower.contains("secret=")
        || lower.contains("key=")
}

/// Linear, regex-free secret redactor for log lines and RPC log exports.
/// Masks Bearer tokens, `x-hwid`, `clash_secret`, `password`/`uuid`/`token`/`private_key`,
/// VPN URIs (`vless://`, `trojan://`, `ss://`, `hy2://`, `happ://`), proxy credentials,
/// and subscription URLs with sensitive paths/queries.
pub fn redact_secrets(input: &str) -> Cow<'_, str> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut out: Option<String> = None;
    let mut last_copied = 0usize;
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        // Only start matching on ASCII bytes so we never split a multi-byte UTF-8 sequence.
        if !b.is_ascii() {
            i += 1;
            continue;
        }

        let prev_is_ident = i > 0 && is_ident_char(bytes[i - 1]);

        // 1. "Bearer <token>"
        if !prev_is_ident && starts_with_ignore_ascii_case(&bytes[i..], b"bearer ") {
            let val_start = i + 7;
            let mut trimmed_start = val_start;
            while trimmed_start < len && bytes[trimmed_start] == b' ' {
                trimmed_start += 1;
            }
            let val_end = scan_until_delim(bytes, trimmed_start);
            if val_end > trimmed_start {
                let buf = out.get_or_insert_with(|| String::with_capacity(len));
                buf.push_str(&input[last_copied..trimmed_start]);
                buf.push_str("[REDACTED]");
                last_copied = val_end;
                i = val_end;
                continue;
            }
        }

        // 2. Full-redact VPN URI schemes (`vless://...`, `trojan://...`, etc.)
        if !prev_is_ident {
            let mut matched_full_scheme = None;
            for scheme in FULL_REDACT_SCHEMES {
                if starts_with_ignore_ascii_case(&bytes[i..], scheme.as_bytes()) {
                    matched_full_scheme = Some(scheme.len());
                    break;
                }
            }
            if let Some(slen) = matched_full_scheme {
                let val_start = i + slen;
                let val_end = scan_until_delim(bytes, val_start);
                if val_end > val_start {
                    let buf = out.get_or_insert_with(|| String::with_capacity(len));
                    buf.push_str(&input[last_copied..val_start]);
                    buf.push_str("[REDACTED]");
                    last_copied = val_end;
                    i = val_end;
                    continue;
                }
            }
        }

        // 3. Proxy/HTTP URLs with credentials (`socks5://user:pass@host`) or subscription path/query
        if !prev_is_ident {
            let mut matched_cred_scheme = None;
            for scheme in CRED_OR_SUB_SCHEMES {
                if starts_with_ignore_ascii_case(&bytes[i..], scheme.as_bytes()) {
                    matched_cred_scheme = Some(scheme.len());
                    break;
                }
            }
            if let Some(slen) = matched_cred_scheme {
                let val_start = i + slen;
                let val_end = scan_until_delim(bytes, val_start);
                if val_end > val_start {
                    let url_rest = &input[val_start..val_end];
                    let slash_idx = url_rest.find(['/', '?', '#']).unwrap_or(url_rest.len());
                    let authority = &url_rest[..slash_idx];

                    if let Some(at_rel) = authority.rfind('@') {
                        // Redact user:pass@ in authority
                        let host_start = val_start + at_rel + 1;
                        let buf = out.get_or_insert_with(|| String::with_capacity(len));
                        buf.push_str(&input[last_copied..val_start]);
                        buf.push_str("[REDACTED]@");
                        if slash_idx < url_rest.len()
                            && looks_like_subscription_url(&url_rest[slash_idx..])
                        {
                            buf.push_str(&input[host_start..val_start + slash_idx]);
                            buf.push_str("/[REDACTED]");
                            last_copied = val_end;
                        } else {
                            last_copied = host_start;
                        }
                        i = val_end;
                        continue;
                    } else if slash_idx < url_rest.len()
                        && looks_like_subscription_url(&url_rest[slash_idx..])
                    {
                        let buf = out.get_or_insert_with(|| String::with_capacity(len));
                        buf.push_str(&input[last_copied..val_start + slash_idx]);
                        buf.push_str("/[REDACTED]");
                        last_copied = val_end;
                        i = val_end;
                        continue;
                    }
                }
            }
        }

        // 4. Key-value and JSON secret fields (`password=...`, `"clash_secret": "..."`, `x-hwid: ...`)
        if !prev_is_ident {
            let mut matched_key_len = None;
            for key in SECRET_KEYS {
                if starts_with_ignore_ascii_case(&bytes[i..], key.as_bytes()) {
                    let after = i + key.len();
                    if after < len && !is_ident_char(bytes[after]) {
                        matched_key_len = Some(key.len());
                        break;
                    }
                }
            }
            if let Some(klen) = matched_key_len {
                let mut cursor = i + klen;
                // Optional closing quote for JSON key `"password": "..."`
                if cursor < len && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                    cursor += 1;
                }
                while cursor < len && bytes[cursor] == b' ' {
                    cursor += 1;
                }
                if cursor < len && (bytes[cursor] == b'=' || bytes[cursor] == b':') {
                    cursor += 1;
                    while cursor < len && bytes[cursor] == b' ' {
                        cursor += 1;
                    }
                    let quoted = if cursor < len
                        && (bytes[cursor] == b'"' || bytes[cursor] == b'\'')
                    {
                        let q = bytes[cursor];
                        cursor += 1;
                        Some(q)
                    } else {
                        None
                    };
                    let val_start = cursor;
                    let val_end = if let Some(q) = quoted {
                        let mut j = val_start;
                        while j < len && bytes[j] != q && bytes[j] != b'\n' && bytes[j] != b'\r' {
                            if bytes[j] == b'\\' && j + 1 < len {
                                j += 2;
                            } else {
                                j += 1;
                            }
                        }
                        j
                    } else if starts_with_ignore_ascii_case(&bytes[val_start..], b"bearer ")
                        || starts_with_ignore_ascii_case(&bytes[val_start..], b"basic ")
                    {
                        let mut after_scheme = val_start
                            + if starts_with_ignore_ascii_case(&bytes[val_start..], b"bearer ") {
                                7
                            } else {
                                6
                            };
                        while after_scheme < len && bytes[after_scheme] == b' ' {
                            after_scheme += 1;
                        }
                        scan_until_delim(bytes, after_scheme)
                    } else {
                        scan_until_delim(bytes, val_start)
                    };

                    if val_end > val_start {
                        let buf = out.get_or_insert_with(|| String::with_capacity(len));
                        buf.push_str(&input[last_copied..val_start]);
                        buf.push_str("[REDACTED]");
                        last_copied = val_end;
                        i = val_end;
                        continue;
                    }
                }
            }
        }

        i += 1;
    }

    match out {
        Some(mut buf) => {
            buf.push_str(&input[last_copied..]);
            Cow::Owned(buf)
        }
        None => Cow::Borrowed(input),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn unique_temp_dir(name: &str) -> PathBuf {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "wdsk-logging-test-{name}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn redact_secrets_masks_all_sensitive_patterns() {
        let cases = [
            (
                "Authorization: Bearer super_secret_jwt_123",
                "Authorization: [REDACTED]",
            ),
            (
                "header Bearer abc.def.ghi ok",
                "header Bearer [REDACTED] ok",
            ),
            (
                r#"{"clash_secret":"mySecret99","password":"p@ss","uuid":"1234-5678"}"#,
                r#"{"clash_secret":"[REDACTED]","password":"[REDACTED]","uuid":"[REDACTED]"}"#,
            ),
            (
                "x-hwid: deadbeef12345678",
                "x-hwid: [REDACTED]",
            ),
            (
                "connecting vless://uuid-1234@example.com:443?security=reality#Node",
                "connecting vless://[REDACTED]",
            ),
            (
                "proxy socks5://alice:hunter2@1.2.3.4:1080 active",
                "proxy socks5://[REDACTED]@1.2.3.4:1080 active",
            ),
            (
                "fetching https://panel.example.com/sub/topsecret123?format=singbox",
                "fetching https://panel.example.com/[REDACTED]",
            ),
            (
                "normal log with cyrillic: Подключение к 198.18.0.1 успешно",
                "normal log with cyrillic: Подключение к 198.18.0.1 успешно",
            ),
        ];

        for (input, expected) in cases {
            assert_eq!(redact_secrets(input), expected, "input: {input}");
        }
    }

    #[test]
    fn rotating_writer_rotates_keeps_max_backups_and_appends_on_reopen() {
        let dir = unique_temp_dir("rotate");
        let path = dir.join("app.log");

        // Write > 3 * 1024 bytes so .1 and .2 are created and older data is pruned.
        let writer = RotatingFileWriter::open(path.clone(), 1024, 2).unwrap();
        let line = format!("{}\n", "A".repeat(200));
        for idx in 0..20 {
            let msg = format!("line-{idx:02} {line}");
            writer.write_redacted(msg.as_bytes()).unwrap();
        }

        assert!(path.exists());
        assert!(backup_path(&path, 1).exists());
        assert!(backup_path(&path, 2).exists());
        assert!(!backup_path(&path, 3).exists());

        let cur_len_before = std::fs::metadata(&path).unwrap().len();
        assert!(cur_len_before <= 1024);

        // Reopen must append, not truncate.
        drop(writer);
        let writer2 = RotatingFileWriter::open(path.clone(), 1024, 2).unwrap();
        writer2.write_redacted(b"reopened-tail\n").unwrap();
        let content = std::fs::read_to_string(&path).unwrap();
        assert!(content.contains("reopened-tail"));
        assert!(content.len() as u64 >= cur_len_before + "reopened-tail\n".len() as u64);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_tail_merged_merges_backup_and_preserves_utf8() {
        let dir = unique_temp_dir("tail");
        let path = dir.join("service.log");
        let bak1 = backup_path(&path, 1);

        std::fs::write(
            &bak1,
            "старая-строка-1\nстарая-строка-2-кириллица\nстарая-строка-3\n",
        )
        .unwrap();
        std::fs::write(&path, "новая-строка-4\nновая-строка-5\n").unwrap();

        let (merged, truncated) = read_tail_merged(&path, 90).unwrap();
        assert!(truncated);
        assert!(merged.contains("новая-строка-5"));
        assert!(merged.contains("новая-строка-4"));
        assert!(merged.contains("старая-строка-3"));
        assert!(!merged.contains('\u{FFFD}'));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_writers_and_readers_no_sharing_violation() {
        let dir = unique_temp_dir("concurrent");
        let path = dir.join("concurrent.log");
        let writer = RotatingFileWriter::open(path.clone(), 2048, 2).unwrap();

        let mut handles = Vec::new();
        for t in 0..8 {
            let w = writer.clone();
            handles.push(std::thread::spawn(move || {
                for i in 0..50 {
                    w.write_line_with_ts(
                        "test",
                        &format!("thread={t} seq={i} payload=кириллица_abcdef0123456789"),
                    );
                }
            }));
        }

        let reader_path = path.clone();
        let reader = std::thread::spawn(move || {
            for _ in 0..40 {
                let res = read_tail_merged(&reader_path, 4096);
                assert!(res.is_ok(), "read_tail_merged failed: {res:?}");
            }
        });

        for h in handles {
            h.join().unwrap();
        }
        reader.join().unwrap();

        let _ = std::fs::remove_dir_all(&dir);
    }
}
