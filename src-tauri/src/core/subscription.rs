use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::core::hwid::{get_hwid_profile, DeviceHwidProfile};

use base64::engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use serde_json::{json, Map, Value};
use sha1::{Digest, Sha1};
use url::Url;

pub const MAX_SUBSCRIPTION_BYTES: usize = 8 * 1024 * 1024; // 8 MiB

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Exact SHA-1 node ID formula matching `src/main/core/SubscriptionParser.ts` (`makeNodeId`),
/// ensuring 100% compatibility with existing `serverGroups` and `serverCustomizations`.
pub fn make_node_id(subscription_id: &str, raw_uri: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(format!("{subscription_id}:{raw_uri}").as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn safe_decode(text: &str) -> String {
    percent_decode_str(text).decode_utf8_lossy().into_owned()
}

pub fn decode_base64_flexible(input: &str) -> Option<String> {
    let cleaned: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    if cleaned.is_empty() {
        return None;
    }
    let std_str = cleaned.replace('-', "+").replace('_', "/");
    let pad = std_str.len() % 4;
    let padded = if pad == 0 {
        std_str
    } else {
        format!("{std_str}{}", "=".repeat(4 - pad))
    };
    let bytes = STANDARD
        .decode(&padded)
        .or_else(|_| URL_SAFE.decode(&cleaned))
        .or_else(|_| URL_SAFE_NO_PAD.decode(&cleaned))
        .ok()?;
    String::from_utf8(bytes).ok()
}

pub fn is_happ_encrypted_uri(raw: &str) -> bool {
    raw.trim().to_ascii_lowercase().starts_with("happ://crypt")
}

pub fn strip_happ_add_prefix(raw: &str) -> &str {
    const PREFIX: &str = "happ://add/";
    if raw.len() >= PREFIX.len() && raw[..PREFIX.len()].eq_ignore_ascii_case(PREFIX) {
        &raw[PREFIX.len()..]
    } else {
        raw
    }
}

fn has_explicit_port(raw: &str) -> bool {
    let Some((_, rest)) = raw.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    let port_part = if let Some(after_bracket) = host_port.strip_prefix('[') {
        after_bracket.split_once("]:").map(|(_, p)| p)
    } else {
        host_port.rsplit_once(':').map(|(_, p)| p)
    };
    matches!(port_part, Some(p) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

pub fn is_direct_http_proxy_uri(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return false;
    }
    let Ok(url) = Url::parse(trimmed) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if !matches!(url.path(), "" | "/") || url.query().is_some() {
        return false;
    }
    let has_creds = !url.username().is_empty() || url.password().is_some();
    let is_ip = url
        .host_str()
        .map(|h| h.trim_matches(['[', ']']).parse::<IpAddr>().is_ok())
        .unwrap_or(false);
    let has_port = url.port().is_some() || has_explicit_port(trimmed);
    let has_fragment = url.fragment().is_some();

    has_creds || (is_ip && has_port) || (has_port && has_fragment)
}

fn looks_like_proxy_list(text: &str) -> bool {
    text.lines().any(|line| {
        let trimmed = line.trim();
        let l = trimmed.to_ascii_lowercase();
        l.starts_with("vless://")
            || l.starts_with("hysteria2://")
            || l.starts_with("hy2://")
            || l.starts_with("trojan://")
            || l.starts_with("ss://")
            || l.starts_with("socks://")
            || l.starts_with("socks5://")
            || l.starts_with("socks4://")
            || l.starts_with("socks4a://")
            || is_direct_http_proxy_uri(trimmed)
    })
}

pub fn try_decode_base64_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if looks_like_proxy_list(trimmed) {
        return trimmed.to_string();
    }
    if let Some(decoded) = decode_base64_flexible(trimmed) {
        if looks_like_proxy_list(&decoded)
            || decoded.trim_start().starts_with('{')
            || decoded.trim_start().starts_with('[')
        {
            return decoded;
        }
    }
    trimmed.to_string()
}

pub fn detect_country_code(name: &str, address: &str) -> String {
    const HINTS: &[(&[&str], &str)] = &[
        (&["🇳🇱", "нидерланд", "голланди", "netherland", "holland", "amsterdam"], "NL"),
        (&["🇩🇪", "герман", "german", "frankfurt", "nuremberg", "munich", "berlin"], "DE"),
        (&["🇵🇱", "польш", "poland", "warsaw", "gdansk"], "PL"),
        (&["🇫🇮", "финлянд", "finland", "helsinki"], "FI"),
        (&["🇨🇿", "чехи", "czech", "prague"], "CZ"),
        (&["🇬🇧", "британ", "великобрит", "england", "london", "manchester"], "GB"),
        (&["🇺🇸", "сша", "америк", "united states", "new york", "kansas", "dallas", "ashburn", "miami", "seattle", "los angeles"], "US"),
        (&["🇷🇺", "росси", "russia", "moscow", "spb"], "RU"),
        (&["🇫🇷", "франц", "france", "paris", "marseille"], "FR"),
        (&["🇸🇪", "швец", "sweden", "stockholm"], "SE"),
        (&["🇨🇭", "швейцар", "switzerland", "zurich", "geneva"], "CH"),
        (&["🇹🇷", "турц", "turkey", "istanbul", "ankara"], "TR"),
        (&["🇸🇬", "сингапур", "singapore"], "SG"),
        (&["🇯🇵", "япон", "japan", "tokyo", "osaka"], "JP"),
        (&["🇰🇿", "казахстан", "kazakhstan", "almaty", "astana"], "KZ"),
        (&["🇺🇦", "украин", "ukraine", "kyiv", "kiev"], "UA"),
        (&["🇦🇹", "австри", "austria", "vienna"], "AT"),
        (&["🇮🇹", "итали", "italy", "milan", "rome"], "IT"),
        (&["🇪🇸", "испан", "spain", "madrid", "barcelona"], "ES"),
        (&["🇳🇴", "норвег", "norway", "oslo"], "NO"),
        (&["🇨🇦", "канад", "canada", "toronto", "montreal"], "CA"),
        (&["🇭🇰", "гонконг", "hong kong"], "HK"),
        (&["🇰🇷", "коре", "korea", "seoul"], "KR"),
        (&["🇦🇪", "оаэ", "дубай", "dubai", "emirates"], "AE"),
        (&["🇪🇪", "эстон", "estonia", "tallinn"], "EE"),
        (&["🇱🇻", "латви", "latvia", "riga"], "LV"),
        (&["🇱🇹", "литв", "lithuania", "vilnius"], "LT"),
        (&["🇧🇪", "бельг", "belgium", "brussels"], "BE"),
        (&["🇩🇰", "дани", "denmark", "copenhagen"], "DK"),
        (&["🇧🇬", "болгар", "bulgaria", "sofia"], "BG"),
        (&["🇷🇴", "румын", "romania", "bucharest"], "RO"),
        (&["🇮🇪", "ирланд", "ireland", "dublin"], "IE"),
        (&["🇦🇺", "австрал", "australia", "sydney"], "AU"),
    ];

    const CODE_TOKENS: &[(&str, &str)] = &[
        ("nl", "NL"), ("de", "DE"), ("pl", "PL"), ("fi", "FI"), ("cz", "CZ"),
        ("gb", "GB"), ("uk", "GB"), ("us", "US"), ("usa", "US"), ("ru", "RU"),
        ("fr", "FR"), ("se", "SE"), ("ch", "CH"), ("tr", "TR"), ("sg", "SG"),
        ("jp", "JP"), ("kz", "KZ"), ("ua", "UA"), ("at", "AT"), ("it", "IT"),
        ("es", "ES"), ("no", "NO"), ("ca", "CA"), ("hk", "HK"), ("kr", "KR"),
        ("ae", "AE"), ("ee", "EE"), ("lv", "LV"), ("lt", "LT"), ("be", "BE"),
        ("dk", "DK"), ("bg", "BG"), ("ro", "RO"), ("ie", "IE"), ("au", "AU"),
    ];

    let match_text = |text: &str| -> Option<&'static str> {
        let low = text.to_lowercase();
        for (patterns, code) in HINTS {
            if patterns.iter().any(|p| low.contains(p)) {
                return Some(*code);
            }
        }
        for tok in low.split(|c: char| !c.is_ascii_alphabetic()) {
            if let Some((_, code)) = CODE_TOKENS.iter().find(|(k, _)| *k == tok) {
                return Some(*code);
            }
        }
        None
    };

    if let Some(code) = match_text(name) {
        return code.to_string();
    }
    if let Some(code) = match_text(address) {
        return code.to_string();
    }
    if let Some(prefix) = address.split('.').next() {
        let up = prefix.to_ascii_uppercase();
        if up.len() == 2 && up.chars().all(|c| c.is_ascii_uppercase()) {
            return up;
        }
    }
    "UN".to_string()
}

pub fn decode_profile_title(header_val: Option<&str>, fallback: &str) -> String {
    let Some(raw) = header_val else {
        return fallback.to_string();
    };
    let trimmed = raw.trim();
    if let Some(b64) = trimmed
        .strip_prefix("base64:")
        .or_else(|| trimmed.strip_prefix("BASE64:"))
    {
        if let Some(decoded) = decode_base64_flexible(b64) {
            let t = decoded.trim();
            if !t.is_empty() {
                return t.to_string();
            }
        }
        return fallback.to_string();
    }
    let decoded = safe_decode(trimmed);
    if decoded.is_empty() {
        fallback.to_string()
    } else {
        decoded
    }
}

pub fn parse_subscription_userinfo(header_val: Option<&str>) -> Option<Value> {
    let raw = header_val?;
    let mut map: HashMap<String, u64> = HashMap::new();
    for part in raw.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            if let Ok(num) = v.trim().parse::<u64>() {
                map.insert(k.trim().to_ascii_lowercase(), num);
            }
        }
    }
    if !map.contains_key("upload") && !map.contains_key("download") && !map.contains_key("total") {
        return None;
    }
    let mut out = Map::new();
    out.insert("uploadBytes".into(), json!(map.get("upload").copied().unwrap_or(0)));
    out.insert("downloadBytes".into(), json!(map.get("download").copied().unwrap_or(0)));
    out.insert("totalBytes".into(), json!(map.get("total").copied().unwrap_or(0)));
    if let Some(&exp) = map.get("expire") {
        out.insert("expireTimestamp".into(), json!(exp));
    }
    Some(Value::Object(out))
}

fn build_tls_and_transport(
    params: &HashMap<String, String>,
    server_host: &str,
) -> (Option<Value>, Option<Value>) {
    let security = params
        .get("security")
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "none".to_string());
    let sni = params
        .get("sni")
        .or_else(|| params.get("peer"))
        .map(String::as_str)
        .unwrap_or(server_host);
    let fp = params.get("fp").map(String::as_str).unwrap_or("chrome");
    let insecure = params.get("allowInsecure").map(String::as_str) == Some("1")
        || params.get("insecure").map(String::as_str) == Some("1");

    let tls = if security == "tls" || security == "reality" {
        let mut t = json!({
            "enabled": true,
            "server_name": sni,
            "insecure": insecure,
            "utls": {
                "enabled": true,
                "fingerprint": fp
            }
        });
        if let Some(alpn) = params.get("alpn").filter(|s| !s.trim().is_empty()) {
            let list: Vec<String> = alpn
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if !list.is_empty() {
                t["alpn"] = json!(list);
            }
        }
        if security == "reality" {
            t["reality"] = json!({
                "enabled": true,
                "public_key": params.get("pbk").cloned().unwrap_or_default(),
                "short_id": params.get("sid").cloned().unwrap_or_default()
            });
        }
        Some(t)
    } else {
        None
    };

    let net_type = params
        .get("type")
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "tcp".to_string());

    let transport = match net_type.as_str() {
        "ws" => {
            let mut obj = Map::new();
            obj.insert("type".into(), json!("ws"));
            obj.insert(
                "path".into(),
                json!(params.get("path").map(String::as_str).unwrap_or("/")),
            );
            if let Some(host_hdr) = params.get("host").filter(|s| !s.is_empty()) {
                obj.insert("headers".into(), json!({ "Host": host_hdr }));
            }
            Some(Value::Object(obj))
        }
        "grpc" => Some(json!({
            "type": "grpc",
            "service_name": params.get("serviceName").or_else(|| params.get("path")).cloned().unwrap_or_default()
        })),
        "http" | "h2" => {
            let mut obj = Map::new();
            obj.insert("type".into(), json!("http"));
            obj.insert(
                "path".into(),
                json!(params.get("path").map(String::as_str).unwrap_or("/")),
            );
            if let Some(host_hdr) = params.get("host").filter(|s| !s.is_empty()) {
                let hosts: Vec<String> = host_hdr.split(',').map(|h| h.trim().to_string()).collect();
                obj.insert("host".into(), json!(hosts));
            }
            Some(Value::Object(obj))
        }
        "httpupgrade" => {
            let mut obj = Map::new();
            obj.insert("type".into(), json!("httpupgrade"));
            obj.insert(
                "path".into(),
                json!(params.get("path").map(String::as_str).unwrap_or("/")),
            );
            if let Some(host_hdr) = params.get("host").filter(|s| !s.is_empty()) {
                obj.insert("host".into(), json!(host_hdr));
            }
            Some(Value::Object(obj))
        }
        _ => None,
    };

    (tls, transport)
}

fn query_map(url: &Url) -> HashMap<String, String> {
    url.query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}

pub fn parse_proxy_uri(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let line = raw_uri.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let low = line.to_ascii_lowercase();
    if low.starts_with("vless://") {
        return parse_vless(line, subscription_id);
    }
    if low.starts_with("hysteria2://") || low.starts_with("hy2://") {
        return parse_hysteria2(line, subscription_id);
    }
    if low.starts_with("trojan://") {
        return parse_trojan(line, subscription_id);
    }
    if low.starts_with("ss://") {
        return parse_shadowsocks(line, subscription_id);
    }
    if low.starts_with("socks://")
        || low.starts_with("socks5://")
        || low.starts_with("socks4://")
        || low.starts_with("socks4a://")
    {
        return parse_socks(line, subscription_id);
    }
    if low.starts_with("http://") || low.starts_with("https://") {
        return parse_http_proxy(line, subscription_id);
    }
    None
}

fn parse_vless(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let url = Url::parse(raw_uri).ok()?;
    let uuid = safe_decode(url.username());
    let address = url.host_str()?.trim_matches(['[', ']']).to_string();
    let port = url.port().unwrap_or(443);
    if uuid.is_empty() || address.is_empty() || address == "0.0.0.0" || port == 0 {
        return None;
    }
    let params = query_map(&url);
    let name = url
        .fragment()
        .map(safe_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{address}:{port}"));
    let flow = params.get("flow").cloned().unwrap_or_default();
    let (tls, transport) = build_tls_and_transport(&params, &address);

    let mut spec = Map::new();
    spec.insert("type".into(), json!("vless"));
    spec.insert("server".into(), json!(address));
    spec.insert("server_port".into(), json!(port));
    spec.insert("uuid".into(), json!(uuid));
    if !flow.is_empty() {
        spec.insert("flow".into(), json!(flow));
    }
    if let Some(t) = tls {
        spec.insert("tls".into(), t);
    }
    if let Some(tr) = transport {
        spec.insert("transport".into(), tr);
    }

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": name,
        "protocol": "vless",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&name, &address),
        "outboundSpec": Value::Object(spec),
        "udpGameSafe": true
    }))
}

fn parse_hysteria2(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let normalized = if raw_uri.len() >= 6 && raw_uri[..6].eq_ignore_ascii_case("hy2://") {
        format!("hysteria2://{}", &raw_uri[6..])
    } else {
        raw_uri.to_string()
    };
    let url = Url::parse(&normalized).ok()?;
    let address = url.host_str()?.trim_matches(['[', ']']).to_string();
    let port = url.port().unwrap_or(443);
    let password = match url.password() {
        Some(pw) => format!("{}:{}", safe_decode(url.username()), safe_decode(pw)),
        None => safe_decode(url.username()),
    };
    if password.is_empty() || address.is_empty() || address == "0.0.0.0" || port == 0 {
        return None;
    }
    let params = query_map(&url);
    let name = url
        .fragment()
        .map(safe_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{address}:{port}"));
    let sni = params
        .get("sni")
        .or_else(|| params.get("peer"))
        .map(String::as_str)
        .unwrap_or(&address);
    let insecure = params.get("insecure").map(String::as_str) == Some("1")
        || params.get("allowInsecure").map(String::as_str) == Some("1");

    let mut spec = Map::new();
    spec.insert("type".into(), json!("hysteria2"));
    spec.insert("server".into(), json!(address));
    spec.insert("server_port".into(), json!(port));
    spec.insert("password".into(), json!(password));
    spec.insert(
        "tls".into(),
        json!({
            "enabled": true,
            "server_name": sni,
            "insecure": insecure
        }),
    );
    if let (Some(obfs_type), Some(obfs_pw)) = (params.get("obfs"), params.get("obfs-password")) {
        if !obfs_type.is_empty() && !obfs_pw.is_empty() {
            spec.insert(
                "obfs".into(),
                json!({ "type": obfs_type, "password": obfs_pw }),
            );
        }
    }

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": name,
        "protocol": "hysteria2",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&name, &address),
        "outboundSpec": Value::Object(spec),
        "udpGameSafe": false
    }))
}

fn parse_trojan(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let url = Url::parse(raw_uri).ok()?;
    let password = safe_decode(url.username());
    let address = url.host_str()?.trim_matches(['[', ']']).to_string();
    let port = url.port().unwrap_or(443);
    if password.is_empty() || address.is_empty() || address == "0.0.0.0" || port == 0 {
        return None;
    }
    let mut params = query_map(&url);
    params
        .entry("security".to_string())
        .or_insert_with(|| "tls".to_string());
    let name = url
        .fragment()
        .map(safe_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{address}:{port}"));
    let (tls, transport) = build_tls_and_transport(&params, &address);

    let mut spec = Map::new();
    spec.insert("type".into(), json!("trojan"));
    spec.insert("server".into(), json!(address));
    spec.insert("server_port".into(), json!(port));
    spec.insert("password".into(), json!(password));
    if let Some(t) = tls {
        spec.insert("tls".into(), t);
    }
    if let Some(tr) = transport {
        spec.insert("transport".into(), tr);
    }

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": name,
        "protocol": "trojan",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&name, &address),
        "outboundSpec": Value::Object(spec),
        "udpGameSafe": true
    }))
}

fn parse_shadowsocks(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let without_scheme = if raw_uri.len() >= 5 && raw_uri[..5].eq_ignore_ascii_case("ss://") {
        &raw_uri[5..]
    } else {
        return None;
    };
    let (main_part, name_raw) = match without_scheme.find('#') {
        Some(idx) => (&without_scheme[..idx], safe_decode(&without_scheme[idx + 1..])),
        None => (without_scheme, String::new()),
    };
    let authority = match main_part.find('?') {
        Some(idx) => &main_part[..idx],
        None => main_part,
    };

    let (method, password, address, port) = if let Some((user_info, host_port)) =
        authority.split_once('@')
    {
        let decoded_user = if user_info.contains(':') {
            safe_decode(user_info)
        } else {
            decode_base64_flexible(user_info)?
        };
        let (m, pw) = decoded_user.split_once(':')?;
        let (host_raw, port_raw) = host_port.rsplit_once(':')?;
        (
            m.to_string(),
            pw.to_string(),
            host_raw.trim_matches(['[', ']']).to_string(),
            port_raw.parse::<u16>().ok()?,
        )
    } else {
        let decoded = decode_base64_flexible(authority)?;
        let (creds, host_port) = decoded.rsplit_once('@')?;
        let (m, pw) = creds.split_once(':')?;
        let (host_raw, port_raw) = host_port.rsplit_once(':')?;
        (
            m.to_string(),
            pw.to_string(),
            host_raw.trim_matches(['[', ']']).to_string(),
            port_raw.parse::<u16>().ok()?,
        )
    };

    if method.is_empty() || password.is_empty() || address.is_empty() || port == 0 {
        return None;
    }

    let final_name = if name_raw.trim().is_empty() {
        format!("{address}:{port}")
    } else {
        name_raw.trim().to_string()
    };

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": final_name,
        "protocol": "shadowsocks",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&final_name, &address),
        "outboundSpec": {
            "type": "shadowsocks",
            "server": address,
            "server_port": port,
            "method": method,
            "password": password
        },
        "udpGameSafe": true
    }))
}

fn is_invalid_proxy_host(address: &str) -> bool {
    address.is_empty() || address == "0.0.0.0" || address == "::"
}

fn parse_socks(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let url = Url::parse(raw_uri).ok()?;
    let version = match url.scheme().to_ascii_lowercase().as_str() {
        "socks4" => "4",
        "socks4a" => "4a",
        "socks" | "socks5" => "5",
        _ => return None,
    };
    let address = url.host_str()?.trim_matches(['[', ']']).to_string();
    let port = url.port().unwrap_or(1080);
    if is_invalid_proxy_host(&address) || port == 0 {
        return None;
    }

    let mut username = safe_decode(url.username());
    let mut password = url.password().map(safe_decode);
    // Support Shadowrocket/v2rayN base64-encoded userinfo: socks://<base64(user:pass)>@host:port
    if version == "5" && password.is_none() && !username.is_empty() && !username.contains(':') {
        if let Some(decoded) = decode_base64_flexible(&username) {
            if let Some((u, p)) = decoded.split_once(':') {
                if !u.is_empty() {
                    username = u.to_string();
                    password = Some(p.to_string());
                }
            }
        }
    }

    let name = url
        .fragment()
        .map(safe_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{address}:{port}"));

    let mut spec = Map::new();
    spec.insert("type".into(), json!("socks"));
    spec.insert("server".into(), json!(address));
    spec.insert("server_port".into(), json!(port));
    spec.insert("version".into(), json!(version));
    if !username.is_empty() {
        spec.insert("username".into(), json!(username));
    }
    if let Some(pw) = password.filter(|p| !p.is_empty()) {
        spec.insert("password".into(), json!(pw));
    }

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": name,
        "protocol": "socks",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&name, &address),
        "outboundSpec": Value::Object(spec),
        "udpGameSafe": version == "5"
    }))
}

fn parse_http_proxy(raw_uri: &str, subscription_id: &str) -> Option<Value> {
    let url = Url::parse(raw_uri).ok()?;
    let is_tls = match url.scheme().to_ascii_lowercase().as_str() {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    if !matches!(url.path(), "" | "/") || url.query().is_some() {
        return None;
    }
    let address = url.host_str()?.trim_matches(['[', ']']).to_string();
    let port = url.port().unwrap_or(if is_tls { 443 } else { 80 });
    if is_invalid_proxy_host(&address) || port == 0 {
        return None;
    }

    let username = safe_decode(url.username());
    let password = url.password().map(safe_decode);
    let name = url
        .fragment()
        .map(safe_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{address}:{port}"));

    let mut spec = Map::new();
    spec.insert("type".into(), json!("http"));
    spec.insert("server".into(), json!(address));
    spec.insert("server_port".into(), json!(port));
    if !username.is_empty() {
        spec.insert("username".into(), json!(username));
    }
    if let Some(pw) = password.filter(|p| !p.is_empty()) {
        spec.insert("password".into(), json!(pw));
    }
    if is_tls {
        let mut tls = Map::new();
        tls.insert("enabled".into(), json!(true));
        if address.parse::<IpAddr>().is_err() {
            tls.insert("server_name".into(), json!(address));
        }
        spec.insert("tls".into(), Value::Object(tls));
    }

    Some(json!({
        "id": make_node_id(subscription_id, raw_uri),
        "subscriptionId": subscription_id,
        "name": name,
        "protocol": "http",
        "address": address,
        "port": port,
        "countryCode": detect_country_code(&name, &address),
        "outboundSpec": Value::Object(spec),
        "udpGameSafe": false
    }))
}

pub fn parse_singbox_json_outbounds(raw_json: &str, subscription_id: &str) -> Vec<Value> {
    let Ok(parsed) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let outbounds = if let Some(arr) = parsed.get("outbounds").and_then(|v| v.as_array()) {
        arr
    } else if let Some(arr) = parsed.as_array() {
        arr
    } else {
        return Vec::new();
    };

    let mut nodes = Vec::new();
    for ob in outbounds {
        let Some(ob_obj) = ob.as_object() else {
            continue;
        };
        let proto = ob_obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            proto.as_str(),
            "vless" | "hysteria2" | "trojan" | "shadowsocks" | "socks" | "http"
        ) {
            continue;
        }
        let server = ob_obj
            .get("server")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let port = ob_obj
            .get("server_port")
            .and_then(|v| v.as_u64())
            .and_then(|n| u16::try_from(n).ok())
            .unwrap_or(0);
        if is_invalid_proxy_host(&server) || port == 0 {
            continue;
        }
        let name = ob_obj
            .get("tag")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("{server}:{port}"));
        let mut spec = ob_obj.clone();
        spec.remove("tag");
        let socks_ver = spec
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or("5")
            .to_ascii_lowercase();
        let udp_game_safe = proto != "hysteria2"
            && proto != "http"
            && !(proto == "socks" && matches!(socks_ver.as_str(), "4" | "4a"));
        let spec_val = Value::Object(spec);
        let spec_str = serde_json::to_string(&spec_val).unwrap_or_default();

        nodes.push(json!({
            "id": make_node_id(subscription_id, &spec_str),
            "subscriptionId": subscription_id,
            "name": name,
            "protocol": proto,
            "address": server,
            "port": port,
            "countryCode": detect_country_code(&name, &server),
            "outboundSpec": spec_val,
            "udpGameSafe": udp_game_safe
        }));
    }
    nodes
}

pub fn parse_xray_json_config(raw_json: &str, subscription_id: &str) -> Vec<Value> {
    let Ok(parsed) = serde_json::from_str::<Value>(raw_json) else {
        return Vec::new();
    };
    let Some(outbounds) = parsed.get("outbounds").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let remarks = parsed
        .get("remarks")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut nodes = Vec::new();
    for ob in outbounds {
        let Some(ob_obj) = ob.as_object() else {
            continue;
        };
        let proto = ob_obj
            .get("protocol")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            proto.as_str(),
            "vless" | "vmess" | "trojan" | "shadowsocks" | "hysteria" | "hysteria2" | "socks" | "http"
        ) {
            continue;
        }

        let settings = ob_obj.get("settings").unwrap_or(&Value::Null);
        let (address, port) = if let Some(v) = settings
            .get("vnext")
            .and_then(|a| a.as_array())
            .and_then(|a| a.first())
        {
            (
                v.get("address")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                v.get("port")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u16::try_from(n).ok())
                    .unwrap_or(0),
            )
        } else if let Some(s) = settings
            .get("servers")
            .and_then(|a| a.as_array())
            .and_then(|a| a.first())
        {
            (
                s.get("address")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                s.get("port")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u16::try_from(n).ok())
                    .unwrap_or(0),
            )
        } else if let Some(addr) = settings.get("address").and_then(|x| x.as_str()) {
            (
                addr.to_string(),
                settings
                    .get("port")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u16::try_from(n).ok())
                    .unwrap_or(0),
            )
        } else {
            (String::new(), 0)
        };

        if is_invalid_proxy_host(&address) || port == 0 {
            continue;
        }
        let net_type = ob
            .pointer("/streamSettings/network")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let name = remarks
            .or_else(|| {
                ob_obj
                    .get("tag")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .map(String::from)
            .unwrap_or_else(|| format!("{address}:{port}"));

        let mut clean_ob = ob_obj.clone();
        clean_ob.insert("tag".into(), json!("proxy"));
        let clean_val = Value::Object(clean_ob);
        let id_input = format!(
            "{name}:{}",
            serde_json::to_string(&clean_val).unwrap_or_default()
        );

        nodes.push(json!({
            "id": make_node_id(subscription_id, &id_input),
            "subscriptionId": subscription_id,
            "name": name,
            "protocol": "xray-json",
            "address": address,
            "port": port,
            "countryCode": detect_country_code(&name, &address),
            "outboundSpec": {
                "type": "socks",
                "server": "127.0.0.1",
                "server_port": 12088,
                "version": "5"
            },
            "xrayOutbound": clean_val,
            "udpGameSafe": proto != "hysteria" && proto != "hysteria2" && proto != "http" && net_type != "hysteria"
        }));
    }
    nodes
}

pub fn parse_subscription_body(body: &str, subscription_id: &str) -> Vec<Value> {
    let trimmed = body.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let sb = parse_singbox_json_outbounds(trimmed, subscription_id);
        if !sb.is_empty() {
            return sb;
        }
        let xr = parse_xray_json_config(trimmed, subscription_id);
        if !xr.is_empty() {
            return xr;
        }
    }

    let decoded = try_decode_base64_text(trimmed);
    let dt = decoded.trim();
    if dt.starts_with('{') || dt.starts_with('[') {
        let sb = parse_singbox_json_outbounds(dt, subscription_id);
        if !sb.is_empty() {
            return sb;
        }
        let xr = parse_xray_json_config(dt, subscription_id);
        if !xr.is_empty() {
            return xr;
        }
    }

    let mut nodes = Vec::new();
    let mut seen = HashSet::new();
    for line in dt.lines() {
        let trimmed_line = line.trim();
        let low = trimmed_line.to_ascii_lowercase();
        if (low.starts_with("http://") || low.starts_with("https://"))
            && !is_direct_http_proxy_uri(trimmed_line)
        {
            continue;
        }
        if let Some(node) = parse_proxy_uri(trimmed_line, subscription_id) {
            if let Some(id) = node.get("id").and_then(|v| v.as_str()) {
                if seen.insert(id.to_string()) {
                    nodes.push(node);
                }
            }
        }
    }
    nodes
}

async fn read_capped_body(resp: reqwest::Response) -> Result<String, String> {
    if let Some(cl) = resp.content_length() {
        if cl as usize > MAX_SUBSCRIPTION_BYTES {
            return Err("Ответ подписки превышает лимит 8 МБ".to_string());
        }
    }
    let mut bytes = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Ошибка чтения подписки: {}", e.without_url()))?;
        if bytes.len() + chunk.len() > MAX_SUBSCRIPTION_BYTES {
            return Err("Ответ подписки превышает лимит 8 МБ".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

const PRIMARY_SUBSCRIPTION_UA: &str = "v2rayN/7.10";
const FALLBACK_HAPP_UA: &str = "Happ/2.5.0/Windows";

struct FetchedSubscriptionHttp {
    body: String,
    profile_title: Option<String>,
    userinfo: Option<String>,
    interval: Option<String>,
}

enum FetchHttpError {
    HttpStatus(u16),
    Other(String),
}

impl FetchHttpError {
    fn into_message(self) -> String {
        match self {
            FetchHttpError::HttpStatus(code) => format!("HTTP {code} при загрузке подписки"),
            FetchHttpError::Other(msg) => msg,
        }
    }

    fn is_ua_retryable(&self) -> bool {
        matches!(self, FetchHttpError::HttpStatus(400 | 403 | 422))
    }
}

fn extract_stub_reason(body: &str) -> Option<String> {
    let decoded = try_decode_base64_text(body);
    for line in decoded.lines() {
        let trimmed = line.trim();
        let Ok(url) = Url::parse(trimmed) else {
            continue;
        };
        let host = url.host_str().unwrap_or("").trim_matches(['[', ']']);
        if host == "0.0.0.0" || host == "::" {
            if let Some(frag) = url.fragment() {
                let reason = safe_decode(frag).trim().to_string();
                if !reason.is_empty() {
                    let capped: String = reason.chars().take(120).collect();
                    return Some(capped);
                }
            }
        }
    }
    None
}

async fn fetch_http_subscription(
    url: &str,
    proxy_port: Option<u16>,
    user_agent: &str,
    hwid: &DeviceHwidProfile,
) -> Result<FetchedSubscriptionHttp, FetchHttpError> {
    let parsed =
        Url::parse(url).map_err(|_| FetchHttpError::Other("Некорректный URL подписки".to_string()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(FetchHttpError::Other(
            "Поддерживаются только http:// и https:// ссылки подписок".to_string(),
        ));
    }

    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent(user_agent);
    if let Some(port) = proxy_port {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .map_err(|e| FetchHttpError::Other(format!("Ошибка конфигурации прокси: {e}")))?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }

    let client = builder
        .build()
        .map_err(|e| FetchHttpError::Other(format!("Ошибка инициализации HTTP-клиента: {e}")))?;
    let resp = client
        .get(url)
        .header("Cache-Control", "no-cache, no-store")
        .header("Pragma", "no-cache")
        .header("x-hwid", &hwid.hwid)
        .header("x-device-os", hwid.device_os)
        .header("x-ver-os", &hwid.ver_os)
        .header("x-device-model", hwid.device_model)
        .header("x-app-version", hwid.app_version)
        .send()
        .await
        .map_err(|e| {
            let safe_err = e.without_url();
            FetchHttpError::Other(format!("Ошибка загрузки подписки: {safe_err}"))
        })?;

    if !resp.status().is_success() {
        return Err(FetchHttpError::HttpStatus(resp.status().as_u16()));
    }

    let hdr = |name: &str| -> Option<String> {
        resp.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(String::from)
    };
    let profile_title = hdr("profile-title");
    let userinfo = hdr("subscription-userinfo");
    let interval = hdr("profile-update-interval");
    let body = read_capped_body(resp).await.map_err(FetchHttpError::Other)?;
    Ok(FetchedSubscriptionHttp {
        body,
        profile_title,
        userinfo,
        interval,
    })
}

async fn fetch_http_with_proxy_fallback(
    url: &str,
    proxy_port: Option<u16>,
    user_agent: &str,
    hwid: &DeviceHwidProfile,
) -> Result<FetchedSubscriptionHttp, FetchHttpError> {
    match fetch_http_subscription(url, None, user_agent, hwid).await {
        Ok(res) => Ok(res),
        Err(direct_err) => {
            if let Some(port) = proxy_port {
                fetch_http_subscription(url, Some(port), user_agent, hwid).await
            } else {
                Err(direct_err)
            }
        }
    }
}

pub async fn fetch_subscription(
    url: &str,
    subscription_id: &str,
    fallback_name: &str,
    proxy_port: Option<u16>,
    data_dir: Option<&Path>,
) -> Result<(Value, Vec<Value>), String> {
    let trimmed = url.trim();
    if is_happ_encrypted_uri(trimmed) {
        return Err(
            "Зашифрованные ссылки Happ (happ://crypt...) не поддерживаются сторонними клиентами. Скопируйте обычную https:// ссылку подписки или JSON-конфиг."
                .to_string(),
        );
    }

    let low = trimmed.to_ascii_lowercase();
    if low.starts_with("vless://")
        || low.starts_with("hysteria2://")
        || low.starts_with("hy2://")
        || low.starts_with("trojan://")
        || low.starts_with("ss://")
        || low.starts_with("socks://")
        || low.starts_with("socks5://")
        || low.starts_with("socks4://")
        || low.starts_with("socks4a://")
        || is_direct_http_proxy_uri(trimmed)
        || trimmed.starts_with('{')
        || trimmed.starts_with('[')
    {
        let servers = parse_subscription_body(trimmed, subscription_id);
        if servers.is_empty() {
            return Err("Не удалось распознать серверы в вставленной ссылке/JSON.".to_string());
        }
        let first_name = servers[0]
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Импорт");
        let meta = json!({
            "id": subscription_id,
            "name": if fallback_name.trim().is_empty() { first_name } else { fallback_name },
            "url": "manual://imported",
            "updatedAt": now_ms(),
            "autoUpdateHours": 0
        });
        return Ok((meta, servers));
    }

    let clean_url = strip_happ_add_prefix(trimmed);

    let hwid = get_hwid_profile(data_dir);
    let primary_res =
        fetch_http_with_proxy_fallback(clean_url, proxy_port, PRIMARY_SUBSCRIPTION_UA, &hwid).await;

    let (fetched, servers) = match primary_res {
        Ok(res) => {
            let parsed = parse_subscription_body(&res.body, subscription_id);
            if !parsed.is_empty() {
                (res, parsed)
            } else {
                match fetch_http_with_proxy_fallback(clean_url, proxy_port, FALLBACK_HAPP_UA, &hwid)
                    .await
                {
                    Ok(fb_res) => {
                        let fb_parsed = parse_subscription_body(&fb_res.body, subscription_id);
                        if !fb_parsed.is_empty() {
                            (fb_res, fb_parsed)
                        } else {
                            (res, parsed)
                        }
                    }
                    Err(_) => (res, parsed),
                }
            }
        }
        Err(err) if err.is_ua_retryable() => {
            let fb_res =
                fetch_http_with_proxy_fallback(clean_url, proxy_port, FALLBACK_HAPP_UA, &hwid)
                    .await
                    .map_err(FetchHttpError::into_message)?;
            let fb_parsed = parse_subscription_body(&fb_res.body, subscription_id);
            (fb_res, fb_parsed)
        }
        Err(err) => return Err(err.into_message()),
    };

    if servers.is_empty() {
        if let Some(reason) = extract_stub_reason(&fetched.body) {
            return Err(format!("Сервер подписки отклонил запрос: {reason}"));
        }
        return Err(
            "Подписка не вернула поддерживаемых серверов (если это закрытая подписка вроде ZiP, добавьте её через кнопку «JSON»)"
                .to_string(),
        );
    }

    let title = decode_profile_title(fetched.profile_title.as_deref(), fallback_name);
    let traffic = parse_subscription_userinfo(fetched.userinfo.as_deref());
    let auto_update_hours = fetched
        .interval
        .as_deref()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&h| h > 0)
        .unwrap_or(6);

    let mut meta = Map::new();
    meta.insert("id".into(), json!(subscription_id));
    meta.insert("name".into(), json!(title));
    meta.insert("url".into(), json!(clean_url));
    meta.insert("updatedAt".into(), json!(now_ms()));
    meta.insert("autoUpdateHours".into(), json!(auto_update_hours));
    if let Some(tr) = traffic {
        meta.insert("traffic".into(), tr);
    }

    Ok((Value::Object(meta), servers))
}

const SUB_GROUP_PALETTE: &[&str] = &[
    "#a855f7", "#38bdf8", "#10b981", "#f59e0b", "#ec4899", "#6366f1",
];

/// Ensures a subscription has a dedicated `ServerGroup` named after the subscription
/// and places any ungrouped servers belonging to `sub_id` into it without disturbing
/// servers the user manually moved into other groups.
pub fn ensure_subscription_group(
    groups: &mut Vec<Value>,
    sub_id: &str,
    sub_name: &str,
    sub_server_ids: &[String],
) {
    if sub_id.is_empty() || sub_server_ids.is_empty() {
        return;
    }

    let mut already_grouped: HashSet<String> = HashSet::new();
    for g in groups.iter() {
        if let Some(ids) = g.get("serverIds").and_then(|v| v.as_array()) {
            for id in ids.iter().filter_map(|v| v.as_str()) {
                already_grouped.insert(id.to_string());
            }
        }
    }

    let ungrouped_ids: Vec<String> = sub_server_ids
        .iter()
        .filter(|id| !already_grouped.contains(id.as_str()))
        .cloned()
        .collect();

    if ungrouped_ids.is_empty() {
        return;
    }

    if let Some(existing) = groups.iter_mut().find(|g| {
        g.get("subscriptionId")
            .and_then(|v| v.as_str())
            .is_some_and(|sid| sid == sub_id)
    }) {
        if let Some(arr) = existing.get_mut("serverIds").and_then(|v| v.as_array_mut()) {
            for id in ungrouped_ids {
                arr.push(Value::String(id));
            }
        }
        return;
    }

    let max_order = groups
        .iter()
        .filter_map(|g| g.get("order").and_then(|v| v.as_u64()))
        .max()
        .map(|m| m + 1)
        .unwrap_or(0);
    let clean_name: String = {
        let trimmed = sub_name.trim();
        if trimmed.is_empty() {
            "Подписка".to_string()
        } else {
            trimmed.chars().take(80).collect()
        }
    };
    let color = SUB_GROUP_PALETTE[groups.len() % SUB_GROUP_PALETTE.len()];

    groups.push(json!({
        "id": format!("grp-sub-{sub_id}"),
        "subscriptionId": sub_id,
        "name": clean_name,
        "color": color,
        "icon": "globe",
        "collapsed": false,
        "serverIds": ungrouped_ids,
        "order": max_order
    }));
}

/// Remaps `serverGroups`, `serverCustomizations`, `activeMainServerId`, and `defaultGameServerId`
/// after refreshing subscriptions so user customizations survive node ID changes.
pub fn reconcile_config_after_server_refresh(
    cfg: &Value,
    old_servers: &[Value],
    new_servers: &[Value],
    refreshed_sub_ids: &HashSet<String>,
) -> Value {
    let valid_ids: HashSet<&str> = new_servers
        .iter()
        .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
        .collect();
    let mut id_remap: HashMap<String, String> = HashMap::new();

    for sub_id in refreshed_sub_ids {
        let old_sub: Vec<&Value> = old_servers
            .iter()
            .filter(|s| s.get("subscriptionId").and_then(|v| v.as_str()) == Some(sub_id.as_str()))
            .collect();
        let new_sub: Vec<&Value> = new_servers
            .iter()
            .filter(|s| s.get("subscriptionId").and_then(|v| v.as_str()) == Some(sub_id.as_str()))
            .collect();
        let new_by_id: HashSet<&str> = new_sub
            .iter()
            .filter_map(|s| s.get("id").and_then(|v| v.as_str()))
            .collect();

        let mut new_by_name: HashMap<String, String> = HashMap::new();
        let mut new_by_ep: HashMap<String, String> = HashMap::new();
        for ns in &new_sub {
            let Some(nid) = ns.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let name_key = ns
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            if !name_key.is_empty() {
                new_by_name.entry(name_key).or_insert_with(|| nid.to_string());
            }
            let ep_key = format!(
                "{}:{}:{}",
                ns.get("protocol").and_then(|v| v.as_str()).unwrap_or(""),
                ns.get("address")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase(),
                ns.get("port").and_then(|v| v.as_u64()).unwrap_or(0)
            );
            new_by_ep.entry(ep_key).or_insert_with(|| nid.to_string());
        }

        for os in old_sub {
            let Some(oid) = os.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            if new_by_id.contains(oid) {
                continue;
            }
            let name_key = os
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_lowercase();
            if let Some(mapped) = new_by_name.get(&name_key) {
                id_remap.insert(oid.to_string(), mapped.clone());
                continue;
            }
            let ep_key = format!(
                "{}:{}:{}",
                os.get("protocol").and_then(|v| v.as_str()).unwrap_or(""),
                os.get("address")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase(),
                os.get("port").and_then(|v| v.as_u64()).unwrap_or(0)
            );
            if let Some(mapped) = new_by_ep.get(&ep_key) {
                id_remap.insert(oid.to_string(), mapped.clone());
            }
        }
    }

    let remap = |id: &str| -> String {
        id_remap
            .get(id)
            .cloned()
            .unwrap_or_else(|| id.to_string())
    };

    let mut server_groups: Vec<Value> = cfg
        .get("serverGroups")
        .and_then(|v| v.as_array())
        .map(|groups| {
            groups
                .iter()
                .map(|g| {
                    let mut next_g = g.clone();
                    let mut seen = HashSet::new();
                    let mut next_ids = Vec::new();
                    if let Some(ids) = g.get("serverIds").and_then(|v| v.as_array()) {
                        for sid in ids.iter().filter_map(|v| v.as_str()) {
                            let mapped = remap(sid);
                            if valid_ids.contains(mapped.as_str()) && seen.insert(mapped.clone()) {
                                next_ids.push(Value::String(mapped));
                            }
                        }
                    }
                    if let Some(obj) = next_g.as_object_mut() {
                        obj.insert("serverIds".into(), Value::Array(next_ids));
                    }
                    next_g
                })
                .collect()
        })
        .unwrap_or_default();

    // Ensure newly fetched servers from refreshed subscriptions are placed into their
    // subscription's group (creating the group if the subscription doesn't have one yet).
    if !refreshed_sub_ids.is_empty() {
        let sub_names: HashMap<&str, &str> = cfg
            .get("subscriptions")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|s| {
                        let sid = s.get("id").and_then(|v| v.as_str())?;
                        let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("Подписка");
                        Some((sid, name))
                    })
                    .collect()
            })
            .unwrap_or_default();

        for sub_id in refreshed_sub_ids {
            let sub_server_ids: Vec<String> = new_servers
                .iter()
                .filter(|s| {
                    s.get("subscriptionId").and_then(|v| v.as_str()) == Some(sub_id.as_str())
                })
                .filter_map(|s| s.get("id").and_then(|v| v.as_str()).map(String::from))
                .collect();
            let sub_name = sub_names
                .get(sub_id.as_str())
                .copied()
                .unwrap_or("Подписка");
            ensure_subscription_group(&mut server_groups, sub_id, sub_name, &sub_server_ids);
        }
    }

    let mut server_customizations = Map::new();
    if let Some(sc) = cfg.get("serverCustomizations").and_then(|v| v.as_object()) {
        for (k, v) in sc {
            let mapped = remap(k);
            if valid_ids.contains(mapped.as_str()) {
                server_customizations.insert(mapped, v.clone());
            }
        }
    }

    let active_main = cfg
        .get("activeMainServerId")
        .and_then(|v| v.as_str())
        .map(&remap)
        .filter(|id| valid_ids.contains(id.as_str()))
        .or_else(|| {
            new_servers
                .first()
                .and_then(|s| s.get("id"))
                .and_then(|v| v.as_str())
                .map(String::from)
        });

    let default_game = cfg
        .get("defaultGameServerId")
        .and_then(|v| v.as_str())
        .map(&remap)
        .filter(|id| valid_ids.contains(id.as_str()))
        .or_else(|| {
            new_servers
                .iter()
                .find(|s| s.get("udpGameSafe").and_then(|v| v.as_bool()).unwrap_or(false))
                .and_then(|s| s.get("id"))
                .and_then(|v| v.as_str())
                .map(String::from)
        });

    json!({
        "serverGroups": server_groups,
        "serverCustomizations": Value::Object(server_customizations),
        "activeMainServerId": active_main,
        "defaultGameServerId": default_game
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_vless_hysteria2_trojan_ss_and_matches_v26_sha1_id() {
        let vless = "vless://11111111-2222-3333-4444-555555555555@nl1.example.com:443?security=reality&sni=google.com&fp=chrome&pbk=PUBKEY&sid=abcd&type=tcp&flow=xtls-rprx-vision#%F0%9F%87%B3%F0%9F%87%B1%20Amsterdam%20VLESS";
        let hy2 = "hy2://pass123@de1.example.com:8443?sni=de1.example.com&obfs=salamander&obfs-password=secret#Frankfurt%20HY2";
        let trojan = "trojan://tpw@fi1.example.com:443?sni=fi1.example.com#Helsinki%20Trojan";
        let ss_creds = STANDARD.encode("aes-256-gcm:sspass");
        let ss = format!("ss://{ss_creds}@pl1.example.com:8388#Warsaw%20SS");

        let body = format!("{vless}\n{hy2}\n{trojan}\n{ss}\n# comment\ninvalid://broken");
        let encoded = STANDARD.encode(body.as_bytes());
        let nodes = parse_subscription_body(&encoded, "sub-1");
        assert_eq!(nodes.len(), 4);

        assert_eq!(nodes[0]["protocol"], "vless");
        assert_eq!(nodes[0]["countryCode"], "NL");
        assert_eq!(nodes[0]["udpGameSafe"], true);
        assert_eq!(nodes[0]["id"], make_node_id("sub-1", vless));
        assert_eq!(nodes[0]["id"].as_str().unwrap().len(), 16);

        assert_eq!(nodes[1]["protocol"], "hysteria2");
        assert_eq!(nodes[1]["countryCode"], "DE");
        assert_eq!(nodes[1]["udpGameSafe"], false);

        assert_eq!(nodes[2]["protocol"], "trojan");
        assert_eq!(nodes[2]["countryCode"], "FI");

        assert_eq!(nodes[3]["protocol"], "shadowsocks");
        assert_eq!(nodes[3]["countryCode"], "PL");
    }

    #[test]
    fn parses_xray_json_and_reconciles_refreshed_ids() {
        let xray = r#"{
            "remarks": "Finland Xray",
            "outbounds": [{
                "protocol": "vless",
                "settings": { "vnext": [{ "address": "fi.node.net", "port": 443, "users": [{ "id": "u1" }] }] }
            }]
        }"#;
        let nodes = parse_subscription_body(xray, "sub-x");
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0]["protocol"], "xray-json");
        assert_eq!(nodes[0]["countryCode"], "FI");

        let old_servers = vec![json!({
            "id": "old-id",
            "subscriptionId": "sub-1",
            "name": "NL Main",
            "protocol": "vless",
            "address": "1.2.3.4",
            "port": 443,
            "udpGameSafe": true
        })];
        let new_servers = vec![json!({
            "id": "new-id",
            "subscriptionId": "sub-1",
            "name": "NL Main",
            "protocol": "vless",
            "address": "1.2.3.4",
            "port": 443,
            "udpGameSafe": true
        })];
        let cfg = json!({
            "activeMainServerId": "old-id",
            "defaultGameServerId": "old-id",
            "serverGroups": [{ "id": "g1", "serverIds": ["old-id"] }],
            "serverCustomizations": { "old-id": { "customName": "My NL" } }
        });
        let mut refreshed = HashSet::new();
        refreshed.insert("sub-1".to_string());

        let patch = reconcile_config_after_server_refresh(&cfg, &old_servers, &new_servers, &refreshed);
        assert_eq!(patch["activeMainServerId"], "new-id");
        assert_eq!(patch["serverGroups"][0]["serverIds"][0], "new-id");
        assert_eq!(patch["serverCustomizations"]["new-id"]["customName"], "My NL");
    }

    #[test]
    fn classifies_direct_http_proxy_vs_subscription_url() {
        assert!(is_direct_http_proxy_uri("http://user:pass@1.2.3.4:8080"));
        assert!(is_direct_http_proxy_uri("http://1.2.3.4:8080"));
        assert!(is_direct_http_proxy_uri("http://1.2.3.4:80"));
        assert!(is_direct_http_proxy_uri("https://1.2.3.4:443"));
        assert!(is_direct_http_proxy_uri("https://u:p@proxy.example.com:443#MyProxy"));
        assert!(is_direct_http_proxy_uri("https://proxy.example.com:443#US"));
        assert!(is_direct_http_proxy_uri("https://proxy.example.com:8443#Proxy"));
        assert!(is_direct_http_proxy_uri("http://[::1]:8080"));
        assert!(is_direct_http_proxy_uri("https://[::1]:443"));

        assert!(!is_direct_http_proxy_uri("https://vega.networked.fun/srEmTKpjxuyqKZg3"));
        assert!(!is_direct_http_proxy_uri("https://sub.example.com/?token=123"));
        assert!(!is_direct_http_proxy_uri("http://example.com/sub"));
        assert!(!is_direct_http_proxy_uri("https://example.com"));
        assert!(!is_direct_http_proxy_uri("http://1.2.3.4:8080\nhttp://5.6.7.8:8080"));

        // Plain web URLs in text/HTML error bodies must NOT be parsed as fake HTTP proxies
        assert!(parse_subscription_body("Error: see https://support.example.com\nhttps://example.com/", "sub-p").is_empty());
    }

    #[test]
    fn parses_external_socks_and_http_proxies() {
        let s5 = parse_proxy_uri("socks5://alice:secret@1.2.3.4:1080#S5%20Node", "sub-p")
            .expect("socks5");
        assert_eq!(s5["protocol"], "socks");
        assert_eq!(s5["name"], "S5 Node");
        assert_eq!(s5["udpGameSafe"], true);
        assert_eq!(s5["outboundSpec"]["type"], "socks");
        assert_eq!(s5["outboundSpec"]["version"], "5");
        assert_eq!(s5["outboundSpec"]["username"], "alice");
        assert_eq!(s5["outboundSpec"]["password"], "secret");

        let s4 = parse_proxy_uri("socks4://alice:secret@1.2.3.4:1080", "sub-p").expect("socks4");
        assert_eq!(s4["protocol"], "socks");
        assert_eq!(s4["name"], "1.2.3.4:1080");
        assert_eq!(s4["udpGameSafe"], false);
        assert_eq!(s4["outboundSpec"]["version"], "4");

        let b64_creds = STANDARD.encode("bob:pw123");
        let sb64 = parse_proxy_uri(&format!("socks://{b64_creds}@5.6.7.8:1081"), "sub-p")
            .expect("socks b64");
        assert_eq!(sb64["outboundSpec"]["username"], "bob");
        assert_eq!(sb64["outboundSpec"]["password"], "pw123");
        assert_eq!(sb64["name"], "5.6.7.8:1081");

        let https_p =
            parse_proxy_uri("https://u:p@proxy.example.com:443", "sub-p").expect("https proxy");
        assert_eq!(https_p["protocol"], "http");
        assert_eq!(https_p["name"], "proxy.example.com:443");
        assert_eq!(https_p["udpGameSafe"], false);
        assert_eq!(https_p["outboundSpec"]["tls"]["enabled"], true);
        assert_eq!(https_p["outboundSpec"]["tls"]["server_name"], "proxy.example.com");

        let http_p = parse_proxy_uri("http://u:p@1.2.3.4:8080", "sub-p").expect("http proxy");
        assert_eq!(http_p["protocol"], "http");
        assert_eq!(http_p["name"], "1.2.3.4:8080");
        assert_eq!(http_p["udpGameSafe"], false);
        assert!(http_p["outboundSpec"].get("tls").is_none());

        assert!(parse_proxy_uri("http://0.0.0.0:8080", "sub-p").is_none());
        assert!(parse_proxy_uri("https://sub.example.com/path", "sub-p").is_none());
    }

    #[test]
    fn parses_socks_and_http_in_singbox_and_xray_json() {
        let sb = r#"{
            "outbounds": [
                { "type": "socks", "tag": "S5", "server": "1.2.3.4", "server_port": 1080, "version": "5" },
                { "type": "socks", "tag": "S4", "server": "1.2.3.4", "server_port": 1081, "version": "4" },
                { "type": "http", "tag": "H1", "server": "5.6.7.8", "server_port": 8080 }
            ]
        }"#;
        let nodes = parse_singbox_json_outbounds(sb, "sub-sb");
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0]["udpGameSafe"], true);
        assert_eq!(nodes[1]["udpGameSafe"], false);
        assert_eq!(nodes[2]["protocol"], "http");
        assert_eq!(nodes[2]["udpGameSafe"], false);

        let xr = r#"{
            "outbounds": [
                { "protocol": "http", "tag": "XHttp", "settings": { "servers": [{ "address": "9.9.9.9", "port": 3128 }] } }
            ]
        }"#;
        let xnodes = parse_xray_json_config(xr, "sub-xr");
        assert_eq!(xnodes.len(), 1);
        assert_eq!(xnodes[0]["protocol"], "xray-json");
        assert_eq!(xnodes[0]["udpGameSafe"], false);
    }

    #[test]
    fn detects_happ_encrypted_and_extracts_stub_reason() {
        assert!(is_happ_encrypted_uri("happ://crypt3/abcdef"));
        assert!(is_happ_encrypted_uri("HAPP://CRYPT4/xyz"));
        assert!(!is_happ_encrypted_uri("happ://add/https://example.com/sub"));
        assert_eq!(
            strip_happ_add_prefix("Happ://Add/https://example.com/sub"),
            "https://example.com/sub"
        );

        let stub = STANDARD.encode(
            "vless://00000000-0000-0000-0000-000000000000@0.0.0.0:1?type=tcp#%D0%9B%D0%B8%D0%BC%D0%B8%D1%82%20HWID",
        );
        assert_eq!(extract_stub_reason(&stub).as_deref(), Some("Лимит HWID"));

        let stub_v6 = STANDARD.encode(
            "vless://00000000-0000-0000-0000-000000000000@[::]:1?type=tcp#IPv6%20Limit",
        );
        assert_eq!(extract_stub_reason(&stub_v6).as_deref(), Some("IPv6 Limit"));
    }

    #[test]
    fn ensure_subscription_group_creates_and_appends_without_stealing_from_custom_groups() {
        let mut groups = vec![json!({
            "id": "grp-custom",
            "name": "Сервера",
            "color": "#38bdf8",
            "icon": "globe",
            "collapsed": false,
            "serverIds": ["s1"],
            "order": 0
        })];

        ensure_subscription_group(
            &mut groups,
            "sub-vega",
            "VegaVPN 2026",
            &["s1".to_string(), "s2".to_string(), "s3".to_string()],
        );
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[1]["id"], "grp-sub-sub-vega");
        assert_eq!(groups[1]["subscriptionId"], "sub-vega");
        assert_eq!(groups[1]["name"], "VegaVPN 2026");
        assert_eq!(groups[1]["serverIds"], json!(["s2", "s3"]));

        // Appending a new server on refresh reuses the existing subscription group
        ensure_subscription_group(
            &mut groups,
            "sub-vega",
            "VegaVPN 2026",
            &["s2".to_string(), "s3".to_string(), "s4".to_string()],
        );
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[1]["serverIds"], json!(["s2", "s3", "s4"]));
    }
}
