//! Signed Ed25519 (minisign) auto-updater built on `tauri-plugin-updater` v2.
//!
//! Safety guarantees:
//! 1. `update.download(...)` verifies the Ed25519 minisign signature BEFORE any VPN teardown.
//! 2. Immediately before `update.install(bytes)`, executes graceful teardown (`CoreStop` +
//!    `NetworkGuard` WinINet restore + `ConfigStore` flush) so `wintun.dll` is never locked
//!    when per-machine NSIS replaces binaries.
//! 3. Proxy fallback via `http://127.0.0.1:<mixedPort>` when direct GitHub access fails.

use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

pub const ALLOWED_RELEASES_PREFIX: &str = "https://github.com/wdskaa/wdskClient/releases";
pub const PLACEHOLDER_PUBKEY_MARKER: &str = "WDSK_PLACEHOLDER_REPLACE_BEFORE_RELEASE";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReleaseInfoDto {
    pub version: String,
    pub display_version: String,
    pub published_at: String,
    pub release_url: String,
    pub asset_name: String,
    pub asset_url: String,
    pub asset_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressDto {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
    pub speed_bps: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStateDto {
    pub phase: String,
    pub current_version: String,
    pub latest: Option<UpdateReleaseInfoDto>,
    pub progress: Option<UpdateProgressDto>,
    pub error: Option<String>,
    pub is_installed_copy: bool,
    pub checked_at: Option<u64>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn detect_is_installed_copy() -> bool {
    #[cfg(debug_assertions)]
    {
        false
    }
    #[cfg(not(debug_assertions))]
    {
        std::env::current_exe()
            .ok()
            .map(|p| {
                let s = p.to_string_lossy().to_ascii_lowercase();
                s.contains("program files") || s.contains("programs\\wdskclient")
            })
            .unwrap_or(false)
    }
}

pub fn format_display_version(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    format!("v{trimmed}")
}

/// Strict allowlist check for release page URLs opened via `tauri-plugin-opener`.
/// Uses `url::Url::parse` so `..` path traversal segments are normalized before matching.
pub fn is_allowed_release_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw.trim()) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("github.com"))
        && (parsed.path().eq_ignore_ascii_case("/wdskaa/wdskClient/releases")
            || parsed
                .path()
                .to_ascii_lowercase()
                .starts_with("/wdskaa/wdskclient/releases/"))
}

/// Checks whether the embedded minisign pubkey is still the un-signable dev placeholder.
pub fn is_placeholder_pubkey(pubkey_b64: &str) -> bool {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(pubkey_b64.trim())
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .map(|text| text.contains(PLACEHOLDER_PUBKEY_MARKER))
        .unwrap_or(false)
}

/// Validates a Tauri v2 `latest.json` updater manifest structure (used in unit tests & preflight).
pub fn validate_updater_manifest(raw_json: &str) -> Result<String, String> {
    let val: serde_json::Value =
        serde_json::from_str(raw_json).map_err(|e| format!("invalid manifest JSON: {e}"))?;
    let version = val
        .get("version")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "manifest missing 'version'".to_string())?;

    let win = val
        .pointer("/platforms/windows-x86_64")
        .ok_or_else(|| "manifest missing platforms.windows-x86_64".to_string())?;

    let sig = win
        .get("signature")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "manifest missing windows-x86_64 signature".to_string())?;
    if sig.len() < 32 {
        return Err("manifest signature is suspiciously short".to_string());
    }

    let url = win
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .ok_or_else(|| "manifest missing windows-x86_64 url".to_string())?;
    if !url.starts_with("https://github.com/wdskaa/wdskClient/releases/") {
        return Err("manifest asset url outside allowed GitHub Releases origin".to_string());
    }

    Ok(version.to_string())
}

pub struct UpdaterService {
    op_lock: AsyncMutex<()>,
    state: Arc<Mutex<UpdateStateDto>>,
    cancel_token: Mutex<Option<CancellationToken>>,
}

impl Default for UpdaterService {
    fn default() -> Self {
        Self::new()
    }
}

impl UpdaterService {
    pub fn new() -> Self {
        Self {
            op_lock: AsyncMutex::new(()),
            state: Arc::new(Mutex::new(UpdateStateDto {
                phase: "idle".to_string(),
                current_version: env!("CARGO_PKG_VERSION").to_string(),
                latest: None,
                progress: None,
                error: None,
                is_installed_copy: detect_is_installed_copy(),
                checked_at: None,
            })),
            cancel_token: Mutex::new(None),
        }
    }

    pub fn get_state(&self) -> UpdateStateDto {
        self.state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| UpdateStateDto {
                phase: "error".to_string(),
                current_version: env!("CARGO_PKG_VERSION").to_string(),
                latest: None,
                progress: None,
                error: Some("updater state lock poisoned".to_string()),
                is_installed_copy: false,
                checked_at: None,
            })
    }

    pub fn cancel(&self) {
        if let Ok(mut guard) = self.cancel_token.lock() {
            if let Some(tok) = guard.take() {
                tok.cancel();
            }
        }
    }

    fn set_and_emit(&self, app: &AppHandle, mutator: impl FnOnce(&mut UpdateStateDto)) -> UpdateStateDto {
        let snap = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            mutator(&mut guard);
            guard.clone()
        };
        let _ = app.emit_to("main", "updater:state", &snap);
        snap
    }

    async fn fetch_update_with_fallback(
        app: &AppHandle,
        proxy_port: Option<u16>,
    ) -> Result<Option<tauri_plugin_updater::Update>, String> {
        let direct_res = match app.updater_builder().build() {
            Ok(updater) => updater.check().await.map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };

        if direct_res.is_ok() {
            return direct_res;
        }

        if let Some(port) = proxy_port.filter(|p| *p > 0) {
            if let Ok(proxy_url) = url::Url::parse(&format!("http://127.0.0.1:{port}")) {
                if let Ok(updater) = app.updater_builder().proxy(proxy_url).build() {
                    if let Ok(res) = updater.check().await {
                        return Ok(res);
                    }
                }
            }
        }

        direct_res
    }

    async fn fetch_asset_size_with_fallback(asset_url: &str, proxy_port: Option<u16>) -> u64 {
        async fn head_len(client: &reqwest::Client, url: &str) -> Option<u64> {
            let resp = client.head(url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            resp.content_length()
                .or_else(|| {
                    resp.headers()
                        .get(reqwest::header::CONTENT_LENGTH)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.trim().parse::<u64>().ok())
                })
                .filter(|&n| n > 0)
        }

        if let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .user_agent("wdskClient-Updater")
            .build()
        {
            if let Some(len) = head_len(&client, asset_url).await {
                return len;
            }
        }

        if let Some(port) = proxy_port.filter(|p| *p > 0) {
            if let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{port}")) {
                if let Ok(client) = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .user_agent("wdskClient-Updater")
                    .proxy(proxy)
                    .build()
                {
                    if let Some(len) = head_len(&client, asset_url).await {
                        return len;
                    }
                }
            }
        }

        0
    }

    pub async fn check(&self, app: &AppHandle, proxy_port: Option<u16>) -> UpdateStateDto {
        let _guard = self.op_lock.lock().await;
        self.set_and_emit(app, |s| {
            s.phase = "checking".to_string();
            s.error = None;
            s.progress = None;
        });

        match Self::fetch_update_with_fallback(app, proxy_port).await {
            Ok(Some(update)) => {
                let ver = update.version.clone();
                let display_ver = format_display_version(&ver);
                let pub_date = update
                    .date
                    .map(|d| d.to_string())
                    .unwrap_or_default();
                let asset_url = update.download_url.to_string();
                let asset_name = update
                    .download_url
                    .path_segments()
                    .and_then(|mut s| s.next_back())
                    .unwrap_or("wdskClient-setup.exe")
                    .to_string();
                let release_url = format!("{ALLOWED_RELEASES_PREFIX}/tag/{display_ver}");
                let asset_size =
                    Self::fetch_asset_size_with_fallback(&asset_url, proxy_port).await;

                self.set_and_emit(app, |s| {
                    s.phase = "available".to_string();
                    s.checked_at = Some(now_ms());
                    s.error = None;
                    s.latest = Some(UpdateReleaseInfoDto {
                        version: ver,
                        display_version: display_ver,
                        published_at: pub_date,
                        release_url,
                        asset_name,
                        asset_url,
                        asset_size,
                    });
                })
            }
            Ok(None) => self.set_and_emit(app, |s| {
                s.phase = "up-to-date".to_string();
                s.checked_at = Some(now_ms());
                s.error = None;
                s.latest = None;
            }),
            Err(err) => self.set_and_emit(app, |s| {
                s.phase = "error".to_string();
                s.checked_at = Some(now_ms());
                s.error = Some(err);
            }),
        }
    }

    /// Downloads, verifies Ed25519 signature, runs `pre_install_teardown` (CoreStop + WinINet restore),
    /// and invokes the signed NSIS installer.
    pub async fn download_and_install<F, Fut>(
        &self,
        app: &AppHandle,
        proxy_port: Option<u16>,
        pre_install_teardown: F,
    ) -> Result<UpdateStateDto, String>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = ()>,
    {
        let _guard = self.op_lock.lock().await;

        let token = CancellationToken::new();
        if let Ok(mut cg) = self.cancel_token.lock() {
            *cg = Some(token.clone());
        }

        let update = tokio::select! {
            _ = token.cancelled() => {
                if let Ok(mut cg) = self.cancel_token.lock() {
                    *cg = None;
                }
                let st = self.set_and_emit(app, |s| {
                    s.phase = if s.latest.is_some() { "available".to_string() } else { "idle".to_string() };
                    s.progress = None;
                    s.error = None;
                });
                return Ok(st);
            }
            res = Self::fetch_update_with_fallback(app, proxy_port) => match res {
                Ok(Some(u)) => u,
                Ok(None) => {
                    if let Ok(mut cg) = self.cancel_token.lock() {
                        *cg = None;
                    }
                    let st = self.set_and_emit(app, |s| {
                        s.phase = "up-to-date".to_string();
                        s.checked_at = Some(now_ms());
                        s.error = None;
                    });
                    return Ok(st);
                }
                Err(err) => {
                    if let Ok(mut cg) = self.cancel_token.lock() {
                        *cg = None;
                    }
                    self.set_and_emit(app, |s| {
                        s.phase = "error".to_string();
                        s.error = Some(err.clone());
                    });
                    return Err(err);
                }
            }
        };

        self.set_and_emit(app, |s| {
            s.phase = "downloading".to_string();
            s.error = None;
            s.progress = Some(UpdateProgressDto {
                downloaded_bytes: 0,
                total_bytes: 0,
                percent: 0,
                speed_bps: 0,
            });
        });

        let started_at = Instant::now();
        let last_emit = Arc::new(Mutex::new(Instant::now()));
        let downloaded_acc = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let app_dl = app.clone();
        let state_dl = Arc::clone(&self.state);
        let last_emit_dl = Arc::clone(&last_emit);
        let acc_dl = Arc::clone(&downloaded_acc);

        // `update.download(...)` verifies the Ed25519 minisign signature internally (fail-closed)
        // before returning the installer bytes.
        let download_fut = update.download(
            move |chunk_len, content_len| {
                let total_dl = acc_dl
                    .fetch_add(chunk_len as u64, std::sync::atomic::Ordering::Relaxed)
                    + (chunk_len as u64);
                let total_bytes = content_len.unwrap_or(0);
                let percent = total_dl
                    .saturating_mul(100)
                    .checked_div(total_bytes)
                    .unwrap_or(0)
                    .min(100) as u8;
                let elapsed = started_at.elapsed().as_secs_f64().max(0.05);
                let speed_bps = ((total_dl as f64) / elapsed).round() as u64;

                let progress = UpdateProgressDto {
                    downloaded_bytes: total_dl,
                    total_bytes,
                    percent,
                    speed_bps,
                };

                let snap = {
                    let mut guard = state_dl.lock().unwrap_or_else(|e| e.into_inner());
                    guard.phase = "downloading".to_string();
                    if total_bytes > 0 {
                        if let Some(ref mut latest) = guard.latest {
                            if latest.asset_size == 0 {
                                latest.asset_size = total_bytes;
                            }
                        }
                    }
                    guard.progress = Some(progress);
                    guard.clone()
                };

                let should_emit = last_emit_dl
                    .lock()
                    .map(|mut t| {
                        if t.elapsed().as_millis() >= 150 || (total_bytes > 0 && total_dl >= total_bytes) {
                            *t = Instant::now();
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);

                if should_emit {
                    let _ = app_dl.emit_to("main", "updater:state", &snap);
                }
            },
            || {},
        );

        let bytes = tokio::select! {
            _ = token.cancelled() => {
                if let Ok(mut cg) = self.cancel_token.lock() {
                    *cg = None;
                }
                let st = self.set_and_emit(app, |s| {
                    s.phase = if s.latest.is_some() { "available".to_string() } else { "idle".to_string() };
                    s.progress = None;
                    s.error = None;
                });
                return Ok(st);
            }
            res = download_fut => {
                if let Ok(mut cg) = self.cancel_token.lock() {
                    *cg = None;
                }
                match res {
                    Ok(b) => b,
                    Err(e) => {
                        let msg = format!("Проверка подписи или загрузка обновления не удалась: {e}");
                        self.set_and_emit(app, |s| {
                            s.phase = "error".to_string();
                            s.progress = None;
                            s.error = Some(msg.clone());
                        });
                        return Err(msg);
                    }
                }
            }
        };

        self.set_and_emit(app, |s| {
            s.phase = "verifying".to_string();
            s.error = None;
        });

        // Perform graceful CoreStop + NetworkGuard restore BEFORE invoking NSIS installer
        // so `wintun.dll` and `wdsk-service.exe` are cleanly unlocked.
        let installing_state = self.set_and_emit(app, |s| {
            s.phase = "installing".to_string();
            s.error = None;
        });
        pre_install_teardown().await;

        if let Err(e) = update.install(bytes) {
            let msg = format!("Не удалось запустить установщик обновления: {e}");
            self.set_and_emit(app, |s| {
                s.phase = "error".to_string();
                s.error = Some(msg.clone());
            });
            return Err(msg);
        }

        app.exit(0);
        Ok(installing_state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_url_allowlist_blocks_foreign_origins() {
        assert!(is_allowed_release_url(
            "https://github.com/wdskaa/wdskClient/releases"
        ));
        assert!(is_allowed_release_url(
            "https://github.com/wdskaa/wdskClient/releases/tag/v3.0.0"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/wdskaa/wdskClient/releases-evil"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/wdskaa/wdskClient/releases/../../attacker/repo"
        ));
        assert!(!is_allowed_release_url("https://evil.example.com/releases"));
        assert!(!is_allowed_release_url("javascript:alert(1)"));
    }

    #[test]
    fn validate_updater_manifest_accepts_valid_and_rejects_tampered() {
        let valid = r#"{
            "version": "3.0.1",
            "notes": "Bugfixes",
            "pub_date": "2026-12-23T00:00:00Z",
            "platforms": {
                "windows-x86_64": {
                    "signature": "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXk=",
                    "url": "https://github.com/wdskaa/wdskClient/releases/download/v3.0.1/wdskClient_3.0.1_x64-setup.exe"
                }
            }
        }"#;
        assert_eq!(validate_updater_manifest(valid).unwrap(), "3.0.1");

        let foreign_url = valid.replace(
            "https://github.com/wdskaa/wdskClient/releases/",
            "https://attacker.example/releases/",
        );
        assert!(validate_updater_manifest(&foreign_url).is_err());

        let empty_sig = r#"{
            "version": "3.0.1",
            "platforms": {
                "windows-x86_64": {
                    "signature": "",
                    "url": "https://github.com/wdskaa/wdskClient/releases/download/v3.0.1/setup.exe"
                }
            }
        }"#;
        assert!(validate_updater_manifest(empty_sig).is_err());
    }

    #[test]
    fn placeholder_pubkey_is_detected() {
        let placeholder = "dW50cnVzdGVkIGNvbW1lbnQ6IFdEU0tfUExBQ0VIT0xERVJfUkVQTEFDRV9CRUZPUkVfUkVMRUFTRQpSV0FBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQQo=";
        assert!(is_placeholder_pubkey(placeholder));
        assert!(!is_placeholder_pubkey("not-a-placeholder"));
    }
}
