//! Native Win32 display/DPI helpers and overlay window styles (`WS_EX_NOACTIVATE`, etc.).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectPx {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorWorkArea {
    pub bounds: RectPx,
    pub work_area: RectPx,
    pub scale_factor: f64,
}

impl Default for MonitorWorkArea {
    fn default() -> Self {
        Self {
            bounds: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            work_area: RectPx {
                x: 0,
                y: 0,
                width: 1920,
                height: 1040,
            },
            scale_factor: 1.0,
        }
    }
}

#[cfg(windows)]
pub fn get_cursor_pos_px() -> (i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT::default();
    unsafe {
        if GetCursorPos(&mut pt).is_ok() {
            (pt.x, pt.y)
        } else {
            (0, 0)
        }
    }
}

#[cfg(not(windows))]
pub fn get_cursor_pos_px() -> (i32, i32) {
    (0, 0)
}

#[cfg(windows)]
pub fn get_monitor_work_area_for_point(px: i32, py: i32) -> MonitorWorkArea {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};

    unsafe {
        let hmon = MonitorFromPoint(POINT { x: px, y: py }, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hmon, &mut info).as_bool() {
            return MonitorWorkArea::default();
        }
        let mut dpi_x = 96u32;
        let mut dpi_y = 96u32;
        let scale_factor = if GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y).is_ok()
            && dpi_x >= 96
        {
            (dpi_x as f64) / 96.0
        } else {
            1.0
        };
        MonitorWorkArea {
            bounds: RectPx {
                x: info.rcMonitor.left,
                y: info.rcMonitor.top,
                width: info.rcMonitor.right - info.rcMonitor.left,
                height: info.rcMonitor.bottom - info.rcMonitor.top,
            },
            work_area: RectPx {
                x: info.rcWork.left,
                y: info.rcWork.top,
                width: info.rcWork.right - info.rcWork.left,
                height: info.rcWork.bottom - info.rcWork.top,
            },
            scale_factor,
        }
    }
}

#[cfg(not(windows))]
pub fn get_monitor_work_area_for_point(_px: i32, _py: i32) -> MonitorWorkArea {
    MonitorWorkArea::default()
}

pub fn get_primary_monitor_work_area() -> MonitorWorkArea {
    get_monitor_work_area_for_point(0, 0)
}

/// Applies non-activating, click-through, toolwindow, topmost extended styles to `#hud` HWND.
#[cfg(windows)]
pub fn apply_hud_ex_styles(hwnd_raw: isize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_APPWINDOW,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        let cur = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired = (cur & !(WS_EX_APPWINDOW.0 as isize))
            | (WS_EX_NOACTIVATE.0 as isize)
            | (WS_EX_TRANSPARENT.0 as isize)
            | (WS_EX_TOOLWINDOW.0 as isize)
            | (WS_EX_TOPMOST.0 as isize);
        let _ = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED,
        );
    }
}

#[cfg(not(windows))]
pub fn apply_hud_ex_styles(_hwnd_raw: isize) {}

/// Shows `#hud` at exact physical pixel bounds without activating or stealing focus from games.
#[cfg(windows)]
pub fn show_hud_no_activate(hwnd_raw: isize, rect: RectPx) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_SHOWWINDOW,
    };

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

#[cfg(not(windows))]
pub fn show_hud_no_activate(_hwnd_raw: isize, _rect: RectPx) {}

/// Hides a native window without activating anything else.
#[cfg(windows)]
pub fn hide_window_native(hwnd_raw: isize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        let _ = ShowWindow(hwnd, SW_HIDE);
    }
}

#[cfg(not(windows))]
pub fn hide_window_native(_hwnd_raw: isize) {}

/// Positions a topmost popup window (e.g. `#tray`) at exact physical pixel coordinates.
#[cfg(windows)]
pub fn set_window_pos_topmost(hwnd_raw: isize, rect: RectPx, activate: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SET_WINDOW_POS_FLAGS,
    };

    let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
    let flags = if activate {
        SET_WINDOW_POS_FLAGS(0)
    } else {
        SWP_NOACTIVATE
    };
    unsafe {
        let _ = SetWindowPos(hwnd, HWND_TOPMOST, rect.x, rect.y, rect.width, rect.height, flags);
    }
}

#[cfg(not(windows))]
pub fn set_window_pos_topmost(_hwnd_raw: isize, _rect: RectPx, _activate: bool) {}
