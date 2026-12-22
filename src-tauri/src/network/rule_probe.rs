use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_TCP_STATE_SYN_SENT,
    TCP_TABLE_OWNER_PID_CONNECTIONS,
};
use windows::Win32::Networking::WinSock::AF_INET;

use crate::core::singbox_config_gen::{normalize_process_name, process_name_key};
use crate::network::routing_sync::clean_domain_pattern;
use crate::system::process_watcher::list_running_process_pids;

struct ProbeEndpoint {
    host: &'static str,
    http_path: &'static str,
    label: &'static str,
}

fn app_probe_targets(process_name: &str) -> Vec<ProbeEndpoint> {
    match process_name_key(process_name).as_str() {
        "telegram.exe" | "ayugram.exe" | "unigram.exe" => vec![
            ProbeEndpoint {
                host: "api.telegram.org",
                http_path: "/bot0/getMe",
                label: "api.telegram.org",
            },
            ProbeEndpoint {
                host: "t.me",
                http_path: "/telegram",
                label: "t.me",
            },
        ],
        "discord.exe" | "discordptb.exe" | "discordcanary.exe" => vec![ProbeEndpoint {
            host: "discord.com",
            http_path: "/api/v9/experiments",
            label: "discord.com",
        }],
        "rocketleague.exe" => vec![ProbeEndpoint {
            host: "api.epicgames.dev",
            http_path: "/",
            label: "Epic Games",
        }],
        "spotify.exe" => vec![ProbeEndpoint {
            host: "apresolve.spotify.com",
            http_path: "/",
            label: "Spotify",
        }],
        "steam.exe" => vec![ProbeEndpoint {
            host: "api.steampowered.com",
            http_path: "/",
            label: "Steam",
        }],
        "robloxplayerbeta.exe" => vec![ProbeEndpoint {
            host: "www.roblox.com",
            http_path: "/",
            label: "Roblox",
        }],
        "claude.exe" => vec![ProbeEndpoint {
            host: "claude.ai",
            http_path: "/",
            label: "Claude",
        }],
        "antigravity.exe" => vec![ProbeEndpoint {
            host: "generativelanguage.googleapis.com",
            http_path: "/",
            label: "Google AI",
        }],
        _ => vec![ProbeEndpoint {
            host: "cp.cloudflare.com",
            http_path: "/generate_204",
            label: "Cloudflare (маршрут)",
        }],
    }
}

async fn probe_https(host: &str, path: &str, proxy_port: Option<u16>) -> Result<u64, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_millis(4500))
        .danger_accept_invalid_certs(true)
        .user_agent("Mozilla/5.0");
    if let Some(p) = proxy_port {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{p}"))
            .map_err(|e| e.to_string())?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    let t0 = Instant::now();
    client
        .get(format!("https://{host}{path}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(t0.elapsed().as_millis().max(1) as u64)
}

pub async fn probe_domain(
    pattern: &str,
    action: &str,
    is_connected: bool,
    mixed_port: u16,
) -> Value {
    let host = clean_domain_pattern(pattern);
    if host.is_empty() {
        return json!({
            "ok": false,
            "latencyMs": null,
            "via": "direct",
            "target": pattern,
            "summary": "Укажите корректный домен для проверки"
        });
    }

    if action == "block" {
        return json!({
            "ok": true,
            "latencyMs": 0,
            "via": "direct",
            "target": host,
            "summary": "Правило блокировки активно — трафик к домену будет отклоняться"
        });
    }

    let use_proxy = action == "vpn";
    if use_proxy && !is_connected {
        return json!({
            "ok": false,
            "latencyMs": null,
            "via": "proxy",
            "target": host,
            "summary": "VPN не подключён — включите подключение для проверки маршрута через прокси"
        });
    }

    let res = probe_https(&host, "/", if use_proxy { Some(mixed_port) } else { None }).await;
    match res {
        Ok(ms) => json!({
            "ok": true,
            "latencyMs": ms,
            "via": if use_proxy { "proxy" } else { "direct" },
            "target": host,
            "summary": if use_proxy {
                format!("Доступен через VPN ({ms} мс)")
            } else {
                format!("Доступен напрямую / Zapret ({ms} мс)")
            }
        }),
        Err(err) => json!({
            "ok": false,
            "latencyMs": null,
            "via": if use_proxy { "proxy" } else { "direct" },
            "target": host,
            "summary": format!("Не удалось подключиться: {err}")
        }),
    }
}

/// Checks via native WinAPI `GetExtendedTcpTable` whether `process_name` has stuck
/// `SYN_SENT` loopback (`127.0.0.1`) connections (e.g. a dead custom proxy inside Telegram/Discord).
pub fn find_dead_loopback_ports(process_name: &str) -> Vec<u16> {
    let target_pids: HashSet<u32> = list_running_process_pids(process_name).into_iter().collect();
    if target_pids.is_empty() {
        return Vec::new();
    }

    unsafe {
        let mut size: u32 = 0;
        let _ = GetExtendedTcpTable(
            None,
            &mut size,
            false,
            AF_INET.0 as u32,
            TCP_TABLE_OWNER_PID_CONNECTIONS,
            0,
        );
        if size == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; size as usize];
        let ret = GetExtendedTcpTable(
            Some(buf.as_mut_ptr() as *mut _),
            &mut size,
            false,
            AF_INET.0 as u32,
            TCP_TABLE_OWNER_PID_CONNECTIONS,
            0,
        );
        if ret != 0 {
            return Vec::new();
        }
        let table = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
        let count = table.dwNumEntries as usize;
        let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);

        let mut ports = HashSet::new();
        for row in rows {
            let r: &MIB_TCPROW_OWNER_PID = row;
            if target_pids.contains(&r.dwOwningPid)
                && r.dwState == MIB_TCP_STATE_SYN_SENT.0 as u32
            {
                let octets = r.dwRemoteAddr.to_ne_bytes();
                if octets[0] == 127 {
                    let port = u16::from_be((r.dwRemotePort & 0xFFFF) as u16);
                    if port > 0 {
                        ports.insert(port);
                    }
                }
            }
        }
        ports.into_iter().collect()
    }
}

pub async fn probe_app(
    process_name: &str,
    action: &str,
    is_connected: bool,
    tun_active: bool,
    mixed_port: u16,
) -> Value {
    let norm = normalize_process_name(process_name);
    if norm.is_empty() {
        return json!({
            "ok": false,
            "latencyMs": null,
            "via": "tun",
            "target": process_name,
            "summary": "Укажите имя процесса (.exe)"
        });
    }

    let targets = app_probe_targets(&norm);
    let use_proxy = action != "direct_zapret";
    if use_proxy && !is_connected {
        return json!({
            "ok": false,
            "latencyMs": null,
            "via": "tun",
            "target": norm,
            "summary": "VPN не подключён — включите VPN для проверки приложения"
        });
    }

    let mut warnings = Vec::new();
    let dead_ports = find_dead_loopback_ports(&norm);
    if !dead_ports.is_empty() {
        let port_list: Vec<String> = dead_ports.iter().map(|p| p.to_string()).collect();
        warnings.push(format!(
            "Обнаружены зависшие подключения к локальному прокси ({}). Отключите встроенный прокси в настройках {norm}.",
            port_list.join(", ")
        ));
    }
    if use_proxy && !tun_active {
        warnings.push(
            "Per-App TUN сейчас не активен — убедитесь, что процесс запущен и правило включено."
                .to_string(),
        );
    }

    let mut last_err = String::new();
    for ep in &targets {
        match probe_https(
            ep.host,
            ep.http_path,
            if use_proxy { Some(mixed_port) } else { None },
        )
        .await
        {
            Ok(ms) => {
                return json!({
                    "ok": true,
                    "latencyMs": ms,
                    "via": if use_proxy { "tun" } else { "direct" },
                    "target": ep.label,
                    "summary": format!("{} доступен ({ms} мс)", ep.label),
                    "warnings": warnings
                });
            }
            Err(e) => last_err = e,
        }
    }

    json!({
        "ok": false,
        "latencyMs": null,
        "via": if use_proxy { "tun" } else { "direct" },
        "target": norm,
        "summary": format!("Проба не удалась: {last_err}"),
        "warnings": warnings
    })
}
