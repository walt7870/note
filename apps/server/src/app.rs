//! HTTP 应用：路由、认证、CORS、错误处理、静态文件。逐项对应 Node 版 `app.ts`。
//!
//! 中间件顺序（由外到内）：CORS（覆盖包括 401/404/413/429 在内的全部 API 响应）→ 请求体大小检查 → 路由。
//! 认证在各处理函数开头执行，先于请求体解析，与 Node 版一致。

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{Path, RawQuery, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use serde_json::{Map, Value, json};
use std::net::SocketAddr;
use std::sync::{Arc, LazyLock};
use tokio::sync::Semaphore;

use crate::attachments::{
    AttachmentRow, MAX_ATTACHMENT_BYTES, MAX_PER_NOTE, attachment_path, count_for_note,
    detect_image_mime, find_existing, find_processed, get_attachment, get_attachment_unscoped,
    insert_attachment, remove_files, sanitize_name, sha256_hex, sign_attachment, storage_quota,
    storage_used, store_file, verify_attachment_sig,
};
use crate::auth::{AuthContext, RateLimiter, has_scope, verify_token};
use crate::classifier::{
    ClassifyFailure, ClassifyInput, SpaceBrief, describe_providers, load_classifier_config,
    pick_provider,
};
use crate::config::{Config, EnvSource};
use crate::db::DbRef;
use crate::enrich::Enricher;
use crate::errors::{ApiError, ApiResult, bad_request, bad_request_code, json_response, not_found};
use crate::jsutil::{js_number, js_trim, truncate, utf16_len};
use crate::mail::Mailer;
use crate::netguard::{PageFetcher, SafeFetchOptions, SafeFetcher, is_public_address};
use crate::share::{
    canonical_url, derive_share_title, detect_app, extract_first_url, is_http_url, normalize_url,
};
use crate::static_files::{URI_COMPONENT, serve_web};
use crate::store::{CreateNoteInput, ListParams, PatchInput, SourceInput, Store, validate_iso};
use crate::text::normalize_tags;
use crate::theme::{
    MAX_THEME_BYTES, PREFS_THEME_KEY, SITE_KEY, parse_json_bytes, parse_theme, put_setting,
    theme_view, validate_theme,
};
use crate::types::{APPS, KINDS, STATUSES, VISIBILITIES};
use crate::users::{prefs_view, put_user_setting};

/// 会话令牌的 scope：普通用户 read,usage,write，管理员另加 admin（docs/API.md「多用户与账号」）。
pub const MEMBER_SESSION_SCOPES: [&str; 3] = ["read", "usage", "write"];
pub const ADMIN_SESSION_SCOPES: [&str; 4] = ["read", "usage", "write", "admin"];
pub const SESSION_TTL_DAYS: i64 = 90;
/// 请求体上限：附件上限 + 256 KB 的 multipart 余量。
/// 请求体上限。改动时同步 deploy/openresty-location.conf 的 client_max_body_size（应相等）。
pub const BODY_LIMIT: usize = MAX_ATTACHMENT_BYTES + 256 * 1024;

pub struct AppState {
    pub(crate) messages: crate::personal::messages::Sessions,
    pub(crate) devices: crate::transfer::Devices,
    pub db: DbRef,
    pub config: Arc<Config>,
    pub store: Store,
    pub enricher: Enricher,
    /// 登录失败按 IP 限速
    pub limiter: Arc<RateLimiter>,
    /// 登录失败按账号（规范化后的邮箱，不论账号是否存在）限速
    pub account_limiter: Arc<RateLimiter>,
    /// 注册、找回密码、重发验证、验证、重置等公开接口按 IP 限速
    pub public_limiter: Arc<RateLimiter>,
    /// 公网分享链接按 IP 限速（打开、查看概况都计数）
    pub share_limiter: Arc<RateLimiter>,
    /// 每个收件邮箱的发信配额（超出后静默不发，响应不变）
    pub mail_limiter: Arc<RateLimiter>,
    pub mailer: Mailer,
    pub env: EnvSource,
    pub classifier_http: reqwest::Client,
    /// 同时进行的 scrypt 校验数（每次约 32 MB 内存）
    pub scrypt_gate: Semaphore,
    /// 图片处理（子进程，同一时间一个）
    pub media: crate::media::MediaWorker,
    /// 文件管理（存储后端、预占空间、转存）
    pub files: Arc<crate::files::AppFiles>,
    pub api_prefix: String,
    /// 密钥箱加密密钥（见 vaultkey.rs）
    pub vault: Arc<crate::vaultkey::VaultKey>,
}

pub type St = Arc<AppState>;

/// 构建应用所需的依赖；测试中可替换抓取函数、环境变量、限速器。
pub struct AppDeps {
    pub db: DbRef,
    pub config: Config,
    pub fetcher: Option<Arc<dyn PageFetcher>>,
    pub env: Option<EnvSource>,
    pub limiter: Option<Arc<RateLimiter>>,
    pub account_limiter: Option<Arc<RateLimiter>>,
    pub public_limiter: Option<Arc<RateLimiter>>,
    /// 不给时按 config.mail 构建
    pub mailer: Option<Mailer>,
    /// 文件转存用的抓取器；不给时只允许公网地址（测试中可放行本机地址）
    pub import_fetcher: Option<Arc<SafeFetcher>>,
}

impl AppDeps {
    pub fn new(db: DbRef, config: Config) -> Self {
        AppDeps {
            db,
            config,
            fetcher: None,
            env: None,
            limiter: None,
            account_limiter: None,
            public_limiter: None,
            mailer: None,
            import_fetcher: None,
        }
    }
}

// ---------- 输入校验小工具 ----------

pub(crate) type Obj = Map<String, Value>;

pub(crate) fn parse_json_obj(bytes: &[u8]) -> ApiResult<Obj> {
    let bytes = bytes
        .strip_prefix(b"\xEF\xBB\xBF".as_slice())
        .unwrap_or(bytes);
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Object(m)) => Ok(m),
        _ => Err(bad_request("请求体必须是 JSON 对象")),
    }
}

pub(crate) async fn read_bytes(body: Body) -> ApiResult<Bytes> {
    axum::body::to_bytes(body, BODY_LIMIT)
        .await
        .map_err(|_| ApiError::new(413, "payload_too_large", "请求体过大"))
}

pub(crate) async fn read_json(body: Body) -> ApiResult<Obj> {
    parse_json_obj(&read_bytes(body).await?)
}

pub(crate) fn present(o: &Obj, key: &str) -> Option<Value> {
    match o.get(key) {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.clone()),
    }
}

pub(crate) fn opt_str(o: &Obj, key: &str, max: usize) -> ApiResult<Option<String>> {
    match present(o, key) {
        None => Ok(None),
        Some(Value::String(s)) => {
            if utf16_len(&s) > max {
                return Err(bad_request(format!("{key} 过长（最多 {max} 字符）")));
            }
            Ok(Some(s))
        }
        Some(_) => Err(bad_request(format!("{key} 必须是字符串"))),
    }
}

/// 缺省为 None；null 或空串为 Some(None)。
fn opt_nullable_id(o: &Obj, key: &str) -> ApiResult<Option<Option<String>>> {
    match o.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(s)) if s.is_empty() => Ok(Some(None)),
        Some(Value::String(s)) if utf16_len(s) <= 64 => Ok(Some(Some(s.clone()))),
        Some(_) => Err(bad_request(format!("{key} 无效"))),
    }
}

fn opt_enum(o: &Obj, key: &str, list: &[&str]) -> ApiResult<Option<String>> {
    match present(o, key) {
        None => Ok(None),
        Some(Value::String(s)) if list.contains(&s.as_str()) => Ok(Some(s)),
        Some(_) => Err(bad_request(format!(
            "{key} 必须是 {} 之一",
            list.join(" / ")
        ))),
    }
}

pub(crate) fn opt_number(o: &Obj, key: &str) -> ApiResult<Option<f64>> {
    match present(o, key) {
        None => Ok(None),
        Some(Value::Number(n)) => Ok(n.as_f64()),
        Some(_) => Err(bad_request(format!("{key} 必须是数字"))),
    }
}

fn opt_tags(o: &Obj) -> ApiResult<Option<Vec<String>>> {
    match present(o, "tags") {
        None => Ok(None),
        Some(Value::Array(a)) => {
            let mut v = Vec::with_capacity(a.len());
            for t in a {
                match t {
                    Value::String(s) => v.push(s),
                    _ => return Err(bad_request("tags 必须是字符串数组")),
                }
            }
            Ok(Some(normalize_tags(&v)))
        }
        Some(_) => Err(bad_request("tags 必须是字符串数组")),
    }
}

pub(crate) fn trimmed_nonempty(v: Option<String>) -> Option<String> {
    v.map(|s| js_trim(&s).to_string()).filter(|s| !s.is_empty())
}

pub(crate) fn parse_query(raw: Option<&str>) -> Vec<(String, String)> {
    url::form_urlencoded::parse(raw.unwrap_or("").as_bytes())
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect()
}

/// 同名参数取第一个（与 Hono 的 `c.req.query()` 一致）。
pub(crate) fn q_first<'a>(q: &'a [(String, String)], key: &str) -> Option<&'a str> {
    q.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
}

fn q_nonempty(q: &[(String, String)], key: &str) -> Option<String> {
    q_first(q, key).filter(|v| !v.is_empty()).map(String::from)
}

/// 取客户端 IP：直连对端是本机或内网（即经过反向代理）时才信任 X-Real-IP / X-Forwarded-For。
pub fn client_ip(remote: Option<SocketAddr>, headers: &HeaderMap) -> String {
    let remote = remote
        .map(|a| a.ip().to_canonical().to_string())
        .unwrap_or_default();
    let trusted = remote.is_empty() || !is_public_address(&remote);
    if trusted {
        let h = |name: &str| {
            headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        };
        if let Some(real) = h("x-real-ip")
            .map(|s| js_trim(&s).to_string())
            .filter(|s| !s.is_empty())
        {
            return real;
        }
        if let Some(xff) = h("x-forwarded-for")
            .and_then(|s| s.split(',').next().map(|x| js_trim(x).to_string()))
            .filter(|s| !s.is_empty())
        {
            return xff;
        }
    }
    if remote.is_empty() {
        "unknown".into()
    } else {
        remote
    }
}

static BEARER: LazyLock<regex::Regex> =
    LazyLock::new(|| regex::Regex::new(r"(?i)^Bearer\s+(\S+)$").unwrap());

/// 认证：令牌有效、所属用户为 active，且具备 `need` scope（`any` 表示任意有效令牌）。
/// 返回的 AuthContext 带用户；后续所有数据访问都用 `auth.user.id` 限定范围。
pub(crate) async fn authenticate(
    st: &St,
    headers: &HeaderMap,
    need: &'static str,
) -> ApiResult<AuthContext> {
    let h = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = BEARER.captures(h).map(|c| c[1].to_string());
    let rec = match token {
        Some(t) => st.db.run(move |c| verify_token(c, &t)).await?,
        None => None,
    };
    let Some(rec) = rec else {
        return Err(ApiError::new(401, "unauthorized", "缺少或无效的访问令牌"));
    };
    if need != "any" && !has_scope(&rec.scopes, need) {
        return Err(ApiError::new(
            403,
            "forbidden",
            format!("该令牌没有 {need} 权限"),
        ));
    }
    Ok(rec)
}

pub(crate) fn ok_json(status: u16, v: &Value) -> Response {
    json_response(status, v)
}

pub(crate) fn no_content() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

fn api_not_found_response() -> Response {
    not_found("接口不存在").into_response()
}

async fn api_not_found() -> Response {
    api_not_found_response()
}

// ---------- 中间件 ----------

async fn cors_mw(State(st): State<St>, req: Request, next: Next) -> Response {
    let origin = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let ok = origin
        .as_ref()
        .filter(|o| {
            st.config.cors_origins.iter().any(|a| a == *o)
                || (o.as_str() == "https://work.niuwancheng.cn"
                    && ["/work/claim", "/work/result"]
                        .iter()
                        .any(|p| req.uri().path().ends_with(p)))
        })
        .cloned();
    if req.method() == Method::OPTIONS {
        let mut res = no_content();
        if let Some(o) = ok {
            let h = res.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&o) {
                h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
            }
            h.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, OPTIONS"),
            );
            h.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Authorization, Content-Type"),
            );
            h.insert(
                header::ACCESS_CONTROL_MAX_AGE,
                HeaderValue::from_static("86400"),
            );
            h.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
        return res;
    }
    let mut res = next.run(req).await;
    if let Some(o) = ok {
        if let Ok(v) = HeaderValue::from_str(&o) {
            res.headers_mut()
                .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, v);
            res.headers_mut()
                .append(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
    res
}

async fn body_limit_mw(req: Request, next: Next) -> Response {
    // 文件上传流式写盘，大小由 files::upload_file 按单个文件上限检查
    if req.uri().path().ends_with("/files/upload") {
        return next.run(req).await;
    }
    let declared = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());
    if declared.is_some_and(|n| n > BODY_LIMIT as u64) {
        return ApiError::new(413, "payload_too_large", "请求体过大").into_response();
    }
    next.run(req).await
}

// ---------- 处理函数 ----------

async fn health(State(st): State<St>) -> Response {
    ok_json(200, &json!({ "ok": true, "version": st.config.version }))
}

async fn list_notes(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let list = |key: &str| -> Option<Vec<String>> {
        q_first(&q, key).filter(|v| !v.is_empty()).map(|v| {
            v.split(',')
                .map(|s| js_trim(s).to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
    };
    let limit = match q_first(&q, "limit") {
        None => 30.0,
        Some(v) => js_number(v),
    };
    if !limit.is_finite() {
        return Err(bad_request("limit 必须是数字"));
    }
    let params = ListParams {
        scope: q_nonempty(&q, "scope"),
        q: q_first(&q, "q").map(String::from),
        kind: list("kind"),
        recent: q_first(&q, "sort") == Some("recent"),
        status: list("status"),
        tags: q
            .iter()
            .filter(|(k, v)| k == "tag" && !v.is_empty())
            .map(|(_, v)| v.clone())
            .collect(),
        space_id: q_nonempty(&q, "space_id"),
        parent_id: q_nonempty(&q, "parent_id"),
        app: q_nonempty(&q, "app"),
        since: q_nonempty(&q, "since"),
        limit,
        cursor: q_nonempty(&q, "cursor"),
    };
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.list_notes(c, &uid, &params))
        .await?;
    Ok(ok_json(200, &v))
}

fn parse_source_input(v: Option<&Value>) -> ApiResult<Option<SourceInput>> {
    let o = match v {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(o)) => o,
        Some(_) => return Err(bad_request("source 必须是对象")),
    };
    let Some(app) = opt_enum(o, "app", &APPS)? else {
        return Err(bad_request("source.app 必填"));
    };
    let url = trimmed_nonempty(opt_str(o, "url", 4096)?);
    if let Some(u) = &url {
        if !is_http_url(u) {
            return Err(bad_request("source.url 必须是 http(s) 链接"));
        }
    }
    let pending = url.is_some() && app != "import";
    let canonical = url.as_deref().and_then(canonical_url);
    Ok(Some(SourceInput {
        app,
        original_url: url.clone(),
        url: canonical.or(url),
        raw_payload: opt_str(o, "raw_payload", 100_000)?,
        device: opt_str(o, "device", 200)?,
        meta: parse_client_meta(o.get("meta"))?,
        enrich_status: Some(if pending { "pending" } else { "none" }.into()),
    }))
}

/// 客户端（浏览器扩展）提交的来源元数据：只收白名单字段，标记 `provided_by = clipper`，
/// 之后的服务端补全只补缺的键，不覆盖这些值。
fn parse_client_meta(v: Option<&Value>) -> ApiResult<Option<Value>> {
    const KEYS: [(&str, usize); 6] = [
        ("title", 500),
        ("description", 2000),
        ("image", 2048),
        ("author", 200),
        ("site", 100),
        ("published_at", 64),
    ];
    let o = match v {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Object(o)) => o,
        Some(_) => return Err(bad_request("source.meta 必须是对象")),
    };
    let mut out = Map::new();
    for (k, val) in o {
        let Some((_, max)) = KEYS.iter().find(|(name, _)| name == k) else {
            return Err(bad_request(format!("source.meta 不支持字段 {k}")));
        };
        match val {
            Value::Null => {}
            Value::String(x) => {
                let t = js_trim(x);
                if utf16_len(t) > *max {
                    return Err(bad_request(format!(
                        "source.meta.{k} 过长（最多 {max} 字符）"
                    )));
                }
                if k == "image" && !t.is_empty() && !is_http_url(t) {
                    return Err(bad_request("source.meta.image 必须是 http(s) 链接"));
                }
                if k == "published_at" && !t.is_empty() {
                    out.insert(
                        k.clone(),
                        json!(validate_iso(t, "source.meta.published_at")?),
                    );
                } else if !t.is_empty() {
                    out.insert(k.clone(), json!(t));
                }
            }
            _ => return Err(bad_request(format!("source.meta.{k} 必须是字符串"))),
        }
    }
    if out.is_empty() {
        return Ok(None);
    }
    out.insert("provided_by".into(), json!("clipper"));
    Ok(Some(Value::Object(out)))
}

/// 新建前按规范化链接去重（目前只有微信文章）：同一用户已有同一链接的笔记就直接返回它。
fn create_dedup(
    store: &Store,
    c: &mut rusqlite::Connection,
    uid: &str,
    input: &CreateNoteInput,
) -> ApiResult<(Value, bool)> {
    crate::db::tx(c, |c| {
        if let Some(cid) = input.client_id.as_deref() {
            if let Some(existing) = store.find_by_client_id(c, uid, cid)? {
                return Ok((existing, false));
            }
        }
        if let Some(url) = input.source.as_ref().and_then(|s| s.url.as_deref()) {
            if canonical_url(url).as_deref() == Some(url) {
                if let Some(existing) = store.find_by_source_url(c, uid, url)? {
                    return Ok((existing, false));
                }
            }
        }
        store.create_note_in(c, uid, input)
    })
}

/// `PUT /notes/:id/source {url}`：手动填写或修改来源链接（见 collection::set_source_url）。
async fn put_note_source(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let url = match b.get("url") {
        Some(Value::String(u)) => js_trim(u).to_string(),
        _ => String::new(),
    };
    if url.is_empty() || utf16_len(&url) > 4096 || !is_http_url(&url) {
        return Err(bad_request_code(
            "url 必须是 http(s) 链接，最多 4096 字符",
            "invalid_url",
        ));
    }
    let store = st.store.clone();
    let note = st
        .db
        .run(move |c| crate::collection::set_source_url(&store, c, &uid, &id, &url))
        .await?;
    if let Some(nid) = note["id"].as_str() {
        st.enricher.schedule(nid);
    }
    Ok(ok_json(200, &note))
}

async fn import_collection(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let (site, items, errors) = crate::collection::parse_request(&b)?;
    let store = st.store.clone();
    let mut rep = st
        .db
        .run(move |c| {
            crate::collection::import_collection(
                &store,
                c,
                &uid,
                site,
                &items,
                crate::collection::Mode::Sync,
            )
        })
        .await?;
    rep.errors = errors;
    let mut v = rep.to_json();
    // 逐条的说明文字按请求语言翻译（结构与 code 不变）
    let lang = crate::i18n::current();
    for key in ["conflicts", "errors"] {
        if let Some(list) = v[key].as_array_mut() {
            for item in list {
                if let Some(m) = item["message"].as_str() {
                    if let std::borrow::Cow::Owned(t) = crate::i18n::tr(lang, m) {
                        item["message"] = json!(t);
                    }
                }
            }
        }
    }
    v["app"] = json!(site.app);
    Ok(ok_json(200, &v))
}

/// 个人 MCP 客户端提供整理后的全文，原始笔记保持原位。文档与引用一起提交。
async fn save_knowledge(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "write").await?;
    if !has_scope(&auth.scopes, "read") {
        return Err(ApiError::new(
            403,
            "forbidden",
            format!("该令牌没有 {} 权限", "read"),
        ));
    }
    let uid = auth.user.id;
    let b = read_json(body).await?;
    let invalid = || bad_request("知识文档参数无效");
    let title = trimmed_nonempty(opt_str(&b, "title", 200)?).ok_or_else(invalid)?;
    let body_md = opt_str(&b, "body_md", 2_000_000)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(invalid)?;
    let tags = opt_tags(&b)?;
    let target = opt_nullable_id(&b, "id")?.flatten();
    let version = b.get("version").and_then(Value::as_i64).filter(|v| *v > 0);
    let key = trimmed_nonempty(opt_str(&b, "key", 120)?);
    let space_id = opt_nullable_id(&b, "space_id")?.flatten();
    let parent_id = opt_nullable_id(&b, "parent_id")?.flatten();
    if target.is_some() {
        if version.is_none()
            || b.contains_key("space_id")
            || b.contains_key("parent_id")
            || b.contains_key("key")
        {
            return Err(invalid());
        }
    } else if b.contains_key("id")
        || b.contains_key("version")
        || space_id.is_none()
        || key.is_none()
    {
        return Err(invalid());
    }
    let materials = b
        .get("materials")
        .and_then(Value::as_array)
        .filter(|a| (1..=100).contains(&a.len()))
        .ok_or_else(invalid)?;
    let mut refs = std::collections::BTreeMap::new();
    for m in materials {
        let id = m["id"]
            .as_str()
            .filter(|v| !v.is_empty() && v.len() <= 64)
            .ok_or_else(invalid)?;
        let v = m["version"]
            .as_i64()
            .filter(|v| *v > 0)
            .ok_or_else(invalid)?;
        if refs.insert(id.to_owned(), v).is_some() {
            return Err(invalid());
        }
    }
    let store = st.store.clone();
    let input = crate::store::KnowledgeInput {
        target,
        version,
        key,
        space_id,
        parent_id,
        title,
        body_md,
        tags,
        refs,
    };
    let (note, created) = st
        .db
        .run(move |conn| store.save_knowledge(conn, &uid, input))
        .await?;
    Ok(ok_json(if created { 201 } else { 200 }, &note))
}

async fn create_note(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let Some(kind) = opt_enum(&b, "kind", &KINDS)? else {
        return Err(bad_request("kind 必填"));
    };
    let input = CreateNoteInput {
        kind,
        title: opt_str(&b, "title", 1000)?,
        title_auto: false,
        body_md: opt_str(&b, "body_md", 2_000_000)?,
        tags: opt_tags(&b)?,
        status: opt_enum(&b, "status", &STATUSES)?,
        visibility: opt_enum(&b, "visibility", &VISIBILITIES)?,
        space_id: opt_nullable_id(&b, "space_id")?.flatten(),
        parent_id: opt_nullable_id(&b, "parent_id")?.flatten(),
        sort_order: opt_number(&b, "sort_order")?,
        source: parse_source_input(b.get("source"))?,
        client_id: opt_str(&b, "client_id", 200)?.filter(|s| !s.is_empty()),
    };
    let store = st.store.clone();
    let (note, created) = st
        .db
        .run(move |c| create_dedup(&store, c, &uid, &input))
        .await?;
    if created
        && note
            .pointer("/source/enrich_status")
            .and_then(Value::as_str)
            == Some("pending")
    {
        if let Some(id) = note["id"].as_str() {
            st.enricher.schedule(id);
        }
    }
    Ok(ok_json(if created { 201 } else { 200 }, &note))
}

async fn get_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.must_get_note(c, &uid, &id))
        .await?;
    Ok(ok_json(200, &v))
}

async fn patch_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let version = match b.get("version").and_then(Value::as_f64) {
        Some(v) if v.is_finite() && v.fract() == 0.0 => v,
        _ => return Err(bad_request_code("version 必填且为整数", "version_required")),
    };
    let patch = PatchInput {
        version,
        title: opt_str(&b, "title", 1000)?,
        body_md: opt_str(&b, "body_md", 2_000_000)?,
        tags: opt_tags(&b)?,
        status: opt_enum(&b, "status", &STATUSES)?,
        visibility: opt_enum(&b, "visibility", &VISIBILITIES)?,
        kind: opt_enum(&b, "kind", &KINDS)?,
    };
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.patch_note(c, &uid, &id, &patch))
        .await?;
    Ok(ok_json(200, &v))
}

async fn delete_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let q = parse_query(raw.as_deref());
    let purge = matches!(q_first(&q, "purge"), Some("1") | Some("true"));
    let store = st.store.clone();
    if purge {
        let shas = st.db.run(move |c| store.purge_note(c, &uid, &id)).await?;
        let dir = st.config.data_dir.clone();
        tokio::task::spawn_blocking(move || remove_files(&dir, &shas)).await?;
        return Ok(no_content());
    }
    let v = st.db.run(move |c| store.trash_note(c, &uid, &id)).await?;
    Ok(ok_json(200, &v))
}

async fn move_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    if !b.contains_key("space_id") {
        return Err(bad_request("space_id 必填（可为 null）"));
    }
    let space_id = opt_nullable_id(&b, "space_id")?.flatten();
    let parent_id = opt_nullable_id(&b, "parent_id")?.flatten();
    let sort_order = opt_number(&b, "sort_order")?;
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.move_note(c, &uid, &id, space_id, parent_id, sort_order))
        .await?;
    Ok(ok_json(200, &v))
}

async fn add_usage(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "usage").await?;
    let uid = auth.user.id.clone();
    let b = read_json(body).await?;
    let Some(project) = trimmed_nonempty(opt_str(&b, "project", 200)?) else {
        return Err(bad_request("project 必填"));
    };
    let reference = opt_str(&b, "ref", 1000)?
        .map(|s| js_trim(&s).to_string())
        .unwrap_or_default();
    let by = trimmed_nonempty(opt_str(&b, "by", 200)?).unwrap_or(auth.token.name);
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.add_usage(c, &uid, &id, &project, &reference, &by))
        .await?;
    Ok(ok_json(201, &v))
}

async fn enrich_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let store = st.store.clone();
    let nid = id.clone();
    st.db
        .run(move |c| {
            store.must_get_note(c, &uid, &nid)?;
            let s = store.get_source_row(c, &nid)?;
            let has_url = s.as_ref().is_some_and(|s| {
                s.original_url.as_deref().is_some_and(|u| !u.is_empty())
                    || s.url.as_deref().is_some_and(|u| !u.is_empty())
            });
            if !has_url {
                return Err(bad_request_code(
                    "该笔记没有可补全的来源链接",
                    "no_source_url",
                ));
            }
            store.set_enrich_status(c, &nid, "pending", None)
        })
        .await?;
    st.enricher.schedule(&id);
    Ok(ok_json(
        202,
        &json!({ "id": id, "enrich_status": "pending" }),
    ))
}

async fn classify_note(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let store = st.store.clone();
    let u2 = uid.clone();
    let note = st.db.run(move |c| store.must_get_note(c, &u2, &id)).await?;
    let mut wanted: Option<String> = None;
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("json"));
    if is_json {
        let raw = read_bytes(body).await?;
        let text = String::from_utf8_lossy(&raw);
        if !js_trim(&text).is_empty() {
            let v: Value =
                serde_json::from_str(&text).map_err(|_| bad_request("请求体必须是 JSON 对象"))?;
            if let Value::Object(o) = v {
                wanted = opt_str(&o, "provider", 100)?;
            }
        }
    }
    let cfg = load_classifier_config(&st.config.data_dir).map_err(|e| {
        ApiError::new(
            501,
            "classifier_misconfigured",
            format!("分类服务配置有误：{e}"),
        )
    })?;
    let Some(provider) = pick_provider(cfg.as_ref(), wanted.as_deref()).cloned() else {
        if let (Some(w), Some(_)) = (wanted.as_deref().filter(|w| !w.is_empty()), cfg.as_ref()) {
            return Err(not_found(format!("未找到分类服务 {w}")));
        }
        return Err(ApiError::new(
            501,
            "classifier_not_configured",
            "未配置分类服务",
        ));
    };
    let store = st.store.clone();
    let (spaces, tags) = st
        .db
        .run(move |c| {
            let spaces: Vec<SpaceBrief> = store
                .list_spaces(c, &uid)?
                .into_iter()
                .map(|s| SpaceBrief {
                    id: s["id"].as_str().unwrap_or("").into(),
                    name: s["name"].as_str().unwrap_or("").into(),
                    description: s["description"].as_str().unwrap_or("").into(),
                })
                .collect();
            let tags: Vec<String> = store
                .list_tags(c, &uid)?
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|t| t["name"].as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            Ok((spaces, tags))
        })
        .await?;
    let input = ClassifyInput { note, spaces, tags };
    match crate::classifier::classify(&st.classifier_http, &provider, &st.env, &input).await {
        Ok(suggestions) => Ok(ok_json(
            200,
            &json!({ "provider": provider.id, "suggestions": suggestions }),
        )),
        Err(ClassifyFailure::NotConfigured(m)) => {
            Err(ApiError::new(501, "classifier_not_configured", m))
        }
        Err(ClassifyFailure::Upstream(m)) => {
            Err(ApiError::new(502, "classifier_failed", truncate(&m, 300)))
        }
    }
}

async fn list_spaces(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let store = st.store.clone();
    let v = st.db.run(move |c| store.list_spaces(c, &uid)).await?;
    Ok(ok_json(200, &Value::Array(v)))
}

async fn create_space(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let Some(name) = trimmed_nonempty(opt_str(&b, "name", 100)?) else {
        return Err(bad_request("name 必填"));
    };
    let description = opt_str(&b, "description", 2000)?.unwrap_or_default();
    let icon = opt_str(&b, "icon", 100)?;
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.create_space(c, &uid, &name, &description, icon.as_deref()))
        .await?;
    Ok(ok_json(201, &v))
}

async fn patch_space(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = opt_str(&b, "name", 100)?.map(|s| js_trim(&s).to_string());
    if name.as_deref() == Some("") {
        return Err(bad_request("name 不能为空"));
    }
    let description = opt_str(&b, "description", 2000)?;
    let icon = if b.contains_key("icon") {
        Some(opt_str(&b, "icon", 100)?)
    } else {
        None
    };
    let sort_order = opt_number(&b, "sort_order")?;
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| {
            store.update_space(
                c,
                &uid,
                &id,
                name.as_deref(),
                description.as_deref(),
                icon,
                sort_order,
            )
        })
        .await?;
    Ok(ok_json(200, &v))
}

async fn delete_space(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let store = st.store.clone();
    st.db.run(move |c| store.delete_space(c, &uid, &id)).await?;
    Ok(no_content())
}

async fn space_images(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let cursor = q_first(&q, "cursor").map(String::from);
    let limit = q_first(&q, "limit")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(60)
        .clamp(1, 200);
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.space_images(c, &uid, &id, cursor.as_deref(), limit))
        .await?;
    Ok(ok_json(200, &v))
}

async fn space_tree(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let store = st.store.clone();
    let v = st.db.run(move |c| store.tree(c, &uid, &id)).await?;
    Ok(ok_json(200, &v))
}

async fn reorder_space(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let parent_id = opt_nullable_id(&b, "parent_id")?.flatten();
    let ids: Vec<String> = match b.get("ids") {
        Some(Value::Array(a)) => {
            let mut out = Vec::with_capacity(a.len());
            for v in a {
                match v {
                    Value::String(s) if !s.is_empty() && utf16_len(s) <= 64 => out.push(s.clone()),
                    _ => return Err(bad_request("ids 必须是节点 id 字符串数组")),
                }
            }
            out
        }
        _ => return Err(bad_request("ids 必须是节点 id 字符串数组")),
    };
    if ids.len() > 1000 {
        return Err(bad_request("ids 最多 1000 个"));
    }
    let store = st.store.clone();
    let v = st
        .db
        .run(move |c| store.reorder(c, &uid, &id, parent_id.as_deref(), &ids))
        .await?;
    Ok(ok_json(200, &v))
}

async fn list_tags(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let store = st.store.clone();
    let v = st.db.run(move |c| store.list_tags(c, &uid)).await?;
    Ok(ok_json(200, &v))
}

async fn share(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let text = opt_str(&b, "text", 100_000)?.unwrap_or_default();
    let subject = opt_str(&b, "subject", 2000)?.unwrap_or_default();
    let url_field = trimmed_nonempty(opt_str(&b, "url", 4096)?);
    let device = opt_str(&b, "device", 200)?;
    let client_id = opt_str(&b, "client_id", 200)?.filter(|s| !s.is_empty());
    let explicit_app = opt_enum(&b, "app", &APPS)?;
    if js_trim(&text).is_empty() && js_trim(&subject).is_empty() && url_field.is_none() {
        return Err(bad_request("text、subject、url 至少提供一项"));
    }
    if let Some(cid) = client_id.clone() {
        let store = st.store.clone();
        let u2 = uid.clone();
        if let Some(existing) = st
            .db
            .run(move |c| store.find_by_client_id(c, &u2, &cid))
            .await?
        {
            return Ok(ok_json(200, &existing));
        }
    }
    let link = url_field
        .as_deref()
        .filter(|u| is_http_url(u))
        .and_then(normalize_url)
        .or_else(|| extract_first_url(&text))
        .or_else(|| extract_first_url(&subject));
    let app = explicit_app.unwrap_or_else(|| detect_app(link.as_deref()).to_string());
    let original_link = link.clone();
    let link = link.map(|l| canonical_url(&l).unwrap_or(l));
    let raw = if !text.is_empty() {
        text.clone()
    } else if !subject.is_empty() {
        subject.clone()
    } else {
        url_field.clone().unwrap_or_default()
    };
    let is_clip = link.is_some();
    let input = CreateNoteInput {
        kind: if is_clip { "clip" } else { "memo" }.into(),
        title: if is_clip {
            Some(derive_share_title(&subject, &text, link.as_deref()))
        } else {
            Some(js_trim(&subject).to_string()).filter(|s| !s.is_empty())
        },
        title_auto: true,
        body_md: Some(if is_clip {
            String::new()
        } else if !text.is_empty() {
            text.clone()
        } else {
            subject.clone()
        }),
        status: Some("inbox".into()),
        source: Some(SourceInput {
            app,
            url: link.clone(),
            original_url: original_link,
            raw_payload: Some(raw),
            device,
            meta: None,
            enrich_status: Some(if is_clip { "pending" } else { "none" }.into()),
        }),
        client_id,
        ..Default::default()
    };
    let store = st.store.clone();
    let (note, created) = st
        .db
        .run(move |c| create_dedup(&store, c, &uid, &input))
        .await?;
    if created && is_clip {
        if let Some(id) = note["id"].as_str() {
            st.enricher.schedule(id);
        }
    }
    Ok(ok_json(if created { 201 } else { 200 }, &note))
}

struct FilePart {
    data: Bytes,
    name: Option<String>,
}

/// 解析上传表单。非 multipart 的请求得到空表单（与 Hono 的 parseBody 一致）。
async fn parse_form(
    content_type: &str,
    bytes: Bytes,
) -> ApiResult<(Option<FilePart>, Option<String>)> {
    let mut file = None;
    let mut note_id: Option<String> = None;
    let ct = content_type.to_ascii_lowercase();
    if ct.starts_with("multipart/form-data") {
        let boundary = multer::parse_boundary(content_type)
            .map_err(|_| bad_request("请求必须是 multipart/form-data"))?;
        let stream = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(bytes) });
        let mut mp = multer::Multipart::new(stream, boundary);
        loop {
            let field = mp
                .next_field()
                .await
                .map_err(|_| bad_request("请求必须是 multipart/form-data"))?;
            let Some(field) = field else { break };
            let name = field.name().unwrap_or("").to_string();
            let file_name = field.file_name().map(String::from);
            let data = field
                .bytes()
                .await
                .map_err(|_| bad_request("请求必须是 multipart/form-data"))?;
            // 同名字段后出现的覆盖先出现的
            match (name.as_str(), file_name) {
                ("file", Some(fname)) => {
                    file = Some(FilePart {
                        data,
                        name: Some(fname),
                    })
                }
                ("file", None) => file = None,
                ("note_id", Some(_)) => note_id = None,
                ("note_id", None) => note_id = Some(String::from_utf8_lossy(&data).into_owned()),
                _ => {}
            }
        }
    } else if ct.starts_with("application/x-www-form-urlencoded") {
        for (k, v) in url::form_urlencoded::parse(&bytes) {
            if k == "note_id" {
                note_id = Some(v.into_owned());
            }
            if k == "file" {
                file = None;
            }
        }
    }
    Ok((file, note_id))
}

fn mb(n: i64) -> String {
    let v = n as f64 / 1024.0 / 1024.0;
    if v >= 1024.0 {
        format!("{:.1} GB", v / 1024.0)
    } else {
        format!("{v:.0} MB")
    }
}

/// HEIC 等转成 JPEG 后，文件名的扩展名跟着改。
fn rename_for(name: &str, from: &str, to: &str) -> String {
    if from == to {
        return name.to_string();
    }
    let ext = to.split('/').nth(1).unwrap_or("bin").replace("jpeg", "jpg");
    match name.rsplit_once('.') {
        Some((base, _)) if !base.is_empty() => format!("{base}.{ext}"),
        _ => format!("{name}.{ext}"),
    }
}

/// 处理一张图并把产物写进附件目录，填好记录里的文件与处理状态。
/// `row` 进来时 sha256/mime/size 是原图；同一原图别人处理过就直接复用结果。
pub(crate) async fn process_into(st: &St, row: &mut AttachmentRow, data: Vec<u8>) -> ApiResult<()> {
    let orig_sha = row.sha256.clone();
    let lookup = orig_sha.clone();
    let template = st.db.run(move |c| find_processed(c, &lookup)).await?;
    if let Some(t) = template.filter(|t| {
        t.files()
            .iter()
            .all(|f| attachment_path(&st.config.data_dir, f).exists())
    }) {
        row.name = rename_for(&row.name, &row.mime, &t.mime);
        (row.sha256, row.mime, row.size) = (t.sha256, t.mime, t.size);
        (row.orig_sha256, row.orig_mime, row.orig_size) = (t.orig_sha256, t.orig_mime, t.orig_size);
        (row.thumb_sha256, row.preview_sha256) = (t.thumb_sha256, t.preview_sha256);
        (row.width, row.height, row.media_state) = (t.width, t.height, t.media_state);
        return Ok(());
    }
    let p = st
        .media
        .process(&st.config.data_dir, &data, &row.mime)
        .await;
    if let Some(e) = &p.error {
        tracing::info!("图片处理：附件 {} {}：{e}", row.id, row.mime);
    }
    let dir = st.config.data_dir.clone();
    let mut r = row.clone();
    let r = tokio::task::spawn_blocking(move || -> std::io::Result<AttachmentRow> {
        let put = |bytes: &[u8]| -> std::io::Result<String> {
            let sha = sha256_hex(bytes);
            store_file(&dir, &sha, bytes)?;
            Ok(sha)
        };
        put(&data)?;
        r.media_state = p.state.clone();
        if let Some((served, mime)) = &p.served {
            let sha = put(served)?;
            if sha != orig_sha {
                r.orig_sha256 = Some(orig_sha.clone());
                r.orig_mime = Some(r.mime.clone());
                r.orig_size = Some(r.size);
                r.name = rename_for(&r.name, &r.mime, mime);
                (r.sha256, r.mime, r.size) = (sha, mime.clone(), served.len() as i64);
            }
            r.thumb_sha256 = p.thumb.as_deref().map(put).transpose()?;
            r.preview_sha256 = p.preview.as_deref().map(put).transpose()?;
            (r.width, r.height) = (p.width, p.height);
        }
        Ok(r)
    })
    .await??;
    *row = r;
    Ok(())
}

/// 后台补处理旧附件（升级前上传、还没去定位和生成缩略图的）。启动时运行一次，处理完就结束。
pub async fn backfill_media(st: St) -> usize {
    let mut done = 0;
    loop {
        let batch = st
            .db
            .run(|c| {
                let mut q = c.prepare(&format!(
                    "SELECT {} FROM attachments WHERE media_state = 'pending' ORDER BY created_at, id LIMIT 20",
                    crate::attachments::COLS
                ))?;
                let rows = q
                    .query_map([], crate::attachments::row_from)?
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(rows)
            })
            .await;
        let batch = match batch {
            Ok(b) if !b.is_empty() => b,
            Ok(_) => break,
            Err(e) => {
                tracing::warn!("补处理图片：读取失败：{}", e.message);
                break;
            }
        };
        for mut row in batch {
            let path = attachment_path(&st.config.data_dir, &row.sha256);
            let result = match tokio::fs::read(&path).await {
                Ok(data) => process_into(&st, &mut row, data).await,
                Err(e) => Err(ApiError::internal(format!("读不到文件：{e}"))),
            };
            if let Err(e) = result {
                tracing::warn!("补处理图片 {}：{}，保留原图", row.id, e.message);
                row.media_state = "original_only".into();
            }
            let r = row.clone();
            if let Err(e) = st
                .db
                .run(move |c| crate::attachments::update_media(c, &r))
                .await
            {
                tracing::warn!("补处理图片 {}：写回失败：{}", row.id, e.message);
                return done;
            }
            done += 1;
        }
    }
    if done > 0 {
        tracing::info!("补处理图片：完成 {done} 张");
    }
    done
}

async fn upload_attachment(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = read_bytes(body).await?;
    let (file, note_id) = parse_form(&ct, bytes).await?;
    let Some(file) = file else {
        return Err(bad_request("缺少文件字段 file"));
    };
    if file.data.len() > MAX_ATTACHMENT_BYTES {
        return Err(ApiError::new(
            413,
            "payload_too_large",
            "单张图片最大 20 MB",
        ));
    }
    if file.data.is_empty() {
        return Err(bad_request("文件为空"));
    }
    let Some(mime) = detect_image_mime(&file.data) else {
        return Err(ApiError::new(
            400,
            "unsupported_type",
            "只接受图片（JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP）",
        ));
    };
    let note_id = note_id.filter(|s| !s.is_empty());
    let name = sanitize_name(file.name.as_deref(), mime);
    let data = file.data;
    let size = data.len() as i64;
    let (orig_sha, data) = tokio::task::spawn_blocking(move || (sha256_hex(&data), data)).await?;
    // 已有同一张图：直接返回（不重复计入空间，也不检查数量）
    let (u2, n2, s2, store) = (
        uid.clone(),
        note_id.clone(),
        orig_sha.clone(),
        st.store.clone(),
    );
    let default_quota = st.config.media.default_quota;
    let existing = st
        .db
        .run(move |c| {
            if let Some(nid) = &n2 {
                store.must_get_note(c, &u2, nid)?;
            }
            if let Some(e) = find_existing(c, &u2, &s2, n2.as_deref())? {
                return Ok(Some(e));
            }
            if let Some(nid) = &n2 {
                if count_for_note(c, &u2, nid)? >= MAX_PER_NOTE {
                    return Err(ApiError::new(
                        409,
                        "too_many_attachments",
                        format!("每条笔记最多 {MAX_PER_NOTE} 张图片"),
                    ));
                }
            }
            let (used, _) = storage_used(c, &u2)?;
            let quota = storage_quota(c, &u2, default_quota)?;
            if used + size > quota {
                return Err(ApiError::new(
                    413,
                    "quota_exceeded",
                    format!(
                        "图片空间已用完（已用 {}，共 {}）。删除不用的图片，或联系管理员扩容",
                        mb(used),
                        mb(quota)
                    ),
                ));
            }
            Ok(None)
        })
        .await?;
    let row = match existing {
        Some(e) => e,
        None => {
            let mut row = AttachmentRow {
                id: crate::ulid::ulid(),
                note_id,
                sha256: orig_sha,
                mime: mime.to_string(),
                name,
                size,
                created_at: crate::jsutil::now_iso(),
                user_id: Some(uid.clone()),
                media_state: "pending".into(),
                ..Default::default()
            };
            process_into(&st, &mut row, data.to_vec()).await?;
            let r2 = row.clone();
            st.db.run(move |c| insert_attachment(c, &r2)).await?;
            row
        }
    };
    let url = (st.store.attachment_url)(&uid, &row.id);
    Ok(ok_json(201, &row.to_json(&url)))
}

/// 读取附件：带有效签名（`?exp=&sig=`，签名含所属用户 id）可直接访问；
/// 否则需要 read 令牌，且只能读到令牌所属用户自己的附件记录。
///
/// `v=thumb` 缩略图、`v=preview` 预览图（没有时退回显示文件）；`v=orig` 原图，只认令牌不认签名。
/// 签名地址只给已处理好（去掉定位）的图；未处理或只有原图的，只有作者本人用令牌能看到。
async fn get_attachment_file(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let q = parse_query(raw.as_deref());
    let (exp, sig) = (
        q_first(&q, "exp").map(String::from),
        q_first(&q, "sig").map(String::from),
    );
    let variant = q_first(&q, "v").unwrap_or("").to_string();
    let mut row = None;
    if exp.is_some() && sig.is_some() && variant != "orig" {
        let aid = id.clone();
        if let Some(r) = st.db.run(move |c| get_attachment_unscoped(c, &aid)).await? {
            if verify_attachment_sig(
                &st.config.signing_secret,
                r.user_id.as_deref().unwrap_or(""),
                &id,
                exp.as_deref(),
                sig.as_deref(),
            ) {
                if r.media_state != "ready" {
                    return Err(not_found("这张图片暂时无法预览"));
                }
                row = Some(r);
            }
        }
    }
    if row.is_none() {
        let uid = authenticate(&st, &headers, "read").await?.user.id;
        row = st.db.run(move |c| get_attachment(c, &uid, &id)).await?;
    }
    let Some(row) = row else {
        return Err(not_found("附件不存在"));
    };
    let jpeg = "image/jpeg".to_string();
    let (sha, mime, name, download) = match variant.as_str() {
        "orig" => (
            row.original_sha().to_string(),
            row.original_mime().to_string(),
            rename_for(&row.name, &row.mime, row.original_mime()),
            true,
        ),
        "thumb" if row.thumb_sha256.is_some() => (
            row.thumb_sha256.clone().unwrap(),
            jpeg,
            row.name.clone(),
            false,
        ),
        "preview" if row.preview_sha256.is_some() => (
            row.preview_sha256.clone().unwrap(),
            jpeg,
            row.name.clone(),
            false,
        ),
        _ => (
            row.sha256.clone(),
            row.mime.clone(),
            row.name.clone(),
            false,
        ),
    };
    let file = attachment_path(&st.config.data_dir, &sha);
    let Ok(f) = tokio::fs::File::open(&file).await else {
        return Err(not_found("附件文件缺失"));
    };
    let len = f.metadata().await.map(|m| m.len()).unwrap_or(0);
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(f));
    let mut res = Response::new(body);
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    let disp = format!(
        "{}; filename*=UTF-8''{}",
        if download { "attachment" } else { "inline" },
        percent_encoding::utf8_percent_encode(&name, URI_COMPONENT)
    );
    if let Ok(v) = HeaderValue::from_str(&disp) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'"),
    );
    Ok(res)
}

async fn classifier_providers(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let cfg = load_classifier_config(&st.config.data_dir).map_err(|e| {
        ApiError::new(
            501,
            "classifier_misconfigured",
            format!("分类服务配置有误：{e}"),
        )
    })?;
    Ok(ok_json(200, &describe_providers(cfg.as_ref(), &st.env)))
}

// ---------- 主题模板 ----------

/// 主题请求体单独限 16 KB（全局上限是附件用的 10 MB）。
async fn read_theme_bytes(body: Body) -> ApiResult<Bytes> {
    axum::body::to_bytes(body, MAX_THEME_BYTES)
        .await
        .map_err(|_| crate::theme::too_large())
}

/// 公开接口：不读取 Authorization（带了过期或错误的令牌也照常返回）。
async fn get_theme(State(st): State<St>) -> ApiResult<Response> {
    let v = st.db.run(|c| theme_view(c, SITE_KEY, "site")).await?;
    let mut res = ok_json(200, &v);
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(res)
}

async fn put_site_theme(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let theme = parse_theme(&read_theme_bytes(body).await?)?;
    let saved = theme.clone();
    st.db.run(move |c| put_setting(c, SITE_KEY, &saved)).await?;
    Ok(ok_json(200, &theme))
}

async fn delete_site_theme(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    st.db
        .run(|c| put_setting(c, SITE_KEY, &Value::Null))
        .await?;
    Ok(no_content())
}

async fn get_prefs(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st.db.run(move |c| prefs_view(c, &uid)).await?;
    Ok(ok_json(200, &v))
}

/// 请求体为 Theme 时校验后保存并返回保存后的 Theme；为 `null` 时清除并返回 `null`。
async fn put_prefs_theme(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let raw = parse_json_bytes(&read_theme_bytes(body).await?)?;
    let theme = match raw {
        Value::Null => Value::Null,
        other => validate_theme(&other)?,
    };
    let saved = theme.clone();
    st.db
        .run(move |c| put_user_setting(c, &uid, PREFS_THEME_KEY, &saved))
        .await?;
    Ok(ok_json(200, &theme))
}

// ---------- Web 静态文件与兜底 ----------

fn text_not_found() -> Response {
    let mut res = (StatusCode::NOT_FOUND, "Not Found").into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=UTF-8"),
    );
    res
}

async fn web_fallback(State(st): State<St>, req: Request) -> Response {
    let base = st.config.base_path.as_str();
    let path = req.uri().path().to_string();
    let method = req.method().clone();
    let is_get = method == Method::GET || method == Method::HEAD;
    if !base.is_empty() && path == base && is_get {
        let query = req
            .uri()
            .query()
            .map(|q| format!("?{q}"))
            .unwrap_or_default();
        let mut res = StatusCode::MOVED_PERMANENTLY.into_response();
        if let Ok(v) = HeaderValue::from_str(&format!("{base}/{query}")) {
            res.headers_mut().insert(header::LOCATION, v);
        }
        return res;
    }
    // 官网：{base}/site/* 由下载目录里的 site/ 子目录提供（与发布页同一套发布流程）。
    // 页面目录不带结尾斜杠时补上（例如 /site/guide → /site/guide/），否则相对链接会指错。
    let site_root = format!("{base}/site");
    if is_get && (path == site_root || path.starts_with(&format!("{site_root}/"))) {
        let rest = &path[site_root.len()..];
        let last = rest.rsplit('/').next().unwrap_or("");
        if rest.is_empty() || (!last.is_empty() && !last.contains('.')) {
            let query = req
                .uri()
                .query()
                .map(|q| format!("?{q}"))
                .unwrap_or_default();
            let mut res = StatusCode::MOVED_PERMANENTLY.into_response();
            if let Ok(v) = HeaderValue::from_str(&format!("{path}/{query}")) {
                res.headers_mut().insert(header::LOCATION, v);
            }
            return res;
        }
        return crate::downloads::serve_download(
            &st.config.data_dir,
            &format!("/site{rest}"),
            req.headers(),
            method == Method::HEAD,
        )
        .await;
    }
    let download_root = format!("{base}/download");
    if is_get && path == download_root {
        let query = req
            .uri()
            .query()
            .map(|q| format!("?{q}"))
            .unwrap_or_default();
        let mut res = StatusCode::MOVED_PERMANENTLY.into_response();
        if let Ok(v) = HeaderValue::from_str(&format!("{download_root}/{query}")) {
            res.headers_mut().insert(header::LOCATION, v);
        }
        return res;
    }
    if is_get && path.starts_with(&format!("{download_root}/")) {
        let rel = path[download_root.len()..].to_string();
        // 语言子目录等页面目录不带结尾斜杠时补上（/download/en → /download/en/）。只认简单目录名，
        // 且下载目录里确实有这个子目录；安装包、SHA256SUMS 等文件照常提供。
        let segs: Vec<&str> = rel.trim_start_matches('/').split('/').collect();
        if !rel.ends_with('/')
            && segs.iter().all(|s| {
                !s.is_empty()
                    && !s.starts_with('.')
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            && tokio::fs::metadata(
                st.config
                    .data_dir
                    .join("downloads")
                    .join(rel.trim_start_matches('/')),
            )
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false)
        {
            let query = req
                .uri()
                .query()
                .map(|q| format!("?{q}"))
                .unwrap_or_default();
            let mut res = StatusCode::MOVED_PERMANENTLY.into_response();
            if let Ok(v) = HeaderValue::from_str(&format!("{path}/{query}")) {
                res.headers_mut().insert(header::LOCATION, v);
            }
            return res;
        }
        return crate::downloads::serve_download(
            &st.config.data_dir,
            &rel,
            req.headers(),
            method == Method::HEAD,
        )
        .await;
    }
    let api_root = format!("{base}/api");
    if is_get && path.starts_with(&format!("{base}/")) {
        if path == api_root || path.starts_with(&format!("{api_root}/")) {
            return api_not_found_response();
        }
        let rel = &path[base.len()..];
        return match serve_web(
            &st.config.web_dist,
            if rel.is_empty() { "/" } else { rel },
            method == Method::HEAD,
        )
        .await
        {
            Some(r) => r,
            None => text_not_found(),
        };
    }
    if path.starts_with(&api_root) {
        api_not_found_response()
    } else {
        text_not_found()
    }
}

/// 构建路由与共享状态。
pub fn build_app(deps: AppDeps) -> Result<(Router, St), String> {
    let config = Arc::new(deps.config);
    let api_prefix = format!("{}/api/v1", config.base_path);
    let secret = config.signing_secret.clone();
    let prefix = api_prefix.clone();
    let store = Store::new(Arc::new(move |uid: &str, id: &str| {
        let (exp, sig) = sign_attachment(&secret, uid, id);
        format!("{prefix}/attachments/{id}?exp={exp}&sig={sig}")
    }));
    let fetcher: Arc<dyn PageFetcher> = match deps.fetcher {
        Some(f) => f,
        None => Arc::new(SafeFetcher::new(SafeFetchOptions::default())?),
    };
    let enricher = Enricher::new(deps.db.clone(), store.clone(), fetcher, 2);
    let mailer = match deps.mailer {
        Some(m) => m,
        None => Mailer::from_config(&config.mail)?,
    };
    let classifier_http = reqwest::Client::builder()
        .no_proxy()
        .user_agent(concat!("note-server/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("无法创建 HTTP 客户端：{e}"))?;
    let vault = {
        let c = deps.db.get().map_err(|e| e.message)?;
        Arc::new(crate::vaultkey::load(&config.vault_key_file, &c)?)
    };
    let st: St = Arc::new(AppState {
        messages: Default::default(),
        devices: Default::default(),
        vault,
        db: deps.db,
        config: config.clone(),
        store,
        enricher,
        limiter: deps
            .limiter
            .unwrap_or_else(|| Arc::new(RateLimiter::new(10, 10 * 60_000))),
        account_limiter: deps
            .account_limiter
            .unwrap_or_else(|| Arc::new(RateLimiter::new(10, 15 * 60_000))),
        public_limiter: deps
            .public_limiter
            .unwrap_or_else(|| Arc::new(RateLimiter::new(30, 60 * 60_000))),
        mail_limiter: Arc::new(RateLimiter::new(5, 60 * 60_000)),
        share_limiter: Arc::new(RateLimiter::new(120, 60 * 60_000)),
        mailer,
        env: deps.env.unwrap_or_default(),
        classifier_http,
        scrypt_gate: Semaphore::new(2),
        media: crate::media::MediaWorker::new(config.media.clone()),
        files: Arc::new(crate::files::AppFiles(crate::files::FilesState::new(
            &config.data_dir,
            config.files.clone(),
            match deps.import_fetcher {
                Some(f) => f,
                None => Arc::new(SafeFetcher::new(SafeFetchOptions::default())?),
            },
        )?)),
        api_prefix: api_prefix.clone(),
    });
    if tokio::runtime::Handle::try_current().is_ok() {
        // 先恢复上次运行的状态，再开始收新文件，避免误删刚收到的临时文件。
        crate::files::recover(&st);
        crate::files::start_cleanup(&st);
    }

    let api = Router::new()
        .route("/health", get(health))
        .route("/auth/config", get(crate::account::auth_config))
        .route("/auth/register", post(crate::account::register))
        .route("/auth/verify-email", post(crate::account::verify_email))
        .route(
            "/auth/resend-verification",
            post(crate::account::resend_verification),
        )
        .route("/auth/login", post(crate::account::login))
        .route("/auth/sso", get(crate::account::sso))
        .route("/auth/logout", post(crate::account::logout))
        .route(
            "/auth/forgot-password",
            post(crate::account::forgot_password),
        )
        .route("/auth/reset-password", post(crate::account::reset_password))
        .route(
            "/me",
            get(crate::account::get_me).patch(crate::account::patch_me),
        )
        .route("/me/password", post(crate::account::change_password))
        .route("/me/knowledge", get(crate::personal::knowledge::catalog))
        .route("/me/storage", get(crate::account::get_my_storage))
        .route(
            "/me/tokens",
            get(crate::account::list_my_tokens).post(crate::account::create_my_token),
        )
        .route(
            "/me/tokens/{id}",
            axum::routing::delete(crate::account::delete_my_token),
        )
        .route(
            "/admin/invites",
            get(crate::account::admin_list_invites).post(crate::account::admin_create_invite),
        )
        .route(
            "/admin/invites/{id}",
            axum::routing::delete(crate::account::admin_revoke_invite),
        )
        .route("/admin/storage", get(crate::files::admin_storage))
        .route("/admin/users", get(crate::account::admin_list_users))
        .route(
            "/admin/users/{id}",
            axum::routing::patch(crate::account::admin_patch_user),
        )
        .route(
            "/admin/settings",
            get(crate::account::admin_get_settings).put(crate::account::admin_put_settings),
        )
        .route("/notes", get(list_notes).post(create_note))
        .route(
            "/notes/{id}",
            get(get_note).patch(patch_note).delete(delete_note),
        )
        .route("/notes/{id}/move", post(move_note))
        .route("/notes/{id}/source", put(put_note_source))
        .route("/notes/{id}/usage", post(add_usage))
        .route("/notes/{id}/enrich", post(enrich_note))
        .route("/notes/{id}/classify", post(classify_note))
        .route("/knowledge", post(save_knowledge))
        .route("/spaces", get(list_spaces).post(create_space))
        .route(
            "/spaces/{id}",
            axum::routing::patch(patch_space).delete(delete_space),
        )
        .route("/spaces/{id}/tree", get(space_tree))
        .route("/spaces/{id}/images", get(space_images))
        .route("/spaces/{id}/reorder", post(reorder_space))
        .route("/tags", get(list_tags))
        .route("/share", post(share))
        .route("/import/collection", post(import_collection))
        .route("/attachments", post(upload_attachment))
        .route("/attachments/{id}", get(get_attachment_file))
        .route("/files", get(crate::files::list_files))
        .route("/messages/callback", get(crate::personal::messages::callback))
        .route("/messages/{action}", post(crate::personal::messages::handle))
        .route("/me/apps", get(crate::personal::directory))
        .route("/files/{id}/work", post(crate::personal::handoff))
        .route("/work/capabilities", get(crate::personal::capabilities))
        .route("/work/jobs", get(crate::personal::jobs).post(crate::personal::create_job))
        .route("/work/jobs/{id}/events", post(crate::personal::events::post))
        .route("/work/jobs/{id}/stop", post(crate::personal::events::stop))
        .route("/work/jobs/{id}/revoke", post(crate::personal::revoke))
        .route("/work/jobs/{id}/resume", post(crate::personal::resume))
        .route("/work/claim", post(crate::personal::claim))
        .route("/work/state/{id}", get(crate::personal::state))
        .route("/me/meetings", post(crate::meetings::call))
        .route("/work/result", post(crate::personal::result))
        .route("/files/transfer", post(crate::transfer::transfer))
        .route("/files/nodes", get(crate::files::locations::nodes))
        .route("/files/{id}/relocate", post(crate::files::locations::relocate))
        .route("/files/usage", get(crate::files::files_usage))
        .route("/files/folders", post(crate::files::create_folder))
        .route("/files/upload", post(crate::files::upload_file))
        .route("/files/import", post(crate::files::import_file))
        .route(
            "/files/{id}",
            get(crate::files::get_file_info)
                .patch(crate::files::patch_file)
                .delete(crate::files::delete_file),
        )
        .route("/files/{id}/download", get(crate::files::download_file))
        .route("/files/{id}/text", get(crate::files::file_text))
        .route(
            "/requirements",
            get(crate::requirements::list_requirements)
                .post(crate::requirements::create_requirement),
        )
        .route(
            "/requirements/share-targets",
            get(crate::requirements::share_targets),
        )
        .route(
            "/requirements/{id}",
            get(crate::requirements::get_requirement)
                .patch(crate::requirements::patch_requirement)
                .delete(crate::requirements::delete_requirement),
        )
        .route(
            "/requirements/{id}/shares",
            put(crate::requirements::put_shares),
        )
        .route(
            "/requirements/{id}/attachments/{fid}",
            axum::routing::delete(crate::requirements::delete_attachment),
        )
        .route(
            "/requirements/{id}/attachments/{fid}/text",
            get(crate::requirements::attachment_text),
        )
        .route("/shares/targets", get(crate::sharing::share_targets))
        .route("/shares/mine", get(crate::sharing::my_shares))
        .route("/shares/with-me", get(crate::sharing::shared_with_me))
        .route(
            "/shares/links/{id}",
            axum::routing::delete(crate::sharing::revoke_link),
        )
        .route(
            "/shares/{type}/{id}",
            get(crate::sharing::get_shares).put(crate::sharing::put_shares),
        )
        .route(
            "/shares/{type}/{id}/links",
            post(crate::sharing::create_link),
        )
        .route("/shares/view/{type}/{id}", get(crate::sharing::view_shared))
        .route("/public/share/peek", post(crate::sharing::public_peek))
        .route("/public/share/open", post(crate::sharing::public_open))
        .route(
            "/vault",
            get(crate::vault::list_items).post(crate::vault::create_item),
        )
        .route(
            "/vault/{id}",
            get(crate::vault::get_item)
                .patch(crate::vault::patch_item)
                .delete(crate::vault::delete_item),
        )
        .route("/vault/{id}/reveal", post(crate::vault::reveal))
        .route("/vault/{id}/access-log", get(crate::vault::access_log))
        .route(
            "/teams",
            get(crate::teams::list_teams).post(crate::teams::create_team),
        )
        .route("/teams/join", post(crate::teams::join_team))
        .route(
            "/teams/{id}",
            get(crate::teams::get_team)
                .patch(crate::teams::patch_team)
                .delete(crate::teams::delete_team),
        )
        .route(
            "/teams/{id}/invite-code",
            post(crate::teams::reset_invite_code),
        )
        .route(
            "/teams/{id}/members/{uid}",
            axum::routing::delete(crate::teams::remove_member),
        )
        .route("/classifier/providers", get(classifier_providers))
        .route("/theme", get(get_theme))
        .route("/theme/site", put(put_site_theme).delete(delete_site_theme))
        .route("/prefs", get(get_prefs))
        .route("/prefs/theme", put(put_prefs_theme))
        .fallback(api_not_found)
        .method_not_allowed_fallback(api_not_found)
        .layer(middleware::from_fn(body_limit_mw))
        .layer(middleware::from_fn_with_state(st.clone(), cors_mw))
        .with_state(st.clone());

    let app = Router::new()
        .nest(&api_prefix, api)
        .fallback(web_fallback)
        // 最外层：判定界面语言（接口错误、统一账号登录页、邮件等按它选择中文或英文）
        .layer(middleware::from_fn(crate::i18n::lang_mw))
        .with_state(st.clone());
    Ok((app, st))
}
