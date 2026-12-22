use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL, INVALID_HANDLE_VALUE};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows::Win32::Security::{
    GetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR,
};
use windows::Win32::Storage::FileSystem::{
    GetFileAttributesW, FILE_ATTRIBUTE_REPARSE_POINT, INVALID_FILE_ATTRIBUTES,
};

/// SDDL for `%ProgramData%\wdskClient\runtime`:
/// Protected DACL granting full control ONLY to SYSTEM (`SY`) and Administrators (`BA`).
/// Regular users cannot read `runtime-singbox.json` (which contains `clash_secret`).
pub const RUNTIME_DIR_SDDL: &str = "D:P(A;OICI;GA;;;SY)(A;OICI;GA;;;BA)";

/// Returns `%ProgramData%\wdskClient\runtime` (or fallback `C:\ProgramData\wdskClient\runtime`).
pub fn default_runtime_dir() -> PathBuf {
    let program_data =
        std::env::var_os("ProgramData").unwrap_or_else(|| std::ffi::OsString::from(r"C:\ProgramData"));
    PathBuf::from(program_data).join("wdskClient").join("runtime")
}

/// Returns `%ProgramData%\wdskClient\backups\zapret`.
pub fn default_zapret_backup_dir() -> PathBuf {
    let program_data =
        std::env::var_os("ProgramData").unwrap_or_else(|| std::ffi::OsString::from(r"C:\ProgramData"));
    PathBuf::from(program_data)
        .join("wdskClient")
        .join("backups")
        .join("zapret")
}

/// Returns `<install_dir>\bin` resolved strictly from `std::env::current_exe()`.
/// In debug builds only (`#[cfg(debug_assertions)]`), falls back to `WDSK_DEV_CORES_DIR`
/// or the repository's `resources\bin` directory when `<exe_dir>\bin` does not contain the cores.
pub fn default_bin_dir() -> std::io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let parent = exe
        .parent()
        .ok_or_else(|| std::io::Error::other("cannot resolve service install directory"))?;

    #[cfg(debug_assertions)]
    {
        Ok(resolve_debug_bin_dir(
            parent,
            std::env::var("WDSK_DEV_CORES_DIR").ok().as_deref(),
        ))
    }

    #[cfg(not(debug_assertions))]
    {
        Ok(parent.join("bin"))
    }
}

#[cfg(debug_assertions)]
fn resolve_debug_bin_dir(exe_dir: &Path, env_override: Option<&str>) -> PathBuf {
    if let Some(raw) = env_override {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    let install_bin = exe_dir.join("bin");
    if install_bin.join("sing-box.exe").is_file() {
        return install_bin;
    }

    for ancestor in exe_dir.ancestors().take(6) {
        let candidate = ancestor.join("resources").join("bin");
        if candidate.is_dir() {
            return candidate;
        }
    }

    let manifest_candidate = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("resources")
        .join("bin");
    if manifest_candidate.is_dir() {
        return manifest_candidate;
    }

    install_bin
}

/// Verifies that neither `path` nor any of its existing ancestors is a reparse point
/// (symlink / directory junction), defending SYSTEM operations against symlink attacks.
pub fn ensure_no_reparse_points(path: &Path) -> std::io::Result<()> {
    let mut current = Some(path);
    while let Some(p) = current {
        // Stop at drive root like `C:\`
        if p.parent().is_none() {
            break;
        }
        let wide = to_wide_null(p.as_os_str());
        let attrs = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
        if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                format!("reparse point (symlink/junction) rejected: {}", p.display()),
            ));
        }
        current = p.parent();
    }
    Ok(())
}

/// Creates `dir` (and parents), verifies no reparse points exist along the path,
/// and applies a protected SYSTEM+Administrators-only DACL when `restrict_acl` is true.
pub fn prepare_secure_dir(dir: &Path, restrict_acl: bool) -> std::io::Result<()> {
    ensure_no_reparse_points(dir)?;
    std::fs::create_dir_all(dir)?;
    ensure_no_reparse_points(dir)?;
    if restrict_acl {
        apply_sddl_to_path(dir, RUNTIME_DIR_SDDL)?;
    }
    Ok(())
}

/// Resolves a bundled binary (`sing-box.exe`, `xray.exe`, etc.) strictly inside `bin_dir`,
/// ensuring no path traversal and no reparse points.
pub fn resolve_bundled_binary(bin_dir: &Path, filename: &str) -> std::io::Result<PathBuf> {
    if filename.contains('/') || filename.contains('\\') || filename.contains("..") {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "binary filename must not contain path separators",
        ));
    }
    ensure_no_reparse_points(bin_dir)?;
    let candidate = bin_dir.join(filename);
    ensure_no_reparse_points(&candidate)?;
    if !candidate.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("required binary not found: {}", candidate.display()),
        ));
    }
    Ok(candidate)
}

/// Atomically writes `data` to `target_path` via temp file + rename after reparse-point checks.
pub fn atomic_write_bytes(target_path: &Path, data: &[u8]) -> std::io::Result<()> {
    let parent = target_path
        .parent()
        .ok_or_else(|| std::io::Error::other("target path has no parent directory"))?;
    ensure_no_reparse_points(parent)?;
    std::fs::create_dir_all(parent)?;
    ensure_no_reparse_points(target_path)?;

    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(
        ".{}.{}.{}.tmp",
        target_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file"),
        pid,
        nanos
    );
    let tmp_path = parent.join(tmp_name);

    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(data)?;
        f.sync_all()?;
    }
    if let Err(err) = std::fs::rename(&tmp_path, target_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

/// Applies an SDDL DACL to a file/directory path via `SetNamedSecurityInfoW`.
pub fn apply_sddl_to_path(path: &Path, sddl: &str) -> std::io::Result<()> {
    unsafe {
        let sddl_wide = to_wide_null(OsStr::new(sddl));
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            PCWSTR(sddl_wide.as_ptr()),
            SDDL_REVISION_1,
            &mut sd,
            None,
        )
        .map_err(|e| std::io::Error::other(format!("ConvertStringSecurityDescriptor failed: {e}")))?;

        let _guard = LocalFreeGuard(sd.0);

        let mut dacl_present = windows::Win32::Foundation::BOOL::default();
        let mut dacl_defaulted = windows::Win32::Foundation::BOOL::default();
        let mut dacl_ptr: *mut ACL = std::ptr::null_mut();
        GetSecurityDescriptorDacl(sd, &mut dacl_present, &mut dacl_ptr, &mut dacl_defaulted)
            .map_err(|e| std::io::Error::other(format!("GetSecurityDescriptorDacl failed: {e}")))?;

        if !dacl_present.as_bool() || dacl_ptr.is_null() {
            return Err(std::io::Error::other("SDDL produced no DACL"));
        }

        let mut path_wide = to_wide_null(path.as_os_str());
        let status = SetNamedSecurityInfoW(
            PWSTR(path_wide.as_mut_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(dacl_ptr),
            None,
        );
        if status != ERROR_SUCCESS {
            return Err(std::io::Error::other(format!(
                "SetNamedSecurityInfoW failed with code {}",
                status.0
            )));
        }
        Ok(())
    }
}

pub struct LocalFreeGuard(pub *mut std::ffi::c_void);

impl Drop for LocalFreeGuard {
    fn drop(&mut self) {
        if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE.0 {
            unsafe {
                let _ = LocalFree(HLOCAL(self.0));
            }
        }
    }
}

pub fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_in_bundled_binary() {
        let temp = std::env::temp_dir();
        assert!(resolve_bundled_binary(&temp, r"..\cmd.exe").is_err());
        assert!(resolve_bundled_binary(&temp, "sub/sing-box.exe").is_err());
    }

    #[test]
    fn atomic_write_and_reparse_check_work_on_normal_dir() {
        let dir = std::env::temp_dir().join(format!("wdsk_fs_test_{}", std::process::id()));
        prepare_secure_dir(&dir, false).unwrap();
        let file = dir.join("test.json");
        atomic_write_bytes(&file, br#"{"ok":true}"#).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"ok":true}"#);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_directory_junction_reparse_point() {
        let base = std::env::temp_dir().join(format!("wdsk_junc_test_{}", std::process::id()));
        let target = base.join("real_target");
        let link = base.join("link_dir");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&target).unwrap();

        // Create a directory junction (works without admin rights on Windows)
        let status = std::process::Command::new("cmd.exe")
            .args([
                "/C",
                "mklink",
                "/J",
                &link.display().to_string(),
                &target.display().to_string(),
            ])
            .status();

        if let Ok(st) = status {
            if st.success() {
                let err = ensure_no_reparse_points(&link.join("general.bat")).unwrap_err();
                assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
            }
        }

        let _ = std::fs::remove_dir(&link);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn debug_bin_dir_resolves_env_override_and_repo_resources_fallback() {
        let custom = resolve_debug_bin_dir(Path::new(r"C:\nonexistent\target\debug"), Some(r"D:\custom\cores"));
        assert_eq!(custom, PathBuf::from(r"D:\custom\cores"));

        let fallback = resolve_debug_bin_dir(Path::new(r"C:\nonexistent\target\debug"), None);
        assert!(
            fallback.ends_with(Path::new("resources").join("bin")),
            "expected resources\\bin fallback, got {}",
            fallback.display()
        );
        assert!(fallback.join("sing-box.exe").is_file());
    }
}
