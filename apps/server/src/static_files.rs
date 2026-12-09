//! Web 构建产物的静态文件服务：index.html 不缓存，带哈希的 assets 长缓存，其余短缓存。

use axum::body::Body;
use axum::http::{HeaderValue, Response, StatusCode, header};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC};
use std::path::{Component, Path, PathBuf};

/// `encodeURIComponent` 不转义的字符：字母数字和 `-_.!~*'()`。
pub const URI_COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

fn content_type(file: &Path) -> &'static str {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

async fn file_response(
    file: &Path,
    cache_control: &'static str,
    head: bool,
) -> Option<Response<Body>> {
    let meta = tokio::fs::metadata(file).await.ok()?;
    let body = if head {
        Body::empty()
    } else {
        Body::from(tokio::fs::read(file).await.ok()?)
    };
    let mut res = Response::new(body);
    *res.status_mut() = StatusCode::OK;
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(file)),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(meta.len()));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Some(res)
}

/// 把 `/` 开头的相对路径按 POSIX 规则规范化（去掉 `.`、`..`），结果总在根之内。
fn normalize(decoded: &str) -> PathBuf {
    let mut parts: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.iter().collect()
}

/// 处理 BASE_PATH 下的静态请求。rel_path 是去掉 BASE_PATH 后的路径（以 / 开头，未解码）。
/// 找不到文件且路径没有扩展名时回退到 index.html（前端路由）；返回 None 表示 404。
pub async fn serve_web(web_dist: &Path, rel_path: &str, head: bool) -> Option<Response<Body>> {
    let index = web_dist.join("index.html");
    if !tokio::fs::try_exists(&index).await.unwrap_or(false) {
        return None;
    }
    let decoded = percent_encoding::percent_decode_str(rel_path)
        .decode_utf8()
        .ok()?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return None;
    }
    let rel = normalize(&decoded);
    // 规范化后的相对路径只含普通段，拼到根下不会越界
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return None;
    }
    if rel.as_os_str().is_empty() || rel == Path::new("index.html") {
        return file_response(&index, "no-cache", head).await;
    }
    let target = web_dist.join(&rel);
    let is_file = tokio::fs::metadata(&target)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false);
    if is_file {
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let name = target.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let mut cache = "public, max-age=3600";
        if rel_str.starts_with("assets/") {
            cache = "public, max-age=31536000, immutable";
        }
        if name == "sw.js"
            || name.ends_with(".webmanifest")
            || name == "manifest.json"
            || name == "bundle.json"
            || name == "build-info.json"
            || name.ends_with(".html")
        {
            cache = "no-cache";
        }
        return file_response(&target, cache, head).await;
    }
    if target.extension().is_none() {
        return file_response(&index, "no-cache", head).await;
    }
    None
}
