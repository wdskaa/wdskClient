use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde_json::{json, Value};
use tracing::info;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Launches AI desktop apps (`antigravity`, `gemini`, `claude`) in the interactive user session
/// with local proxy environment variables (`http://127.0.0.1:<mixed_port>`).
pub async fn launch_ai_app(profile_id: &str, mixed_port: u16) -> Value {
    let safe_port = if mixed_port > 0 { mixed_port } else { 12080 };
    let proxy_url = format!("http://127.0.0.1:{safe_port}");
    let profile = profile_id.to_string();

    tokio::task::spawn_blocking(move || launch_ai_app_sync(&profile, &proxy_url))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": format!("spawn error: {e}") }))
}

fn launch_ai_app_sync(profile_id: &str, proxy_url: &str) -> Value {
    let local_app_data = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|p| PathBuf::from(p).join("AppData").join("Local"))
                .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Local"))
        });

    if profile_id == "claude" {
        // Claude Desktop is packaged as MSIX (AppContainer); per docs/V3_ARCHITECTURE.md,
        // use targeted Invoke-CommandInDesktopPackage fallback with Stdio::null() so an inherited
        // pipe handle from claude.exe can never hang the launcher thread.
        info!("Launching Claude Desktop MSIX via Invoke-CommandInDesktopPackage with proxy {proxy_url}");
        let ps_script = format!(
            "$pkg = Get-AppxPackage *Claude* | Sort-Object Version -Descending | Select-Object -First 1; \
             if (-not $pkg) {{ exit 2 }}; \
             $manifest = [xml](Get-Content \"$($pkg.InstallLocation)\\AppxManifest.xml\"); \
             $appId = $manifest.Package.Applications.Application.Id; \
             if ($appId -is [array]) {{ $appId = $appId[0] }}; \
             $env:HTTP_PROXY = '{proxy_url}'; \
             $env:HTTPS_PROXY = '{proxy_url}'; \
             $env:ALL_PROXY = '{proxy_url}'; \
             $env:NO_PROXY = 'localhost,127.0.0.1'; \
             Invoke-CommandInDesktopPackage -PackageFamilyName $pkg.PackageFamilyName -AppId $appId -Command \"$($pkg.InstallLocation)\\app\\claude.exe\" -Args \"--proxy-server={proxy_url}\""
        );

        let mut child = match Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &ps_script,
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(c) => c,
            Err(err) => return json!({ "ok": false, "error": err.to_string() }),
        };

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => return json!({ "ok": true }),
                Ok(Some(status)) => {
                    return json!({
                        "ok": false,
                        "error": format!(
                            "Не удалось запустить Claude MSIX (код {:?}; рекомендуется добавить claude.exe в Per-App TUN)",
                            status.code()
                        )
                    });
                }
                Ok(None) => {
                    if std::time::Instant::now() >= deadline {
                        let _ = child.kill();
                        return json!({
                            "ok": false,
                            "error": "Таймаут запуска Claude MSIX (8с)"
                        });
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(err) => return json!({ "ok": false, "error": err.to_string() }),
            }
        }
    }

    let candidates: Vec<PathBuf> = match profile_id {
        "antigravity" => vec![local_app_data
            .join("Programs")
            .join("antigravity")
            .join("Antigravity.exe")],
        "gemini" => vec![
            local_app_data
                .join("Programs")
                .join("Gemini")
                .join("Gemini.exe"),
            local_app_data.join("Gemini").join("Gemini.exe"),
        ],
        _ => {
            return json!({
                "ok": false,
                "error": format!("Неизвестный профиль приложения: {profile_id}")
            });
        }
    };

    let Some(exe) = candidates.into_iter().find(|p| p.is_file()) else {
        return json!({
            "ok": false,
            "error": format!("Исполняемый файл для {profile_id} не найден")
        });
    };

    match Command::new(&exe)
        .arg(format!("--proxy-server={proxy_url}"))
        .env("HTTP_PROXY", proxy_url)
        .env("HTTPS_PROXY", proxy_url)
        .env("ALL_PROXY", proxy_url)
        .env("NO_PROXY", "localhost,127.0.0.1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(_) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "error": err.to_string() }),
    }
}
