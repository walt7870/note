//! 公开下载目录：`GET/HEAD {BASE_PATH}/download/*`，无需认证，文件来自 `$NOTE_DATA_DIR/downloads/`
//! （不在 releases 里，重新部署不会冲掉）。
//!
//! - `/download/`（及子目录的 `.../`）返回该目录的 index.html，不列目录；
//! - index.html、manifest.json、latest.json（Windows 自动更新）不缓存；文件名带版本号的安装包长缓存，其余短缓存；
//! - 安装包带 `Content-Disposition: attachment`，中文名取同目录 manifest.json 中该文件的 `display_name`；
//! - 支持单段 Range 请求（206 / 416），带 `Accept-Ranges: bytes`、ETag、Last-Modified，支持 If-Range；
//! - 防路径穿越：拒绝 `..`、反斜杠、NUL、隐藏文件；规范化后（解析符号链接）必须仍在下载目录内。

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use regex::Regex;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use crate::static_files::URI_COMPONENT;

/// 识别为安装包的扩展名（小写）。
const PACKAGE_EXTS: [&str; 8] = ["apk", "exe", "msi", "dmg", "appimage", "deb", "rpm", "zip"];

static VERSIONED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+\.\d+").unwrap());

fn not_found() -> Response<Body> {
    let mut res = Response::new(Body::from("Not Found"));
    *res.status_mut() = StatusCode::NOT_FOUND;
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=UTF-8"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

fn ext_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn content_type(name: &str) -> &'static str {
    match ext_of(name).as_str() {
        "apk" => "application/vnd.android.package-archive",
        "exe" => "application/vnd.microsoft.portable-executable",
        "msi" => "application/x-msi",
        "dmg" => "application/x-apple-diskimage",
        "deb" => "application/vnd.debian.binary-package",
        "rpm" => "application/x-rpm",
        "appimage" => "application/vnd.appimage",
        "zip" => "application/zip",
        "html" | "htm" => "text/html; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "txt" | "sha256" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

pub fn is_package(name: &str) -> bool {
    PACKAGE_EXTS.contains(&ext_of(name).as_str())
}

pub fn cache_control(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    // latest.json：Windows 客户端自动更新读取的版本信息，必须每次都拿最新的
    if lower == "index.html"
        || lower == "manifest.json"
        || lower == "latest.json"
        || lower.ends_with(".html")
    {
        "no-cache"
    } else if is_package(name) && VERSIONED.is_match(name) {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=300"
    }
}

/// 从 manifest.json 里找某个文件的 display_name。兼容几种常见写法：
/// - 顶层或 `files` / `assets` / `items` / `platforms` / `downloads` 下的数组，元素含
///   `file` / `filename` / `name` / `path` / `url` 之一（按文件名末段匹配）；
/// - 以文件名为键的对象：`{"files": {"note-1.0.apk": {"display_name": "…"}}}` 或顶层同样写法。
pub fn display_name_from_manifest(manifest: &Value, file_name: &str) -> Option<String> {
    fn basename(s: &str) -> &str {
        let s = s.split(['?', '#']).next().unwrap_or(s);
        s.rsplit('/').next().unwrap_or(s)
    }
    fn dn(v: &Value) -> Option<String> {
        v.get("display_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    }
    fn search(v: &Value, file: &str, depth: usize) -> Option<String> {
        if depth > 4 {
            return None;
        }
        match v {
            Value::Array(a) => a.iter().find_map(|item| {
                let hit = ["file", "filename", "name", "path", "url"].iter().any(|k| {
                    item.get(*k)
                        .and_then(Value::as_str)
                        .is_some_and(|s| basename(s) == file)
                });
                if hit {
                    dn(item)
                } else {
                    search(item, file, depth + 1)
                }
            }),
            Value::Object(o) => {
                if let Some(entry) = o.get(file) {
                    if let Some(d) = dn(entry) {
                        return Some(d);
                    }
                }
                o.values()
                    .filter(|x| x.is_array() || x.is_object())
                    .find_map(|x| search(x, file, depth + 1))
            }
            _ => None,
        }
    }
    search(manifest, file_name, 0)
}

/// `filename="…"` 只能放 ASCII：非 ASCII、控制字符、引号和反斜杠替换为下划线。
fn ascii_filename(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn content_disposition(file_name: &str, display: Option<&str>) -> String {
    let mut v = format!("attachment; filename=\"{}\"", ascii_filename(file_name));
    if let Some(d) = display {
        v.push_str(&format!(
            "; filename*=UTF-8''{}",
            percent_encoding::utf8_percent_encode(d, URI_COMPONENT)
        ));
    }
    v
}

#[derive(Debug, PartialEq, Eq)]
pub enum RangeSpec {
    Full,
    Partial(u64, u64),
    Unsatisfiable,
}

/// 解析单段 `Range: bytes=a-b`；多段或格式不认识时按整个文件返回（RFC 9110 允许忽略 Range）。
pub fn parse_range(h: Option<&str>, len: u64) -> RangeSpec {
    let Some(h) = h else { return RangeSpec::Full };
    let Some(spec) = h.trim().strip_prefix("bytes=") else {
        return RangeSpec::Full;
    };
    if spec.contains(',') {
        return RangeSpec::Full;
    }
    let Some((a, b)) = spec.trim().split_once('-') else {
        return RangeSpec::Full;
    };
    let (a, b) = (a.trim(), b.trim());
    if a.is_empty() {
        let Ok(n) = b.parse::<u64>() else {
            return RangeSpec::Full;
        };
        if n == 0 || len == 0 {
            return RangeSpec::Unsatisfiable;
        }
        return RangeSpec::Partial(len.saturating_sub(n), len - 1);
    }
    let Ok(start) = a.parse::<u64>() else {
        return RangeSpec::Full;
    };
    let end = if b.is_empty() {
        len.saturating_sub(1)
    } else {
        match b.parse::<u64>() {
            Ok(e) if e >= start => e.min(len.saturating_sub(1)),
            _ => return RangeSpec::Full,
        }
    };
    if start >= len {
        return RangeSpec::Unsatisfiable;
    }
    RangeSpec::Partial(start, end)
}

fn http_date(t: std::time::SystemTime) -> String {
    let dt: chrono::DateTime<chrono::Utc> = t.into();
    dt.format("%a, %d %b %Y %H:%M:%S GMT").to_string()
}

/// 解析请求路径（已去掉 `{BASE_PATH}/download` 前缀，以 `/` 开头），返回目录内的真实文件。
async fn resolve(root: &Path, rel: &str) -> Option<PathBuf> {
    let decoded = percent_encoding::percent_decode_str(rel)
        .decode_utf8()
        .ok()?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {}
            s if s.starts_with('.') => return None, // 含 ".." 与隐藏文件
            s => parts.push(s),
        }
    }
    let wants_dir = decoded.ends_with('/') || parts.is_empty();
    let mut target = root.to_path_buf();
    for p in &parts {
        target.push(p);
    }
    if wants_dir {
        target.push("index.html");
    }
    let real = tokio::fs::canonicalize(&target).await.ok()?;
    let real_root = tokio::fs::canonicalize(root).await.ok()?;
    if !real.starts_with(&real_root) {
        return None;
    }
    // 不列目录：目录本身（不带结尾 /）一律 404
    let meta = tokio::fs::metadata(&real).await.ok()?;
    meta.is_file().then_some(real)
}

pub async fn serve_download(
    data_dir: &Path,
    rel: &str,
    headers: &HeaderMap,
    head: bool,
) -> Response<Body> {
    let root = data_dir.join("downloads");
    let Some(file) = resolve(&root, rel).await else {
        return not_found();
    };
    let Ok(meta) = tokio::fs::metadata(&file).await else {
        return not_found();
    };
    let name = file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download")
        .to_string();
    let len = meta.len();
    let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
    let secs = mtime
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let etag = format!("\"{len:x}-{secs:x}\"");
    let last_modified = http_date(mtime);

    // If-Range 不匹配时忽略 Range，返回整个文件
    let if_range_ok = match headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()) {
        None => true,
        Some(v) => v == etag || v == last_modified,
    };
    let range_header = if if_range_ok {
        headers.get(header::RANGE).and_then(|v| v.to_str().ok())
    } else {
        None
    };
    let range = parse_range(range_header, len);

    let mut res = Response::new(Body::empty());
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(&name)),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control(&name)),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if name.eq_ignore_ascii_case("manifest.json") {
        // 桌面壳（tauri.localhost）与安卓壳跨域读取版本信息；内容公开，允许任意来源
        h.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
    }
    if let Ok(v) = HeaderValue::from_str(&etag) {
        h.insert(header::ETAG, v);
    }
    if let Ok(v) = HeaderValue::from_str(&last_modified) {
        h.insert(header::LAST_MODIFIED, v);
    }
    if is_package(&name) {
        let display = match tokio::fs::read(file.with_file_name("manifest.json")).await {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
                .ok()
                .and_then(|m| display_name_from_manifest(&m, &name)),
            Err(_) => None,
        };
        if let Ok(v) = HeaderValue::from_str(&content_disposition(&name, display.as_deref())) {
            h.insert(header::CONTENT_DISPOSITION, v);
        }
    }

    let (start, count, status) = match range {
        RangeSpec::Full => (0, len, StatusCode::OK),
        RangeSpec::Partial(a, b) => {
            if let Ok(v) = HeaderValue::from_str(&format!("bytes {a}-{b}/{len}")) {
                h.insert(header::CONTENT_RANGE, v);
            }
            (a, b - a + 1, StatusCode::PARTIAL_CONTENT)
        }
        RangeSpec::Unsatisfiable => {
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{len}")) {
                h.insert(header::CONTENT_RANGE, v);
            }
            h.insert(header::CONTENT_LENGTH, HeaderValue::from(0));
            *res.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
            return res;
        }
    };
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(count));
    *res.status_mut() = status;
    if !head {
        let Ok(mut f) = tokio::fs::File::open(&file).await else {
            return not_found();
        };
        if start > 0 && f.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return not_found();
        }
        *res.body_mut() = Body::from_stream(tokio_util::io::ReaderStream::new(f.take(count)));
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ranges() {
        assert_eq!(parse_range(None, 10), RangeSpec::Full);
        assert_eq!(parse_range(Some("bytes=0-3"), 10), RangeSpec::Partial(0, 3));
        assert_eq!(parse_range(Some("bytes=5-"), 10), RangeSpec::Partial(5, 9));
        assert_eq!(parse_range(Some("bytes=-4"), 10), RangeSpec::Partial(6, 9));
        assert_eq!(parse_range(Some("bytes=-40"), 10), RangeSpec::Partial(0, 9));
        assert_eq!(
            parse_range(Some("bytes=3-100"), 10),
            RangeSpec::Partial(3, 9)
        );
        assert_eq!(parse_range(Some("bytes=10-"), 10), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-1,4-5"), 10), RangeSpec::Full);
        assert_eq!(parse_range(Some("items=0-1"), 10), RangeSpec::Full);
        assert_eq!(parse_range(Some("bytes=5-2"), 10), RangeSpec::Full);
    }

    #[test]
    fn manifest_and_headers() {
        let m = json!({"version": "1.2.0", "files": [
            {"platform": "android", "file": "note-1.2.0.apk", "display_name": "笔记 1.2.0.apk"},
            {"platform": "windows", "url": "/note/download/note-1.2.0-setup.exe", "display_name": "笔记安装程序.exe"}
        ]});
        assert_eq!(
            display_name_from_manifest(&m, "note-1.2.0.apk").as_deref(),
            Some("笔记 1.2.0.apk")
        );
        assert_eq!(
            display_name_from_manifest(&m, "note-1.2.0-setup.exe").as_deref(),
            Some("笔记安装程序.exe")
        );
        assert_eq!(display_name_from_manifest(&m, "other.apk"), None);
        let keyed = json!({"files": {"a.msi": {"display_name": "甲.msi"}}});
        assert_eq!(
            display_name_from_manifest(&keyed, "a.msi").as_deref(),
            Some("甲.msi")
        );
        assert_eq!(
            content_disposition("note-1.2.0.apk", Some("笔记 1.2.0.apk")),
            "attachment; filename=\"note-1.2.0.apk\"; filename*=UTF-8''%E7%AC%94%E8%AE%B0%201.2.0.apk"
        );
        assert_eq!(
            content_disposition("笔记.apk", None),
            "attachment; filename=\"__.apk\""
        );
        assert_eq!(
            cache_control("note-1.2.0.apk"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(cache_control("note-latest.apk"), "public, max-age=300");
        assert_eq!(cache_control("manifest.json"), "no-cache");
        assert_eq!(cache_control("latest.json"), "no-cache");
        assert_eq!(cache_control("index.html"), "no-cache");
        assert_eq!(
            content_type("a.APK"),
            "application/vnd.android.package-archive"
        );
        assert_eq!(
            content_type("a.exe"),
            "application/vnd.microsoft.portable-executable"
        );
        assert_eq!(content_type("a.msi"), "application/x-msi");
    }
}
