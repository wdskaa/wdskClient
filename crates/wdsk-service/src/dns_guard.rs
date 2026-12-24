use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::Notify;
use tracing::{info, warn};
use windows::core::{GUID, PWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, HANDLE, NO_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    CancelMibChangeNotify2, ConvertInterfaceLuidToGuid, FreeInterfaceDnsSettings, FreeMibTable,
    GetIfEntry2, GetInterfaceDnsSettings, GetIpForwardTable2, NotifyRouteChange2,
    SetInterfaceDnsSettings, DNS_INTERFACE_SETTINGS, DNS_INTERFACE_SETTINGS_VERSION1,
    DNS_SETTING_IPV6, DNS_SETTING_NAMESERVER, MIB_IF_ROW2, MIB_IPFORWARD_ROW2,
    MIB_IPFORWARD_TABLE2, MIB_NOTIFICATION_TYPE,
};
use windows::Win32::NetworkManagement::Ndis::{IfOperStatusUp, NET_LUID_LH};
use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC};

use crate::runtime_fs::{atomic_write_bytes, prepare_secure_dir};
use crate::tcp_reset::flush_dns_cache;

const WAL_FILENAME: &str = "dns-guard-state.json";
const WAL_VERSION: u32 = 1;
const ROUTE_CHANGE_DEBOUNCE_MS: u64 = 1500;

const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
const IF_TYPE_PROP_VIRTUAL: u32 = 53;
const IF_TYPE_TUNNEL: u32 = 131;

const EXCLUDED_ADAPTER_SUBSTRINGS: &[&str] = &[
    "wintun",
    "wdsk-tun",
    "sing-tun",
    "hyper-v",
    "vethernet",
    "vmware",
    "virtualbox",
    "tap-windows",
    "wireguard",
    "tailscale",
    "radmin",
    "zerotier",
    "loopback",
    "wsl",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceDnsBackup {
    pub interface_guid: String,
    pub interface_luid: u64,
    pub ipv4_applied: bool,
    pub ipv4_was_dhcp: bool,
    pub ipv4_name_servers: Option<String>,
    pub ipv6_applied: bool,
    pub ipv6_was_dhcp: bool,
    pub ipv6_name_servers: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsGuardWalState {
    pub version: u32,
    pub target_ipv4_dns: String,
    pub target_ipv6_dns: Option<String>,
    pub engaged_at_unix: u64,
    pub interfaces: Vec<InterfaceDnsBackup>,
}

#[derive(Debug, Clone)]
struct PhysicalDefaultInterface {
    guid: GUID,
    guid_str: String,
    luid: u64,
    has_ipv4_default: bool,
    has_ipv6_default: bool,
}

struct ActiveTarget {
    ipv4_dns: String,
    ipv6_dns: Option<String>,
}

struct RouteWatcherHandle {
    notify_handle: HANDLE,
    /// Raw pointer to `Arc<Notify>` held by the Win32 callback; reclaimed on Drop after CancelMibChangeNotify2.
    callback_ctx: *const Notify,
    stop_flag: Arc<AtomicBool>,
}

// SAFETY: `HANDLE` and `Arc<Notify>` are only deregistered via `CancelMibChangeNotify2` under lock.
unsafe impl Send for RouteWatcherHandle {}

impl Drop for RouteWatcherHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        unsafe {
            let cancelled = if !self.notify_handle.is_invalid() && !self.notify_handle.0.is_null() {
                CancelMibChangeNotify2(self.notify_handle) == NO_ERROR
            } else {
                true
            };
            if !self.callback_ctx.is_null() {
                // Wake the background watcher task so it exits immediately instead of leaking
                (*self.callback_ctx).notify_one();
                if cancelled {
                    let _ = Arc::from_raw(self.callback_ctx);
                }
            }
        }
    }
}

/// Crash-proof system DNS guard living in `wdsk-service` (`NT AUTHORITY\SYSTEM`).
/// Uses Write-Ahead Log (`dns-guard-state.json`) BEFORE calling `SetInterfaceDnsSettings`
/// and flushes Windows DNS cache on both engage and restore so stale FakeIP `198.18.x.x`
/// records never linger after disconnect or crash.
pub struct DnsGuard {
    runtime_dir: PathBuf,
    restrict_runtime_acl: bool,
    engaged: AtomicBool,
    lock: Mutex<DnsGuardInner>,
}

struct DnsGuardInner {
    active_target: Option<ActiveTarget>,
    wal: Option<DnsGuardWalState>,
    watcher: Option<RouteWatcherHandle>,
}

impl DnsGuard {
    pub fn new(runtime_dir: PathBuf, restrict_runtime_acl: bool) -> Self {
        Self {
            runtime_dir,
            restrict_runtime_acl,
            engaged: AtomicBool::new(false),
            lock: Mutex::new(DnsGuardInner {
                active_target: None,
                wal: None,
                watcher: None,
            }),
        }
    }

    pub fn is_engaged(&self) -> bool {
        self.engaged.load(Ordering::SeqCst)
    }

    fn wal_path(&self) -> PathBuf {
        self.runtime_dir.join(WAL_FILENAME)
    }

    /// Startup crash recovery: if a WAL file exists on disk (from power loss / taskkill /F),
    /// immediately restores original DNS on all recorded interfaces, flushes DNS cache, and removes WAL.
    pub fn reconcile_on_boot(&self) {
        let path = self.wal_path();
        if !path.exists() {
            return;
        }
        warn!(
            "Found stale DnsGuard WAL at {} on service boot; restoring original DNS",
            path.display()
        );
        self.restore_all();
    }

    /// Engages DnsGuard for Scoped TUN:
    /// 1) Discovers physical default-route adapters (excluding Wintun/Hyper-V/WSL/etc.).
    /// 2) Reads current DNS settings (DHCP vs Static) for IPv4 (and IPv6 if default IPv6 route exists).
    /// 3) Persists WAL atomically BEFORE mutating OS DNS settings.
    /// 4) Calls `SetInterfaceDnsSettings` + `DnsFlushResolverCache`.
    /// 5) Starts `NotifyRouteChange2` watcher to follow Wi-Fi <-> Ethernet / wake transitions.
    pub fn engage(self: &Arc<Self>, ipv4_dns: &str, ipv6_dns: Option<&str>) -> Result<usize, String> {
        prepare_secure_dir(&self.runtime_dir, self.restrict_runtime_acl)
            .map_err(|e| format!("failed to prepare runtime dir for DnsGuard: {e}"))?;

        let mut inner = self
            .lock
            .lock()
            .map_err(|_| "DnsGuard mutex poisoned".to_string())?;

        // If already engaged with different target, restore first
        if inner.wal.is_some() {
            Self::restore_locked(&mut inner, &self.wal_path());
        }

        let adapters = discover_physical_default_interfaces();
        if adapters.is_empty() {
            return Err("no active physical default-route network interface found".to_string());
        }

        let mut backups = Vec::with_capacity(adapters.len());
        for nic in &adapters {
            let (v4_dhcp, v4_ns_raw) = if nic.has_ipv4_default {
                read_interface_dns(nic.guid, false)
            } else {
                (true, None)
            };
            let (v6_dhcp, v6_ns_raw) = if nic.has_ipv6_default && ipv6_dns.is_some() {
                read_interface_dns(nic.guid, true)
            } else {
                (true, None)
            };
            // Never record our own guard IP as the original DNS
            let v4_ns = v4_ns_raw.filter(|s| s.trim() != ipv4_dns);
            let v6_ns = v6_ns_raw.filter(|s| ipv6_dns != Some(s.trim()));
            backups.push(InterfaceDnsBackup {
                interface_guid: nic.guid_str.clone(),
                interface_luid: nic.luid,
                ipv4_applied: nic.has_ipv4_default,
                ipv4_was_dhcp: v4_dhcp || v4_ns.is_none(),
                ipv4_name_servers: v4_ns,
                ipv6_applied: nic.has_ipv6_default && ipv6_dns.is_some(),
                ipv6_was_dhcp: v6_dhcp || v6_ns.is_none(),
                ipv6_name_servers: v6_ns,
            });
        }

        let now_unix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let wal = DnsGuardWalState {
            version: WAL_VERSION,
            target_ipv4_dns: ipv4_dns.to_string(),
            target_ipv6_dns: ipv6_dns.map(String::from),
            engaged_at_unix: now_unix,
            interfaces: backups,
        };

        // Fail-closed: write WAL atomically BEFORE mutating OS DNS settings
        let wal_bytes = serde_json::to_vec_pretty(&wal)
            .map_err(|e| format!("failed to serialize DnsGuard WAL: {e}"))?;
        atomic_write_bytes(&self.wal_path(), &wal_bytes)
            .map_err(|e| format!("failed to write DnsGuard WAL: {e}"))?;

        let mut applied_count = 0usize;
        let mut last_err: Option<String> = None;
        for b in &wal.interfaces {
            let Ok(guid) = parse_guid_str(&b.interface_guid) else {
                continue;
            };
            if b.ipv4_applied {
                match write_interface_dns(guid, false, Some(ipv4_dns)) {
                    Ok(()) => applied_count += 1,
                    Err(e) => {
                        warn!("SetInterfaceDnsSettings IPv4 failed on {}: {e}", b.interface_guid);
                        last_err = Some(e);
                    }
                }
            }
            if b.ipv6_applied {
                if let Some(v6) = ipv6_dns {
                    if let Err(e) = write_interface_dns(guid, true, Some(v6)) {
                        warn!("SetInterfaceDnsSettings IPv6 failed on {}: {e}", b.interface_guid);
                    }
                }
            }
        }

        if applied_count == 0 {
            // Roll back any IPv6 DNS changes that may have succeeded before removing WAL
            inner.wal = Some(wal);
            Self::restore_locked(&mut inner, &self.wal_path());
            return Err(last_err.unwrap_or_else(|| "failed to apply DNS on any interface".to_string()));
        }

        let _ = flush_dns_cache();
        inner.active_target = Some(ActiveTarget {
            ipv4_dns: ipv4_dns.to_string(),
            ipv6_dns: ipv6_dns.map(String::from),
        });
        inner.wal = Some(wal);
        self.engaged.store(true, Ordering::SeqCst);

        // Start route-change watcher so Wi-Fi <-> Ethernet transitions inherit Scoped DNS
        if inner.watcher.is_none() {
            inner.watcher = Self::start_route_watcher(Arc::clone(self));
        }

        info!(
            "DnsGuard engaged on {applied_count} physical interface(s) -> IPv4={ipv4_dns} IPv6={:?}",
            ipv6_dns
        );
        Ok(applied_count)
    }

    /// Restores original DNS settings on all modified interfaces, flushes Windows DNS cache,
    /// stops the route watcher, and removes the WAL file. Safe to call repeatedly.
    pub fn restore_all(&self) {
        if let Ok(mut inner) = self.lock.lock() {
            Self::restore_locked(&mut inner, &self.wal_path());
            self.engaged.store(false, Ordering::SeqCst);
        }
    }

    fn restore_locked(inner: &mut DnsGuardInner, wal_path: &Path) {
        inner.watcher = None;
        inner.active_target = None;

        let wal = inner.wal.take().or_else(|| read_wal_from_disk(wal_path));
        if let Some(state) = wal {
            let mut restored = 0usize;
            for b in &state.interfaces {
                let Ok(guid) = parse_guid_str(&b.interface_guid) else {
                    continue;
                };
                if b.ipv4_applied {
                    let target = if b.ipv4_was_dhcp {
                        None
                    } else {
                        b.ipv4_name_servers.as_deref()
                    };
                    match write_interface_dns(guid, false, target) {
                        Ok(()) => restored += 1,
                        Err(e) => warn!(
                            "DnsGuard restore IPv4 failed on {} (may be disconnected): {e}",
                            b.interface_guid
                        ),
                    }
                }
                if b.ipv6_applied {
                    let target = if b.ipv6_was_dhcp {
                        None
                    } else {
                        b.ipv6_name_servers.as_deref()
                    };
                    if let Err(e) = write_interface_dns(guid, true, target) {
                        warn!(
                            "DnsGuard restore IPv6 failed on {} (may be disconnected): {e}",
                            b.interface_guid
                        );
                    }
                }
            }
            let _ = flush_dns_cache();
            let _ = std::fs::remove_file(wal_path);
            info!("DnsGuard restored DNS on {restored}/{} interface(s) and flushed cache", state.interfaces.len());
        } else if wal_path.exists() {
            let _ = std::fs::remove_file(wal_path);
        }
    }

    /// Called after a debounced `NotifyRouteChange2` event: ensures any newly appeared
    /// physical default-route interface (e.g. Wi-Fi <-> Ethernet switch) also receives Scoped DNS.
    fn reconcile_new_interfaces(&self) {
        let Ok(mut inner) = self.lock.lock() else {
            return;
        };
        let Some(ref target) = inner.active_target else {
            return;
        };
        let ipv4_dns = target.ipv4_dns.clone();
        let ipv6_dns = target.ipv6_dns.clone();
        let Some(ref mut wal) = inner.wal else {
            return;
        };

        let existing: HashSet<String> = wal
            .interfaces
            .iter()
            .map(|b| b.interface_guid.to_ascii_lowercase())
            .collect();
        let adapters = discover_physical_default_interfaces();
        let mut added = Vec::new();
        for nic in adapters {
            if existing.contains(&nic.guid_str.to_ascii_lowercase()) {
                continue;
            }
            let (v4_dhcp, v4_ns) = if nic.has_ipv4_default {
                read_interface_dns(nic.guid, false)
            } else {
                (true, None)
            };
            let (v6_dhcp, v6_ns) = if nic.has_ipv6_default && ipv6_dns.is_some() {
                read_interface_dns(nic.guid, true)
            } else {
                (true, None)
            };
            // Avoid recording our own target IP as the "original" DNS
            let v4_ns = v4_ns.filter(|s| s.trim() != ipv4_dns);
            let v6_ns = v6_ns.filter(|s| ipv6_dns.as_deref() != Some(s.trim()));
            added.push((
                nic.guid,
                InterfaceDnsBackup {
                    interface_guid: nic.guid_str,
                    interface_luid: nic.luid,
                    ipv4_applied: nic.has_ipv4_default,
                    ipv4_was_dhcp: v4_dhcp || v4_ns.is_none(),
                    ipv4_name_servers: v4_ns,
                    ipv6_applied: nic.has_ipv6_default && ipv6_dns.is_some(),
                    ipv6_was_dhcp: v6_dhcp || v6_ns.is_none(),
                    ipv6_name_servers: v6_ns,
                },
            ));
        }

        if added.is_empty() {
            return;
        }

        let mut next_wal = wal.clone();
        for (_, b) in &added {
            next_wal.interfaces.push(b.clone());
        }
        match serde_json::to_vec_pretty(&next_wal) {
            Ok(bytes) => {
                if let Err(e) = atomic_write_bytes(&self.wal_path(), &bytes) {
                    warn!("DnsGuard failed to update WAL for new interface(s): {e}");
                    return;
                }
            }
            Err(e) => {
                warn!("DnsGuard failed to serialize updated WAL: {e}");
                return;
            }
        }
        *wal = next_wal;

        for (guid, b) in &added {
            if b.ipv4_applied {
                if let Err(e) = write_interface_dns(*guid, false, Some(&ipv4_dns)) {
                    warn!("DnsGuard apply IPv4 on new interface {} failed: {e}", b.interface_guid);
                }
            }
            if b.ipv6_applied {
                if let Some(ref v6) = ipv6_dns {
                    let _ = write_interface_dns(*guid, true, Some(v6));
                }
            }
        }
        let _ = flush_dns_cache();
        info!("DnsGuard extended to {} newly active interface(s)", added.len());
    }

    fn start_route_watcher(guard: Arc<Self>) -> Option<RouteWatcherHandle> {
        let notify = Arc::new(Notify::new());
        let stop_flag = Arc::new(AtomicBool::new(false));
        let raw_ctx = Arc::into_raw(Arc::clone(&notify));
        let mut handle = HANDLE::default();

        unsafe extern "system" fn on_route_change(
            caller_context: *const c_void,
            _row: *const MIB_IPFORWARD_ROW2,
            _notification_type: MIB_NOTIFICATION_TYPE,
        ) {
            if !caller_context.is_null() {
                let n = &*(caller_context as *const Notify);
                n.notify_one();
            }
        }

        let res = unsafe {
            NotifyRouteChange2(
                AF_UNSPEC,
                Some(on_route_change),
                raw_ctx as *const c_void,
                false,
                &mut handle,
            )
        };
        if res != NO_ERROR {
            unsafe {
                let _ = Arc::from_raw(raw_ctx);
            }
            warn!("NotifyRouteChange2 registration failed ({:?}); continuing without dynamic watcher", res);
            return None;
        }

        let bg_notify = Arc::clone(&notify);
        let bg_stop = Arc::clone(&stop_flag);
        tokio::spawn(async move {
            loop {
                bg_notify.notified().await;
                if bg_stop.load(Ordering::SeqCst) {
                    break;
                }
                info!(
                    "DnsGuard NotifyRouteChange2 triggered; debouncing {}ms before interface reconcile",
                    ROUTE_CHANGE_DEBOUNCE_MS
                );
                tokio::time::sleep(Duration::from_millis(ROUTE_CHANGE_DEBOUNCE_MS)).await;
                if bg_stop.load(Ordering::SeqCst) || !guard.is_engaged() {
                    break;
                }
                let g = Arc::clone(&guard);
                let _ = tokio::task::spawn_blocking(move || g.reconcile_new_interfaces()).await;
            }
        });

        Some(RouteWatcherHandle {
            notify_handle: handle,
            callback_ctx: raw_ctx,
            stop_flag,
        })
    }
}

fn read_wal_from_disk(path: &Path) -> Option<DnsGuardWalState> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: DnsGuardWalState = serde_json::from_str(&raw).ok()?;
    if parsed.version == WAL_VERSION {
        Some(parsed)
    } else {
        None
    }
}

pub fn is_excluded_adapter_name(description: &str, alias: &str) -> bool {
    let desc_low = description.to_ascii_lowercase();
    let alias_low = alias.to_ascii_lowercase();
    EXCLUDED_ADAPTER_SUBSTRINGS
        .iter()
        .any(|pat| desc_low.contains(pat) || alias_low.contains(pat))
}

fn discover_physical_default_interfaces() -> Vec<PhysicalDefaultInterface> {
    let mut luid_flags: HashMap<u64, (bool, bool)> = HashMap::new();
    unsafe {
        let mut table_ptr: *mut MIB_IPFORWARD_TABLE2 = std::ptr::null_mut();
        if GetIpForwardTable2(AF_UNSPEC, &mut table_ptr) != NO_ERROR || table_ptr.is_null() {
            return Vec::new();
        }
        let count = (*table_ptr).NumEntries as usize;
        let rows = std::slice::from_raw_parts((*table_ptr).Table.as_ptr(), count);
        for row in rows {
            if row.DestinationPrefix.PrefixLength != 0 {
                continue;
            }
            let family = row.DestinationPrefix.Prefix.si_family;
            let is_v4 = family == AF_INET;
            let is_v6 = family == AF_INET6;
            if !is_v4 && !is_v6 {
                continue;
            }
            // Do not reject NextHop == 0 (PPPoE and WWAN/LTE use on-link 0.0.0.0/0 routes);
            // virtual/TUN adapters are filtered below via IF_TYPE_* and EXCLUDED_ADAPTER_SUBSTRINGS.
            let entry = luid_flags
                .entry(row.InterfaceLuid.Value)
                .or_insert((false, false));
            if is_v4 {
                entry.0 = true;
            }
            if is_v6 {
                entry.1 = true;
            }
        }
        FreeMibTable(table_ptr as *const c_void);
    }

    let mut out = Vec::new();
    for (luid_val, (has_v4, has_v6)) in luid_flags {
        unsafe {
            let mut if_row = MIB_IF_ROW2 {
                InterfaceLuid: NET_LUID_LH { Value: luid_val },
                ..Default::default()
            };
            if GetIfEntry2(&mut if_row) != NO_ERROR {
                continue;
            }
            if if_row.OperStatus != IfOperStatusUp {
                continue;
            }
            if matches!(
                if_row.Type,
                IF_TYPE_SOFTWARE_LOOPBACK | IF_TYPE_TUNNEL | IF_TYPE_PROP_VIRTUAL
            ) {
                continue;
            }
            let desc = utf16_slice_to_string(&if_row.Description);
            let alias = utf16_slice_to_string(&if_row.Alias);
            if is_excluded_adapter_name(&desc, &alias) {
                continue;
            }
            let mut guid = GUID::zeroed();
            if ConvertInterfaceLuidToGuid(&if_row.InterfaceLuid, &mut guid) != NO_ERROR {
                continue;
            }
            out.push(PhysicalDefaultInterface {
                guid,
                guid_str: format_guid(&guid),
                luid: luid_val,
                has_ipv4_default: has_v4,
                has_ipv6_default: has_v6,
            });
        }
    }
    out
}

fn read_interface_dns(guid: GUID, is_ipv6: bool) -> (bool, Option<String>) {
    unsafe {
        let mut settings = DNS_INTERFACE_SETTINGS {
            Version: DNS_INTERFACE_SETTINGS_VERSION1,
            Flags: if is_ipv6 { DNS_SETTING_IPV6 as u64 } else { 0 },
            ..Default::default()
        };
        let err = GetInterfaceDnsSettings(guid, &mut settings);
        if err != NO_ERROR && err != ERROR_SUCCESS {
            return (true, None);
        }
        let ns = if !settings.NameServer.0.is_null() {
            settings
                .NameServer
                .to_string()
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        FreeInterfaceDnsSettings(&mut settings);
        (ns.is_none(), ns)
    }
}

fn write_interface_dns(guid: GUID, is_ipv6: bool, servers: Option<&str>) -> Result<(), String> {
    let mut wide: Vec<u16> = servers
        .unwrap_or("")
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let flags = (DNS_SETTING_NAMESERVER as u64)
        | if is_ipv6 {
            DNS_SETTING_IPV6 as u64
        } else {
            0
        };
    let settings = DNS_INTERFACE_SETTINGS {
        Version: DNS_INTERFACE_SETTINGS_VERSION1,
        Flags: flags,
        NameServer: PWSTR(wide.as_mut_ptr()),
        ..Default::default()
    };
    let err = unsafe { SetInterfaceDnsSettings(guid, &settings) };
    if err == NO_ERROR || err == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!("SetInterfaceDnsSettings error {:?}", err))
    }
}

fn utf16_slice_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

pub fn format_guid(g: &GUID) -> String {
    format!(
        "{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        g.data1,
        g.data2,
        g.data3,
        g.data4[0],
        g.data4[1],
        g.data4[2],
        g.data4[3],
        g.data4[4],
        g.data4[5],
        g.data4[6],
        g.data4[7],
    )
}

pub fn parse_guid_str(s: &str) -> Result<GUID, String> {
    let clean = s.trim().trim_matches(|c| c == '{' || c == '}');
    let parts: Vec<&str> = clean.split('-').collect();
    if parts.len() != 5 {
        return Err(format!("invalid GUID format: {s}"));
    }
    let data1 = u32::from_str_radix(parts[0], 16).map_err(|e| e.to_string())?;
    let data2 = u16::from_str_radix(parts[1], 16).map_err(|e| e.to_string())?;
    let data3 = u16::from_str_radix(parts[2], 16).map_err(|e| e.to_string())?;
    let tail_hex = format!("{}{}", parts[3], parts[4]);
    if tail_hex.len() != 16 || !tail_hex.is_ascii() {
        return Err(format!("invalid GUID tail length: {s}"));
    }
    let mut data4 = [0u8; 8];
    for (i, slot) in data4.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&tail_hex[i * 2..i * 2 + 2], 16).map_err(|e| e.to_string())?;
    }
    Ok(GUID {
        data1,
        data2,
        data3,
        data4,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guid_roundtrip() {
        let g = GUID::from_u128(0x12345678_9abc_def0_1122_334455667788);
        let s = format_guid(&g);
        assert_eq!(s, "12345678-9abc-def0-1122-334455667788");
        let parsed = parse_guid_str(&s).unwrap();
        assert_eq!(parsed, g);
    }

    #[test]
    fn excluded_adapter_filter_works() {
        assert!(is_excluded_adapter_name("sing-tun Tunnel", "wdsk-tun"));
        assert!(is_excluded_adapter_name("Wintun Userspace Tunnel", "wg0"));
        assert!(is_excluded_adapter_name("Hyper-V Virtual Ethernet Adapter", "vEthernet (WSL)"));
        assert!(!is_excluded_adapter_name("Realtek PCIe GbE Family Controller", "Ethernet"));
        assert!(!is_excluded_adapter_name("Intel(R) Wi-Fi 6E AX211 160MHz", "Wi-Fi"));
    }

    #[test]
    fn wal_roundtrip_serialization() {
        let wal = DnsGuardWalState {
            version: WAL_VERSION,
            target_ipv4_dns: "172.19.0.2".to_string(),
            target_ipv6_dns: Some("fdfe:dcba:9876::2".to_string()),
            engaged_at_unix: 1_700_000_000,
            interfaces: vec![InterfaceDnsBackup {
                interface_guid: "12345678-9abc-def0-1122-334455667788".to_string(),
                interface_luid: 12345,
                ipv4_applied: true,
                ipv4_was_dhcp: true,
                ipv4_name_servers: None,
                ipv6_applied: false,
                ipv6_was_dhcp: true,
                ipv6_name_servers: None,
            }],
        };
        let json = serde_json::to_string(&wal).unwrap();
        let back: DnsGuardWalState = serde_json::from_str(&json).unwrap();
        assert_eq!(back, wal);
    }
}
