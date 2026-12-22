use std::io::SeekFrom;
use std::path::Path;

use tokio::io::{AsyncReadExt, AsyncSeekExt};
use url::Url;

/// Maximum chunk size returned per HTTP Range response (2 MiB) so large MP4/WebM wallpapers
/// stream smoothly in WebView2 without spiking RAM.
pub const MAX_RANGE_CHUNK: u64 = 2 * 1024 * 1024;
const MAX_FULL_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;

const ALLOWED_EXTENSIONS: [&str; 15] = [
    "png", "jpg", "jpeg", "webp", "avif", "bmp", "jfif", "gif", "mp4", "webm", "mov", "m4v", "ogv",
    "ogg", "svg",
];

#[derive(Debug)]
pub struct MediaResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub content_range: Option<String>,
    pub csp: Option<&'static str>,
    pub allow_origin: Option<&'static str>,
    pub is_preflight: bool,
    pub body: Vec<u8>,
}

/// Maps a request `Origin` header to an allowed CORS origin for WebView2 canvas extraction.
/// Rejects arbitrary untrusted web origins (`None`), while permitting Tauri's app origins
/// (`http://tauri.localhost`, `https://tauri.localhost`, `tauri://localhost`) and dev server in debug builds.
pub fn resolve_cors_origin(origin: Option<&str>) -> Option<&'static str> {
    match origin.map(str::trim) {
        None | Some("") => Some("http://tauri.localhost"),
        Some("http://tauri.localhost") => Some("http://tauri.localhost"),
        Some("https://tauri.localhost") => Some("https://tauri.localhost"),
        Some("tauri://localhost") => Some("tauri://localhost"),
        #[cfg(debug_assertions)]
        Some("http://localhost:1420") => Some("http://localhost:1420"),
        #[cfg(debug_assertions)]
        Some("http://127.0.0.1:1420") => Some("http://127.0.0.1:1420"),
        _ => None,
    }
}

impl MediaResponse {
    fn text(status: u16, msg: &'static str, allow_origin: Option<&'static str>) -> Self {
        Self {
            status,
            content_type: "text/plain; charset=utf-8",
            content_range: None,
            csp: None,
            allow_origin,
            is_preflight: false,
            body: msg.as_bytes().to_vec(),
        }
    }

    pub fn into_http_response(self) -> tauri::http::Response<Vec<u8>> {
        let mut builder = tauri::http::Response::builder()
            .status(self.status)
            .header("Content-Type", self.content_type)
            .header("Accept-Ranges", "bytes")
            .header("Cross-Origin-Resource-Policy", "cross-origin")
            .header("Cache-Control", "no-store")
            .header("Vary", "Origin")
            .header("Content-Length", self.body.len().to_string());

        if let Some(origin) = self.allow_origin {
            builder = builder
                .header("Access-Control-Allow-Origin", origin)
                .header(
                    "Access-Control-Expose-Headers",
                    "Content-Range, Content-Length, Accept-Ranges",
                );
            if self.is_preflight {
                builder = builder
                    .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
                    .header("Access-Control-Allow-Headers", "Range")
                    .header("Access-Control-Max-Age", "86400");
            }
        }

        if let Some(cr) = self.content_range {
            builder = builder.header("Content-Range", cr);
        }
        if let Some(csp) = self.csp {
            builder = builder.header("Content-Security-Policy", csp);
        }

        builder.body(self.body).unwrap_or_else(|_| {
            tauri::http::Response::builder()
                .status(500)
                .body(b"Internal Server Error".to_vec())
                .expect("fallback response")
        })
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" | "ogg" => "video/ogg",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

/// Parses an HTTP `Range: bytes=<start>-<end?>` or `bytes=-<suffix>` header.
fn parse_byte_range(header: &str, file_len: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    // Reject multi-range requests for simplicity and safety
    if spec.contains(',') || file_len == 0 {
        return None;
    }
    let (start_str, end_str) = spec.split_once('-')?;
    if start_str.is_empty() {
        // Suffix range: bytes=-N
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix);
        let end = (file_len - 1).min(start.saturating_add(MAX_RANGE_CHUNK - 1));
        return Some((start, end));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= file_len {
        return None;
    }
    let requested_end = if end_str.trim().is_empty() {
        file_len - 1
    } else {
        let e: u64 = end_str.trim().parse().ok()?;
        if e < start {
            return None;
        }
        e.min(file_len - 1)
    };
    let clamped_end = requested_end.min(start.saturating_add(MAX_RANGE_CHUNK - 1));
    Some((start, clamped_end))
}

/// Convenience wrapper defaulting to `GET` with `http://tauri.localhost` origin.
pub async fn serve_media_request(uri: &str, range_header: Option<&str>) -> MediaResponse {
    serve_media_request_with_cors("GET", uri, range_header, Some("http://tauri.localhost")).await
}

/// Pure testable handler for `wdsk-media` (`http://wdsk-media.localhost/local?path=...`).
/// Enforces UNC/NUL/traversal blocks, canonicalization, 15-extension allowlist, HTTP `Range` (`206`/`416`),
/// allowlisted CORS headers + `OPTIONS` preflight for Live Ambilight canvas extraction, and `sandbox` CSP for `.svg`.
pub async fn serve_media_request_with_cors(
    method: &str,
    uri: &str,
    range_header: Option<&str>,
    origin_header: Option<&str>,
) -> MediaResponse {
    let allow_origin = resolve_cors_origin(origin_header);

    if method.eq_ignore_ascii_case("OPTIONS") {
        return MediaResponse {
            status: 204,
            content_type: "text/plain; charset=utf-8",
            content_range: None,
            csp: None,
            allow_origin,
            is_preflight: true,
            body: Vec::new(),
        };
    }

    let Ok(parsed) = Url::parse(uri) else {
        return MediaResponse::text(400, "Bad Request", allow_origin);
    };

    let raw_path = parsed
        .query_pairs()
        .find(|(k, _)| k == "path")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default();

    let path = Path::new(&raw_path);
    let has_parent_dir = path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir));

    if raw_path.is_empty()
        || raw_path.contains('\0')
        || raw_path.starts_with(r"\\")
        || raw_path.starts_with("//")
        || has_parent_dir
        || !path.is_absolute()
    {
        return MediaResponse::text(403, "Forbidden", allow_origin);
    }

    let Ok(canonical) = tokio::fs::canonicalize(path).await else {
        return MediaResponse::text(404, "Not Found", allow_origin);
    };
    let canon_str = canonical.to_string_lossy();
    if canon_str.starts_with(r"\\?\UNC\") || canon_str.starts_with(r"\\?\unc\") {
        return MediaResponse::text(403, "Forbidden", allow_origin);
    }

    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return MediaResponse::text(403, "Forbidden", allow_origin);
    }

    let Ok(meta) = tokio::fs::metadata(&canonical).await else {
        return MediaResponse::text(404, "Not Found", allow_origin);
    };
    if !meta.is_file() {
        return MediaResponse::text(404, "Not Found", allow_origin);
    }

    let file_len = meta.len();
    let content_type = mime_for_ext(&ext);
    let csp = if ext == "svg" {
        Some("sandbox; default-src 'none'; style-src 'unsafe-inline'")
    } else {
        None
    };

    if let Some(range_hdr) = range_header {
        let Some((start, end)) = parse_byte_range(range_hdr, file_len) else {
            return MediaResponse {
                status: 416,
                content_type: "text/plain; charset=utf-8",
                content_range: Some(format!("bytes */{file_len}")),
                csp: None,
                allow_origin,
                is_preflight: false,
                body: b"Range Not Satisfiable".to_vec(),
            };
        };

        let chunk_len = (end - start + 1) as usize;
        let Ok(mut file) = tokio::fs::File::open(&canonical).await else {
            return MediaResponse::text(404, "Not Found", allow_origin);
        };
        if file.seek(SeekFrom::Start(start)).await.is_err() {
            return MediaResponse::text(500, "Seek Failed", allow_origin);
        }
        let mut buf = vec![0u8; chunk_len];
        if file.read_exact(&mut buf).await.is_err() {
            return MediaResponse::text(500, "Read Failed", allow_origin);
        }

        return MediaResponse {
            status: 206,
            content_type,
            content_range: Some(format!("bytes {start}-{end}/{file_len}")),
            csp,
            allow_origin,
            is_preflight: false,
            body: buf,
        };
    }

    // No Range header: stream first 2 MiB as 206 if > 32 MiB, otherwise return 200 OK
    if file_len > MAX_FULL_RESPONSE_BYTES {
        let end = (MAX_RANGE_CHUNK - 1).min(file_len - 1);
        let chunk_len = (end + 1) as usize;
        let Ok(mut file) = tokio::fs::File::open(&canonical).await else {
            return MediaResponse::text(404, "Not Found", allow_origin);
        };
        let mut buf = vec![0u8; chunk_len];
        if file.read_exact(&mut buf).await.is_err() {
            return MediaResponse::text(500, "Read Failed", allow_origin);
        }
        return MediaResponse {
            status: 206,
            content_type,
            content_range: Some(format!("bytes 0-{end}/{file_len}")),
            csp,
            allow_origin,
            is_preflight: false,
            body: buf,
        };
    }

    let Ok(body) = tokio::fs::read(&canonical).await else {
        return MediaResponse::text(404, "Not Found", allow_origin);
    };

    MediaResponse {
        status: 200,
        content_type,
        content_range: None,
        csp,
        allow_origin,
        is_preflight: false,
        body,
    }
}

#[cfg(test)]
mod tests {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};

    use super::*;

    fn media_uri(path: &Path) -> String {
        let enc = utf8_percent_encode(&path.display().to_string(), NON_ALPHANUMERIC).to_string();
        format!("http://wdsk-media.localhost/local?path={enc}")
    }

    #[tokio::test]
    async fn serves_full_range_partial_416_blocks_traversal_and_sandboxes_svg() {
        let dir = std::env::temp_dir().join(format!(
            "wdsk_media_test_{}_{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let mp4_path = dir.join("wall.mp4");
        let payload: Vec<u8> = (0..4096u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&mp4_path, &payload).unwrap();

        let svg_path = dir.join("icon.svg");
        std::fs::write(&svg_path, r#"<svg xmlns="http://www.w3.org/2000/svg"></svg>"#).unwrap();

        let exe_path = dir.join("bad.exe");
        std::fs::write(&exe_path, b"MZ").unwrap();

        // 1) Full 200 OK
        let r200 = serve_media_request(&media_uri(&mp4_path), None).await;
        assert_eq!(r200.status, 200);
        assert_eq!(r200.content_type, "video/mp4");
        assert_eq!(r200.body.len(), 4096);

        // 2) Partial bytes=0-1023 -> 206
        let r206 = serve_media_request(&media_uri(&mp4_path), Some("bytes=0-1023")).await;
        assert_eq!(r206.status, 206);
        assert_eq!(r206.content_range.as_deref(), Some("bytes 0-1023/4096"));
        assert_eq!(r206.body, &payload[0..1024]);

        // 3) Open-ended bytes=500- -> 206
        let r_open = serve_media_request(&media_uri(&mp4_path), Some("bytes=500-")).await;
        assert_eq!(r_open.status, 206);
        assert_eq!(r_open.content_range.as_deref(), Some("bytes 500-4095/4096"));
        assert_eq!(r_open.body, &payload[500..]);

        // 4) Out-of-bounds -> 416
        let r416 = serve_media_request(&media_uri(&mp4_path), Some("bytes=999999-")).await;
        assert_eq!(r416.status, 416);
        assert_eq!(r416.content_range.as_deref(), Some("bytes */4096"));

        // 5) Traversal / UNC / disallowed extension -> 403
        let r_unc = serve_media_request(
            "http://wdsk-media.localhost/local?path=%5C%5Cevil%5Cshare%5Ca.png",
            None,
        )
        .await;
        assert_eq!(r_unc.status, 403);

        let r_trav = serve_media_request(
            "http://wdsk-media.localhost/local?path=C%3A%5Ctmp%5C..%5CWindows%5Ca.png",
            None,
        )
        .await;
        assert_eq!(r_trav.status, 403);

        let r_exe = serve_media_request(&media_uri(&exe_path), None).await;
        assert_eq!(r_exe.status, 403);

        // 6) SVG gets strict sandbox CSP
        let r_svg = serve_media_request(&media_uri(&svg_path), None).await;
        assert_eq!(r_svg.status, 200);
        assert_eq!(r_svg.content_type, "image/svg+xml");
        assert_eq!(
            r_svg.csp,
            Some("sandbox; default-src 'none'; style-src 'unsafe-inline'")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn serves_v26_style_paths_with_spaces_cyrillic_and_double_dots() {
        let dir = std::env::temp_dir()
            .join(format!(
                "wdsk_media_cyrillic_{}_{}",
                std::process::id(),
                rand::random::<u32>()
            ))
            .join("Мои обои (v2.6) + #1");
        std::fs::create_dir_all(&dir).unwrap();

        let gif_path = dir.join("кнопка..подключения.gif");
        let gif_bytes = b"GIF89a\x01\x00\x01\x00\x00\x00\x00;";
        std::fs::write(&gif_path, gif_bytes).unwrap();

        let wall_path = dir.join("фон 4K.webp");
        let wall_bytes = b"RIFF\x00\x00\x00\x00WEBP";
        std::fs::write(&wall_path, wall_bytes).unwrap();

        let r_gif = serve_media_request(&media_uri(&gif_path), None).await;
        assert_eq!(r_gif.status, 200);
        assert_eq!(r_gif.content_type, "image/gif");
        assert_eq!(r_gif.body, gif_bytes);

        let r_wall = serve_media_request(&media_uri(&wall_path), None).await;
        assert_eq!(r_wall.status, 200);
        assert_eq!(r_wall.content_type, "image/webp");
        assert_eq!(r_wall.body, wall_bytes);

        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[tokio::test]
    async fn sets_allowlisted_cors_vary_and_handles_options_preflight() {
        let dir = std::env::temp_dir().join(format!(
            "wdsk_media_cors_{}_{}",
            std::process::id(),
            rand::random::<u32>()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let img_path = dir.join("wall.png");
        std::fs::write(&img_path, b"\x89PNG\r\n\x1a\n").unwrap();
        let uri = media_uri(&img_path);

        // 1) Production Tauri origin gets exact ACAO + Vary: Origin + Expose-Headers
        let ok_resp = serve_media_request_with_cors(
            "GET",
            &uri,
            None,
            Some("http://tauri.localhost"),
        )
        .await
        .into_http_response();
        assert_eq!(ok_resp.status().as_u16(), 200);
        assert_eq!(
            ok_resp
                .headers()
                .get("Access-Control-Allow-Origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://tauri.localhost")
        );
        assert_eq!(
            ok_resp.headers().get("Vary").and_then(|v| v.to_str().ok()),
            Some("Origin")
        );
        assert!(ok_resp.headers().get("Access-Control-Expose-Headers").is_some());

        // 2) HTTPS Tauri origin is also allowed
        let https_resp = serve_media_request_with_cors(
            "GET",
            &uri,
            None,
            Some("https://tauri.localhost"),
        )
        .await
        .into_http_response();
        assert_eq!(
            https_resp
                .headers()
                .get("Access-Control-Allow-Origin")
                .and_then(|v| v.to_str().ok()),
            Some("https://tauri.localhost")
        );

        // 3) OPTIONS preflight returns 204 with Allow-Methods and Allow-Headers
        let preflight = serve_media_request_with_cors(
            "OPTIONS",
            &uri,
            None,
            Some("http://tauri.localhost"),
        )
        .await
        .into_http_response();
        assert_eq!(preflight.status().as_u16(), 204);
        assert_eq!(
            preflight
                .headers()
                .get("Access-Control-Allow-Origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://tauri.localhost")
        );
        assert!(preflight
            .headers()
            .get("Access-Control-Allow-Methods")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("GET") && v.contains("OPTIONS")));

        // 4) Untrusted foreign origin does NOT receive Access-Control-Allow-Origin
        let evil_resp = serve_media_request_with_cors(
            "GET",
            &uri,
            None,
            Some("https://evil.example"),
        )
        .await
        .into_http_response();
        assert!(evil_resp
            .headers()
            .get("Access-Control-Allow-Origin")
            .is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
