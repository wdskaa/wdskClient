#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Anti-Elevation-Leak guard for release builds:
/// If `wdskClient.exe` was launched from an elevated installer (NSIS Finish / passive updater),
/// relaunch ourselves in the interactive user's Medium IL token via `explorer.exe` and exit.
/// Can be bypassed explicitly with `--allow-elevated` for diagnostics.
#[cfg(all(windows, not(debug_assertions)))]
fn ensure_de_elevated() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let args: Vec<String> = std::env::args().collect();
    if args
        .iter()
        .any(|a| a.eq_ignore_ascii_case("--allow-elevated") || a.eq_ignore_ascii_case("--de-elevated"))
    {
        return;
    }

    let is_elevated = unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            false
        } else {
            let mut elevation = TOKEN_ELEVATION::default();
            let mut ret_len = 0u32;
            let ok = GetTokenInformation(
                token,
                TokenElevation,
                Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            )
            .is_ok();
            let _ = CloseHandle(token);
            ok && elevation.TokenIsElevated != 0
        }
    };

    if !is_elevated {
        return;
    }

    // Abort de-elevation if desktop shell (explorer.exe) is itself elevated
    // (e.g. UAC disabled / EnableLUA=0 or built-in Administrator session), preventing infinite relaunch loops.
    let shell_is_elevated = unsafe {
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        use windows::Win32::UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId};

        let shell_hwnd = GetShellWindow();
        if shell_hwnd.0.is_null() {
            true
        } else {
            let mut shell_pid = 0u32;
            GetWindowThreadProcessId(shell_hwnd, Some(&mut shell_pid));
            if shell_pid == 0 {
                true
            } else if let Ok(proc_h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, shell_pid) {
                let mut tok = HANDLE::default();
                let elev = if OpenProcessToken(proc_h, TOKEN_QUERY, &mut tok).is_ok() {
                    let mut el = TOKEN_ELEVATION::default();
                    let mut rl = 0u32;
                    let ok = GetTokenInformation(
                        tok,
                        TokenElevation,
                        Some((&mut el as *mut TOKEN_ELEVATION).cast()),
                        std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                        &mut rl,
                    )
                    .is_ok();
                    let _ = CloseHandle(tok);
                    ok && el.TokenIsElevated != 0
                } else {
                    true
                };
                let _ = CloseHandle(proc_h);
                elev
            } else {
                true
            }
        }
    };
    if shell_is_elevated {
        return;
    }

    if let Ok(exe_path) = std::env::current_exe() {
        let mut params = format!("\"{}\"", exe_path.display());
        for arg in args.iter().skip(1) {
            params.push(' ');
            params.push_str(arg);
        }
        // Explorer.exe drops elevation to the interactive desktop shell token (Medium IL).
        // Pass only the executable path to explorer.exe so it starts cleanly without UAC.
        let _ = params;
        let verb: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let file: Vec<u16> = OsStr::new("explorer.exe")
            .encode_wide()
            .chain(Some(0))
            .collect();
        let target: Vec<u16> = OsStr::new(&format!("\"{}\"", exe_path.display()))
            .encode_wide()
            .chain(Some(0))
            .collect();

        let hinst = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(verb.as_ptr()),
                PCWSTR(file.as_ptr()),
                PCWSTR(target.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (hinst.0 as isize) > 32 {
            std::process::exit(0);
        }
    }
}

fn main() {
    #[cfg(all(windows, not(debug_assertions)))]
    ensure_de_elevated();

    wdsk_client_lib::run();
}
