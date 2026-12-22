use std::collections::HashSet;

use wdsk_protocol::validation::validate_process_name;
use windows::core::s;
use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, SetTcpEntry, MIB_TCPROW_LH, MIB_TCPROW_LH_0, MIB_TCPROW_OWNER_PID,
    MIB_TCPTABLE_OWNER_PID, MIB_TCP_STATE_DELETE_TCB, MIB_TCP_STATE_ESTAB,
    TCP_TABLE_OWNER_PID_CONNECTIONS,
};
use windows::Win32::Networking::WinSock::AF_INET;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryA};

/// Returns true for loopback, RFC1918 private, CGNAT (100.64/10), link-local (169.254/16),
/// multicast/reserved, or unspecified addresses (network byte order IPv4 u32).
pub fn is_private_or_local_ipv4(addr_net_order: u32) -> bool {
    let b = addr_net_order.to_ne_bytes();
    if b[0] == 0 || b[0] == 10 || b[0] == 127 || b[0] >= 224 {
        return true;
    }
    if b[0] == 100 && (64..=127).contains(&b[1]) {
        return true;
    }
    if b[0] == 169 && b[1] == 254 {
        return true;
    }
    if b[0] == 172 && (16..=31).contains(&b[1]) {
        return true;
    }
    if b[0] == 192 && b[1] == 168 {
        return true;
    }
    false
}

/// Returns true if the local IPv4 address belongs to wdskClient's TUN subnet (`172.19.0.*`).
pub fn is_wdsk_tun_local_ipv4(addr_net_order: u32) -> bool {
    let b = addr_net_order.to_ne_bytes();
    b[0] == 172 && b[1] == 19 && b[2] == 0
}

/// Flushes the Windows DNS resolver cache via `dnsapi.dll!DnsFlushResolverCache`.
/// Caches the function pointer in a `OnceLock` so `LoadLibraryA` is called at most once.
pub fn flush_dns_cache() -> bool {
    type DnsFlushFn = unsafe extern "system" fn() -> i32;
    static DNS_FLUSH: std::sync::OnceLock<Option<DnsFlushFn>> = std::sync::OnceLock::new();
    let func = *DNS_FLUSH.get_or_init(|| unsafe {
        let hmod = LoadLibraryA(s!("dnsapi.dll")).ok()?;
        let proc_addr = GetProcAddress(hmod, s!("DnsFlushResolverCache"))?;
        Some(std::mem::transmute::<
            unsafe extern "system" fn() -> isize,
            DnsFlushFn,
        >(proc_addr))
    });
    match func {
        Some(f) => unsafe { f() != 0 },
        None => false,
    }
}

/// Collects PIDs of all running processes whose executable name matches any name in `target_names`.
fn find_pids_by_exe_names(target_names: &HashSet<String>) -> HashSet<u32> {
    let mut pids = HashSet::new();
    if target_names.is_empty() {
        return pids;
    }

    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return pids;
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
                let exe = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                if target_names.contains(&exe) && entry.th32ProcessID > 0 {
                    pids.insert(entry.th32ProcessID);
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
    }

    pids
}

/// Terminates stale direct `ESTABLISHED` IPv4 TCP connections belonging to the specified
/// process names via `GetExtendedTcpTable` + `SetTcpEntry(MIB_TCP_STATE_DELETE_TCB)` so
/// already-running apps reconnect immediately through `wdsk-tun` without restart.
pub fn reset_external_tcp_connections(process_names: &[String], flush_dns: bool) -> u32 {
    if flush_dns {
        let _ = flush_dns_cache();
    }

    let mut targets = HashSet::new();
    for raw in process_names {
        if let Ok(norm) = validate_process_name(raw) {
            targets.insert(norm.to_ascii_lowercase());
        }
    }
    let pids = find_pids_by_exe_names(&targets);
    if pids.is_empty() {
        return 0;
    }

    unsafe {
        let mut buf_size = 0u32;
        let _ = GetExtendedTcpTable(
            None,
            &mut buf_size,
            false,
            AF_INET.0 as u32,
            TCP_TABLE_OWNER_PID_CONNECTIONS,
            0,
        );
        if buf_size == 0 {
            return 0;
        }
        buf_size = buf_size.saturating_add(4096);

        for _ in 0..3 {
            let word_len = (buf_size as usize).div_ceil(std::mem::size_of::<u32>());
            let mut buffer = vec![0u32; word_len];
            let byte_len = buffer.len() * std::mem::size_of::<u32>();
            let mut actual_size = byte_len as u32;
            let ret = GetExtendedTcpTable(
                Some(buffer.as_mut_ptr() as *mut std::ffi::c_void),
                &mut actual_size,
                false,
                AF_INET.0 as u32,
                TCP_TABLE_OWNER_PID_CONNECTIONS,
                0,
            );
            if ret == ERROR_INSUFFICIENT_BUFFER.0 {
                buf_size = actual_size.saturating_add(4096);
                continue;
            }
            if ret != NO_ERROR.0 || buffer.is_empty() {
                return 0;
            }

            let base_ptr = buffer.as_ptr() as *const u8;
            let num_entries = buffer[0] as usize;
            let header_size = std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table);
            let row_size = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
            let max_rows = (byte_len.saturating_sub(header_size)) / row_size;
            let count = num_entries.min(max_rows);
            let mut closed = 0u32;

            for i in 0..count {
                let row_ptr = base_ptr.add(header_size + i * row_size) as *const MIB_TCPROW_OWNER_PID;
                let row = std::ptr::read_unaligned(row_ptr);
                if row.dwState != MIB_TCP_STATE_ESTAB.0 as u32 {
                    continue;
                }
                if !pids.contains(&row.dwOwningPid) {
                    continue;
                }
                if is_private_or_local_ipv4(row.dwRemoteAddr) {
                    continue;
                }
                if is_wdsk_tun_local_ipv4(row.dwLocalAddr) {
                    continue;
                }

                let del_row = MIB_TCPROW_LH {
                    Anonymous: MIB_TCPROW_LH_0 {
                        dwState: MIB_TCP_STATE_DELETE_TCB.0 as u32,
                    },
                    dwLocalAddr: row.dwLocalAddr,
                    dwLocalPort: row.dwLocalPort,
                    dwRemoteAddr: row.dwRemoteAddr,
                    dwRemotePort: row.dwRemotePort,
                };
                if SetTcpEntry(&del_row) == NO_ERROR.0 {
                    closed += 1;
                }
            }
            return closed;
        }
    }

    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ipv4(a: u8, b: u8, c: u8, d: u8) -> u32 {
        u32::from_ne_bytes([a, b, c, d])
    }

    #[test]
    fn filters_private_local_and_tun_ips() {
        assert!(is_private_or_local_ipv4(ipv4(127, 0, 0, 1)));
        assert!(is_private_or_local_ipv4(ipv4(10, 0, 0, 5)));
        assert!(is_private_or_local_ipv4(ipv4(192, 168, 1, 1)));
        assert!(is_private_or_local_ipv4(ipv4(172, 16, 0, 1)));
        assert!(is_private_or_local_ipv4(ipv4(100, 64, 0, 1)));
        assert!(is_private_or_local_ipv4(ipv4(169, 254, 1, 1)));
        assert!(is_private_or_local_ipv4(ipv4(224, 0, 0, 1)));
        assert!(!is_private_or_local_ipv4(ipv4(1, 1, 1, 1)));
        assert!(!is_private_or_local_ipv4(ipv4(149, 154, 167, 51)));

        assert!(is_wdsk_tun_local_ipv4(ipv4(172, 19, 0, 1)));
        assert!(!is_wdsk_tun_local_ipv4(ipv4(172, 19, 1, 1)));
    }
}
