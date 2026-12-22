use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing::{debug, info, warn};

const DEFAULT_PAC_PORT: u16 = 12081;

pub const DEFAULT_DIRECT_SUFFIXES: &[&str] = &[
    "youtube.com",
    "googlevideo.com",
    "ytimg.com",
    "ggpht.com",
    "googleusercontent.com",
    "gstatic.com",
    "youtubei.googleapis.com",
    "youtu.be",
];

fn companion_domains_for(domain: &str) -> Option<&'static [&'static str]> {
    match domain {
        "aistudio.google.com" => Some(&[
            "accounts.google.com",
            "ogs.google.com",
            "ai.google.dev",
            "googleapis.com",
            "alkalimakersuite-pa.clients6.google.com",
            "clients6.google.com",
            "generativelanguage.googleapis.com",
            "makersuite.google.com",
            "aisandbox-pa.googleapis.com",
            "proactivebackend-pa.googleapis.com",
            "geller-pa.googleapis.com",
            "apis.google.com",
            "deepmind.google",
            "labs.google",
        ]),
        "gemini.google.com" => Some(&[
            "generativelanguage.googleapis.com",
            "clients6.google.com",
            "proactivebackend-pa.googleapis.com",
            "notebooklm.google.com",
            "bard.google.com",
            "deepmind.google",
        ]),
        "chatgpt.com" => Some(&[
            "oaistatic.com",
            "oaiusercontent.com",
            "openai.com",
            "auth0.openai.com",
        ]),
        "openai.com" => Some(&[
            "chatgpt.com",
            "oaistatic.com",
            "oaiusercontent.com",
            "auth0.openai.com",
        ]),
        "claude.ai" => Some(&["anthropic.com", "claude.com"]),
        "grok.com" => Some(&["x.ai", "x.com"]),
        "perplexity.ai" => Some(&["pplx.ai"]),
        "character.ai" => Some(&["characterai.io"]),
        "cursor.com" => Some(&["cursor.sh", "cursor-cdn.com"]),
        "deviantart.com" => Some(&[
            "wixmp.com",
            "deviantart.net",
            "wixstatic.com",
            "sta.sh",
            "wix.com",
        ]),
        "instagram.com" => Some(&["cdninstagram.com", "fbcdn.net"]),
        "facebook.com" => Some(&["fbcdn.net", "fbsbx.com", "messenger.com", "fb.com"]),
        "x.com" => Some(&["twitter.com", "twimg.com", "t.co"]),
        "twitter.com" => Some(&["x.com", "twimg.com", "t.co"]),
        "pixiv.net" => Some(&["pximg.net", "fanbox.cc", "booth.pm"]),
        "reddit.com" => Some(&[
            "redd.it",
            "redditstatic.com",
            "redditmedia.com",
            "redditinc.com",
        ]),
        "pinterest.com" => Some(&["pinimg.com"]),
        "patreon.com" => Some(&["patreonusercontent.com"]),
        "discord.com" => Some(&[
            "discord.gg",
            "discordapp.com",
            "discordapp.net",
            "discord.media",
            "discordcdn.com",
        ]),
        "telegram.org" => Some(&[
            "web.telegram.org",
            "t.me",
            "telegram.me",
            "cdn-telegram.org",
            "tdesktop.com",
            "telegra.ph",
            "telesco.pe",
            "tg.dev",
        ]),
        "web.telegram.org" => Some(&[
            "telegram.org",
            "t.me",
            "telegram.me",
            "cdn-telegram.org",
            "tdesktop.com",
            "telegra.ph",
            "telesco.pe",
            "tg.dev",
        ]),
        "t.me" => Some(&[
            "telegram.org",
            "web.telegram.org",
            "telegram.me",
            "cdn-telegram.org",
            "tdesktop.com",
            "telegra.ph",
            "telesco.pe",
            "tg.dev",
        ]),
        "telegram.me" => Some(&[
            "telegram.org",
            "web.telegram.org",
            "t.me",
            "cdn-telegram.org",
            "tdesktop.com",
            "telegra.ph",
            "telesco.pe",
            "tg.dev",
        ]),
        "spotify.com" => Some(&["scdn.co", "spotifycdn.com"]),
        "twitch.tv" => Some(&["ttvnw.net", "jtvnw.net", "ext-twitch.tv"]),
        "youtube.com" => Some(&[
            "googlevideo.com",
            "ytimg.com",
            "ggpht.com",
            "youtu.be",
            "youtubei.googleapis.com",
        ]),
        "github.com" => Some(&[
            "githubusercontent.com",
            "githubassets.com",
            "github.io",
            "githubapp.com",
        ]),
        "fandom.com" => Some(&["nocookie.net"]),
        "imgur.com" => Some(&["imgur.io"]),
        "vimeo.com" => Some(&["vimeocdn.com"]),
        "dailymotion.com" => Some(&["dmcdn.net"]),
        "mangadex.org" => Some(&["mangadex.network"]),
        "notion.so" => Some(&["notion.site", "notion-static.com"]),
        "figma.com" => Some(&["figma.net"]),
        "canva.com" => Some(&["canva-static.com"]),
        "linkedin.com" => Some(&["licdn.com"]),
        "quora.com" => Some(&["quoracdn.net"]),
        "imdb.com" => Some(&["media-imdb.com"]),
        "bilibili.com" => Some(&["hdslb.com", "bilivideo.com"]),
        "kemono.su" => Some(&["kemono.party", "kemono.cr"]),
        "kemono.party" => Some(&["kemono.su", "kemono.cr"]),
        "kemono.cr" => Some(&["kemono.su", "kemono.party"]),
        "danbooru.donmai.us" => Some(&["donmai.us"]),
        "rule34.xxx" => Some(&["rule34.paheal.net"]),
        "pornhub.com" => Some(&["phncdn.com", "pornhub.org"]),
        "xvideos.com" => Some(&["xvideos-cdn.com"]),
        "netflix.com" => Some(&[
            "nflxext.com",
            "nflximg.net",
            "nflximg.com",
            "nflxso.net",
            "nflxvideo.net",
        ]),
        "steampowered.com" => Some(&[
            "steamcommunity.com",
            "steamstatic.com",
            "steamcontent.com",
            "steamusercontent.com",
        ]),
        "epicgames.com" => Some(&["unrealengine.com", "epicgames.dev"]),
        "tiktok.com" => Some(&[
            "tiktokv.com",
            "tiktokcdn.com",
            "tiktokcdn-eu.com",
            "tiktokcdn-us.com",
            "ttwstatic.com",
            "ibytedtos.com",
            "byteoversea.com",
            "muscdn.com",
            "musical.ly",
        ]),
        "speedtest.net" => Some(&["ooklaserver.net", "ookla.com", "cdnst.net"]),
        "soundcloud.com" => Some(&["sndcdn.com"]),
        "rutracker.org" => Some(&[
            "rutracker.net",
            "rutracker.nl",
            "rutracker.cc",
            "t-ru.org",
        ]),
        _ => None,
    }
}

pub fn clean_domain_pattern(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if let Some(rest) = s.strip_prefix("https://") {
        s = rest.to_string();
    } else if let Some(rest) = s.strip_prefix("http://") {
        s = rest.to_string();
    }
    if let Some(idx) = s.find('/') {
        s.truncate(idx);
    }
    if let Some(rest) = s.strip_prefix("*.") {
        s = rest.to_string();
    }
    while s.ends_with('.') {
        s.pop();
    }
    s
}

pub fn expand_with_companion_domains(domains: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut push_unique = |item: String| {
        if seen.insert(item.clone()) {
            out.push(item);
        }
    };

    for raw in domains {
        let d = clean_domain_pattern(raw);
        if d.is_empty() {
            continue;
        }
        push_unique(d.clone());
        let normalized = d.strip_prefix("www.").unwrap_or(&d);
        if let Some(extra) = companion_domains_for(&d).or_else(|| companion_domains_for(normalized))
        {
            for e in extra {
                push_unique((*e).to_string());
            }
        }
        let parts: Vec<&str> = normalized.split('.').collect();
        if parts.len() > 2 {
            let root = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
            if let Some(extra) = companion_domains_for(&root) {
                push_unique(root);
                for e in extra {
                    push_unique((*e).to_string());
                }
            }
        }
    }

    out
}

pub fn build_zen_pac_content(config: &Value, mixed_port: u16) -> String {
    let mut direct_exact = Vec::new();
    let mut direct_exact_set = HashSet::new();
    let mut explicit_direct_suffix = Vec::new();
    let mut explicit_direct_suffix_set = HashSet::new();
    let mut direct_keyword = Vec::new();
    let mut direct_keyword_set = HashSet::new();

    let mut vpn_exact = Vec::new();
    let mut vpn_exact_set = HashSet::new();
    let mut vpn_suffix_raw = Vec::new();
    let mut vpn_keyword = Vec::new();
    let mut vpn_keyword_set = HashSet::new();

    if let Some(rules) = config.get("domainRules").and_then(|v| v.as_array()) {
        for r in rules {
            if !r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            let pat = clean_domain_pattern(
                r.get("pattern").and_then(|v| v.as_str()).unwrap_or(""),
            );
            if pat.is_empty() {
                continue;
            }
            let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let match_type = r
                .get("matchType")
                .and_then(|v| v.as_str())
                .unwrap_or("domain_suffix");

            match action {
                "direct" | "direct_zapret" => match match_type {
                    "domain" => {
                        if direct_exact_set.insert(pat.clone()) {
                            direct_exact.push(pat);
                        }
                    }
                    "domain_keyword" => {
                        if direct_keyword_set.insert(pat.clone()) {
                            direct_keyword.push(pat);
                        }
                    }
                    _ => {
                        if explicit_direct_suffix_set.insert(pat.clone()) {
                            explicit_direct_suffix.push(pat);
                        }
                    }
                },
                "vpn" => match match_type {
                    "domain" => {
                        if vpn_exact_set.insert(pat.clone()) {
                            vpn_exact.push(pat);
                        }
                    }
                    "domain_keyword" => {
                        if vpn_keyword_set.insert(pat.clone()) {
                            vpn_keyword.push(pat);
                        }
                    }
                    _ => {
                        vpn_suffix_raw.push(pat);
                    }
                },
                _ => {}
            }
        }
    }

    let vpn_suffixes = expand_with_companion_domains(&vpn_suffix_raw);
    let vpn_suffix_set: HashSet<&str> = vpn_suffixes.iter().map(String::as_str).collect();

    let mut direct_suffixes = explicit_direct_suffix;
    for def in DEFAULT_DIRECT_SUFFIXES {
        if !vpn_suffix_set.contains(def)
            && !vpn_exact_set.contains(*def)
            && explicit_direct_suffix_set.insert((*def).to_string())
        {
            direct_suffixes.push((*def).to_string());
        }
    }

    let direct_exact_arr = serde_json::to_string(&direct_exact).unwrap_or_else(|_| "[]".into());
    let direct_suffix_arr =
        serde_json::to_string_pretty(&direct_suffixes).unwrap_or_else(|_| "[]".into());
    let direct_keyword_arr =
        serde_json::to_string(&direct_keyword).unwrap_or_else(|_| "[]".into());
    let vpn_exact_arr = serde_json::to_string(&vpn_exact).unwrap_or_else(|_| "[]".into());
    let vpn_suffix_arr =
        serde_json::to_string_pretty(&vpn_suffixes).unwrap_or_else(|_| "[]".into());
    let vpn_keyword_arr = serde_json::to_string(&vpn_keyword).unwrap_or_else(|_| "[]".into());

    let proxy_chain = format!("PROXY 127.0.0.1:{mixed_port}; SOCKS5 127.0.0.1:{mixed_port}; DIRECT");

    format!(
        "// Auto-generated by wdskClient (UTF-8 without BOM)\n\
function FindProxyForURL(url, host) {{\n\
  var h = (host || \"\").toLowerCase().replace(/\\.$/, \"\");\n\
  if (!h || isPlainHostName(h) || h === \"localhost\" || h === \"::1\" || h === \"[::1]\" ||\n\
      h.indexOf(\"127.\") === 0 || h.indexOf(\"10.\") === 0 || h.indexOf(\"192.168.\") === 0 ||\n\
      /^172\\.(1[6-9]|2[0-9]|3[0-1])\\./.test(h)) {{\n\
    return \"DIRECT\";\n\
  }}\n\
\n\
  var directExact = {direct_exact_arr};\n\
  for (var i = 0; i < directExact.length; i++) {{\n\
    if (h === directExact[i]) return \"DIRECT\";\n\
  }}\n\
\n\
  var directSuffixes = {direct_suffix_arr};\n\
  for (var i = 0; i < directSuffixes.length; i++) {{\n\
    var d = directSuffixes[i];\n\
    if (h === d || dnsDomainIs(h, \".\" + d)) return \"DIRECT\";\n\
  }}\n\
\n\
  var directKeywords = {direct_keyword_arr};\n\
  for (var i = 0; i < directKeywords.length; i++) {{\n\
    if (h.indexOf(directKeywords[i]) !== -1) return \"DIRECT\";\n\
  }}\n\
\n\
  var vpnExact = {vpn_exact_arr};\n\
  for (var j = 0; j < vpnExact.length; j++) {{\n\
    if (h === vpnExact[j]) return \"{proxy_chain}\";\n\
  }}\n\
\n\
  var vpnSuffixes = {vpn_suffix_arr};\n\
  for (var j = 0; j < vpnSuffixes.length; j++) {{\n\
    var v = vpnSuffixes[j];\n\
    if (h === v || dnsDomainIs(h, \".\" + v)) return \"{proxy_chain}\";\n\
  }}\n\
\n\
  var vpnKeywords = {vpn_keyword_arr};\n\
  for (var j = 0; j < vpnKeywords.length; j++) {{\n\
    if (h.indexOf(vpnKeywords[j]) !== -1) return \"{proxy_chain}\";\n\
  }}\n\
\n\
  return \"DIRECT\";\n\
}}\n"
    )
}

struct PacState {
    port: u16,
    body: String,
    revision: u64,
    shutdown_tx: Option<watch::Sender<bool>>,
}

/// Native loopback-only HTTP PAC server (`127.0.0.1:12081`, fallback to ephemeral `:0`)
/// + Zapret `userListPath` synchronizer.
pub struct RoutingSyncService {
    start_lock: tokio::sync::Mutex<()>,
    state: Arc<Mutex<PacState>>,
}

impl Default for RoutingSyncService {
    fn default() -> Self {
        Self::new()
    }
}

impl RoutingSyncService {
    pub fn new() -> Self {
        Self {
            start_lock: tokio::sync::Mutex::new(()),
            state: Arc::new(Mutex::new(PacState {
                port: 0,
                body: "function FindProxyForURL(url, host) { return \"DIRECT\"; }\n".to_string(),
                revision: 1,
                shutdown_tx: None,
            })),
        }
    }

    pub async fn start_pac_server(&self) -> Result<u16, String> {
        self.start_pac_server_on(DEFAULT_PAC_PORT).await
    }

    pub async fn start_pac_server_on(&self, preferred_port: u16) -> Result<u16, String> {
        let _start_guard = self.start_lock.lock().await;
        {
            let guard = self.state.lock().map_err(|_| "PAC lock poisoned")?;
            if guard.port > 0 && guard.shutdown_tx.is_some() {
                return Ok(guard.port);
            }
        }

        let listener = match TcpListener::bind(("127.0.0.1", preferred_port)).await {
            Ok(l) => l,
            Err(_) if preferred_port != 0 => TcpListener::bind(("127.0.0.1", 0))
                .await
                .map_err(|e| format!("failed to bind PAC HTTP listener: {e}"))?,
            Err(e) => return Err(format!("failed to bind PAC HTTP listener: {e}")),
        };

        let port = listener
            .local_addr()
            .map_err(|e| format!("PAC local_addr failed: {e}"))?
            .port();
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

        {
            let mut guard = self.state.lock().map_err(|_| "PAC lock poisoned")?;
            guard.port = port;
            guard.shutdown_tx = Some(shutdown_tx);
        }

        let state_ref = Arc::clone(&self.state);
        tauri::async_runtime::spawn(async move {
            info!("PAC HTTP server listening on http://127.0.0.1:{port}/proxy.pac");
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((mut stream, _addr)) => {
                                let st = Arc::clone(&state_ref);
                                tauri::async_runtime::spawn(async move {
                                    let mut req_buf = [0u8; 2048];
                                    let n = match tokio::time::timeout(
                                        std::time::Duration::from_secs(2),
                                        stream.read(&mut req_buf),
                                    ).await {
                                        Ok(Ok(n)) if n > 0 => n,
                                        _ => return,
                                    };
                                    let req_line = String::from_utf8_lossy(&req_buf[..n]);
                                    let first = req_line.lines().next().unwrap_or("");
                                    let mut parts = first.split_whitespace();
                                    let method = parts.next().unwrap_or("");
                                    let raw_target = parts.next().unwrap_or("");
                                    let path_only = raw_target.split('?').next().unwrap_or("");

                                    if path_only != "/proxy.pac" || (method != "GET" && method != "HEAD") {
                                        let resp = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found";
                                        let _ = stream.write_all(resp.as_bytes()).await;
                                        return;
                                    }

                                    let body = st
                                        .lock()
                                        .map(|g| g.body.clone())
                                        .unwrap_or_default();
                                    let body_bytes = body.as_bytes();
                                    let header = format!(
                                        "HTTP/1.1 200 OK\r\n\
                                         Content-Type: application/x-ns-proxy-autoconfig; charset=utf-8\r\n\
                                         Content-Length: {}\r\n\
                                         Cache-Control: no-store, no-cache, must-revalidate, max-age=0\r\n\
                                         Pragma: no-cache\r\n\
                                         Connection: close\r\n\r\n",
                                        body_bytes.len()
                                    );
                                    if stream.write_all(header.as_bytes()).await.is_ok() && method != "HEAD" {
                                        let _ = stream.write_all(body_bytes).await;
                                    }
                                    let _ = stream.shutdown().await;
                                });
                            }
                            Err(err) => {
                                debug!("PAC accept error: {err}");
                            }
                        }
                    }
                }
            }
            if let Ok(mut guard) = state_ref.lock() {
                guard.port = 0;
                guard.shutdown_tx = None;
            }
        });

        Ok(port)
    }

    pub fn stop_pac_server(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(tx) = guard.shutdown_tx.take() {
                let _ = tx.send(true);
            }
            guard.port = 0;
        }
    }

    pub fn get_pac_url(&self) -> Option<String> {
        let guard = self.state.lock().ok()?;
        if guard.port == 0 {
            return None;
        }
        Some(format!(
            "http://127.0.0.1:{}/proxy.pac?v={}",
            guard.port, guard.revision
        ))
    }

    pub fn sync_zen_pac(&self, config: &Value, mixed_port: u16, force_bump: bool) -> bool {
        let content = build_zen_pac_content(config, mixed_port);
        if !content.contains("function FindProxyForURL") {
            return false;
        }

        if let Ok(mut guard) = self.state.lock() {
            if guard.body != content || force_bump {
                guard.body = content.clone();
                guard.revision = guard.revision.saturating_add(1);
            }
        }

        if let Some(pac_path) = config
            .pointer("/network/pacFilePath")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        {
            let target = Path::new(pac_path);
            let unchanged = std::fs::read_to_string(target)
                .ok()
                .is_some_and(|existing| existing == content);
            if !unchanged {
                if let Some(parent) = target.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let tmp = format!("{}.{}.tmp", pac_path, std::process::id());
                // Strictly UTF-8 WITHOUT BOM
                if std::fs::write(&tmp, content.as_bytes()).is_ok() {
                    if std::fs::rename(&tmp, target).is_err() {
                        let _ = std::fs::remove_file(&tmp);
                        warn!("Failed to atomically replace PAC file {}", pac_path);
                        return false;
                    }
                } else {
                    return false;
                }
            }
        }

        true
    }

    pub fn sync_zapret_user_list(&self, config: &Value) -> bool {
        let Some(list_path) = config
            .pointer("/zapret/userListPath")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
        else {
            return false;
        };

        let existing_raw = std::fs::read_to_string(list_path).ok();
        let mut seen = HashSet::new();
        let mut lines = Vec::new();
        if let Some(ref existing) = existing_raw {
            for line in existing.lines() {
                let trimmed = line.trim();
                if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                    lines.push(trimmed.to_string());
                }
            }
        }

        if let Some(rules) = config.get("domainRules").and_then(|v| v.as_array()) {
            for r in rules {
                let enabled = r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                let action = r.get("action").and_then(|v| v.as_str()).unwrap_or("");
                let sync = r
                    .get("syncToZapret")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if enabled && action == "direct_zapret" && sync {
                    let clean = clean_domain_pattern(
                        r.get("pattern").and_then(|v| v.as_str()).unwrap_or(""),
                    );
                    if !clean.is_empty() && seen.insert(clean.clone()) {
                        lines.push(clean);
                    }
                }
            }
        }

        let target = Path::new(list_path);
        let body = if lines.is_empty() {
            String::new()
        } else {
            format!("{}\n", lines.join("\n"))
        };
        if existing_raw.as_deref() == Some(body.as_str()) {
            return true;
        }
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(target, body.as_bytes()).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[tokio::test]
    async fn pac_server_serves_utf8_no_bom_and_updates_dynamically() {
        let svc = RoutingSyncService::new();
        let port = svc.start_pac_server_on(0).await.unwrap();
        assert!(port > 0);

        let cfg1 = json!({
            "network": { "pacFilePath": "" },
            "domainRules": [
                { "pattern": "claude.ai", "matchType": "domain_suffix", "action": "vpn", "enabled": true }
            ]
        });
        assert!(svc.sync_zen_pac(&cfg1, 12080, false));
        let url1 = svc.get_pac_url().unwrap();
        assert!(url1.contains(&format!("http://127.0.0.1:{port}/proxy.pac?v=")));

        let client = reqwest::Client::new();
        let resp1 = client.get(&url1).send().await.unwrap();
        assert_eq!(resp1.status(), 200);
        assert_eq!(
            resp1.headers().get("content-type").unwrap(),
            "application/x-ns-proxy-autoconfig; charset=utf-8"
        );
        let bytes1 = resp1.bytes().await.unwrap();
        // No UTF-8 BOM
        assert!(!bytes1.starts_with(&[0xEF, 0xBB, 0xBF]));
        let text1 = String::from_utf8(bytes1.to_vec()).unwrap();
        assert!(text1.contains("claude.ai"));
        assert!(text1.contains("anthropic.com")); // companion domain
        assert!(text1.contains("youtube.com")); // default direct
        assert!(text1.contains("PROXY 127.0.0.1:12080"));

        // Dynamic update
        let cfg2 = json!({
            "network": { "pacFilePath": "" },
            "domainRules": [
                { "pattern": "youtube.com", "matchType": "domain_suffix", "action": "vpn", "enabled": true }
            ]
        });
        assert!(svc.sync_zen_pac(&cfg2, 12085, false));
        let url2 = svc.get_pac_url().unwrap();
        assert_ne!(url1, url2);

        let text2 = client.get(&url2).send().await.unwrap().text().await.unwrap();
        assert!(text2.contains("PROXY 127.0.0.1:12085"));
        assert!(text2.contains("googlevideo.com"));

        // 404 on unknown path
        let r404 = client
            .get(format!("http://127.0.0.1:{port}/other"))
            .send()
            .await
            .unwrap();
        assert_eq!(r404.status(), 404);

        svc.stop_pac_server();
    }

    #[test]
    fn sync_zapret_user_list_skips_rewrite_when_unchanged() {
        let svc = RoutingSyncService::new();
        let tmp = std::env::temp_dir().join(format!(
            "wdsk_zapret_list_test_{}.txt",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&tmp);

        let cfg = json!({
            "zapret": { "userListPath": tmp.display().to_string() },
            "domainRules": [
                {
                    "pattern": "youtube.com",
                    "matchType": "domain_suffix",
                    "action": "direct_zapret",
                    "enabled": true,
                    "syncToZapret": true
                }
            ]
        });

        assert!(svc.sync_zapret_user_list(&cfg));
        let content1 = std::fs::read_to_string(&tmp).unwrap();
        assert_eq!(content1, "youtube.com\n");

        // Second sync with identical content must succeed without altering the file
        let meta1 = std::fs::metadata(&tmp).unwrap().modified().unwrap();
        assert!(svc.sync_zapret_user_list(&cfg));
        let meta2 = std::fs::metadata(&tmp).unwrap().modified().unwrap();
        assert_eq!(meta1, meta2);

        let _ = std::fs::remove_file(&tmp);
    }
}
