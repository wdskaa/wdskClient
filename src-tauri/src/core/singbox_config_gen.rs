use std::collections::{HashMap, HashSet};
use std::net::IpAddr;

use serde_json::{json, Map, Value};
use wdsk_protocol::dto::TunModeDto;

use crate::network::routing_sync::{
    clean_domain_pattern, expand_with_companion_domains, DEFAULT_DIRECT_SUFFIXES,
};

pub const MAX_HOT_SWAP_SERVERS: usize = 64;
pub const MAX_XRAY_BRIDGE_NODES: usize = 8;
pub const XRAY_BRIDGE_BASE_PORT: u16 = 12088;

/// Normalizes a Windows executable / process identifier (100% compatible with `src/shared/processUtils.ts`):
/// - trims whitespace and surrounding quotes
/// - strips any directory prefix (`\` or `/`)
/// - ensures `.exe` suffix (preserving original basename casing)
pub fn normalize_process_name(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let base = trimmed
        .split(['\\', '/'])
        .rfind(|s| !s.is_empty())
        .map(str::trim)
        .unwrap_or("");
    if base.is_empty() {
        return String::new();
    }
    if base.to_ascii_lowercase().ends_with(".exe") {
        base.to_string()
    } else {
        format!("{base}.exe")
    }
}

pub fn process_name_key(raw: &str) -> String {
    normalize_process_name(raw).to_ascii_lowercase()
}

pub fn server_outbound_tag(server_id: &str) -> String {
    format!("node-{server_id}")
}

fn app_dns_domains_for(proc_key: &str) -> &'static [&'static str] {
    match proc_key {
        "telegram.exe" => &[
            "telegram.org",
            "t.me",
            "cdn-telegram.org",
            "telesco.pe",
            "tdesktop.com",
        ],
        "ayugram.exe" | "unigram.exe" => &["telegram.org", "t.me", "cdn-telegram.org", "telesco.pe"],
        "discord.exe" | "discordptb.exe" | "discordcanary.exe" => &[
            "discord.com",
            "discord.gg",
            "discordapp.com",
            "discordapp.net",
            "discord.media",
        ],
        "spotify.exe" => &["spotify.com", "scdn.co", "spotifycdn.com"],
        "robloxplayerbeta.exe" => &["roblox.com", "rbxcdn.com"],
        "antigravity.exe" => &[
            "googleapis.com",
            "google.com",
            "gstatic.com",
            "googleusercontent.com",
            "generativelanguage.googleapis.com",
            "cloudcode-pa.googleapis.com",
            "daily-cloudcode-pa.googleapis.com",
            "aistudio.google.com",
            "antigravity.google",
        ],
        _ => &[],
    }
}

/// Expands a process name to include well-known companion/backend child executables
/// (e.g. `Antigravity.exe` -> `language_server.exe`, `RocketLeague.exe` -> EOS helpers)
/// so both TUN routing rules and `ResetTcp` cover the actual network-owning processes.
pub fn expand_process_companions(name: &str) -> Vec<String> {
    let norm = normalize_process_name(name);
    if norm.is_empty() {
        return vec![];
    }
    if norm.eq_ignore_ascii_case("rocketleague.exe") {
        return vec![
            "RocketLeague.exe".to_string(),
            "EOSOverlayRenderer-Win64-Shipping.exe".to_string(),
            "EpicOnlineServicesUserHelper.exe".to_string(),
        ];
    }
    if norm.eq_ignore_ascii_case("antigravity.exe") {
        return vec![
            "Antigravity.exe".to_string(),
            "language_server.exe".to_string(),
            "language_server_windows_x64.exe".to_string(),
        ];
    }
    vec![norm]
}

fn to_win_process_regex(name: &str) -> String {
    let norm = normalize_process_name(name);
    let mut escaped = String::with_capacity(norm.len() + 8);
    for ch in norm.chars() {
        if matches!(
            ch,
            '.' | '*' | '+' | '?' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\'
        ) {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    format!(r"(?i)(?:^|[\\/]){escaped}$")
}

fn unique_regexes(names: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for n in names {
        let norm = normalize_process_name(n);
        if norm.is_empty() {
            continue;
        }
        let re = to_win_process_regex(&norm);
        if seen.insert(re.clone()) {
            out.push(re);
        }
    }
    out
}

pub struct GenerateCoreConfigsInput<'a> {
    pub config: &'a Value,
    pub main_server: Option<&'a Value>,
    pub game_server: Option<&'a Value>,
    pub all_servers: &'a [Value],
    pub tun_active: bool,
    pub tun_mode: TunModeDto,
    pub scoped_domains: &'a [String],
    pub scoped_ipv4_cidrs: &'a [String],
    pub scoped_ipv6_cidrs: &'a [String],
    pub enable_tun_ipv6: bool,
    pub tun_stack_override: Option<&'a str>,
    pub tun_interface_name: Option<&'a str>,
    pub mixed_port: u16,
    pub clash_api_port: u16,
    pub compat_socks_port: Option<u16>,
    pub compat_http_port: Option<u16>,
    /// Existing Xray bridge ports to reuse on reload so ports do not drift.
    pub existing_xray_ports: &'a HashMap<String, u16>,
}

fn push_domain_if_not_ip(raw: Option<&str>, seen: &mut HashSet<String>, out: &mut Vec<String>) {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let clean = s.trim_matches(|c| c == '[' || c == ']');
    if clean.parse::<IpAddr>().is_ok() {
        return;
    }
    let low = clean.to_ascii_lowercase();
    if low == "localhost" || low.starts_with("127.") {
        return;
    }
    if seen.insert(low.clone()) {
        out.push(low);
    }
}

fn collect_mounted_server_domains(nodes: &[&Value]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for srv in nodes {
        push_domain_if_not_ip(srv.get("address").and_then(|v| v.as_str()), &mut seen, &mut out);
        push_domain_if_not_ip(srv.get("server").and_then(|v| v.as_str()), &mut seen, &mut out);
        push_domain_if_not_ip(
            srv.pointer("/outboundSpec/server").and_then(|v| v.as_str()),
            &mut seen,
            &mut out,
        );
        if let Some(vnext) = srv
            .pointer("/xrayOutbound/settings/vnext")
            .and_then(|v| v.as_array())
        {
            for item in vnext {
                push_domain_if_not_ip(
                    item.get("address").and_then(|v| v.as_str()),
                    &mut seen,
                    &mut out,
                );
            }
        }
        if let Some(servers) = srv
            .pointer("/xrayOutbound/settings/servers")
            .and_then(|v| v.as_array())
        {
            for item in servers {
                push_domain_if_not_ip(
                    item.get("address").and_then(|v| v.as_str()),
                    &mut seen,
                    &mut out,
                );
            }
        }
    }
    out
}

pub struct GeneratedCoreConfigs {
    pub singbox_config: Value,
    pub xray_config: Option<Value>,
    pub xray_bridge_ports: Vec<u16>,
    pub xray_port_map: HashMap<String, u16>,
    pub mounted_server_ids: HashSet<String>,
}

fn is_xray_json_server(srv: &Value) -> bool {
    srv.get("protocol").and_then(|v| v.as_str()) == Some("xray-json")
        && srv
            .get("xrayOutbound")
            .map(|v| v.is_object())
            .unwrap_or(false)
}

fn server_id(srv: &Value) -> Option<&str> {
    srv.get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
}

/// Generates `sing-box` 1.12.12 JSON config + optional `xray.exe` bridge config
/// for `xray-json` nodes (with `auth: noauth, udp: true` SOCKS5 inbounds).
pub fn generate_core_configs(input: &GenerateCoreConfigsInput<'_>) -> GeneratedCoreConfigs {
    let config = input.config;
    let mode = config
        .get("mode")
        .and_then(|v| v.as_str())
        .unwrap_or("core");
    let routing_mode = config
        .pointer("/network/routingMode")
        .and_then(|v| v.as_str())
        .unwrap_or("hybrid");
    let effective_tun_mode = if input.tun_mode != TunModeDto::Off {
        input.tun_mode
    } else if input.tun_active {
        if routing_mode == "tun" {
            TunModeDto::FullSystem
        } else {
            TunModeDto::FullIntercept
        }
    } else {
        TunModeDto::Off
    };
    let tun_active = effective_tun_mode != TunModeDto::Off;
    let scoped_tun_mode = effective_tun_mode == TunModeDto::Scoped;
    let full_tun_mode = effective_tun_mode == TunModeDto::FullSystem;
    let configured_mtu = config
        .pointer("/network/tunMtu")
        .and_then(|v| v.as_u64())
        .unwrap_or(1400);
    let tun_mtu = if scoped_tun_mode && configured_mtu < 1400 {
        1400
    } else {
        configured_mtu
    };
    let configured_stack = config
        .pointer("/network/tunStack")
        .and_then(|v| v.as_str())
        .unwrap_or("system");
    let tun_stack = input.tun_stack_override.unwrap_or_else(|| {
        if configured_stack == "gvisor" {
            "gvisor"
        } else {
            // Prefer `system` stack over `mixed` (gVisor UDP) to eliminate UDP jitter in games.
            "system"
        }
    });
    let happ_socks_port = config
        .pointer("/network/happSocksPort")
        .and_then(|v| v.as_u64())
        .unwrap_or(10808) as u16;

    let mut outbounds: Vec<Value> = Vec::new();
    let mut mounted_server_ids = HashSet::new();
    let mut mounted_server_domains = Vec::new();
    let mut xray_port_map: HashMap<String, u16> = HashMap::new();
    let mut xray_inbounds: Vec<Value> = Vec::new();
    let mut xray_outbounds: Vec<Value> = Vec::new();
    let mut xray_rules: Vec<Value> = Vec::new();
    let mut xray_bridge_ports: Vec<u16> = Vec::new();
    let mut game_outbound_tag = "proxy-main";

    if mode == "happ-bridge" {
        outbounds.push(json!({
            "type": "socks",
            "tag": "proxy-main",
            "server": "127.0.0.1",
            "server_port": happ_socks_port,
            "version": "5",
            "udp_fragment": true
        }));
    } else {
        let mut mounted_nodes: Vec<&Value> = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut used_xray_ports: HashSet<u16> = HashSet::from([
            input.mixed_port,
            input.clash_api_port,
            happ_socks_port,
        ]);
        if let Some(p) = input.compat_socks_port {
            used_xray_ports.insert(p);
        }
        if let Some(p) = input.compat_http_port {
            used_xray_ports.insert(p);
        }
        let mut next_xray_port = XRAY_BRIDGE_BASE_PORT;

        let candidates = input
            .main_server
            .into_iter()
            .chain(input.game_server)
            .chain(input.all_servers.iter());

        for srv in candidates {
            if mounted_nodes.len() >= MAX_HOT_SWAP_SERVERS {
                break;
            }
            let Some(sid) = server_id(srv) else {
                continue;
            };
            if seen_ids.contains(sid) {
                continue;
            }
            if is_xray_json_server(srv) {
                if xray_port_map.len() >= MAX_XRAY_BRIDGE_NODES {
                    continue;
                }
                let port = if let Some(&existing) = input.existing_xray_ports.get(sid) {
                    if !used_xray_ports.contains(&existing) {
                        used_xray_ports.insert(existing);
                        existing
                    } else {
                        while used_xray_ports.contains(&next_xray_port) {
                            next_xray_port = next_xray_port.saturating_add(1);
                        }
                        let p = next_xray_port;
                        used_xray_ports.insert(p);
                        next_xray_port = next_xray_port.saturating_add(1);
                        p
                    }
                } else {
                    while used_xray_ports.contains(&next_xray_port) {
                        next_xray_port = next_xray_port.saturating_add(1);
                    }
                    let p = next_xray_port;
                    used_xray_ports.insert(p);
                    next_xray_port = next_xray_port.saturating_add(1);
                    p
                };
                xray_port_map.insert(sid.to_string(), port);
            } else {
                let valid_spec = srv
                    .get("outboundSpec")
                    .and_then(|v| v.as_object())
                    .and_then(|o| o.get("type"))
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                if !valid_spec {
                    continue;
                }
            }
            seen_ids.insert(sid.to_string());
            mounted_nodes.push(srv);
        }

        if !mounted_nodes.is_empty() {
            mounted_server_domains = collect_mounted_server_domains(&mounted_nodes);
            let mut node_tags = Vec::new();
            for srv in &mounted_nodes {
                let sid = server_id(srv).unwrap();
                let tag = server_outbound_tag(sid);
                node_tags.push(tag.clone());
                mounted_server_ids.insert(sid.to_string());

                if is_xray_json_server(srv) {
                    let port = *xray_port_map.get(sid).unwrap();
                    xray_bridge_ports.push(port);
                    let in_tag = format!("socks-in-{port}");
                    let out_tag = format!("proxy-{port}");
                    xray_inbounds.push(json!({
                        "tag": in_tag,
                        "listen": "127.0.0.1",
                        "port": port,
                        "protocol": "socks",
                        "settings": {
                            "auth": "noauth",
                            "udp": true
                        }
                    }));
                    let mut xob = srv
                        .get("xrayOutbound")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    if let Some(obj) = xob.as_object_mut() {
                        obj.insert("tag".into(), json!(out_tag));
                    }
                    xray_outbounds.push(xob);
                    xray_rules.push(json!({
                        "type": "field",
                        "inboundTag": [in_tag],
                        "outboundTag": out_tag
                    }));

                    outbounds.push(json!({
                        "type": "socks",
                        "tag": tag,
                        "server": "127.0.0.1",
                        "server_port": port,
                        "version": "5",
                        "udp_fragment": true
                    }));
                } else {
                    let mut spec = srv
                        .get("outboundSpec")
                        .cloned()
                        .unwrap_or_else(|| Value::Object(Map::new()));
                    if let Some(obj) = spec.as_object_mut() {
                        let ob_type = obj
                            .get("type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let socks_ver = obj
                            .get("version")
                            .and_then(|v| v.as_str())
                            .unwrap_or("5")
                            .to_ascii_lowercase();
                        let supports_udp_fragment = ob_type != "http"
                            && !(ob_type == "socks" && matches!(socks_ver.as_str(), "4" | "4a"));
                        obj.insert("tag".into(), json!(tag));
                        if supports_udp_fragment {
                            obj.insert("udp_fragment".into(), Value::Bool(true));
                        } else {
                            obj.remove("udp_fragment");
                        }
                    }
                    outbounds.push(spec);
                }
            }

            let default_main_tag = input
                .main_server
                .and_then(server_id)
                .filter(|id| seen_ids.contains(*id))
                .map(server_outbound_tag)
                .unwrap_or_else(|| node_tags[0].clone());
            let default_game_tag = input
                .game_server
                .and_then(server_id)
                .filter(|id| seen_ids.contains(*id))
                .map(server_outbound_tag)
                .unwrap_or_else(|| default_main_tag.clone());

            // Keep `interrupt_exist_connections: false` so Hot-Swap via Clash API never kills
            // `direct` / `direct_zapret` connections (e.g. Discord voice/screenshare in Hybrid);
            // stale VPN connections are closed selectively by `close_connections_for_selectors`.
            outbounds.push(json!({
                "type": "selector",
                "tag": "proxy-main",
                "outbounds": node_tags,
                "default": default_main_tag,
                "interrupt_exist_connections": false
            }));
            outbounds.push(json!({
                "type": "selector",
                "tag": "proxy-game",
                "outbounds": node_tags,
                "default": default_game_tag,
                "interrupt_exist_connections": false
            }));
            game_outbound_tag = "proxy-game";
        } else {
            outbounds.push(json!({
                "type": "direct",
                "tag": "proxy-main"
            }));
        }
    }

    outbounds.push(json!({
        "type": "direct",
        "tag": "direct"
    }));

    // Put tun-in FIRST in inbounds so sing-box only opens mixed-in / Clash API AFTER wdsk-tun succeeds
    let mut inbounds: Vec<Value> = Vec::new();
    if tun_active {
        let addresses = if scoped_tun_mode || input.enable_tun_ipv6 {
            json!(["172.19.0.1/30", "fdfe:dcba:9876::1/126"])
        } else {
            json!(["172.19.0.1/30"])
        };
        let mut tun_obj = Map::new();
        tun_obj.insert("type".into(), json!("tun"));
        tun_obj.insert("tag".into(), json!("tun-in"));
        tun_obj.insert(
            "interface_name".into(),
            json!(input.tun_interface_name.unwrap_or("wdsk-tun")),
        );
        tun_obj.insert("address".into(), addresses);
        tun_obj.insert("mtu".into(), json!(tun_mtu));
        tun_obj.insert("auto_route".into(), json!(true));
        tun_obj.insert("strict_route".into(), json!(full_tun_mode));
        if scoped_tun_mode {
            // Strictly explicit `route_address` (never `route_address_set` due to sing-box 1.12 Windows bug):
            // 1) FakeIP range 198.18.0.0/15
            // 2) Targeted IPv4 & IPv6 CIDRs for active scoped presets (e.g. Telegram DCs)
            let mut route_addrs = vec!["198.18.0.0/15".to_string()];
            let mut seen_ra: HashSet<String> = route_addrs.iter().cloned().collect();
            for cidr in input
                .scoped_ipv4_cidrs
                .iter()
                .chain(input.scoped_ipv6_cidrs.iter())
            {
                let c = cidr.trim();
                if !c.is_empty() && seen_ra.insert(c.to_string()) {
                    route_addrs.push(c.to_string());
                }
            }
            tun_obj.insert("route_address".into(), json!(route_addrs));
        }
        tun_obj.insert("stack".into(), json!(tun_stack));
        tun_obj.insert("udp_timeout".into(), json!("5m"));
        inbounds.push(Value::Object(tun_obj));
    }

    if scoped_tun_mode {
        // Dedicated loopback DNS inbound (`127.19.0.2:53`) so Windows `dnscache` (`IP_UNICAST_IF`)
        // always delivers queries over loopback without conflicting with 127.0.0.1:53 (ICS/Docker).
        inbounds.push(json!({
            "type": "direct",
            "tag": "dns-in",
            "listen": "127.19.0.2",
            "listen_port": 53
        }));
    }

    inbounds.push(json!({
        "type": "mixed",
        "tag": "mixed-in",
        "listen": "127.0.0.1",
        "listen_port": input.mixed_port,
        "set_system_proxy": false
    }));

    if let Some(p) = input.compat_socks_port {
        inbounds.push(json!({
            "type": "socks",
            "tag": "compat-socks-in",
            "listen": "127.0.0.1",
            "listen_port": p
        }));
    }
    if let Some(p) = input.compat_http_port {
        inbounds.push(json!({
            "type": "http",
            "tag": "compat-http-in",
            "listen": "127.0.0.1",
            "listen_port": p,
            "set_system_proxy": false
        }));
    }

    // Extract domain rules
    let mut vpn_suffix_raw = Vec::new();
    let mut vpn_exact = Vec::new();
    let mut vpn_keywords = Vec::new();
    let mut direct_suffixes = Vec::new();
    let mut direct_exact = Vec::new();
    let mut direct_keywords = Vec::new();
    let mut block_suffixes = Vec::new();
    let mut block_exact = Vec::new();
    let mut block_keywords = Vec::new();

    if let Some(rules) = config.get("domainRules").and_then(|v| v.as_array()) {
        for r in rules {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let pat = r
                .get("pattern")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if pat.is_empty() {
                continue;
            }
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let mt = r
                .get("matchType")
                .and_then(|v| v.as_str())
                .unwrap_or("domain_suffix");
            match (action, mt) {
                ("vpn", "domain_suffix") => vpn_suffix_raw.push(pat),
                ("vpn", "domain") => vpn_exact.push(pat),
                ("vpn", "domain_keyword") => vpn_keywords.push(pat),
                ("direct" | "direct_zapret", "domain_suffix") => direct_suffixes.push(pat),
                ("direct" | "direct_zapret", "domain") => direct_exact.push(pat),
                ("direct" | "direct_zapret", "domain_keyword") => direct_keywords.push(pat),
                ("block", "domain_suffix") => block_suffixes.push(pat),
                ("block", "domain") => block_exact.push(pat),
                ("block", "domain_keyword") => block_keywords.push(pat),
                _ => {}
            }
        }
    }
    let vpn_suffixes = expand_with_companion_domains(&vpn_suffix_raw);

    // Extract game & app process rules
    let mut game_process_names = Vec::new();
    if let Some(games) = config.get("gameRules").and_then(|v| v.as_array()) {
        for r in games {
            if r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                if let Some(pn) = r.get("processName").and_then(|v| v.as_str()) {
                    game_process_names.extend(expand_process_companions(pn));
                }
            }
        }
    }

    let mut app_vpn_process_names = Vec::new();
    let mut direct_process_names = Vec::new();
    if let Some(apps) = config.get("appTunRules").and_then(|v| v.as_array()) {
        for r in apps {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let Some(pn) = r.get("processName").and_then(|v| v.as_str()) else {
                continue;
            };
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("vpn");
            if action == "direct_zapret" {
                direct_process_names.push(pn.to_string());
            } else {
                app_vpn_process_names.extend(expand_process_companions(pn));
            }
        }
    }

    let mut rules: Vec<Value> = vec![
        json!({ "action": "sniff" }),
        json!({ "protocol": "dns", "action": "hijack-dns" }),
    ];

    let loop_procs: Vec<String> = [
        "Happ.exe",
        "xray.exe",
        "sing-box.exe",
        "winws.exe",
        "wdskClient.exe",
        "wdsk-service.exe",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect();

    if tun_active {
        rules.push(json!({
            "inbound": ["tun-in"],
            "process_path_regex": unique_regexes(&loop_procs),
            "outbound": "direct"
        }));
    }

    if scoped_tun_mode {
        // CRITICAL:
        // 1) In sing-box 1.12, FakeIP rewrites `metadata.Destination` from 198.18.x.x to FQDN
        //    BEFORE `route.rules` evaluation, so `ip_cidr: ["198.18.0.0/15"]` does NOT match
        //    rewritten FakeIP connections! Reject QUIC on all `tun-in` traffic (only FakeIP +
        //    scoped preset CIDRs enter `wdsk-tun`), keep `ip_cidr: ["198.18.0.0/15"]` as a safety
        //    net for unmapped FakeIP before `ip_is_private`, and route rewritten FQDNs via
        //    `scoped_domains` + the `tun-in -> proxy-main` catch-all at the end of `route.rules`.
        // 2) `loop_procs` still sits first above so sing-box/xray/wdsk-service never loop.
        rules.push(json!({
            "inbound": ["tun-in"],
            "protocol": "quic",
            "action": "reject"
        }));
        rules.push(json!({
            "inbound": ["tun-in"],
            "ip_cidr": ["198.18.0.0/15"],
            "outbound": "proxy-main"
        }));
        let mut all_scoped_cidrs: Vec<String> = input.scoped_ipv4_cidrs.to_vec();
        all_scoped_cidrs.extend(input.scoped_ipv6_cidrs.iter().cloned());
        if !all_scoped_cidrs.is_empty() {
            rules.push(json!({
                "inbound": ["tun-in"],
                "ip_cidr": all_scoped_cidrs,
                "outbound": "proxy-main"
            }));
        }
    }

    if !direct_process_names.is_empty() {
        rules.push(json!({
            "process_path_regex": unique_regexes(&direct_process_names),
            "outbound": "direct"
        }));
    }

    if !block_suffixes.is_empty() {
        rules.push(json!({ "domain_suffix": block_suffixes, "action": "reject" }));
    }
    if !block_exact.is_empty() {
        rules.push(json!({ "domain": block_exact, "action": "reject" }));
    }
    if !block_keywords.is_empty() {
        rules.push(json!({ "domain_keyword": block_keywords, "action": "reject" }));
    }

    if !direct_suffixes.is_empty() {
        rules.push(json!({ "domain_suffix": direct_suffixes, "outbound": "direct" }));
    }
    if !direct_exact.is_empty() {
        rules.push(json!({ "domain": direct_exact, "outbound": "direct" }));
    }
    if !direct_keywords.is_empty() {
        rules.push(json!({ "domain_keyword": direct_keywords, "outbound": "direct" }));
    }

    rules.push(json!({ "ip_is_private": true, "outbound": "direct" }));

    if tun_active && !scoped_tun_mode && !game_process_names.is_empty() {
        rules.push(json!({
            "inbound": ["tun-in"],
            "process_path_regex": unique_regexes(&game_process_names),
            "outbound": game_outbound_tag
        }));
    }

    if tun_active && !scoped_tun_mode && !app_vpn_process_names.is_empty() {
        let app_vpn_regexes = unique_regexes(&app_vpn_process_names);
        // Reject QUIC (UDP 443) for VPN-routed apps so HTTP/3 clients (e.g. Antigravity / Chromium)
        // cleanly fall back to HTTP/2 over TCP through proxy-main and never stick on stale UDP sessions.
        rules.push(json!({
            "inbound": ["tun-in"],
            "protocol": "quic",
            "process_path_regex": app_vpn_regexes,
            "action": "reject"
        }));
        rules.push(json!({
            "inbound": ["tun-in"],
            "process_path_regex": app_vpn_regexes,
            "outbound": "proxy-main"
        }));
        let has_telegram = app_vpn_process_names.iter().any(|n| {
            let low = n.to_ascii_lowercase();
            low.contains("telegram") || low.contains("ayugram") || low.contains("unigram")
        });
        if has_telegram {
            rules.push(json!({
                "inbound": ["tun-in"],
                "ip_cidr": [
                    "149.154.160.0/20",
                    "91.108.4.0/22",
                    "91.108.8.0/22",
                    "91.108.12.0/22",
                    "91.108.16.0/22",
                    "91.108.20.0/22",
                    "91.108.56.0/22",
                    "95.161.64.0/20",
                    "185.76.151.0/24",
                    "2001:b28:f23d::/48",
                    "2001:b28:f23f::/48",
                    "2001:67c:4e8::/48"
                ],
                "outbound": "proxy-main"
            }));
        }
    }

    if !vpn_suffixes.is_empty() {
        rules.push(json!({ "domain_suffix": vpn_suffixes, "outbound": "proxy-main" }));
    }
    if scoped_tun_mode && !input.scoped_domains.is_empty() {
        let mut scoped_route_domains = Vec::new();
        let mut seen_sd = HashSet::new();
        for d in input.scoped_domains {
            let clean = clean_domain_pattern(d);
            if !clean.is_empty() && seen_sd.insert(clean.clone()) {
                scoped_route_domains.push(clean);
            }
        }
        if !scoped_route_domains.is_empty() {
            rules.push(json!({ "domain_suffix": scoped_route_domains, "outbound": "proxy-main" }));
        }
    }
    if !vpn_exact.is_empty() {
        rules.push(json!({ "domain": vpn_exact, "outbound": "proxy-main" }));
    }
    if !vpn_keywords.is_empty() {
        rules.push(json!({ "domain_keyword": vpn_keywords, "outbound": "proxy-main" }));
    }

    let mut proxy_inbounds = vec!["mixed-in"];
    if input.compat_socks_port.is_some() {
        proxy_inbounds.push("compat-socks-in");
    }
    if input.compat_http_port.is_some() {
        proxy_inbounds.push("compat-http-in");
    }
    rules.push(json!({
        "inbound": proxy_inbounds,
        "outbound": "proxy-main"
    }));

    if full_tun_mode {
        // Reject QUIC (UDP 443) for non-excluded Full TUN traffic (placed AFTER direct_zapret
        // domain/app rules and games) so browsers/IDEs fall back cleanly to TCP/HTTP2 via VPN.
        rules.push(json!({
            "inbound": ["tun-in"],
            "protocol": "quic",
            "action": "reject"
        }));
        rules.push(json!({
            "inbound": ["tun-in"],
            "outbound": "proxy-main"
        }));
    } else if scoped_tun_mode {
        // Catch-all for rewritten FakeIP FQDN connections entering `wdsk-tun` after all
        // `loop_procs`, `direct_process_names`, `block_*`, `direct_*`, and `ip_is_private` rules.
        rules.push(json!({
            "inbound": ["tun-in"],
            "outbound": "proxy-main"
        }));
    }

    // DNS rules
    let mut dns_rules: Vec<Value> = Vec::new();
    // 1) Mounted VPN server hostnames MUST always resolve directly via dns-local (zero DNS loop)
    if !mounted_server_domains.is_empty() {
        dns_rules.push(json!({
            "domain": mounted_server_domains,
            "server": "dns-local"
        }));
    }
    // 2) Always resolve core/helper/Zapret binaries via dns-local (physical NIC UDP) so
    // xray.exe / wdsk-service.exe never deadlock on dns-remote / dns-fakeip.
    if tun_active {
        dns_rules.push(json!({
            "process_path_regex": unique_regexes(&loop_procs),
            "server": "dns-local"
        }));
    }
    // 3) Direct / Zapret processes MUST resolve via dns-local BEFORE any FakeIP / remote rule
    if !direct_process_names.is_empty() {
        dns_rules.push(json!({
            "process_path_regex": unique_regexes(&direct_process_names),
            "server": "dns-local"
        }));
    }

    if scoped_tun_mode {
        // 4) Direct domains (+ default direct suffixes not overridden by user VPN rules) -> dns-local
        let user_vpn_set: HashSet<String> = vpn_suffix_raw
            .iter()
            .chain(vpn_exact.iter())
            .map(|d| clean_domain_pattern(d))
            .collect();
        let mut scoped_direct_suffixes = direct_suffixes.clone();
        let mut scoped_direct_seen: HashSet<String> = scoped_direct_suffixes
            .iter()
            .map(|d| clean_domain_pattern(d))
            .collect();
        for &def in DEFAULT_DIRECT_SUFFIXES {
            if !user_vpn_set.contains(def) && scoped_direct_seen.insert(def.to_string()) {
                scoped_direct_suffixes.push(def.to_string());
            }
        }
        if !scoped_direct_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": scoped_direct_suffixes, "server": "dns-local" }));
        }
        if !direct_exact.is_empty() {
            dns_rules.push(json!({ "domain": direct_exact, "server": "dns-local" }));
        }
        if !direct_keywords.is_empty() {
            dns_rules.push(json!({ "domain_keyword": direct_keywords, "server": "dns-local" }));
        }

        // 5) VPN domains + active Scoped Preset domains -> FakeIP (A) & predefined NOERROR (AAAA)
        let mut fakeip_suffixes = Vec::new();
        let mut fakeip_seen = HashSet::new();
        for d in vpn_suffixes.iter().chain(input.scoped_domains.iter()) {
            let clean = clean_domain_pattern(d);
            if !clean.is_empty()
                && !scoped_direct_seen.contains(&clean)
                && fakeip_seen.insert(clean.clone())
            {
                fakeip_suffixes.push(clean);
            }
        }
        if !fakeip_suffixes.is_empty() {
            dns_rules.push(json!({
                "query_type": ["AAAA"],
                "domain_suffix": fakeip_suffixes,
                "action": "predefined",
                "rcode": "NOERROR"
            }));
            dns_rules.push(json!({
                "query_type": ["A"],
                "domain_suffix": fakeip_suffixes,
                "server": "dns-fakeip"
            }));
        }
        if !vpn_exact.is_empty() {
            dns_rules.push(json!({
                "query_type": ["AAAA"],
                "domain": vpn_exact,
                "action": "predefined",
                "rcode": "NOERROR"
            }));
            dns_rules.push(json!({
                "query_type": ["A"],
                "domain": vpn_exact,
                "server": "dns-fakeip"
            }));
        }
        if !vpn_keywords.is_empty() {
            dns_rules.push(json!({
                "query_type": ["AAAA"],
                "domain_keyword": vpn_keywords,
                "action": "predefined",
                "rcode": "NOERROR"
            }));
            dns_rules.push(json!({
                "query_type": ["A"],
                "domain_keyword": vpn_keywords,
                "server": "dns-fakeip"
            }));
        }
    } else {
        let mut all_tun_remote_dns: Vec<String> = game_process_names.clone();
        all_tun_remote_dns.extend(app_vpn_process_names.iter().cloned());
        if tun_active && !all_tun_remote_dns.is_empty() {
            dns_rules.push(json!({
                "process_path_regex": unique_regexes(&all_tun_remote_dns),
                "server": "dns-remote"
            }));
        }
        if !direct_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": direct_suffixes, "server": "dns-local" }));
        }
        if !direct_exact.is_empty() {
            dns_rules.push(json!({ "domain": direct_exact, "server": "dns-local" }));
        }
        if !vpn_suffixes.is_empty() {
            dns_rules.push(json!({ "domain_suffix": vpn_suffixes, "server": "dns-remote" }));
        }
        if !vpn_exact.is_empty() {
            dns_rules.push(json!({ "domain": vpn_exact, "server": "dns-remote" }));
        }
        if !vpn_keywords.is_empty() {
            dns_rules.push(json!({ "domain_keyword": vpn_keywords, "server": "dns-remote" }));
        }

        if tun_active && !app_vpn_process_names.is_empty() {
            let direct_domain_set: HashSet<String> = direct_suffixes
                .iter()
                .chain(direct_exact.iter())
                .map(|d| clean_domain_pattern(d))
                .collect();
            let mut app_dns_seen = HashSet::new();
            let mut app_dns = Vec::new();
            for name in &app_vpn_process_names {
                for dom in app_dns_domains_for(&process_name_key(name)) {
                    if !direct_domain_set.contains(*dom) && app_dns_seen.insert((*dom).to_string()) {
                        app_dns.push((*dom).to_string());
                    }
                }
            }
            if !app_dns.is_empty() {
                dns_rules.push(json!({ "domain_suffix": app_dns, "server": "dns-remote" }));
            }
        }
        if full_tun_mode {
            dns_rules.push(json!({ "inbound": ["tun-in"], "server": "dns-remote" }));
        }
    }

    // In System Proxy mode (`!tun_active`), neither `DnsGuard` nor `strict_route` is active,
    // so `"type": "local"` safely delegates direct & server-hostname lookups to Windows OS DNS
    // (the user's own router/ISP resolver with native retry/failover).
    // In TUN modes (`tun_active`), `"type": "local"` deadlocks with `DnsGuard` (127.19.0.2) /
    // `strict_route: true`, while raw UDP:53 to `77.88.8.8` suffers from ISP UDP throttling and
    // router NAT drops (10-20s `context deadline exceeded`). Use DNS-over-TLS (`77.88.8.8:853`):
    // IP literal -> zero DNS loop, valid IP SAN TLS cert, TCP retransmission + multiplexed TLS.
    let dns_local_server = if tun_active {
        json!({
            "tag": "dns-local",
            "type": "tls",
            "server": "77.88.8.8",
            "server_port": 853
        })
    } else {
        json!({
            "tag": "dns-local",
            "type": "local"
        })
    };
    let mut dns_servers = vec![
        json!({
            "tag": "dns-remote",
            "type": "https",
            "server": "1.1.1.1",
            "detour": "proxy-main"
        }),
        dns_local_server,
    ];
    if scoped_tun_mode {
        dns_servers.push(json!({
            "tag": "dns-fakeip",
            "type": "fakeip",
            "inet4_range": "198.18.0.0/15"
        }));
    }
    let mut dns_obj = json!({
        "servers": dns_servers,
        "rules": dns_rules,
        "final": "dns-local",
        "independent_cache": true
    });
    if !input.enable_tun_ipv6 {
        if let Some(obj) = dns_obj.as_object_mut() {
            obj.insert("strategy".into(), json!("ipv4_only"));
        }
    }

    let singbox_config = json!({
        "log": { "level": "warn", "timestamp": true },
        "dns": dns_obj,
        "inbounds": inbounds,
        "outbounds": outbounds,
        "route": {
            "auto_detect_interface": true,
            "default_domain_resolver": "dns-local",
            "rules": rules,
            "final": "direct"
        },
        "experimental": {
            "clash_api": {
                "external_controller": format!("127.0.0.1:{}", input.clash_api_port),
                "secret": ""
            }
        }
    });

    let xray_config = if xray_inbounds.is_empty() {
        None
    } else {
        Some(json!({
            "log": { "loglevel": "warning" },
            "inbounds": xray_inbounds,
            "outbounds": xray_outbounds,
            "routing": {
                "rules": xray_rules
            }
        }))
    };

    GeneratedCoreConfigs {
        singbox_config,
        xray_config,
        xray_bridge_ports,
        xray_port_map,
        mounted_server_ids,
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use crate::config::sanitizer::default_config_value;

    use super::*;

    #[test]
    fn generates_dual_outbound_per_app_tun_and_xray_bridge_and_passes_singbox_check() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("hybrid");
        cfg["domainRules"] = json!([
            { "id": "1", "pattern": "claude.ai", "matchType": "domain_suffix", "action": "vpn", "enabled": true },
            { "id": "2", "pattern": "youtube.com", "matchType": "domain_suffix", "action": "direct_zapret", "enabled": true }
        ]);
        cfg["appTunRules"] = json!([
            { "id": "a1", "processName": "C:\\Apps\\Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
            { "id": "a2", "processName": "YandexMusic", "action": "direct_zapret", "enabled": true, "autoActivateTun": false },
            { "id": "a3", "processName": "Antigravity.exe", "action": "vpn", "enabled": true, "autoActivateTun": true }
        ]);
        cfg["gameRules"] = json!([
            { "id": "g1", "processName": "RocketLeague.exe", "displayName": "Rocket League", "enabled": true }
        ]);

        let main_srv = json!({
            "id": "srv-vless-1",
            "name": "NL Main",
            "protocol": "vless",
            "address": "1.2.3.4",
            "port": 443,
            "outboundSpec": {
                "type": "vless",
                "server": "1.2.3.4",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555"
            }
        });
        let xray_srv = json!({
            "id": "srv-xray-1",
            "name": "DE Game Xray",
            "protocol": "xray-json",
            "address": "5.6.7.8",
            "port": 443,
            "outboundSpec": { "type": "socks", "server": "127.0.0.1", "server_port": 12088, "version": "5" },
            "xrayOutbound": {
                "protocol": "vless",
                "settings": { "vnext": [{ "address": "5.6.7.8", "port": 443, "users": [{ "id": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "encryption": "none" }] }] }
            }
        });

        let all = vec![main_srv.clone(), xray_srv.clone()];
        let existing_ports = HashMap::new();
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main_srv),
            game_server: Some(&xray_srv),
            all_servers: &all,
            tun_active: true,
            tun_mode: TunModeDto::FullIntercept,
            scoped_domains: &[],
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_ports,
        });

        // 1) tun-in must be first inbound, set_system_proxy must be false
        let inbounds = generated.singbox_config["inbounds"].as_array().unwrap();
        assert_eq!(inbounds[0]["tag"], "tun-in");
        assert_eq!(inbounds[1]["tag"], "mixed-in");
        assert_eq!(inbounds[1]["set_system_proxy"], false);

        // 2) Dual selectors proxy-main & proxy-game mounted
        assert!(generated.mounted_server_ids.contains("srv-vless-1"));
        assert!(generated.mounted_server_ids.contains("srv-xray-1"));

        // 3) Xray bridge generated with auth: noauth, udp: true
        let xray = generated.xray_config.as_ref().expect("xray config must exist");
        assert_eq!(generated.xray_bridge_ports, vec![12088]);
        assert_eq!(xray["inbounds"][0]["port"], 12088);
        assert_eq!(xray["inbounds"][0]["settings"]["auth"], "noauth");
        assert_eq!(xray["inbounds"][0]["settings"]["udp"], true);

        // 4) direct_zapret app rule has NO inbound restriction
        let rules = generated.singbox_config["route"]["rules"].as_array().unwrap();
        let has_global_direct_app = rules.iter().any(|r| {
            r.get("outbound").and_then(|v| v.as_str()) == Some("direct")
                && r.get("inbound").is_none()
                && r.get("process_path_regex")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .any(|x| x.as_str().unwrap_or("").contains("YandexMusic\\.exe"))
                    })
                    .unwrap_or(false)
        });
        assert!(has_global_direct_app);

        // 4b) Antigravity.exe expands to language_server.exe in both route & DNS rules, and rejects QUIC before proxy-main
        let quic_app_idx = rules
            .iter()
            .position(|r| {
                r.get("protocol").and_then(|v| v.as_str()) == Some("quic")
                    && r.get("action").and_then(|v| v.as_str()) == Some("reject")
                    && r.get("process_path_regex")
                        .and_then(|v| v.as_array())
                        .is_some_and(|arr| {
                            arr.iter()
                                .any(|x| x.as_str().unwrap_or("").contains("language_server\\.exe"))
                        })
            })
            .expect("QUIC reject rule for Antigravity/language_server must exist");
        let vpn_app_idx = rules
            .iter()
            .position(|r| {
                r.get("outbound").and_then(|v| v.as_str()) == Some("proxy-main")
                    && r.get("process_path_regex")
                        .and_then(|v| v.as_array())
                        .is_some_and(|arr| {
                            arr.iter()
                                .any(|x| x.as_str().unwrap_or("").contains("language_server\\.exe"))
                        })
            })
            .expect("VPN route rule for language_server.exe must exist");
        assert!(quic_app_idx < vpn_app_idx);

        // 5) Validate generated config with real bundled sing-box.exe if present
        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(
                &tmp,
                serde_json::to_vec_pretty(&generated.singbox_config).unwrap(),
            )
            .unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn generates_valid_full_tun_config_without_dns_deadlock_and_passes_singbox_check() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("tun");
        cfg["network"]["tunEnabled"] = json!(true);
        cfg["domainRules"] = json!([
            { "id": "1", "pattern": "youtube.com", "matchType": "domain_suffix", "action": "direct_zapret", "enabled": true }
        ]);

        let main_srv = json!({
            "id": "srv-domain-1",
            "name": "DE Main",
            "protocol": "vless",
            "address": "de.example.com",
            "port": 443,
            "outboundSpec": {
                "type": "vless",
                "server": "de.example.com",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555"
            }
        });
        let all = vec![main_srv.clone()];
        let existing_ports = HashMap::new();
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main_srv),
            game_server: None,
            all_servers: &all,
            tun_active: true,
            tun_mode: TunModeDto::FullSystem,
            scoped_domains: &[],
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_ports,
        });

        let sb = &generated.singbox_config;
        assert_eq!(sb["inbounds"][0]["type"], "tun");
        assert_eq!(sb["inbounds"][0]["strict_route"], true);
        assert_eq!(sb["route"]["auto_detect_interface"], true);
        assert_eq!(sb["route"]["default_domain_resolver"], "dns-local");
        assert_eq!(sb["dns"]["strategy"], "ipv4_only");

        let dns_servers = sb["dns"]["servers"].as_array().unwrap();
        let dns_local = dns_servers
            .iter()
            .find(|s| s["tag"] == "dns-local")
            .expect("dns-local must exist");
        assert_eq!(dns_local["type"], "tls");
        assert_eq!(dns_local["server"], "77.88.8.8");
        assert_eq!(dns_local["server_port"], 853);
        assert!(dns_local.get("detour").is_none());

        // server_domains sits first, followed by loop_procs so xray/sing-box/wdsk-service never deadlock
        let dns_rules = sb["dns"]["rules"].as_array().unwrap();
        assert_eq!(dns_rules[0]["server"], "dns-local");
        assert_eq!(dns_rules[0]["domain"], json!(["de.example.com"]));
        assert_eq!(dns_rules[1]["server"], "dns-local");
        let loop_regexes = dns_rules[1]["process_path_regex"].as_array().unwrap();
        assert!(loop_regexes
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("xray\\.exe")));
        assert!(loop_regexes
            .iter()
            .any(|r| r.as_str().unwrap_or("").contains("wdsk-service\\.exe")));
        assert_eq!(dns_rules.last().unwrap()["inbound"], json!(["tun-in"]));
        assert_eq!(dns_rules.last().unwrap()["server"], "dns-remote");

        // route.rules ordering: hijack-dns < loop_procs < tun-in fallback
        let route_rules = sb["route"]["rules"].as_array().unwrap();
        let hijack_idx = route_rules
            .iter()
            .position(|r| r.get("action").and_then(|v| v.as_str()) == Some("hijack-dns"))
            .unwrap();
        let loop_idx = route_rules
            .iter()
            .position(|r| {
                r.get("outbound").and_then(|v| v.as_str()) == Some("direct")
                    && r.get("process_path_regex")
                        .and_then(|v| v.as_array())
                        .is_some_and(|arr| {
                            arr.iter()
                                .any(|x| x.as_str().unwrap_or("").contains("xray\\.exe"))
                        })
            })
            .unwrap();
        let full_tun_quic_idx = route_rules
            .iter()
            .position(|r| {
                r.get("inbound") == Some(&json!(["tun-in"]))
                    && r.get("protocol") == Some(&json!("quic"))
                    && r.get("action") == Some(&json!("reject"))
                    && r.get("process_path_regex").is_none()
            })
            .expect("Full TUN QUIC reject rule must exist");
        let direct_domain_idx = route_rules
            .iter()
            .position(|r| {
                r.get("outbound") == Some(&json!("direct"))
                    && r.get("domain_suffix").is_some()
            })
            .unwrap();
        let full_tun_idx = route_rules
            .iter()
            .position(|r| {
                r.get("inbound") == Some(&json!(["tun-in"]))
                    && r.get("outbound") == Some(&json!("proxy-main"))
                    && r.get("process_path_regex").is_none()
            })
            .unwrap();
        assert!(hijack_idx < loop_idx);
        assert!(direct_domain_idx < full_tun_quic_idx);
        assert!(full_tun_quic_idx < full_tun_idx);

        // Validate generated Full TUN config with real bundled sing-box.exe
        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_full_tun_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(&tmp, serde_json::to_vec_pretty(sb).unwrap()).unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed on Full TUN config: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn generates_valid_external_socks_and_http_proxy_config_and_passes_singbox_check() {
        use crate::core::subscription::parse_proxy_uri;
        use std::path::Path;

        let s5 = parse_proxy_uri("socks5://user:pass@1.2.3.4:1080#S5", "sub-p").unwrap();
        let s4 = parse_proxy_uri("socks4://1.2.3.4:1081#S4", "sub-p").unwrap();
        let http_p = parse_proxy_uri("http://u:p@5.6.7.8:8080#H1", "sub-p").unwrap();
        let https_p = parse_proxy_uri("https://u:p@proxy.example.com:443#HS", "sub-p").unwrap();
        let all_servers = vec![s5.clone(), s4, http_p, https_p];

        let cfg = json!({
            "mode": "core",
            "network": { "routingMode": "hybrid" },
            "domainRules": [],
            "appRules": [],
            "gameRules": []
        });

        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&s5),
            game_server: None,
            all_servers: &all_servers,
            tun_active: false,
            tun_mode: TunModeDto::Off,
            scoped_domains: &[],
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &HashMap::new(),
        });

        let outbounds = generated.singbox_config["outbounds"].as_array().unwrap();
        let s5_ob = outbounds
            .iter()
            .find(|o| o["type"] == "socks" && o["version"] == "5")
            .expect("socks5 outbound");
        assert_eq!(s5_ob["udp_fragment"], true);

        let s4_ob = outbounds
            .iter()
            .find(|o| o["type"] == "socks" && o["version"] == "4")
            .expect("socks4 outbound");
        assert!(s4_ob.get("udp_fragment").is_none());

        for ob in outbounds.iter().filter(|o| o["type"] == "http") {
            assert!(ob.get("udp_fragment").is_none());
        }

        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_ext_proxy_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(
                &tmp,
                serde_json::to_vec_pretty(&generated.singbox_config).unwrap(),
            )
            .unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed on external proxy config: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn generates_zero_overhead_scoped_tun_config_and_passes_singbox_check() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("hybrid");
        cfg["network"]["tunEnabled"] = json!(false);
        cfg["domainRules"] = json!([
            { "id": "1", "pattern": "claude.ai", "matchType": "domain_suffix", "action": "vpn", "enabled": true },
            { "id": "2", "pattern": "youtube.com", "matchType": "domain_suffix", "action": "direct_zapret", "enabled": true }
        ]);
        cfg["appTunRules"] = json!([
            { "id": "a1", "processName": "Telegram.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
            { "id": "a2", "processName": "Antigravity.exe", "action": "vpn", "enabled": true, "autoActivateTun": true },
            { "id": "a3", "processName": "Яндекс Музыка.exe", "action": "direct_zapret", "enabled": true, "autoActivateTun": false }
        ]);

        let main_srv = json!({
            "id": "srv-vless-scoped",
            "name": "DE Main",
            "protocol": "vless",
            "address": "vpn.example.net",
            "port": 443,
            "outboundSpec": {
                "type": "vless",
                "server": "vpn.example.net",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555"
            }
        });
        let all = vec![main_srv.clone()];
        let scoped_domains = vec!["telegram.org".to_string(), "googleapis.com".to_string()];
        let scoped_cidrs = vec!["149.154.160.0/20".to_string(), "91.108.4.0/22".to_string()];
        let scoped_v6_cidrs = vec!["2001:b28:f23d::/48".to_string()];

        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main_srv),
            game_server: None,
            all_servers: &all,
            tun_active: true,
            tun_mode: TunModeDto::Scoped,
            scoped_domains: &scoped_domains,
            scoped_ipv4_cidrs: &scoped_cidrs,
            scoped_ipv6_cidrs: &scoped_v6_cidrs,
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &HashMap::new(),
        });

        let sb = &generated.singbox_config;
        let tun = &sb["inbounds"][0];
        assert_eq!(tun["type"], "tun");
        assert_eq!(tun["strict_route"], false);
        assert_eq!(tun["stack"], "system");
        assert!(tun.get("route_address_set").is_none());
        let ra = tun["route_address"].as_array().unwrap();
        assert!(ra.contains(&json!("198.18.0.0/15")));
        assert!(ra.contains(&json!("149.154.160.0/20")));
        assert!(ra.contains(&json!("2001:b28:f23d::/48")));

        // Loopback dns-in direct inbound must exist on 127.19.0.2:53
        let dns_in = sb["inbounds"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["tag"] == "dns-in")
            .expect("dns-in loopback inbound must exist in Scoped TUN");
        assert_eq!(dns_in["type"], "direct");
        assert_eq!(dns_in["listen"], "127.19.0.2");
        assert_eq!(dns_in["listen_port"], 53);

        // direct outbound must NOT have udp_fragment
        let direct_ob = sb["outbounds"]
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["tag"] == "direct")
            .unwrap();
        assert!(direct_ob.get("udp_fragment").is_none());

        // FakeIP route rule MUST precede ip_is_private -> direct
        let route_rules = sb["route"]["rules"].as_array().unwrap();
        let fakeip_route_idx = route_rules
            .iter()
            .position(|r| {
                r.get("outbound") == Some(&json!("proxy-main"))
                    && r.get("ip_cidr") == Some(&json!(["198.18.0.0/15"]))
            })
            .expect("FakeIP route rule must exist");
        let private_idx = route_rules
            .iter()
            .position(|r| r.get("ip_is_private") == Some(&json!(true)))
            .expect("ip_is_private rule must exist");
        assert!(fakeip_route_idx < private_idx);

        // DNS rules: server_domains -> dns-local FIRST, direct_process_names BEFORE dns-fakeip
        let dns_rules = sb["dns"]["rules"].as_array().unwrap();
        assert_eq!(dns_rules[0]["domain"], json!(["vpn.example.net"]));
        assert_eq!(dns_rules[0]["server"], "dns-local");
        let direct_proc_idx = dns_rules
            .iter()
            .position(|r| {
                r.get("server") == Some(&json!("dns-local"))
                    && r.get("process_path_regex")
                        .and_then(|v| v.as_array())
                        .is_some_and(|a| a.iter().any(|x| x.as_str().unwrap_or("").contains("Музыка")))
            })
            .expect("direct_process_names DNS rule must exist");
        let fakeip_dns_idx = dns_rules
            .iter()
            .position(|r| r.get("server") == Some(&json!("dns-fakeip")))
            .expect("dns-fakeip rule must exist");
        assert!(direct_proc_idx < fakeip_dns_idx);
        assert_eq!(dns_rules[fakeip_dns_idx]["query_type"], json!(["A"]));

        // Validate with real bundled sing-box.exe
        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_scoped_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(&tmp, serde_json::to_vec_pretty(sb).unwrap()).unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed on Scoped TUN config: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn system_proxy_uses_os_local_dns_and_passes_singbox_check() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("system-proxy");
        let main = json!({
            "id": "sys1",
            "protocol": "vless",
            "address": "cz.example.net",
            "outboundSpec": {
                "type": "vless",
                "server": "cz.example.net",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555",
                "tls": { "enabled": true, "server_name": "cz.example.net" }
            }
        });
        let all = vec![main.clone()];
        let existing_ports = HashMap::new();
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main),
            game_server: None,
            all_servers: &all,
            tun_active: false,
            tun_mode: TunModeDto::Off,
            scoped_domains: &[],
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_ports,
        });

        let sb = &generated.singbox_config;
        let dns_servers = sb["dns"]["servers"].as_array().unwrap();
        let dns_local = dns_servers
            .iter()
            .find(|s| s["tag"] == "dns-local")
            .expect("dns-local must exist");
        assert_eq!(dns_local["type"], "local");
        assert!(dns_local.get("server").is_none());

        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_sysproxy_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(&tmp, serde_json::to_vec_pretty(sb).unwrap()).unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed on System Proxy config: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn scoped_tun_routes_preset_domains_without_user_domain_rules_and_passes_singbox_check() {
        let mut cfg = default_config_value(Path::new(r"C:\Temp\wdsk"));
        cfg["network"]["routingMode"] = json!("hybrid");
        cfg["domainRules"] = json!([]);
        let main = json!({
            "id": "ag1",
            "protocol": "vless",
            "address": "cz.example.net",
            "outboundSpec": {
                "type": "vless",
                "server": "cz.example.net",
                "server_port": 443,
                "uuid": "11111111-2222-3333-4444-555555555555",
                "tls": { "enabled": true, "server_name": "cz.example.net" }
            }
        });
        let all = vec![main.clone()];
        let existing_ports = HashMap::new();
        let scoped_domains = vec![
            "googleapis.com".to_string(),
            "daily-cloudcode-pa.googleapis.com".to_string(),
            "antigravity-unleash.goog".to_string(),
        ];
        let generated = generate_core_configs(&GenerateCoreConfigsInput {
            config: &cfg,
            main_server: Some(&main),
            game_server: None,
            all_servers: &all,
            tun_active: true,
            tun_mode: TunModeDto::Scoped,
            scoped_domains: &scoped_domains,
            scoped_ipv4_cidrs: &[],
            scoped_ipv6_cidrs: &[],
            enable_tun_ipv6: false,
            tun_stack_override: None,
            tun_interface_name: None,
            mixed_port: 12080,
            clash_api_port: 19090,
            compat_socks_port: None,
            compat_http_port: None,
            existing_xray_ports: &existing_ports,
        });

        let route_rules = generated.singbox_config["route"]["rules"]
            .as_array()
            .unwrap();
        // QUIC reject on tun-in must NOT depend on ip_cidr (FakeIP rewrites Destination to FQDN)
        assert!(route_rules.iter().any(|r| {
            r.get("inbound") == Some(&json!(["tun-in"]))
                && r.get("protocol") == Some(&json!("quic"))
                && r.get("action") == Some(&json!("reject"))
                && r.get("ip_cidr").is_none()
        }));
        // Explicit scoped_domains rule -> proxy-main even with empty user domainRules
        assert!(route_rules.iter().any(|r| {
            r.get("outbound") == Some(&json!("proxy-main"))
                && r.get("domain_suffix")
                    .and_then(|v| v.as_array())
                    .is_some_and(|a| a.iter().any(|x| x == "daily-cloudcode-pa.googleapis.com"))
        }));
        // Final catch-all tun-in -> proxy-main
        assert_eq!(
            route_rules.last().unwrap(),
            &json!({ "inbound": ["tun-in"], "outbound": "proxy-main" })
        );

        let singbox_exe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("resources")
            .join("bin")
            .join("sing-box.exe");
        if singbox_exe.is_file() {
            let tmp = std::env::temp_dir().join(format!(
                "wdsk_singbox_scoped_preset_check_{}_{}.json",
                std::process::id(),
                rand::random::<u32>()
            ));
            std::fs::write(
                &tmp,
                serde_json::to_vec_pretty(&generated.singbox_config).unwrap(),
            )
            .unwrap();
            let output = std::process::Command::new(&singbox_exe)
                .args(["check", "-c"])
                .arg(&tmp)
                .output()
                .unwrap();
            let _ = std::fs::remove_file(&tmp);
            assert!(
                output.status.success(),
                "sing-box check failed on Scoped TUN preset config: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }
}
