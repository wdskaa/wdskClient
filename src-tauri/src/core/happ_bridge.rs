use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::time::{Duration, Instant};

use tokio::net::TcpStream;
use windows::core::PCWSTR;
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWMINNOACTIVE;

const IGNORED_HAPP_PORTS: &[u16] = &[12080, 19090, 12081];

pub async fn is_port_alive(port: u16, timeout_ms: u64) -> bool {
    if port == 0 || IGNORED_HAPP_PORTS.contains(&port) {
        return false;
    }
    matches!(
        tokio::time::timeout(
            Duration::from_millis(timeout_ms),
            TcpStream::connect(("127.0.0.1", port)),
        )
        .await,
        Ok(Ok(_))
    )
}

fn to_wide_null(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

/// Launches `Happ.exe` minimized without stealing focus via native WinAPI `ShellExecuteExW`
/// (`SW_SHOWMINNOACTIVE`), then waits up to 8s for `socks_port` to start listening.
pub async fn launch_happ_minimized(happ_exe_path: &str, socks_port: u16) -> bool {
    if is_port_alive(socks_port, 400).await {
        return true;
    }
    let path = Path::new(happ_exe_path);
    if !path.is_file() {
        return false;
    }

    let file_wide = to_wide_null(path.as_os_str());
    let verb_wide = to_wide_null(OsStr::new("open"));
    let dir_wide = path.parent().map(|p| to_wide_null(p.as_os_str()));

    let launched = unsafe {
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOASYNC,
            lpVerb: PCWSTR(verb_wide.as_ptr()),
            lpFile: PCWSTR(file_wide.as_ptr()),
            lpDirectory: dir_wide
                .as_ref()
                .map(|w| PCWSTR(w.as_ptr()))
                .unwrap_or(PCWSTR::null()),
            nShow: SW_SHOWMINNOACTIVE.0,
            ..Default::default()
        };
        ShellExecuteExW(&mut info).is_ok()
    };

    if !launched {
        return false;
    }

    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if is_port_alive(socks_port, 400).await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    false
}
