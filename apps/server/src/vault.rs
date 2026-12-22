//! 密钥箱（docs/PLAN-sharing-vault.md）：保存账号密码、授权 Key 等。
//!
//! - `title`、`kind`、`url`、`username` 明文存（列表与搜索用）；`secret`、`notes` 加密存（vaultkey.rs）。
//! - 列表与详情不返回明文；`POST /vault/:id/reveal` 才解密返回，并记入访问日志。
//! - 取明文的权限：网页登录会话（kind=session）；API 令牌必须精确带 `secrets` scope（`admin` 不算）。
//! - 只有所有者能改、删、分享；个人 / 团队分享的接收方只读（可以取明文，同样记日志）。
//! - 不进搜索、知识库、导出；明文不写日志。

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, RawQuery, Request, State};
use axum::http::HeaderMap;
use axum::response::Response;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde_json::{Map, Value, json};

use crate::app::{
    St, authenticate, client_ip, no_content, ok_json, opt_str, parse_query, q_first, read_json,
};
use crate::auth::AuthContext;
use crate::errors::{ApiError, ApiResult, bad_request, conflict, not_found};
use crate::jsutil::{js_trim, now_iso};
use crate::sharing;
use crate::teams::display_name;

pub const KINDS: [&str; 3] = ["login", "api_key", "other"];
pub const TITLE_MAX: usize = 200;
pub const URL_MAX: usize = 2000;
pub const USERNAME_MAX: usize = 500;
pub const SECRET_MAX: usize = 10_000;
pub const NOTES_MAX: usize = 20_000;
const LIST_MAX: i64 = 500;
const LOG_LIMIT: i64 = 100;

#[derive(Debug, Clone)]
pub struct VaultRow {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub title: String,
    pub url: String,
    pub username: String,
    pub secret_enc: Option<Vec<u8>>,
    pub notes_enc: Option<Vec<u8>>,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub owner_name: String,
}

const COLS: &str =
    "v.id, v.user_id, v.kind, v.title, v.url, v.username, v.secret_enc, v.notes_enc, v.version,
    v.created_at, v.updated_at, u.display_name, u.email";

fn row_of(r: &rusqlite::Row) -> rusqlite::Result<VaultRow> {
    let name: String = r.get(11)?;
    let email: String = r.get(12)?;
    Ok(VaultRow {
        id: r.get(0)?,
        user_id: r.get(1)?,
        kind: r.get(2)?,
        title: r.get(3)?,
        url: r.get(4)?,
        username: r.get(5)?,
        secret_enc: r.get(6)?,
        notes_enc: r.get(7)?,
        version: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        owner_name: display_name(&name, &email),
    })
}

fn visible() -> String {
    format!(
        "(v.user_id = ?1 OR {})",
        sharing::shared_to_sql("vault", "v.id", "v.user_id")
    )
}

pub fn aad(id: &str, field: &str) -> String {
    format!("vault:{id}:{field}")
}

fn get_visible(c: &Connection, uid: &str, id: &str) -> ApiResult<Option<VaultRow>> {
    Ok(c.query_row(
        &format!(
            "SELECT {COLS} FROM vault_items v JOIN users u ON u.id = v.user_id WHERE v.id = ?2 AND {}",
            visible()
        ),
        params![uid, id],
        row_of,
    )
    .optional()?)
}

fn must_visible(c: &Connection, uid: &str, id: &str) -> ApiResult<VaultRow> {
    get_visible(c, uid, id)?.ok_or_else(|| not_found("条目不存在"))
}

fn must_own(c: &Connection, uid: &str, id: &str) -> ApiResult<VaultRow> {
    let r = must_visible(c, uid, id)?;
    if r.user_id != uid {
        return Err(ApiError::new(
            403,
            "forbidden",
            "只有所有者可以修改这个条目",
        ));
    }
    Ok(r)
}

/// 所有者删除用户时、或按 id 读取（公网分享）用。
pub fn get_by_id(c: &Connection, id: &str) -> ApiResult<Option<VaultRow>> {
    Ok(c.query_row(
        &format!(
            "SELECT {COLS} FROM vault_items v JOIN users u ON u.id = v.user_id WHERE v.id = ?"
        ),
        [id],
        row_of,
    )
    .optional()?)
}

/// 不含明文的条目信息
pub fn meta_json(r: &VaultRow, uid: Option<&str>) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("id".into(), json!(r.id));
    m.insert("kind".into(), json!(r.kind));
    m.insert("title".into(), json!(r.title));
    m.insert("url".into(), json!(r.url));
    m.insert("username".into(), json!(r.username));
    m.insert("has_secret".into(), json!(r.secret_enc.is_some()));
    m.insert("has_notes".into(), json!(r.notes_enc.is_some()));
    m.insert("version".into(), json!(r.version));
    m.insert(
        "owner".into(),
        json!({ "id": r.user_id, "name": r.owner_name }),
    );
    if let Some(uid) = uid {
        m.insert("mine".into(), json!(r.user_id == uid));
    }
    m.insert("created_at".into(), json!(r.created_at));
    m.insert("updated_at".into(), json!(r.updated_at));
    m
}

fn detail_json(c: &Connection, r: &VaultRow, uid: &str) -> ApiResult<Value> {
    let mut m = meta_json(r, Some(uid));
    if r.user_id == uid {
        m.insert(
            "shares".into(),
            sharing::targets_json(c, "vault", &r.id, &r.user_id)?,
        );
        m.insert("shared".into(), sharing::counts_json(c, "vault", &r.id)?);
    } else {
        m.insert(
            "via".into(),
            sharing::via_json(c, "vault", &r.id, &r.user_id, uid)?,
        );
    }
    Ok(Value::Object(m))
}

/// 解密明文；钥匙不对或数据损坏时报 500（不会是用户输入的问题）。
pub fn plain(st: &St, r: &VaultRow) -> ApiResult<Value> {
    let dec = |field: &str, data: &Option<Vec<u8>>| -> ApiResult<Option<String>> {
        match data {
            None => Ok(None),
            Some(d) => st
                .vault
                .decrypt_str(&aad(&r.id, field), d)
                .map(Some)
                .ok_or_else(|| {
                    ApiError::new(
                        500,
                        "vault_decrypt_failed",
                        "解密失败，请联系管理员检查密钥文件",
                    )
                }),
        }
    };
    Ok(json!({
        "secret": dec("secret", &r.secret_enc)?,
        "notes": dec("notes", &r.notes_enc)?,
    }))
}

/// 记录一次取明文。
pub fn log_access(
    c: &Connection,
    r: &VaultRow,
    viewer: Option<&str>,
    via: &str,
    share_id: Option<&str>,
    ip: &str,
) -> ApiResult<()> {
    c.execute(
        "INSERT INTO vault_access_log (item_id, owner_id, viewer_id, via, share_id, ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        params![r.id, r.user_id, viewer, via, share_id, ip, now_iso()],
    )?;
    Ok(())
}

/// 取明文的权限：网页登录会话，或精确带 `secrets` scope 的令牌。
pub fn can_reveal(ctx: &AuthContext) -> bool {
    ctx.token.kind == "session" || ctx.token.scopes.iter().any(|s| s == "secrets")
}

fn opt_kind(b: &Map<String, Value>) -> ApiResult<Option<String>> {
    match b.get("kind") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if KINDS.contains(&s.as_str()) => Ok(Some(s.clone())),
        Some(_) => Err(bad_request(format!(
            "kind 必须是 {} 之一",
            KINDS.join(" / ")
        ))),
    }
}

/// 可清空的加密字段：缺省不改；null 或空串清空；字符串加密保存。
enum SecretField {
    Keep,
    Clear,
    Set(String),
}

fn secret_field(b: &Map<String, Value>, key: &str, max: usize) -> ApiResult<SecretField> {
    match b.get(key) {
        None => Ok(SecretField::Keep),
        Some(Value::Null) => Ok(SecretField::Clear),
        Some(Value::String(s)) if s.is_empty() => Ok(SecretField::Clear),
        Some(Value::String(s)) => {
            if s.chars().count() > max {
                return Err(bad_request(format!("{key} 不能超过 {max} 个字符")));
            }
            Ok(SecretField::Set(s.clone()))
        }
        Some(_) => Err(bad_request(format!("{key} 必须是字符串"))),
    }
}

fn enc(st: &St, id: &str, field: &str, f: SecretField, old: Option<Vec<u8>>) -> Option<Vec<u8>> {
    match f {
        SecretField::Keep => old,
        SecretField::Clear => None,
        SecretField::Set(s) => Some(st.vault.encrypt_str(&aad(id, field), &s)),
    }
}

fn like_pattern(s: &str) -> String {
    format!(
        "%{}%",
        s.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    )
}

// ───────────────────────────── 接口 ─────────────────────────────

/// `GET /vault?scope=mine|shared|all&kind=&q=`：条目列表（不含明文）。
pub async fn list_items(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let scope = q_first(&q, "scope").unwrap_or("all").to_string();
    if !["mine", "shared", "all"].contains(&scope.as_str()) {
        return Err(bad_request("scope 必须是 mine / shared / all 之一"));
    }
    let kind = q_first(&q, "kind")
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(k) = &kind {
        if !KINDS.contains(&k.as_str()) {
            return Err(bad_request(format!(
                "kind 必须是 {} 之一",
                KINDS.join(" / ")
            )));
        }
    }
    let search = q_first(&q, "q")
        .map(|s| js_trim(s).to_string())
        .filter(|s| !s.is_empty());
    let v = st
        .db
        .run(move |c| {
            let mut sql = format!(
                "SELECT {COLS} FROM vault_items v JOIN users u ON u.id = v.user_id WHERE {}",
                visible()
            );
            let mut args: Vec<SqlValue> = vec![SqlValue::Text(uid.clone())];
            match scope.as_str() {
                "mine" => sql.push_str(" AND v.user_id = ?1"),
                "shared" => sql.push_str(" AND v.user_id != ?1"),
                _ => {}
            }
            if let Some(k) = &kind {
                args.push(SqlValue::Text(k.clone()));
                sql.push_str(&format!(" AND v.kind = ?{}", args.len()));
            }
            if let Some(s) = &search {
                args.push(SqlValue::Text(like_pattern(s)));
                let n = args.len();
                sql.push_str(&format!(
                    " AND (v.title LIKE ?{n} ESCAPE '\\' OR v.url LIKE ?{n} ESCAPE '\\' OR v.username LIKE ?{n} ESCAPE '\\')"
                ));
            }
            sql.push_str(&format!(" ORDER BY v.title COLLATE NOCASE, v.id LIMIT {LIST_MAX}"));
            let mut stmt = c.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(args.iter()), row_of)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut items = Vec::new();
            for r in &rows {
                let mut m = meta_json(r, Some(&uid));
                if r.user_id == uid {
                    m.insert("shared".into(), sharing::counts_json(c, "vault", &r.id)?);
                }
                items.push(Value::Object(m));
            }
            Ok(json!({ "items": items }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /vault {kind?, title, url?, username?, secret?, notes?}`
pub async fn create_item(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let title = opt_str(&b, "title", TITLE_MAX)?
        .map(|s| js_trim(&s).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("名称不能为空"))?;
    let kind = opt_kind(&b)?.unwrap_or_else(|| "login".into());
    let url = opt_str(&b, "url", URL_MAX)?
        .map(|s| js_trim(&s).to_string())
        .unwrap_or_default();
    let username = opt_str(&b, "username", USERNAME_MAX)?.unwrap_or_default();
    let secret = secret_field(&b, "secret", SECRET_MAX)?;
    let notes = secret_field(&b, "notes", NOTES_MAX)?;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let id = crate::ulid::ulid();
            let secret_enc = enc(&st2, &id, "secret", secret, None);
            let notes_enc = enc(&st2, &id, "notes", notes, None);
            let t = now_iso();
            c.execute(
                "INSERT INTO vault_items (id, user_id, kind, title, url, username, secret_enc, notes_enc, version, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                params![id, uid, kind, title, url, username, secret_enc, notes_enc, t, t],
            )?;
            let r = must_visible(c, &uid, &id)?;
            detail_json(c, &r, &uid)
        })
        .await?;
    Ok(ok_json(201, &v))
}

/// `GET /vault/:id`：条目信息（不含明文）。
pub async fn get_item(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            let r = must_visible(c, &uid, &id)?;
            detail_json(c, &r, &uid)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `PATCH /vault/:id {kind?, title?, url?, username?, secret?, notes?, version?}`：所有者修改。
/// secret / notes 缺省不改，传 null 或空串清空。带 version 时做乐观并发检查。
pub async fn patch_item(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let title = opt_str(&b, "title", TITLE_MAX)?.map(|s| js_trim(&s).to_string());
    if title.as_deref() == Some("") {
        return Err(bad_request("名称不能为空"));
    }
    let kind = opt_kind(&b)?;
    let url = opt_str(&b, "url", URL_MAX)?.map(|s| js_trim(&s).to_string());
    let username = opt_str(&b, "username", USERNAME_MAX)?;
    let secret = secret_field(&b, "secret", SECRET_MAX)?;
    let notes = secret_field(&b, "notes", NOTES_MAX)?;
    let version = match b.get("version") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) if n.as_i64().is_some() => n.as_i64(),
        Some(_) => return Err(bad_request("version 必须是整数")),
    };
    let st2 = st.clone();
    let v = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let r = must_own(c, &uid, &id)?;
                if let Some(v) = version {
                    if v != r.version {
                        return Err(conflict("版本冲突：条目已在其他地方修改", "version_conflict")
                            .with_extra("current", detail_json(c, &r, &uid)?));
                    }
                }
                let secret_enc = enc(&st2, &r.id, "secret", secret, r.secret_enc.clone());
                let notes_enc = enc(&st2, &r.id, "notes", notes, r.notes_enc.clone());
                c.execute(
                    "UPDATE vault_items SET kind = ?, title = ?, url = ?, username = ?, secret_enc = ?, notes_enc = ?,
                       version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?",
                    params![
                        kind.as_deref().unwrap_or(&r.kind),
                        title.as_deref().unwrap_or(&r.title),
                        url.as_deref().unwrap_or(&r.url),
                        username.as_deref().unwrap_or(&r.username),
                        secret_enc,
                        notes_enc,
                        now_iso(),
                        r.id,
                        uid
                    ],
                )?;
                let r = must_visible(c, &uid, &r.id)?;
                detail_json(c, &r, &uid)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `DELETE /vault/:id`：所有者删除，分享与访问日志一并删除。
pub async fn delete_item(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    st.db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let r = must_own(c, &uid, &id)?;
                c.execute(
                    "DELETE FROM vault_items WHERE id = ? AND user_id = ?",
                    params![r.id, uid],
                )?;
                c.execute("DELETE FROM vault_access_log WHERE item_id = ?", [&r.id])?;
                sharing::delete_for(c, "vault", &r.id)
            })
        })
        .await?;
    Ok(no_content())
}

/// `POST /vault/:id/reveal`：取明文（所有者或分享接收方），记入访问日志。
pub async fn reveal(
    State(st): State<St>,
    Path(id): Path<String>,
    req: Request,
) -> ApiResult<Response> {
    let remote = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    let ip = client_ip(remote, req.headers());
    let ctx = authenticate(&st, req.headers(), "read").await?;
    if !can_reveal(&ctx) {
        return Err(ApiError::new(
            403,
            "forbidden",
            "这个令牌没有读取密码的权限（需要单独授予 secrets 权限）",
        ));
    }
    let via = if ctx.token.kind == "session" {
        "web"
    } else {
        "token"
    };
    let uid = ctx.user.id.clone();
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let r = must_visible(c, &uid, &id)?;
            let v = plain(&st2, &r)?;
            log_access(c, &r, Some(&uid), via, None, &ip)?;
            Ok(v)
        })
        .await?;
    let mut res = ok_json(200, &v);
    res.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    Ok(res)
}

/// `GET /vault/:id/access-log`：所有者查看最近的取明文记录。
pub async fn access_log(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            let r = must_own(c, &uid, &id)?;
            let mut stmt = c.prepare(
                "SELECT l.via, l.created_at, l.viewer_id, u.display_name, u.email
                 FROM vault_access_log l LEFT JOIN users u ON u.id = l.viewer_id
                 WHERE l.item_id = ? ORDER BY l.id DESC LIMIT ?",
            )?;
            let items = stmt
                .query_map(params![r.id, LOG_LIMIT], |x| {
                    let viewer: Option<String> = x.get(2)?;
                    let name: Option<String> = x.get(3)?;
                    let email: Option<String> = x.get(4)?;
                    Ok(json!({
                        "via": x.get::<_, String>(0)?,
                        "at": x.get::<_, String>(1)?,
                        "viewer": viewer.map(|id| json!({
                            "id": id,
                            "name": display_name(name.as_deref().unwrap_or(""), email.as_deref().unwrap_or("")),
                        })),
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(json!({ "items": items }))
        })
        .await?;
    Ok(ok_json(200, &v))
}
