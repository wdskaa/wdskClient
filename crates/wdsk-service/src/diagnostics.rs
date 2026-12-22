use std::path::Path;

use wdsk_protocol::dto::{DpiConflictDto, ServiceDiagnosticsDto};
use wdsk_protocol::validation::normalize_windows_path;
use windows::core::PWSTR;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, TerminateProcess, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
};

const REQUIRED_BINARIES: [&str; 5] = [
    "sing-box.exe",
    "xray.exe",
    "wintun.dll",
    "geoip.dat",
    "geosite.dat",
];

/// Returns the full Win32 executable path of `pid`, or `None` if inaccessible.
pub fn query_process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        struct HandleGuard(windows::Win32::Foundation::HANDLE);
        impl Drop for HandleGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let _guard = HandleGuard(handle);

        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size)
            .ok()?;
        Some(String::from_utf16_lossy(&buf[..size as usize]))
    }
}

/// Probes bundled binary presence and conflicting DPI processes (`goodbyedpi.exe` / foreign `winws.exe`).
pub fn probe_diagnostics(bin_dir: &Path, zapret_root_dir: Option<&str>) -> ServiceDiagnosticsDto {
    let mut missing_binaries = Vec::new();
    for file in REQUIRED_BINARIES {
        if !bin_dir.join(file).is_file() {
            missing_binaries.push(file.to_string());
        }
    }

    let norm_zapret_prefix = zapret_root_dir
        .filter(|s| !s.trim().is_empty())
        .map(|raw| {
            let resolved = std::fs::canonicalize(raw)
                .ok()
                .and_then(|p| p.to_str().map(normalize_windows_path))
                .unwrap_or_else(|| normalize_windows_path(raw));
            if resolved.ends_with('\\') {
                resolved
            } else {
                format!("{resolved}\\")
            }
        })
        .unwrap_or_default();

    let mut conflicting = Vec::new();

    unsafe {
        if let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
            struct SnapGuard(windows::Win32::Foundation::HANDLE);
            impl Drop for SnapGuard {
                fn drop(&mut self) {
                    unsafe {
                        let _ = CloseHandle(self.0);
                    }
                }
            }
            let _guard = SnapGuard(snap);

            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    let low = name.to_ascii_lowercase();
                    let pid = entry.th32ProcessID;

                    if low == "goodbyedpi.exe" {
                        let path = query_process_image_path(pid).unwrap_or_default();
                        conflicting.push(DpiConflictDto { pid, name, path });
                    } else if low == "winws.exe" && !norm_zapret_prefix.is_empty() {
                        if let Some(exe_path) = query_process_image_path(pid) {
                            let norm_exe = std::fs::canonicalize(&exe_path)
                                .ok()
                                .and_then(|p| p.to_str().map(normalize_windows_path))
                                .unwrap_or_else(|| normalize_windows_path(&exe_path));
                            if !norm_exe.starts_with(&norm_zapret_prefix) {
                                conflicting.push(DpiConflictDto {
                                    pid,
                                    name,
                                    path: exe_path,
                                });
                            }
                        }
                    }

                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
        }
    }

    ServiceDiagnosticsDto {
        service_version: env!("CARGO_PKG_VERSION").to_string(),
        bin_dir: bin_dir.display().to_string(),
        missing_binaries,
        conflicting_dpi_processes: conflicting,
    }
}

/// Terminates any stuck `sing-box.exe` / `xray.exe` whose image path resides inside `bin_dir`
/// (used by `PanicReset`; never touches `Happ.exe` or unrelated processes).
pub fn kill_stuck_core_processes(bin_dir: &Path) -> u32 {
    let norm_bin = std::fs::canonicalize(bin_dir)
        .ok()
        .and_then(|p| p.to_str().map(normalize_windows_path))
        .unwrap_or_else(|| normalize_windows_path(&bin_dir.display().to_string()));
    if norm_bin.is_empty() {
        return 0;
    }
    let prefix = if norm_bin.ends_with('\\') {
        norm_bin
    } else {
        format!("{norm_bin}\\")
    };

    let mut killed = 0u32;
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return 0;
        };
        struct SnapGuard(windows::Win32::Foundation::HANDLE);
        impl Drop for SnapGuard {
            fn drop(&mut self) {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
        let _guard = SnapGuard(snap);

        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let low = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                if low == "sing-box.exe" || low == "xray.exe" {
                    let pid = entry.th32ProcessID;
                    if let Some(exe_path) = query_process_image_path(pid) {
                        let norm_exe = std::fs::canonicalize(&exe_path)
                            .ok()
                            .and_then(|p| p.to_str().map(normalize_windows_path))
                            .unwrap_or_else(|| normalize_windows_path(&exe_path));
                        if norm_exe.starts_with(&prefix) {
                            if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                                if TerminateProcess(h, 1).is_ok() {
                                    killed += 1;
                                }
                                let _ = CloseHandle(h);
                            }
                        }
                    }
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
    }
    killed
}
