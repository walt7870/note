//! 文件管理（docs/API.md「文件」）：每个用户自己的文件夹与文件，存服务器本地或 S3（见 objstore.rs）。
//!
//! - 上传：`POST /files/upload?name=&parent_id=`，请求体就是文件内容（不用 multipart），必须带 Content-Length；
//!   边收边算 SHA-256 写进 数据目录/files-tmp/，收完再放进存储后端。内存占用与文件大小无关。
//! - 转存：`POST /files/import {url}`，服务端在后台用 netguard（只允许公网地址、逐跳检查重定向）流式下载。
//! - 下载：`GET /files/:id/download`，签名地址或 read 令牌。默认一律 `attachment` 下载；只有白名单里的类型
//!   （图片、PDF、纯文本、音视频）在 `?inline=1` 时内联显示，并且类型由服务端按文件头和扩展名判断，
//!   不信任上传方声明的类型。HTML、SVG 等可执行内容永远不内联，防止同源存储型 XSS。
//! - 空间：每人默认 5 GB（管理员可调），单个文件默认最多 1 GB。上传与转存开始前先按声明大小预占空间，
//!   并发请求不会一起超额；传输过程中按实际字节再检查一次。

pub mod locations;

use axum::body::Body;
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::AsyncWriteExt;

use crate::app::{St, authenticate, no_content, ok_json, opt_str, parse_query, q_first, read_json};
use crate::attachments::{SIGNATURE_TTL_SECONDS, sign_attachment_ttl, verify_attachment_sig};
use crate::auth::RateLimiter;
use crate::errors::{ApiError, ApiResult, bad_request, not_found};
use crate::jsutil::{js_trim, now_iso, truncate};
use crate::netguard::SafeFetcher;
use crate::objstore::{BackendKind, FilesConfig, ObjStore, free_bytes};
use crate::static_files::URI_COMPONENT;

/// 每个用户同时进行的上传与转存数
pub const MAX_ACTIVE_PER_USER: usize = 4;
/// 同时进行的转存（全局）
pub const IMPORT_CONCURRENCY: usize = 2;
/// 文本读取接口一次最多返回的字节数
pub const MAX_TEXT_BYTES: usize = 1024 * 1024;
const MAX_NAME: usize = 200;
/// 需求附件的 parent_id 前缀（`req:<需求 id>`）：这类文件属于需求，不出现在「文件」列表和搜索里。
pub const REQ_PARENT_PREFIX: &str = "req:";

pub fn req_parent(req_id: &str) -> String {
    format!("{REQ_PARENT_PREFIX}{req_id}")
}
const MAX_DEPTH: usize = 32;

// ───────────────────────────── 运行状态 ─────────────────────────────

pub struct FilesState {
    pub cfg: FilesConfig,
    pub store: ObjStore,
    pub tmp_dir: PathBuf,
    pub data_dir: PathBuf,
    /// 用户 → 进行中的预占（字节）
    reserved: Mutex<HashMap<String, Vec<i64>>>,
    /// 文件 id → (已接收, 总大小)；只记进行中的转存
    progress: Mutex<HashMap<String, (i64, Option<i64>)>>,
    /// 转存中被删除的文件 id：转存任务看到后立即停止
    cancelled: Mutex<std::collections::HashSet<String>>,
    pub cleanup: Arc<tokio::sync::Notify>,
    pub import_gate: tokio::sync::Semaphore,
    pub import_limiter: RateLimiter,
    pub fetcher: Arc<SafeFetcher>,
}

impl FilesState {
    pub fn new(
        data_dir: &FsPath,
        cfg: FilesConfig,
        fetcher: Arc<SafeFetcher>,
    ) -> Result<FilesState, String> {
        Ok(FilesState {
            store: ObjStore::new(data_dir, &cfg)?,
            cfg,
            tmp_dir: data_dir.join("files-tmp"),
            data_dir: data_dir.to_path_buf(),
            reserved: Mutex::new(HashMap::new()),
            progress: Mutex::new(HashMap::new()),
            cancelled: Mutex::new(std::collections::HashSet::new()),
            cleanup: Arc::default(),
            import_gate: tokio::sync::Semaphore::new(IMPORT_CONCURRENCY),
            import_limiter: RateLimiter::new(30, 60 * 60_000),
            fetcher,
        })
    }

    fn set_progress(&self, id: &str, got: i64, total: Option<i64>) {
        self.progress
            .lock()
            .unwrap()
            .insert(id.to_string(), (got, total));
    }

    fn clear_progress(&self, id: &str) {
        self.progress.lock().unwrap().remove(id);
    }

    fn progress_of(&self, id: &str) -> Option<(i64, Option<i64>)> {
        self.progress.lock().unwrap().get(id).copied()
    }

    fn cancel(&self, id: &str) {
        self.cancelled.lock().unwrap().insert(id.to_string());
    }

    fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled.lock().unwrap().contains(id)
    }

    fn forget_cancel(&self, id: &str) {
        self.cancelled.lock().unwrap().remove(id);
    }
}

/// 预占的空间；离开作用域时归还。
pub struct Reservation {
    files: Arc<AppFiles>,
    uid: String,
    bytes: i64,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut m = self.files.0.reserved.lock().unwrap();
        if let Some(v) = m.get_mut(&self.uid) {
            if let Some(i) = v.iter().position(|b| *b == self.bytes) {
                v.swap_remove(i);
            }
            if v.is_empty() {
                m.remove(&self.uid);
            }
        }
    }
}

/// `Arc<FilesState>` 的包装，便于在后台任务里持有。
pub struct AppFiles(pub FilesState);

// ───────────────────────────── 数据 ─────────────────────────────

#[derive(Debug, Clone, Default)]
pub struct FileRow {
    pub id: String,
    pub user_id: String,
    pub parent_id: Option<String>,
    pub kind: String,
    pub name: String,
    pub size: i64,
    pub mime: Option<String>,
    pub sha256: Option<String>,
    pub backend: Option<String>,
    pub object_key: Option<String>,
    pub status: String,
    pub source_url: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub(crate) const COLS: &str = "id, user_id, parent_id, kind, name, size, mime, sha256, backend, object_key, status, source_url, error, created_at, updated_at";

pub(crate) fn row_of(r: &rusqlite::Row) -> rusqlite::Result<FileRow> {
    Ok(FileRow {
        id: r.get(0)?,
        user_id: r.get(1)?,
        parent_id: r.get(2)?,
        kind: r.get(3)?,
        name: r.get(4)?,
        size: r.get(5)?,
        mime: r.get(6)?,
        sha256: r.get(7)?,
        backend: r.get(8)?,
        object_key: r.get(9)?,
        status: r.get(10)?,
        source_url: r.get(11)?,
        error: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
    })
}

pub fn get_file(c: &Connection, uid: &str, id: &str) -> ApiResult<Option<FileRow>> {
    Ok(c.query_row(
        &format!("SELECT {COLS} FROM files WHERE id = ? AND user_id = ?"),
        params![id, uid],
        row_of,
    )
    .optional()?)
}

fn get_file_unscoped(c: &Connection, id: &str) -> ApiResult<Option<FileRow>> {
    Ok(c.query_row(
        &format!("SELECT {COLS} FROM files WHERE id = ?"),
        [id],
        row_of,
    )
    .optional()?)
}

fn must_get(c: &Connection, uid: &str, id: &str) -> ApiResult<FileRow> {
    get_file(c, uid, id)?.ok_or_else(|| not_found("文件不存在"))
}

fn must_folder(c: &Connection, uid: &str, id: &str) -> ApiResult<FileRow> {
    let f = get_file(c, uid, id)?.ok_or_else(|| not_found("文件夹不存在"))?;
    if f.kind != "folder" {
        return Err(bad_request("目标不是文件夹"));
    }
    Ok(f)
}

/// 已用空间：已完成与正在转存的文件（转存中的按已写入的大小，完成前为 0）。
pub fn files_used(c: &Connection, uid: &str) -> ApiResult<(i64, i64)> {
    Ok(c.query_row(
        "SELECT IFNULL(SUM(size), 0), COUNT(*) FROM files WHERE user_id = ? AND kind = 'file'",
        [uid],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

pub fn files_quota(c: &Connection, uid: &str, default: i64) -> ApiResult<(i64, bool)> {
    let custom: Option<i64> = c
        .query_row("SELECT files_quota FROM users WHERE id = ?", [uid], |r| {
            r.get(0)
        })
        .optional()?
        .flatten();
    Ok((custom.unwrap_or(default), custom.is_some()))
}

/// 文件名清理：去掉路径分隔符和控制字符，限制长度；空名用 fallback。
pub fn clean_name(raw: &str, fallback: &str) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | '\u{0}'..='\u{1f}' | '\u{7f}') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let s = js_trim(&s).trim_matches('.').to_string();
    let s = if s.is_empty() {
        fallback.to_string()
    } else {
        s
    };
    truncate(&s, MAX_NAME).to_string()
}

fn name_taken(
    c: &Connection,
    uid: &str,
    parent: Option<&str>,
    name: &str,
    except: Option<&str>,
) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM files WHERE user_id = ? AND IFNULL(parent_id, '') = IFNULL(?, '') AND name = ? AND id != IFNULL(?, '')",
        params![uid, parent, name, except],
        |r| r.get::<_, i64>(0),
    )? > 0)
}

/// 同一文件夹里重名时改成「名称 (2).扩展名」。
pub fn unique_name(
    c: &Connection,
    uid: &str,
    parent: Option<&str>,
    name: &str,
    except: Option<&str>,
) -> ApiResult<String> {
    if !name_taken(c, uid, parent, name, except)? {
        return Ok(name.to_string());
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 && name.len() - i <= 10 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    for n in 2..10_000 {
        let candidate = format!("{stem} ({n}){ext}");
        if !name_taken(c, uid, parent, &candidate, except)? {
            return Ok(candidate);
        }
    }
    Err(ApiError::new(409, "name_conflict", "同名文件过多"))
}

/// 按路径（`资料/合同`）找到文件夹；`create` 时逐级创建。返回最后一级的 id（空路径为根目录 None）。
pub fn resolve_path(
    c: &Connection,
    uid: &str,
    path: &str,
    create: bool,
) -> ApiResult<Option<String>> {
    let mut parent: Option<String> = None;
    let parts: Vec<&str> = path
        .split('/')
        .map(js_trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() > MAX_DEPTH {
        return Err(bad_request("文件夹层级过深"));
    }
    for part in parts {
        let name = clean_name(part, "未命名");
        let found: Option<(String, String)> = c
            .query_row(
                "SELECT id, kind FROM files WHERE user_id = ? AND IFNULL(parent_id, '') = IFNULL(?, '') AND name = ?",
                params![uid, parent, name],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        parent = Some(match found {
            Some((id, kind)) if kind == "folder" => id,
            Some(_) => return Err(bad_request(format!("「{name}」是文件，不是文件夹"))),
            None if create => insert_folder(c, uid, parent.as_deref(), &name)?.id,
            None => return Err(not_found(format!("文件夹「{name}」不存在"))),
        });
    }
    Ok(parent)
}

fn insert_folder(
    c: &Connection,
    uid: &str,
    parent: Option<&str>,
    name: &str,
) -> ApiResult<FileRow> {
    let name = unique_name(c, uid, parent, name, None)?;
    let t = now_iso();
    let row = FileRow {
        id: crate::ulid::ulid(),
        user_id: uid.into(),
        parent_id: parent.map(String::from),
        kind: "folder".into(),
        name,
        status: "ready".into(),
        created_at: t.clone(),
        updated_at: t,
        ..Default::default()
    };
    insert_row(c, &row)?;
    Ok(row)
}

fn insert_row(c: &Connection, f: &FileRow) -> ApiResult<()> {
    c.execute(
        &format!("INSERT INTO files ({COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
        params![
            f.id,
            f.user_id,
            f.parent_id,
            f.kind,
            f.name,
            f.size,
            f.mime,
            f.sha256,
            f.backend,
            f.object_key,
            f.status,
            f.source_url,
            f.error,
            f.created_at,
            f.updated_at
        ],
    )?;
    Ok(())
}

/// 从根到该文件夹的路径（含自身）。
fn breadcrumb(c: &Connection, uid: &str, id: Option<&str>) -> ApiResult<Vec<Value>> {
    let mut out = Vec::new();
    let mut cur = id.map(String::from);
    let mut guard = 0;
    while let Some(fid) = cur {
        guard += 1;
        if guard > MAX_DEPTH + 1 {
            break;
        }
        let Some(f) = get_file(c, uid, &fid)? else {
            break;
        };
        out.push(json!({ "id": f.id, "name": f.name }));
        cur = f.parent_id;
    }
    out.reverse();
    Ok(out)
}

fn depth_of(c: &Connection, uid: &str, id: Option<&str>) -> ApiResult<usize> {
    Ok(breadcrumb(c, uid, id)?.len())
}

/// 所有后代（不含自身），用递归 CTE 一次取出。
fn descendants(c: &Connection, uid: &str, id: &str) -> ApiResult<Vec<FileRow>> {
    let mut stmt = c.prepare(&format!(
        "WITH RECURSIVE t(id) AS (
           SELECT id FROM files WHERE parent_id = ?1 AND user_id = ?2
           UNION ALL SELECT f.id FROM files f JOIN t ON f.parent_id = t.id WHERE f.user_id = ?2
         ) SELECT {COLS} FROM files WHERE id IN (SELECT id FROM t)"
    ))?;
    let rows = stmt
        .query_map(params![id, uid], row_of)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

// ───────────────────────────── 类型判断 ─────────────────────────────

/// 按文件头识别常见类型，识别不了再看扩展名。只用于显示与下载头，不用于决定是否执行。
pub fn guess_mime(name: &str, head: &[u8]) -> String {
    if let Some(m) = crate::attachments::detect_image_mime(head) {
        return m.into();
    }
    let starts = |p: &[u8]| head.starts_with(p);
    if starts(b"%PDF-") {
        return "application/pdf".into();
    }
    if head.len() >= 12 && &head[4..8] == b"ftyp" {
        let brand = &head[8..12];
        if brand == b"M4A " {
            return "audio/mp4".into();
        }
        if brand == b"qt  " {
            return "video/quicktime".into();
        }
        return "video/mp4".into();
    }
    if starts(&[0x1a, 0x45, 0xdf, 0xa3]) {
        return "video/webm".into();
    }
    if starts(b"ID3") || (head.len() > 1 && head[0] == 0xff && (head[1] & 0xe0) == 0xe0) {
        return "audio/mpeg".into();
    }
    if starts(b"OggS") {
        return "audio/ogg".into();
    }
    if head.len() >= 12 && starts(b"RIFF") && &head[8..12] == b"WAVE" {
        return "audio/wav".into();
    }
    if starts(b"fLaC") {
        return "audio/flac".into();
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    let by_ext = match ext.as_str() {
        "txt" | "log" | "ini" | "conf" | "cfg" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "json" => "application/json",
        "yaml" | "yml" => "application/yaml",
        "toml" => "application/toml",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        "svg" => "image/svg+xml",
        "js" | "mjs" => "text/javascript",
        "ts" | "tsx" | "rs" | "py" | "go" | "java" | "c" | "h" | "cpp" | "sh" | "sql" | "css" => {
            "text/plain"
        }
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "tar" => "application/x-tar",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "epub" => "application/epub+zip",
        "apk" => "application/vnd.android.package-archive",
        "exe" | "msi" | "dmg" | "bin" => "application/octet-stream",
        "srt" | "vtt" | "ass" => "text/plain",
        _ => "",
    };
    if !by_ext.is_empty() {
        return by_ext.into();
    }
    // 看起来是 UTF-8 文本
    if !head.is_empty() && !head.contains(&0) && std::str::from_utf8(trim_utf8_tail(head)).is_ok() {
        return "text/plain".into();
    }
    "application/octet-stream".into()
}

/// 截断处可能落在多字节字符中间，去掉末尾最多 3 个不完整字节再判断。
fn trim_utf8_tail(b: &[u8]) -> &[u8] {
    for cut in 0..4.min(b.len()) {
        if std::str::from_utf8(&b[..b.len() - cut]).is_ok() {
            return &b[..b.len() - cut];
        }
    }
    b
}

/// 可以内联预览的类别；其余只能下载。返回 (类别, 对外使用的 Content-Type)。
pub fn preview_of(mime: &str) -> Option<(&'static str, String)> {
    let m = mime.to_ascii_lowercase();
    match m.as_str() {
        "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/avif" | "image/bmp" => {
            Some(("image", m))
        }
        "application/pdf" => Some(("pdf", m)),
        "audio/mpeg" | "audio/mp4" | "audio/ogg" | "audio/wav" | "audio/flac" => Some(("audio", m)),
        "video/mp4" | "video/webm" => Some(("video", m)),
        _ if is_text(&m) => Some(("text", "text/plain; charset=utf-8".into())),
        _ => None,
    }
}

/// 可以按文本读取（MCP、网页文本预览）的类型。HTML、SVG 按文本读取是安全的（以 text/plain 返回）。
pub fn is_text(mime: &str) -> bool {
    let m = mime.to_ascii_lowercase();
    m.starts_with("text/")
        || matches!(
            m.as_str(),
            "application/json"
                | "application/yaml"
                | "application/toml"
                | "application/xml"
                | "image/svg+xml"
        )
}

// ───────────────────────────── JSON ─────────────────────────────

/// `lang`：失败原因（存库的是中文原文）按请求语言翻译后返回。
fn file_json(st: &St, f: &FileRow, lang: crate::i18n::Lang) -> Value {
    file_json_ttl(st, f, lang, SIGNATURE_TTL_SECONDS)
}

/// 同 `file_json`，下载地址的签名有效期为 `ttl` 秒（需求附件给读者签短时效）。
pub fn file_json_ttl(st: &St, f: &FileRow, lang: crate::i18n::Lang, ttl: i64) -> Value {
    let mut v = json!({
        "id": f.id,
        "kind": f.kind,
        "name": f.name,
        "parent_id": f.parent_id,
        "created_at": f.created_at,
        "updated_at": f.updated_at,
    });
    if f.kind == "file" {
        v["size"] = json!(f.size);
        v["mime"] = json!(f.mime);
        v["status"] = json!(f.status);
        v["backend"] =
            json!(
                f.backend
                    .as_deref()
                    .map(|id| if id == "local" { "local" } else { "s3" })
            );
        v["node"] = json!(f.backend);
        v["node_name"] = json!(
            f.backend
                .as_ref()
                .and_then(|id| st.files.0.cfg.nodes.get(id))
                .map(|node| &node.name)
        );
        v["source_url"] = json!(f.source_url);
        if let Some(e) = &f.error {
            v["error"] = json!(crate::i18n::tr(lang, e));
        }
        if f.status == "importing" {
            if let Some((got, total)) = st.files.0.progress_of(&f.id) {
                v["progress"] = json!({ "received": got, "total": total });
            }
        }
        if f.status == "ready" {
            let (exp, sig) =
                sign_attachment_ttl(&st.config.signing_secret, &f.user_id, &sig_id(&f.id), ttl);
            let base = format!(
                "{}/files/{}/download?exp={exp}&sig={sig}",
                st.api_prefix, f.id
            );
            let preview = f.mime.as_deref().and_then(preview_of);
            v["download_url"] = json!(base);
            v["preview"] = json!(preview.as_ref().map(|p| p.0));
            if preview.is_some() {
                v["inline_url"] = json!(format!("{base}&inline=1"));
            }
            v["text"] = json!(f.mime.as_deref().is_some_and(is_text));
        }
    }
    v
}

pub(crate) fn sig_id(id: &str) -> String {
    format!("file:{id}")
}

fn destination(cfg: &FilesConfig, uid: &str, requested: Option<&str>) -> ApiResult<BackendKind> {
    let id = requested.unwrap_or(cfg.default_backend.as_str());
    if id == cfg.default_backend.as_str() {
        return Ok(cfg.default_backend.clone());
    }
    if cfg.nodes.get(id).is_some_and(|node| node.allows(uid)) {
        return Ok(BackendKind::Node(id.to_owned()));
    }
    Err(bad_request("存储位置不可用，请重新选择"))
}

fn usage_json(c: &Connection, st: &St, uid: &str) -> ApiResult<Value> {
    let cfg = &st.files.0.cfg;
    let mut destinations = vec![json!({"id": cfg.default_backend.as_str()})];
    for (id, node) in &cfg.nodes {
        if node.allows(uid) {
            destinations.push(json!({"id": id, "name": node.name}));
        }
    }
    let (used, count) = files_used(c, uid)?;
    let (quota, custom) = files_quota(c, uid, st.files.0.cfg.default_quota)?;
    Ok(json!({
        "used_bytes": used,
        "count": count,
        "quota_bytes": quota,
        "custom": custom,
        "max_file_bytes": st.files.0.cfg.max_file_bytes,
        "backend": cfg.default_backend.as_str(),
        "destinations": destinations,
    }))
}

/// Only expose allowlisted fields from operator reports. A missing or malformed report is unknown.
async fn backup_report(path: std::path::PathBuf) -> Value {
    let Ok(meta) = tokio::fs::symlink_metadata(&path).await else {
        return Value::Null;
    };
    if !meta.is_file() || meta.len() > 4096 {
        return Value::Null;
    }
    let Ok(bytes) = tokio::fs::read(path).await else {
        return Value::Null;
    };
    let Ok(data) = serde_json::from_slice::<Value>(&bytes) else {
        return Value::Null;
    };
    let (Some(passed), Some(at)) = (data["passed"].as_bool(), data["at"].as_i64()) else {
        return Value::Null;
    };
    if at <= 0 || at > crate::jsutil::now_ms() / 1000 + 300 {
        return Value::Null;
    }
    json!({"passed":passed,"at":at,"samples":data["samples"].as_u64(),"locations":data["locations"].as_u64()})
}

/// 只返回按存储位置汇总的用量，避免向管理端传递文件名、对象键和连接配置。
pub async fn admin_storage(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let mut stores = st
        .db
        .run(|c| {
            let mut stmt = c.prepare(
                "SELECT backend, COUNT(*), SUM(size) FROM files
             WHERE kind = 'file' AND status = 'ready' GROUP BY backend ORDER BY backend",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(json!({
                        "backend": row.get::<_, Option<String>>(0)?,
                        "count": row.get::<_, i64>(1)?,
                        "bytes": row.get::<_, i64>(2)?,
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
        .await?;
    let files = &st.files.0;
    for (id, node) in &files.cfg.nodes {
        if let Some(store) = stores.iter_mut().find(|s| s["backend"] == *id) {
            store["name"] = json!(node.name);
        } else {
            stores.push(json!({"backend":id, "name":node.name, "bytes":0, "count":0}));
        }
    }
    let backups = st.config.data_dir.join("backups");
    let snapshot = backup_report(backups.join("snapshot.json")).await;
    let drill = backup_report(backups.join("restore-check.json")).await;
    Ok(ok_json(
        200,
        &json!({
            "snapshot":snapshot, "drill":drill,
            "stores": stores,
            "default_backend": files.cfg.default_backend.as_str(),
            "default_quota": files.cfg.default_quota,
            "max_file_bytes": files.cfg.max_file_bytes,
            "free_bytes": free_bytes(&files.data_dir),
            "min_free_bytes": files.cfg.min_free_bytes,
        }),
    ))
}

/// 管理员用户列表里的文件空间。
pub fn files_storage_json(c: &Connection, uid: &str, default: i64) -> ApiResult<Value> {
    let (used, count) = files_used(c, uid)?;
    let (quota, custom) = files_quota(c, uid, default)?;
    Ok(json!({ "used_bytes": used, "count": count, "quota_bytes": quota, "custom": custom }))
}

fn mb(n: i64) -> String {
    let v = n as f64 / 1024.0 / 1024.0;
    if v >= 1024.0 {
        format!("{:.1} GB", v / 1024.0)
    } else {
        format!("{v:.0} MB")
    }
}

// ───────────────────────────── 预占空间 ─────────────────────────────

/// 检查空间与并发并预占 `want` 字节；`want` 为 None 时（转存、大小未知）预占剩余可用量。
fn reserve(st: &St, uid: &str, used: i64, quota: i64, want: Option<i64>) -> ApiResult<Reservation> {
    let files = &st.files.0;
    let mut m = files.reserved.lock().unwrap();
    let list = m.entry(uid.to_string()).or_default();
    if list.len() >= MAX_ACTIVE_PER_USER {
        return Err(ApiError::new(
            429,
            "too_many_transfers",
            format!("同时最多进行 {MAX_ACTIVE_PER_USER} 个上传或转存，请稍后再试"),
        ));
    }
    let pending: i64 = list.iter().sum();
    let left = quota - used - pending;
    let bytes = match want {
        Some(n) => {
            if n > left {
                return Err(ApiError::new(
                    413,
                    "quota_exceeded",
                    format!(
                        "文件空间不够（已用 {}，共 {}）。删除不用的文件，或联系管理员扩容",
                        mb(used + pending),
                        mb(quota)
                    ),
                ));
            }
            n
        }
        None => {
            if left <= 0 {
                return Err(ApiError::new(
                    413,
                    "quota_exceeded",
                    format!("文件空间已用完（共 {}）", mb(quota)),
                ));
            }
            left.min(files.cfg.max_file_bytes)
        }
    };
    list.push(bytes);
    drop(m);
    Ok(Reservation {
        files: st.files.clone(),
        uid: uid.to_string(),
        bytes,
    })
}

fn check_disk(st: &St, incoming: i64) -> ApiResult<()> {
    let files = &st.files.0;
    // 临时文件总在本地；本地后端还要再放一份（改名，不额外占用）
    if let Some(free) = free_bytes(&files.data_dir) {
        if free < files.cfg.min_free_bytes + incoming.max(0) as u64 {
            return Err(ApiError::new(
                507,
                "insufficient_storage",
                "服务器磁盘空间不足，暂时不能接收文件。请联系管理员",
            ));
        }
    }
    Ok(())
}

// ───────────────────────────── 接收数据 ─────────────────────────────

struct Received {
    tmp: PathBuf,
    size: i64,
    sha256: String,
    head: Vec<u8>,
}

/// 把字节流写入临时文件，超过 `limit` 立即停止。
async fn receive<S, E>(
    st: &St,
    mut stream: S,
    limit: i64,
    progress_id: Option<(&str, Option<i64>)>,
) -> Result<Received, ApiError>
where
    S: futures_util::Stream<Item = Result<bytes::Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    let files = &st.files.0;
    tokio::fs::create_dir_all(&files.tmp_dir).await?;
    let tmp = files.tmp_dir.join(crate::ulid::ulid());
    let mut f = tokio::fs::File::create(&tmp).await?;
    let mut hasher = Sha256::new();
    let mut size: i64 = 0;
    let mut head = Vec::with_capacity(512);
    let mut last_report = 0i64;
    let result: Result<(), ApiError> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk
                .map_err(|e| ApiError::new(400, "transfer_failed", format!("接收中断：{e}")))?;
            size += chunk.len() as i64;
            if size > limit {
                return Err(ApiError::new(
                    413,
                    "file_too_large",
                    format!("文件超过上限（{}）", mb(limit)),
                ));
            }
            if head.len() < 512 {
                let take = (512 - head.len()).min(chunk.len());
                head.extend_from_slice(&chunk[..take]);
            }
            if let Some((id, _)) = progress_id {
                if files.is_cancelled(id) {
                    return Err(ApiError::new(409, "cancelled", "转存已取消"));
                }
            }
            hasher.update(&chunk);
            f.write_all(&chunk).await?;
            if let Some((id, total)) = progress_id {
                if size - last_report >= 256 * 1024 {
                    files.set_progress(id, size, total);
                    last_report = size;
                }
            }
        }
        f.flush().await?;
        f.sync_all().await?;
        Ok(())
    }
    .await;
    drop(f);
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    let sha256 = crate::objstore::hex(&hasher.finalize());
    Ok(Received {
        tmp,
        size,
        sha256,
        head,
    })
}

fn object_key(uid: &str, id: &str) -> String {
    format!("u/{uid}/{id}")
}

// ───────────────────────────── 接口 ─────────────────────────────

// 文件视图和空间统计共用分类规则。需求附件只计入用量，不进入文件视图。
const FILE_CATEGORY: &str = "CASE
    WHEN parent_id LIKE 'req:%' THEN 'attachments'
    WHEN mime LIKE 'image/%' THEN 'image'
    WHEN mime LIKE 'audio/%' THEN 'audio'
    WHEN mime LIKE 'video/%' THEN 'video'
    WHEN mime LIKE 'text/%' OR mime LIKE 'application/vnd.openxmlformats-officedocument.%'
      OR mime IN ('application/pdf','application/msword','application/vnd.ms-excel',
         'application/vnd.ms-powerpoint','application/json','application/xml','application/yaml',
         'application/toml','application/epub+zip') THEN 'document'
    ELSE 'other' END";

/// `GET /files?parent_id=&path=&q=&file=`：列出某个文件夹（默认根目录），或按名称搜索全部文件。
pub async fn list_files(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let parent = q_first(&q, "parent_id")
        .filter(|s| !s.is_empty())
        .map(String::from);
    let path = q_first(&q, "path").map(String::from);
    let search = q_first(&q, "q")
        .map(|s| js_trim(s).to_string())
        .filter(|s| !s.is_empty());
    let view = q_first(&q, "view").map(String::from);
    let focus = q_first(&q, "file").map(String::from);
    let offset = q_first(&q, "offset")
        .map(str::parse::<u32>)
        .transpose()
        .map_err(|_| bad_request("offset 无效"))?
        .unwrap_or_default();
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let folder = match (&focus, &parent, &path) {
                (Some(id), None, None) if search.is_none() && view.is_none() => {
                    let file = must_get(c, &uid, id)?;
                    if file.kind != "file" || file.parent_id.as_deref().is_some_and(|p| p.starts_with("req:")) {
                        return Err(not_found("文件不存在"));
                    }
                    file.parent_id
                }
                (Some(_), _, _) => return Err(bad_request("无效数据")),
                (_, Some(p), _) => Some(must_folder(c, &uid, p)?.id),
                (_, None, Some(p)) => resolve_path(c, &uid, p, false)?,
                (_, None, None) => None,
            };
            let mut more = false;
            let rows: Vec<FileRow> = if let Some(view) = view.as_deref() {
                let order = match view {
                    "largest" => "size DESC, id DESC",
                    "recent" | "document" | "image" | "audio" | "video" | "other" => "updated_at DESC, id DESC",
                    _ => return Err(bad_request("view 无效")),
                };
                let all = matches!(view, "largest" | "recent");
                let mut stmt = c.prepare(&format!(
                    "SELECT {COLS} FROM files WHERE user_id = ? AND kind = 'file'
                     AND status = 'ready' AND (parent_id IS NULL OR parent_id NOT LIKE 'req:%')
                     AND (? OR ({FILE_CATEGORY}) = ?) AND instr(lower(name), lower(?)) > 0
                     ORDER BY {order} LIMIT 101 OFFSET ?"
                ))?;
                let mut rows = stmt
                    .query_map(params![uid, all, view, search.as_deref().unwrap_or(""), offset], row_of)?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                more = rows.len() > 100;
                rows.truncate(100);
                rows
            } else if let Some(s) = &search {
                let like = format!(
                    "%{}%",
                    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
                );
                let mut stmt = c.prepare(&format!(
                    "SELECT {COLS} FROM files WHERE user_id = ? AND name LIKE ? ESCAPE '\\' AND (parent_id IS NULL OR parent_id NOT LIKE 'req:%') ORDER BY kind DESC, updated_at DESC LIMIT 200"
                ))?;
                stmt.query_map(params![uid, like], row_of)?
                    .collect::<rusqlite::Result<_>>()?
            } else {
                let mut stmt = c.prepare(&format!(
                    "SELECT {COLS} FROM files WHERE user_id = ? AND IFNULL(parent_id, '') = IFNULL(?, '') ORDER BY kind DESC, name COLLATE NOCASE"
                ))?;
                stmt.query_map(params![uid, folder], row_of)?
                    .collect::<rusqlite::Result<_>>()?
            };
            Ok(json!({
                "folder": folder,
                "more": more,
                "path": breadcrumb(c, &uid, folder.as_deref())?,
                "items": rows.iter().map(|f| file_json(&st2, f, lang)).collect::<Vec<_>>(),
                "usage": usage_json(c, &st2, &uid)?,
            }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `GET /files/usage`
pub async fn files_usage(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let mut usage = usage_json(c, &st2, &uid)?;
            let mut stmt = c.prepare(&format!(
                "SELECT {FILE_CATEGORY} AS category, COUNT(*), SUM(size)
             FROM files WHERE user_id = ? AND kind = 'file' AND status = 'ready'
             GROUP BY category ORDER BY SUM(size) DESC, category"
            ))?;
            let categories = stmt
                .query_map([uid], |row| {
                    Ok(json!({
                        "category": row.get::<_, String>(0)?,
                        "count": row.get::<_, i64>(1)?,
                        "bytes": row.get::<_, i64>(2)?,
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            usage["categories"] = json!(categories);
            Ok(usage)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /files/folders {name, parent_id?}`
pub async fn create_folder(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = opt_str(&b, "name", MAX_NAME)?
        .map(|s| js_trim(&s).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("name 不能为空"))?;
    let name = clean_name(&name, "新建文件夹");
    let parent = opt_str(&b, "parent_id", 64)?.filter(|s| !s.is_empty());
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            if let Some(p) = &parent {
                must_folder(c, &uid, p)?;
            }
            if depth_of(c, &uid, parent.as_deref())? >= MAX_DEPTH {
                return Err(bad_request("文件夹层级过深"));
            }
            let f = insert_folder(c, &uid, parent.as_deref(), &name)?;
            Ok(file_json(&st2, &f, lang))
        })
        .await?;
    Ok(ok_json(201, &v))
}

/// 上传与转存共用：确定目标文件夹（`parent_id` 或 `folder` 路径，路径不存在时创建）。
fn target_folder(
    c: &Connection,
    uid: &str,
    parent: Option<&str>,
    folder: Option<&str>,
) -> ApiResult<Option<String>> {
    match (parent, folder) {
        (Some(p), _) => Ok(Some(must_folder(c, uid, p)?.id)),
        (None, Some(path)) => resolve_path(c, uid, path, true),
        (None, None) => Ok(None),
    }
}

/// `POST /files/upload?name=&parent_id=&folder=`：请求体为文件内容。
pub async fn upload_file(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let q = parse_query(raw.as_deref());
    let backend = destination(&st.files.0.cfg, &uid, q_first(&q, "node"))?;
    let name = q_first(&q, "name")
        .map(|s| js_trim(s).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("缺少文件名（?name=）"))?;
    let name = clean_name(&name, "未命名");
    let parent = q_first(&q, "parent_id")
        .filter(|s| !s.is_empty())
        .map(String::from);
    let folder = q_first(&q, "folder")
        .filter(|s| !s.is_empty())
        .map(String::from);
    // 需求附件：只有需求作者能上传，文件挂在 `req:<id>` 下
    let req_id = q_first(&q, "req_id")
        .filter(|s| !s.is_empty())
        .map(String::from);
    let len = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<i64>().ok())
        .ok_or_else(|| ApiError::new(411, "length_required", "上传必须带 Content-Length"))?;
    let max = st.files.0.cfg.max_file_bytes;
    if len > max {
        return Err(ApiError::new(
            413,
            "file_too_large",
            format!("单个文件最大 {}", mb(max)),
        ));
    }
    let default_quota = st.files.0.cfg.default_quota;
    let (u2, p2, f2, r2) = (uid.clone(), parent.clone(), folder.clone(), req_id.clone());
    let (target, used, quota) = st
        .db
        .run(move |c| {
            let target = match &r2 {
                Some(r) => {
                    crate::requirements::check_attachment_slot(c, &u2, r)?;
                    Some(req_parent(r))
                }
                None => target_folder(c, &u2, p2.as_deref(), f2.as_deref())?,
            };
            let (used, _) = files_used(c, &u2)?;
            let (quota, _) = files_quota(c, &u2, default_quota)?;
            Ok((target, used, quota))
        })
        .await?;
    let _reservation = reserve(&st, &uid, used, quota, Some(len))?;
    check_disk(&st, len)?;
    let got = receive(&st, body.into_data_stream(), len, None).await?;
    if got.size != len {
        let _ = tokio::fs::remove_file(&got.tmp).await;
        return Err(ApiError::new(
            400,
            "transfer_failed",
            "收到的内容与声明的大小不一致",
        ));
    }
    let row = finish_store(&st, &uid, target, &name, got, backend).await?;
    Ok(ok_json(201, &file_json(&st, &row, lang)))
}

/// 把收好的临时文件放进存储后端并写入记录。
async fn finish_store(
    st: &St,
    uid: &str,
    parent: Option<String>,
    name: &str,
    got: Received,
    backend: BackendKind,
) -> ApiResult<FileRow> {
    let id = crate::ulid::ulid();
    let key = object_key(uid, &id);
    let mime = guess_mime(name, &got.head);
    st.files
        .0
        .store
        .store(&backend, &key, &got.tmp, got.size as u64, &mime)
        .await
        .map_err(|e| {
            tracing::error!("保存文件失败：{e}");
            ApiError::new(502, "storage_failed", "保存到文件存储失败，请稍后重试")
        })?;
    let t = now_iso();
    let mut row = FileRow {
        id,
        user_id: uid.to_string(),
        parent_id: parent,
        kind: "file".into(),
        name: name.to_string(),
        size: got.size,
        mime: Some(mime),
        sha256: Some(got.sha256),
        backend: Some(backend.as_str().into()),
        object_key: Some(key.clone()),
        status: "ready".into(),
        source_url: None,
        created_at: t.clone(),
        updated_at: t,
        ..Default::default()
    };
    let r2 = row.clone();
    let res = st
        .db
        .run(move |c| {
            // 文件夹可能在上传期间被删掉，这时放到根目录；需求被删掉时放弃这次上传
            let mut r = r2;
            if let Some(p) = r.parent_id.clone() {
                if let Some(req) = p.strip_prefix(REQ_PARENT_PREFIX) {
                    crate::requirements::check_attachment_slot(c, &r.user_id, req)?;
                } else if get_file(c, &r.user_id, &p)?.is_none() {
                    r.parent_id = None;
                }
            }
            r.name = unique_name(c, &r.user_id, r.parent_id.as_deref(), &r.name, None)?;
            insert_row(c, &r)?;
            Ok(r)
        })
        .await;
    match res {
        Ok(r) => {
            row = r;
            Ok(row)
        }
        Err(e) => {
            let _ = st.files.0.store.delete(backend.as_str(), &key).await;
            Err(e)
        }
    }
}

/// `POST /files/import {url, parent_id?, folder?, name?}`：后台转存，立即返回 202 和 importing 状态的记录。
pub async fn import_file(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let backend = destination(&st.files.0.cfg, &uid, opt_str(&b, "node", 32)?.as_deref())?;
    let url = opt_str(&b, "url", 4000)?
        .map(|s| js_trim(&s).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("url 不能为空"))?;
    let parsed = url::Url::parse(&url).map_err(|_| bad_request("url 不是有效的链接"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(bad_request("只能转存 http(s) 链接"));
    }
    // 先做一次地址检查，明显的内网地址直接拒绝（真正的检查在下载时逐跳进行）
    if let Err(e) = st.files.0.fetcher.check(&url) {
        if e.is_blocked() {
            return Err(ApiError::new(
                400,
                "blocked_url",
                format!("不能转存这个地址：{e}"),
            ));
        }
    }
    let name = opt_str(&b, "name", MAX_NAME)?
        .map(|s| js_trim(&s).to_string())
        .filter(|s| !s.is_empty());
    let parent = opt_str(&b, "parent_id", 64)?.filter(|s| !s.is_empty());
    let folder = opt_str(&b, "folder", 1000)?.filter(|s| !s.is_empty());
    if !st.files.0.import_limiter.try_take(&uid) {
        return Err(ApiError::new(429, "rate_limited", "转存太频繁，请稍后再试"));
    }
    let default_quota = st.files.0.cfg.default_quota;
    let (u2, p2, f2) = (uid.clone(), parent.clone(), folder.clone());
    let (target, used, quota) = st
        .db
        .run(move |c| {
            let target = target_folder(c, &u2, p2.as_deref(), f2.as_deref())?;
            let (used, _) = files_used(c, &u2)?;
            let (quota, _) = files_quota(c, &u2, default_quota)?;
            Ok((target, used, quota))
        })
        .await?;
    let reservation = reserve(&st, &uid, used, quota, None)?;
    check_disk(&st, 0)?;
    let display = name
        .clone()
        .map(|n| clean_name(&n, "未命名"))
        .unwrap_or_else(|| name_from_url(&parsed));
    let t = now_iso();
    let row = FileRow {
        id: crate::ulid::ulid(),
        user_id: uid.clone(),
        parent_id: target,
        kind: "file".into(),
        name: display,
        status: "importing".into(),
        backend: Some(backend.as_str().into()),
        source_url: Some(url.clone()),
        created_at: t.clone(),
        updated_at: t,
        ..Default::default()
    };
    let r2 = row.clone();
    let row = st
        .db
        .run(move |c| {
            let mut r = r2;
            r.name = unique_name(c, &r.user_id, r.parent_id.as_deref(), &r.name, None)?;
            insert_row(c, &r)?;
            Ok(r)
        })
        .await?;
    st.files.0.set_progress(&row.id, 0, None);
    let (st2, id) = (st.clone(), row.id.clone());
    let keep_name = name.is_some();
    tokio::spawn(async move {
        run_import(st2, uid, id, url, keep_name, reservation, backend).await;
    });
    Ok(ok_json(202, &file_json(&st, &row, lang)))
}

fn name_from_url(u: &url::Url) -> String {
    let seg = u
        .path_segments()
        .and_then(|mut s| s.next_back().map(String::from))
        .filter(|s| !s.is_empty())
        .map(|s| {
            percent_encoding::percent_decode_str(&s)
                .decode_utf8_lossy()
                .into_owned()
        });
    clean_name(
        &seg.unwrap_or_default(),
        u.host_str().unwrap_or("下载的文件"),
    )
}

/// Content-Disposition 里的文件名（优先 filename*）。
fn disposition_name(v: &str) -> Option<String> {
    let mut plain = None;
    for part in v.split(';') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("filename*=") {
            let rest = rest.trim_matches('"');
            let enc = rest.splitn(3, '\'').nth(2).unwrap_or(rest);
            let s = percent_encoding::percent_decode_str(enc)
                .decode_utf8_lossy()
                .into_owned();
            if !s.is_empty() {
                return Some(s);
            }
        } else if let Some(rest) = part.strip_prefix("filename=") {
            plain = Some(rest.trim_matches('"').to_string());
        }
    }
    plain.filter(|s| !s.is_empty())
}

async fn run_import(
    st: St,
    uid: String,
    id: String,
    url: String,
    keep_name: bool,
    reservation: Reservation,
    backend: BackendKind,
) {
    let files = st.files.clone();
    let _permit = files.0.import_gate.acquire().await;
    let limit = reservation.bytes;
    let result: Result<(Received, Option<String>), String> = async {
        if files.0.is_cancelled(&id) {
            return Err("转存已取消".to_string());
        }
        let fut = async {
            let (_final_url, res) = files
                .0
                .fetcher
                .open(&url, &[("accept", "*/*")])
                .await
                .map_err(|e| {
                    tracing::info!("转存 {id} 连接失败：{e}");
                    match e {
                        crate::netguard::FetchError::Blocked(_) => {
                            "这个地址不允许转存（内网或保留地址）".to_string()
                        }
                        crate::netguard::FetchError::Timeout => "连接对方服务器超时".to_string(),
                        crate::netguard::FetchError::TooManyRedirects(n) => {
                            format!("跳转次数超过 {n} 次")
                        }
                        crate::netguard::FetchError::Other(_) => {
                            "无法连接对方服务器，请确认链接能直接打开".to_string()
                        }
                    }
                })?;
            let status = res.status().as_u16();
            if !(200..300).contains(&status) {
                return Err(format!("对方返回 HTTP {status}"));
            }
            let total = res.content_length().map(|n| n as i64);
            if let Some(n) = total {
                if n > limit {
                    return Err(if n > files.0.cfg.max_file_bytes {
                        format!(
                            "文件 {} 超过单个文件上限（{}）",
                            mb(n),
                            mb(files.0.cfg.max_file_bytes)
                        )
                    } else {
                        format!("文件 {} 超过剩余空间（{}）", mb(n), mb(limit))
                    });
                }
            }
            let suggested = res
                .headers()
                .get(reqwest::header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok())
                .and_then(disposition_name);
            let stream = res
                .bytes_stream()
                .map(|r| r.map_err(|e| SafeFetcher::body_error(&e)));
            let got = receive(&st, Box::pin(stream), limit, Some((&id, total)))
                .await
                .map_err(|e| {
                    tracing::info!("转存 {id} 接收失败：{}", e.message);
                    if e.code == "transfer_failed" {
                        "下载中断，请重试".to_string()
                    } else {
                        e.message.clone()
                    }
                })?;
            Ok((got, suggested))
        };
        match tokio::time::timeout(files.0.cfg.import_timeout, fut).await {
            Ok(r) => r,
            Err(_) => Err("下载超时".into()),
        }
    }
    .await;
    let outcome: Result<(), String> = async {
        let (got, suggested) = result?;
        let key = object_key(&uid, &id);
        let mime = {
            let current_name = st
                .db
                .run({
                    let (u, i) = (uid.clone(), id.clone());
                    move |c| Ok(get_file(c, &u, &i)?.map(|f| f.name))
                })
                .await
                .map_err(|e| e.message.clone())?;
            guess_mime(current_name.as_deref().unwrap_or(""), &got.head)
        };
        files
            .0
            .store
            .store(&backend, &key, &got.tmp, got.size as u64, &mime)
            .await
            .map_err(|e| {
                tracing::error!("转存 {id} 保存失败：{e}");
                "保存到文件存储失败，请稍后重试".to_string()
            })?;
        let (u, i, k, b) = (uid.clone(), id.clone(), key.clone(), backend.as_str().to_string());
        let sha = got.sha256.clone();
        let size = got.size;
        let mime2 = mime.clone();
        let updated = st
            .db
            .run(move |c| {
                let Some(f) = get_file(c, &u, &i)? else {
                    return Ok(false);
                };
                if f.status != "importing" {
                    return Ok(false);
                }
                let mut name = f.name.clone();
                if !keep_name {
                    if let Some(s) = suggested {
                        name = unique_name(c, &u, f.parent_id.as_deref(), &clean_name(&s, &f.name), Some(&i))?;
                    }
                }
                let n = c.execute(
                    "UPDATE files SET status = 'ready', size = ?, mime = ?, sha256 = ?, backend = ?, object_key = ?, name = ?, error = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'importing'",
                    params![size, mime2, sha, b, k, name, now_iso(), i, u],
                )?;
                Ok(n == 1)
            })
            .await
            .map_err(|e| e.message.clone())?;
        if !updated {
            // 转存期间被删除了
            let _ = files.0.store.delete(backend.as_str(), &key).await;
        }
        Ok(())
    }
    .await;
    if let Err(e) = outcome {
        tracing::info!("转存失败（{id}）：{e}");
        let (u, i) = (uid.clone(), id.clone());
        let msg = truncate(&e, 300).to_string();
        let _ = st
            .db
            .run(move |c| {
                c.execute(
                    "UPDATE files SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'importing'",
                    params![msg, now_iso(), i, u],
                )?;
                Ok(())
            })
            .await;
    }
    files.0.clear_progress(&id);
    files.0.forget_cancel(&id);
    drop(reservation);
}

/// `GET /files/:id`
pub async fn get_file_info(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let f = must_get(c, &uid, &id)?;
            let mut v = file_json(&st2, &f, lang);
            v["path"] = json!(breadcrumb(c, &uid, f.parent_id.as_deref())?);
            Ok(v)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `PATCH /files/:id {name?, parent_id?}`：改名、移动（parent_id 为 null 移到根目录）。
pub async fn patch_file(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = opt_str(&b, "name", MAX_NAME)?.map(|s| js_trim(&s).to_string());
    if name.as_deref() == Some("") {
        return Err(bad_request("name 不能为空"));
    }
    let move_to: Option<Option<String>> = match b.get("parent_id") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) if s.is_empty() => Some(None),
        Some(Value::String(s)) if s.len() <= 64 => Some(Some(s.clone())),
        Some(_) => return Err(bad_request("parent_id 无效")),
    };
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let f = must_get(c, &uid, &id)?;
            let mut parent = f.parent_id.clone();
            if let Some(target) = move_to {
                if let Some(t) = &target {
                    must_folder(c, &uid, t)?;
                    if f.kind == "folder" {
                        // 不能移到自己或自己的子文件夹里
                        let chain = breadcrumb(c, &uid, Some(t))?;
                        if chain.iter().any(|x| x["id"] == json!(f.id)) {
                            return Err(bad_request("不能把文件夹移到它自己里面"));
                        }
                        let below = max_subtree_depth(c, &uid, &f.id)?;
                        if chain.len() + 1 + below > MAX_DEPTH {
                            return Err(bad_request("文件夹层级过深"));
                        }
                    }
                }
                parent = target;
            }
            let wanted = name
                .as_deref()
                .map(|n| clean_name(n, &f.name))
                .unwrap_or_else(|| f.name.clone());
            let final_name = unique_name(c, &uid, parent.as_deref(), &wanted, Some(&f.id))?;
            c.execute(
                "UPDATE files SET name = ?, parent_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                params![final_name, parent, now_iso(), f.id, uid],
            )?;
            let f = must_get(c, &uid, &f.id)?;
            Ok(file_json(&st2, &f, lang))
        })
        .await?;
    Ok(ok_json(200, &v))
}

fn max_subtree_depth(c: &Connection, uid: &str, id: &str) -> ApiResult<usize> {
    Ok(c.query_row(
        "WITH RECURSIVE t(id, d) AS (
           SELECT id, 1 FROM files WHERE parent_id = ?1 AND user_id = ?2 AND kind = 'folder'
           UNION ALL SELECT f.id, t.d + 1 FROM files f JOIN t ON f.parent_id = t.id
             WHERE f.user_id = ?2 AND f.kind = 'folder' AND t.d < 64
         ) SELECT IFNULL(MAX(d), 0) FROM t",
        params![id, uid],
        |r| r.get::<_, i64>(0),
    )? as usize)
}

/// `DELETE /files/:id`：删除文件，或删除文件夹及其中全部内容。
pub async fn delete_file(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let importing = st
        .db
        .run(move |conn| {
            let tx = conn.transaction()?;
            let f = must_get(&tx, &uid, &id)?;
            let mut all = descendants(&tx, &uid, &f.id)?;
            all.push(f);
            for r in &all {
                tx.execute(
                    "DELETE FROM files WHERE id = ? AND user_id = ?",
                    params![r.id, uid],
                )?;
            }
            tx.commit()?;
            let importing: Vec<String> = all
                .iter()
                .filter(|r| r.status == "importing")
                .map(|r| r.id.clone())
                .collect();
            Ok(importing)
        })
        .await?;
    for id in &importing {
        st.files.0.cancel(id);
    }
    st.files.0.cleanup.notify_one();
    Ok(no_content())
}

fn disposition(kind: &str, name: &str) -> String {
    // 只含 ASCII 的后备文件名，给不认 filename* 的客户端
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!(
        "{kind}; filename=\"{ascii}\"; filename*=UTF-8''{}",
        percent_encoding::utf8_percent_encode(name, URI_COMPONENT)
    )
}

/// `GET /files/:id/download?exp=&sig=&inline=1`：签名地址或 read 令牌。
pub async fn download_file(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let q = parse_query(raw.as_deref());
    let (exp, sig) = (q_first(&q, "exp"), q_first(&q, "sig"));
    let inline = q_first(&q, "inline") == Some("1");
    let job = q_first(&q, "job");
    let mut row = None;
    if exp.is_some() && sig.is_some() {
        let fid = id.clone();
        if let Some(r) = st.db.run(move |c| get_file_unscoped(c, &fid)).await? {
            if verify_attachment_sig(
                &st.config.signing_secret,
                &r.user_id,
                &job.map(|job| format!("work-file:{job}:{id}"))
                    .unwrap_or_else(|| sig_id(&id)),
                exp,
                sig,
            ) {
                if let Some(job) = job {
                    let job = job.to_owned();
                    let uid = r.user_id.clone();
                    let source = id.clone();
                    if !st
                        .db
                        .run(move |c| crate::personal::authorizes(c, &uid, &job, &source))
                        .await?
                    {
                        return Err(not_found("文件不存在"));
                    }
                }
                row = Some(r);
            }
        }
    }
    if row.is_none() {
        let uid = authenticate(&st, &headers, "read").await?.user.id;
        let fid = id.clone();
        row = st.db.run(move |c| get_file(c, &uid, &fid)).await?;
    }
    let Some(f) = row else {
        return Err(not_found("文件不存在"));
    };
    if f.kind != "file" {
        return Err(bad_request("文件夹不能下载"));
    }
    if f.status != "ready" {
        return Err(ApiError::new(409, "not_ready", "文件还没有准备好"));
    }
    let mime = f
        .mime
        .clone()
        .unwrap_or_else(|| "application/octet-stream".into());
    let (kind, content_type) = match preview_of(&mime) {
        Some((cat, ct)) if inline => ("inline", (cat, ct)),
        Some((cat, _)) => ("attachment", (cat, safe_download_type(&mime))),
        None => ("attachment", ("", safe_download_type(&mime))),
    };
    let (cat, content_type) = content_type;
    let disp = disposition(kind, &f.name);
    let backend = f.backend.clone().unwrap_or_default();
    let key = f.object_key.clone().unwrap_or_default();
    if backend != "local" {
        let s3 = st
            .files
            .0
            .store
            .remote(&backend)
            .map_err(|e| ApiError::new(503, "storage_unavailable", e))?;
        if !s3.cfg.proxy_download && job.is_none() {
            let url = s3.presign_get(&key, &content_type, &disp, &crate::objstore::amz_now());
            let mut res = StatusCode::FOUND.into_response();
            let h = res.headers_mut();
            h.insert(
                header::LOCATION,
                HeaderValue::from_str(&url).map_err(ApiError::internal)?,
            );
            h.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            h.insert(
                header::REFERRER_POLICY,
                HeaderValue::from_static("no-referrer"),
            );
            return Ok(res);
        }
        let range = headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|r| parse_range(r, f.size as u64));
        let upstream = s3.get_range(&key, range).await.map_err(|e| {
            tracing::error!("读取对象失败：{e}");
            ApiError::new(502, "storage_failed", "文件存储暂时无法读取，请稍后重试")
        })?;
        let partial = upstream.status() == StatusCode::PARTIAL_CONTENT;
        let len = upstream.content_length();
        let content_range = if partial {
            let expected = range.map(|(start, end)| format!("bytes {start}-{end}/{}", f.size));
            Some(
                upstream
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .filter(|v| expected.as_deref().is_some_and(|s| *v == s))
                    .cloned()
                    .ok_or_else(|| {
                        ApiError::new(502, "storage_failed", "存储返回的文件范围无效")
                    })?,
            )
        } else {
            None
        };
        let total = f.size as u64;
        let (start, limit) = range
            .filter(|_| partial)
            .map(|(start, end)| (start, end + 1))
            .unwrap_or((0, total));
        let body = Body::from_stream(
            s3.clone()
                .download_stream(key, upstream, start, limit, total),
        );
        let mut res = Response::new(body);
        set_file_headers(res.headers_mut(), &content_type, &disp, cat, len);
        if let Some(value) = content_range {
            *res.status_mut() = StatusCode::PARTIAL_CONTENT;
            res.headers_mut().insert(header::CONTENT_RANGE, value);
        }
        return Ok(res);
    }
    let path = st.files.0.store.local_path(&key);
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return Err(not_found("文件内容缺失"));
    };
    let total = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    // 单段 Range（音视频拖动进度）
    if let Some((start, end)) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| parse_range(r, total))
    {
        use tokio::io::{AsyncReadExt, AsyncSeekExt};
        file.seek(std::io::SeekFrom::Start(start)).await?;
        let len = end - start + 1;
        let body = Body::from_stream(tokio_util::io::ReaderStream::new(file.take(len)));
        let mut res = Response::new(body);
        *res.status_mut() = StatusCode::PARTIAL_CONTENT;
        set_file_headers(res.headers_mut(), &content_type, &disp, cat, Some(len));
        res.headers_mut().insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {start}-{end}/{total}"))
                .map_err(ApiError::internal)?,
        );
        return Ok(res);
    }
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(file));
    let mut res = Response::new(body);
    set_file_headers(res.headers_mut(), &content_type, &disp, cat, Some(total));
    Ok(res)
}

/// 下载时的类型：可能被浏览器当成网页或脚本执行的类型一律换成 octet-stream。
fn safe_download_type(mime: &str) -> String {
    let m = mime.to_ascii_lowercase();
    if m.contains("html") || m.contains("svg") || m.contains("javascript") || m.contains("xml") {
        "application/octet-stream".into()
    } else {
        m
    }
}

fn set_file_headers(
    h: &mut HeaderMap,
    content_type: &str,
    disp: &str,
    cat: &str,
    len: Option<u64>,
) {
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(content_type)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    if let Some(n) = len {
        h.insert(header::CONTENT_LENGTH, HeaderValue::from(n));
    }
    if let Ok(v) = HeaderValue::from_str(disp) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    // PDF 需要浏览器内置阅读器，不能加 sandbox；其余一律沙箱、禁止任何子资源
    let csp = if cat == "pdf" {
        "default-src 'none'; object-src 'self'; plugin-types application/pdf"
    } else {
        "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"
    };
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(csp),
    );
}

fn parse_range(v: &str, total: u64) -> Option<(u64, u64)> {
    let r = v.trim().strip_prefix("bytes=")?;
    if r.contains(',') || total == 0 {
        return None;
    }
    let (a, b) = r.split_once('-')?;
    let (start, end) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: u64 = n.parse().ok()?;
            (total.saturating_sub(n), total - 1)
        }
        (s, "") => (s.parse().ok()?, total - 1),
        (s, e) => (s.parse().ok()?, e.parse::<u64>().ok()?.min(total - 1)),
    };
    (start <= end && start < total).then_some((start, end))
}

/// `GET /files/:id/text?max=`：按 UTF-8 读取文本文件（给 agent 用），最多 1 MB。
pub async fn file_text(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let max = q_first(&q, "max")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(200_000)
        .clamp(1, MAX_TEXT_BYTES);
    let f = st.db.run(move |c| must_get(c, &uid, &id)).await?;
    Ok(ok_json(200, &read_text(&st, &f, max).await?))
}

/// 按 UTF-8 读出文本文件的开头（最多 `max` 字节）。调用方负责权限检查。
pub async fn read_text(st: &St, f: &FileRow, max: usize) -> ApiResult<Value> {
    if f.kind != "file" || f.status != "ready" {
        return Err(ApiError::new(409, "not_ready", "文件还没有准备好"));
    }
    let mime = f.mime.clone().unwrap_or_default();
    if !is_text(&mime) {
        return Err(ApiError::new(
            415,
            "not_text",
            format!("这个文件不是文本（{mime}），请下载后查看"),
        ));
    }
    let key = f.object_key.clone().unwrap_or_default();
    let mut buf: Vec<u8> = Vec::with_capacity(max.min(f.size.max(0) as usize) + 4);
    let backend = f.backend.as_deref().unwrap_or_default();
    if backend != "local" {
        let s3 = st
            .files
            .0
            .store
            .remote(backend)
            .map_err(|e| ApiError::new(503, "storage_unavailable", e))?;
        let res = s3.get(&key).await.map_err(|e| {
            tracing::error!("读取对象失败：{e}");
            ApiError::new(502, "storage_failed", "文件存储暂时无法读取，请稍后重试")
        })?;
        let mut stream = res.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| {
                tracing::error!("读取对象失败：{e}");
                ApiError::new(502, "storage_failed", "文件存储暂时无法读取，请稍后重试")
            })?;
            buf.extend_from_slice(&chunk);
            if buf.len() > max {
                break;
            }
        }
    } else {
        use tokio::io::AsyncReadExt;
        let file = tokio::fs::File::open(st.files.0.store.local_path(&key))
            .await
            .map_err(|_| not_found("文件内容缺失"))?;
        file.take(max as u64 + 1).read_to_end(&mut buf).await?;
    }
    let truncated = buf.len() > max || (f.size as usize) > max;
    buf.truncate(max);
    let text = String::from_utf8_lossy(trim_utf8_tail(&buf)).into_owned();
    Ok(
        json!({ "id": f.id, "name": f.name, "mime": mime, "size": f.size, "text": text, "truncated": truncated }),
    )
}

/// 服务重启时中断的转存的失败原因（存库为中文，读出时按语言翻译）。
const RESTART_INTERRUPTED: &str = "服务重启，转存中断，请重新转存";

// 网络请求在事务外执行。删除是幂等的，断电或节点离线时保留队列，按原位置重试。
async fn cleanup_batch(st: &St) -> ApiResult<bool> {
    let pending = st
        .db
        .run(|c| {
            let mut stmt = c.prepare(
                "SELECT backend, object_key FROM file_deletions
             WHERE retry_at <= unixepoch() ORDER BY retry_at LIMIT 64",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    let more = pending.len() == 64;
    futures_util::stream::iter(pending)
        .for_each_concurrent(4, |(backend, key)| async move {
            let removed = matches!(
                tokio::time::timeout(
                    std::time::Duration::from_secs(15),
                    st.files.0.store.delete(&backend, &key)
                )
                .await,
                Ok(Ok(()))
            );
            let sql = if removed {
                "DELETE FROM file_deletions WHERE backend=? AND object_key=?"
            } else {
                "UPDATE file_deletions SET retry_at=unixepoch()+60 WHERE backend=? AND object_key=?"
            };
            let result = st
                .db
                .run(move |c| {
                    c.execute(sql, params![backend, key])?;
                    Ok(())
                })
                .await;
            if let Err(e) = result {
                tracing::warn!("更新文件清理队列失败：{e}");
            }
        })
        .await;
    Ok(more)
}

pub fn start_cleanup(st: &St) {
    let notify = st.files.0.cleanup.clone();
    let weak = Arc::downgrade(st);
    tokio::spawn(async move {
        while let Some(state) = weak.upgrade() {
            match cleanup_batch(&state).await {
                Ok(true) => continue,
                Ok(false) => (),
                Err(e) => tracing::warn!("读取文件清理队列失败：{e}"),
            }
            drop(state);
            let _ =
                tokio::time::timeout(std::time::Duration::from_secs(30), notify.notified()).await;
        }
    });
}

/// 启动时：上次没跑完的转存标为失败，清理临时目录。
pub fn recover(st: &St) {
    let r = st.db.get().and_then(|c| {
            // 上次未提交的目标对象现在可以清理。
            c.execute("UPDATE file_deletions SET retry_at=0 WHERE retry_at=?", [i64::MAX])?;
            Ok(c.execute(
                "UPDATE files SET status = 'failed', error = ?, updated_at = ? WHERE status = 'importing'",
                params![RESTART_INTERRUPTED, now_iso()],
            )?)
        });
    match r {
        Ok(n) if n > 0 => tracing::info!("{n} 个转存因服务重启中断，已标为失败"),
        Err(e) => tracing::warn!("恢复转存状态失败：{e}"),
        _ => {}
    }
    let dir = st.files.0.tmp_dir.clone();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert_eq!(clean_name("  a/b\\c\n.txt ", "x"), "a_b_c_.txt");
        assert_eq!(clean_name("..", "x"), "x");
        assert_eq!(clean_name("", "x"), "x");
    }

    #[test]
    fn mimes() {
        assert_eq!(guess_mime("a.pdf", b"%PDF-1.7"), "application/pdf");
        assert_eq!(guess_mime("a.bin", b"%PDF-1.7"), "application/pdf");
        assert_eq!(guess_mime("x.html", b"<html>"), "text/html");
        assert_eq!(guess_mime("notes", "中文内容".as_bytes()), "text/plain");
        assert_eq!(
            guess_mime("blob", &[0, 1, 2, 3]),
            "application/octet-stream"
        );
        // 截在多字节字符中间也算文本
        let s = "中文".as_bytes();
        assert_eq!(guess_mime("x", &s[..4]), "text/plain");
    }

    #[test]
    fn previews() {
        assert_eq!(preview_of("image/png").unwrap().0, "image");
        assert_eq!(
            preview_of("text/markdown").unwrap().1,
            "text/plain; charset=utf-8"
        );
        assert_eq!(
            preview_of("text/html").unwrap().1,
            "text/plain; charset=utf-8"
        );
        assert_eq!(
            preview_of("image/svg+xml").unwrap().1,
            "text/plain; charset=utf-8"
        );
        assert!(preview_of("application/zip").is_none());
        assert_eq!(safe_download_type("text/html"), "application/octet-stream");
        assert_eq!(
            safe_download_type("image/svg+xml"),
            "application/octet-stream"
        );
        assert_eq!(safe_download_type("application/zip"), "application/zip");
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_range("bytes=90-", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_range("bytes=50-500", 100), Some((50, 99)));
        assert_eq!(parse_range("bytes=100-", 100), None);
        assert_eq!(parse_range("bytes=0-1,5-6", 100), None);
    }

    #[test]
    fn dispositions() {
        assert_eq!(
            disposition_name("attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf"),
            Some("报告.pdf".into())
        );
        assert_eq!(
            disposition_name("attachment; filename=\"a b.zip\""),
            Some("a b.zip".into())
        );
        let d = disposition("attachment", "报告\".pdf");
        assert!(
            d.starts_with("attachment; filename=\"___.pdf\"; filename*=UTF-8''"),
            "{d}"
        );
    }
}
