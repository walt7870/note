//! 通用分享（docs/PLAN-sharing-vault.md）：需求、密钥箱条目、笔记、文件都通过 `shares` 表分享给
//! 个人、团队或公网链接。本模块只管「谁能看」，内容怎么展示由各模块负责。
//!
//! - 个人 / 团队：只能分享给自己所在的团队、或同在某个团队里的人；可见性在读取时按当前团队关系计算，
//!   退出或被移出团队后立即不可见。接收方只读。
//! - 公网：见 `public` 相关函数，链接令牌只存哈希（和可再次复制用的密文）。

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use crate::errors::{ApiResult, bad_request};
use crate::jsutil::now_iso;
use crate::teams::{display_name, role_in, share_a_team};

/// 可分享的内容类型
pub const RES_TYPES: [&str; 4] = ["req", "vault", "note", "file"];
/// 每项内容最多分享目标数（团队 + 个人）
pub const MAX_TARGETS: usize = 100;

/// 内容的所有者与标题（不存在时 None）。笔记不含回收站；文件只含普通文件（不含文件夹和需求附件）。
pub fn res_info(
    c: &Connection,
    res_type: &str,
    res_id: &str,
) -> ApiResult<Option<(String, String)>> {
    let sql = match res_type {
        "req" => "SELECT user_id, title FROM requirements WHERE id = ?",
        "vault" => "SELECT user_id, title FROM vault_items WHERE id = ?",
        "note" => {
            "SELECT user_id, CASE WHEN title = '' THEN excerpt ELSE title END FROM notes
             WHERE id = ? AND status != 'trash' AND user_id IS NOT NULL"
        }
        "file" => {
            "SELECT user_id, name FROM files WHERE id = ? AND kind = 'file' AND status = 'ready'
             AND (parent_id IS NULL OR parent_id NOT LIKE 'req:%')"
        }
        _ => return Err(bad_request("不支持分享这种内容")),
    };
    Ok(c.query_row(sql, [res_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?)
}

/// 「分享给了 `?1` 这个用户」的 SQL 条件（个人 / 团队，不含公网链接）。
/// `res_type` 必须是 RES_TYPES 中的常量；`id_col`、`owner_col` 是外层查询的列名。
pub fn shared_to_sql(res_type: &'static str, id_col: &str, owner_col: &str) -> String {
    debug_assert!(RES_TYPES.contains(&res_type));
    format!(
        "EXISTS (SELECT 1 FROM shares s WHERE s.res_type = '{res_type}' AND s.res_id = {id_col}
           AND s.revoked_at IS NULL AND (
             (s.target_type = 'team'
               AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = s.target_id AND m.user_id = ?1)
               AND EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = s.target_id AND o.user_id = {owner_col}))
             OR (s.target_type = 'user' AND s.target_id = ?1
               AND EXISTS (SELECT 1 FROM team_members x JOIN team_members y ON y.team_id = x.team_id
                           WHERE x.user_id = {owner_col} AND y.user_id = ?1))))"
    )
}

/// 当前用户能否以读者身份看到这项内容（所有者本人另行判断）。
pub fn is_shared_to(
    c: &Connection,
    res_type: &'static str,
    res_id: &str,
    owner: &str,
    uid: &str,
) -> ApiResult<bool> {
    let sql = format!(
        "SELECT {} FROM (SELECT ?2 AS rid, ?3 AS owner)",
        shared_to_sql(res_type, "rid", "owner")
    );
    Ok(c.query_row(&sql, params![uid, res_id, owner], |r| r.get(0))?)
}

/// 所有者视角的个人 / 团队分享目标；`active` 表示这个目标当前是否真的能看到。
pub fn targets_json(c: &Connection, res_type: &str, res_id: &str, owner: &str) -> ApiResult<Value> {
    let mut stmt = c.prepare(
        "SELECT t.id, t.name, EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = ?3)
         FROM shares s JOIN teams t ON t.id = s.target_id
         WHERE s.res_type = ?1 AND s.res_id = ?2 AND s.target_type = 'team' AND s.revoked_at IS NULL
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let teams = stmt
        .query_map(params![res_type, res_id, owner], |x| {
            Ok(json!({ "id": x.get::<_, String>(0)?, "name": x.get::<_, String>(1)?, "active": x.get::<_, bool>(2)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = c.prepare(
        "SELECT u.id, u.display_name, u.email FROM shares s JOIN users u ON u.id = s.target_id
         WHERE s.res_type = ? AND s.res_id = ? AND s.target_type = 'user' AND s.revoked_at IS NULL
         ORDER BY s.created_at",
    )?;
    let raw = stmt
        .query_map(params![res_type, res_id], |x| {
            Ok((
                x.get::<_, String>(0)?,
                x.get::<_, String>(1)?,
                x.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut users = Vec::new();
    for (id, name, email) in raw {
        let active = share_a_team(c, owner, &id)?;
        users.push(json!({ "id": id, "name": display_name(&name, &email), "active": active }));
    }
    Ok(json!({ "teams": teams, "users": users }))
}

/// 读者视角：经由哪些团队、是否直接分享给了自己。
pub fn via_json(
    c: &Connection,
    res_type: &str,
    res_id: &str,
    owner: &str,
    uid: &str,
) -> ApiResult<Value> {
    let mut stmt = c.prepare(
        "SELECT t.id, t.name FROM shares s JOIN teams t ON t.id = s.target_id
         WHERE s.res_type = ?1 AND s.res_id = ?2 AND s.target_type = 'team' AND s.revoked_at IS NULL
           AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = ?3)
           AND EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = t.id AND o.user_id = ?4)
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let teams = stmt
        .query_map(params![res_type, res_id, uid, owner], |x| {
            Ok(json!({ "id": x.get::<_, String>(0)?, "name": x.get::<_, String>(1)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let direct: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM shares WHERE res_type = ? AND res_id = ? AND target_type = 'user'
           AND target_id = ? AND revoked_at IS NULL)",
        params![res_type, res_id, uid],
        |x| x.get(0),
    )?;
    Ok(json!({ "teams": teams, "direct": direct }))
}

/// 个人 / 团队 / 有效公网链接的数量（列表里显示「已分享」用）。
pub fn counts(c: &Connection, res_type: &str, res_id: &str) -> ApiResult<(i64, i64, i64)> {
    Ok(c.query_row(
        "SELECT IFNULL(SUM(target_type = 'team'), 0), IFNULL(SUM(target_type = 'user'), 0),
                IFNULL(SUM(target_type = 'public' AND (expires_at IS NULL OR expires_at > ?3)
                           AND (max_views IS NULL OR view_count < max_views) AND failed_codes < ?4), 0)
         FROM shares WHERE res_type = ?1 AND res_id = ?2 AND revoked_at IS NULL",
        params![res_type, res_id, now_iso(), MAX_FAILED_CODES],
        |x| Ok((x.get(0)?, x.get(1)?, x.get(2)?)),
    )?)
}

pub fn counts_json(c: &Connection, res_type: &str, res_id: &str) -> ApiResult<Value> {
    let (teams, users, links) = counts(c, res_type, res_id)?;
    Ok(json!({ "teams": teams, "users": users, "links": links }))
}

/// 访问码连续错误这么多次后链接锁定
pub const MAX_FAILED_CODES: i64 = 10;

/// 整体替换个人 / 团队分享目标（公网链接不受影响）。调用方已确认 `owner` 是内容所有者。
pub fn set_targets(
    c: &Connection,
    owner: &str,
    res_type: &str,
    res_id: &str,
    teams: &[String],
    users: &[String],
) -> ApiResult<()> {
    if teams.len() + users.len() > MAX_TARGETS {
        return Err(bad_request(format!(
            "最多分享给 {MAX_TARGETS} 个团队或成员"
        )));
    }
    for t in teams {
        if role_in(c, owner, t)?.is_none() {
            return Err(bad_request("只能分享给自己所在的团队"));
        }
    }
    for u in users {
        if u == owner || !share_a_team(c, owner, u)? {
            return Err(bad_request("只能分享给同一团队的成员"));
        }
    }
    c.execute(
        "DELETE FROM shares WHERE res_type = ? AND res_id = ? AND target_type IN ('team', 'user')",
        params![res_type, res_id],
    )?;
    let t = now_iso();
    for (kind, list) in [("team", teams), ("user", users)] {
        for target in list {
            c.execute(
                "INSERT INTO shares (id, owner_id, res_type, res_id, target_type, target_id, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![crate::ulid::ulid(), owner, res_type, res_id, kind, target, t],
            )?;
        }
    }
    Ok(())
}

/// 内容删除时一并删除它的全部分享（含公网链接）。
pub fn delete_for(c: &Connection, res_type: &str, res_id: &str) -> ApiResult<()> {
    c.execute(
        "DELETE FROM shares WHERE res_type = ? AND res_id = ?",
        params![res_type, res_id],
    )?;
    Ok(())
}

/// 请求体里的 id 数组（去重，每个不超过 64 字符）。
pub fn id_list(b: &Map<String, Value>, key: &str) -> ApiResult<Vec<String>> {
    match b.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(a)) => {
            let mut out: Vec<String> = Vec::new();
            for x in a {
                match x {
                    Value::String(s) if !s.is_empty() && s.len() <= 64 => {
                        if !out.contains(s) {
                            out.push(s.clone());
                        }
                    }
                    _ => return Err(bad_request(format!("{key} 必须是 id 数组"))),
                }
            }
            Ok(out)
        }
        Some(_) => Err(bad_request(format!("{key} 必须是 id 数组"))),
    }
}

// ───────────────────────────── 公网链接 ─────────────────────────────

use std::net::SocketAddr;

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, RawQuery, Request, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use subtle::ConstantTimeEq;

use crate::app::{
    St, authenticate, client_ip, no_content, ok_json, parse_query, q_first, read_json,
};
use crate::auth::sha256_hex;
use crate::errors::{ApiError, not_found};
use crate::jsutil::{now_ms, parse_iso_ms};

/// 公网链接上的签名下载地址最长有效期（实际到期时间按整点向上取整，最多再多不到 1 小时）
pub const PUBLIC_LINK_TTL_SECONDS: i64 = 3600;
/// 每项内容最多同时有效的公网链接数
pub const MAX_LINKS: i64 = 20;
const CODE_MIN: usize = 4;
const CODE_MAX: usize = 64;
/// 有效期上限：密钥箱 30 天，其余 365 天
const VAULT_MAX_HOURS: i64 = 30 * 24;
const OTHER_MAX_HOURS: i64 = 365 * 24;
const MAX_VIEWS_LIMIT: i64 = 10_000;

fn code_hash(secret: &str, share_id: &str, code: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC 接受任意长度密钥");
    mac.update(format!("share-code.{share_id}.{code}").as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

fn token_aad(share_id: &str) -> String {
    format!("share:{share_id}:token")
}

#[derive(Debug, Clone)]
pub struct LinkRow {
    pub id: String,
    pub owner_id: String,
    pub res_type: String,
    pub res_id: String,
    pub token_enc: Option<Vec<u8>>,
    pub code_hash: Option<String>,
    pub expires_at: Option<String>,
    pub max_views: Option<i64>,
    pub view_count: i64,
    pub failed_codes: i64,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

const LINK_COLS: &str =
    "id, owner_id, res_type, res_id, token_enc, code_hash, expires_at, max_views, view_count,
    failed_codes, created_at, revoked_at";

fn link_of(r: &rusqlite::Row) -> rusqlite::Result<LinkRow> {
    Ok(LinkRow {
        id: r.get(0)?,
        owner_id: r.get(1)?,
        res_type: r.get(2)?,
        res_id: r.get(3)?,
        token_enc: r.get(4)?,
        code_hash: r.get(5)?,
        expires_at: r.get(6)?,
        max_views: r.get(7)?,
        view_count: r.get(8)?,
        failed_codes: r.get(9)?,
        created_at: r.get(10)?,
        revoked_at: r.get(11)?,
    })
}

impl LinkRow {
    /// active | revoked | expired | used_up | locked
    pub fn state(&self, now: i64) -> &'static str {
        if self.revoked_at.is_some() {
            "revoked"
        } else if self
            .expires_at
            .as_deref()
            .and_then(parse_iso_ms)
            .is_some_and(|e| e <= now)
        {
            "expired"
        } else if self.max_views.is_some_and(|m| self.view_count >= m) {
            "used_up"
        } else if self.failed_codes >= MAX_FAILED_CODES {
            "locked"
        } else {
            "active"
        }
    }

    fn remaining_seconds(&self, now: i64) -> Option<i64> {
        self.expires_at
            .as_deref()
            .and_then(parse_iso_ms)
            .map(|e| ((e - now) / 1000).max(0))
    }

    /// 签名下载地址的有效期：1 小时与链接剩余有效期中较短者（至少 60 秒）
    pub fn file_ttl(&self) -> i64 {
        self.remaining_seconds(now_ms())
            .map_or(PUBLIC_LINK_TTL_SECONDS, |r| r.min(PUBLIC_LINK_TTL_SECONDS))
            .max(60)
    }
}

/// 公网链接地址：NOTE_PUBLIC_URL + `#/s/<令牌>`；没配置公开地址时为 None，由前端用当前页面地址拼。
pub fn link_url(st: &St, token: &str) -> Option<String> {
    st.config
        .public_url
        .as_ref()
        .map(|u| format!("{u}#/s/{token}"))
}

fn link_json(st: &St, l: &LinkRow) -> Value {
    let token = l
        .token_enc
        .as_ref()
        .and_then(|d| st.vault.decrypt_str(&token_aad(&l.id), d));
    json!({
        "id": l.id,
        "token": token,
        "url": token.as_deref().and_then(|t| link_url(st, t)),
        "has_code": l.code_hash.is_some(),
        "expires_at": l.expires_at,
        "max_views": l.max_views,
        "view_count": l.view_count,
        "state": l.state(now_ms()),
        "created_at": l.created_at,
    })
}

fn links_of(c: &Connection, res_type: &str, res_id: &str) -> ApiResult<Vec<LinkRow>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {LINK_COLS} FROM shares WHERE res_type = ? AND res_id = ? AND target_type = 'public'
           AND revoked_at IS NULL ORDER BY created_at DESC"
    ))?;
    Ok(stmt
        .query_map(params![res_type, res_id], link_of)?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

fn check_type(t: &str) -> ApiResult<&'static str> {
    RES_TYPES
        .iter()
        .find(|x| **x == t)
        .copied()
        .ok_or_else(|| bad_request("不支持分享这种内容"))
}

/// 只有所有者能管理分享；不存在或不是自己的一律 404。
fn must_own_res(c: &Connection, uid: &str, res_type: &str, res_id: &str) -> ApiResult<String> {
    match res_info(c, res_type, res_id)? {
        Some((owner, title)) if owner == uid => Ok(title),
        _ => Err(not_found("内容不存在")),
    }
}

fn shares_full_json(
    st: &St,
    c: &Connection,
    res_type: &str,
    res_id: &str,
    owner: &str,
) -> ApiResult<Value> {
    let mut v = targets_json(c, res_type, res_id, owner)?;
    let links = links_of(c, res_type, res_id)?
        .iter()
        .map(|l| link_json(st, l))
        .collect::<Vec<_>>();
    v["links"] = json!(links);
    v["public_url_configured"] = json!(st.config.share_url.is_some());
    Ok(v)
}

/// `GET /shares/{type}/{id}`：所有者查看个人 / 团队分享与公网链接。
pub async fn get_shares(
    State(st): State<St>,
    headers: HeaderMap,
    Path((res_type, res_id)): Path<(String, String)>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let rt = check_type(&res_type)?;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            must_own_res(c, &uid, rt, &res_id)?;
            shares_full_json(&st2, c, rt, &res_id, &uid)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `PUT /shares/{type}/{id} {teams, users}`：整体替换个人 / 团队分享。
pub async fn put_shares(
    State(st): State<St>,
    headers: HeaderMap,
    Path((res_type, res_id)): Path<(String, String)>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let rt = check_type(&res_type)?;
    let b = read_json(body).await?;
    let teams = id_list(&b, "teams")?;
    let users = id_list(&b, "users")?;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                must_own_res(c, &uid, rt, &res_id)?;
                set_targets(c, &uid, rt, &res_id, &teams, &users)?;
                shares_full_json(&st2, c, rt, &res_id, &uid)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /shares/{type}/{id}/links {expires_in_hours?, code?, max_views?}`：新建公网链接。
/// 密钥箱必须设有效期（最长 30 天）；其余可不设（永久），设了最长 365 天。
pub async fn create_link(
    State(st): State<St>,
    headers: HeaderMap,
    Path((res_type, res_id)): Path<(String, String)>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let rt = check_type(&res_type)?;
    let b = read_json(body).await?;
    let max_hours = if rt == "vault" {
        VAULT_MAX_HOURS
    } else {
        OTHER_MAX_HOURS
    };
    let hours = match b.get("expires_in_hours") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => match n.as_i64() {
            Some(h) if (1..=max_hours).contains(&h) => Some(h),
            _ => {
                return Err(bad_request(format!(
                    "有效期必须在 1 到 {max_hours} 小时之间"
                )));
            }
        },
        Some(_) => return Err(bad_request("expires_in_hours 必须是整数")),
    };
    if rt == "vault" && hours.is_none() {
        return Err(bad_request("密钥箱的公开链接必须设置有效期"));
    }
    let code = match b.get("code") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => {
            let n = s.chars().count();
            if !(CODE_MIN..=CODE_MAX).contains(&n) {
                return Err(bad_request(format!(
                    "访问码需要 {CODE_MIN} 到 {CODE_MAX} 个字符"
                )));
            }
            Some(s.clone())
        }
        Some(_) => return Err(bad_request("code 必须是字符串")),
    };
    let max_views = match b.get("max_views") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => match n.as_i64() {
            Some(m) if (1..=MAX_VIEWS_LIMIT).contains(&m) => Some(m),
            _ => {
                return Err(bad_request(format!(
                    "查看次数必须在 1 到 {MAX_VIEWS_LIMIT} 之间"
                )));
            }
        },
        Some(_) => return Err(bad_request("max_views 必须是整数")),
    };
    let st2 = st.clone();
    let v = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                must_own_res(c, &uid, rt, &res_id)?;
                let live: i64 = c.query_row(
                    "SELECT COUNT(*) FROM shares WHERE res_type = ? AND res_id = ? AND target_type = 'public' AND revoked_at IS NULL",
                    params![rt, res_id],
                    |r| r.get(0),
                )?;
                if live >= MAX_LINKS {
                    return Err(bad_request(format!("每项内容最多 {MAX_LINKS} 个公开链接，请先撤销不用的")));
                }
                let id = crate::ulid::ulid();
                let mut raw = [0u8; 24];
                getrandom::fill(&mut raw).map_err(|e| ApiError::new(500, "internal", e.to_string()))?;
                let token = URL_SAFE_NO_PAD.encode(raw);
                let token_enc = st2.vault.encrypt_str(&token_aad(&id), &token);
                let code_h = code.as_deref().map(|cd| code_hash(&st2.config.signing_secret, &id, cd));
                let expires = hours.map(|h| {
                    chrono::DateTime::from_timestamp_millis(now_ms() + h * 3_600_000)
                        .unwrap_or_default()
                        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                });
                c.execute(
                    "INSERT INTO shares (id, owner_id, res_type, res_id, target_type, token_hash, token_enc, code_hash,
                       expires_at, max_views, created_at) VALUES (?, ?, ?, ?, 'public', ?, ?, ?, ?, ?, ?)",
                    params![id, uid, rt, res_id, sha256_hex(&token), token_enc, code_h, expires, max_views, now_iso()],
                )?;
                let l = c.query_row(&format!("SELECT {LINK_COLS} FROM shares WHERE id = ?"), [&id], link_of)?;
                Ok(link_json(&st2, &l))
            })
        })
        .await?;
    Ok(ok_json(201, &v))
}

/// `DELETE /shares/links/{id}`：所有者撤销公网链接（保留记录）。
pub async fn revoke_link(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    st.db
        .run(move |c| {
            let n = c.execute(
                "UPDATE shares SET revoked_at = ?, token_enc = NULL WHERE id = ? AND owner_id = ?
                   AND target_type = 'public' AND revoked_at IS NULL",
                params![now_iso(), id, uid],
            )?;
            if n == 0 {
                return Err(not_found("链接不存在"));
            }
            Ok(())
        })
        .await?;
    Ok(no_content())
}

/// `GET /shares/targets`：可以分享的团队和个人（同团队成员）。
pub async fn share_targets(st: State<St>, headers: HeaderMap) -> ApiResult<Response> {
    crate::requirements::share_targets(st, headers).await
}

/// `GET /shares/mine`：我分享出去的全部内容（个人 / 团队 / 有效的公网链接），方便一处查看和撤销。
pub async fn my_shares(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let mut stmt = c.prepare(
                "SELECT DISTINCT res_type, res_id FROM shares WHERE owner_id = ? AND revoked_at IS NULL
                 ORDER BY created_at DESC LIMIT 500",
            )?;
            let keys = stmt
                .query_map([&uid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut items = Vec::new();
            for (rt, rid) in keys {
                let Some((owner, title)) = res_info(c, &rt, &rid)? else {
                    continue;
                };
                if owner != uid {
                    continue;
                }
                let mut v = shares_full_json(&st2, c, &rt, &rid, &uid)?;
                let links: Vec<Value> = v["links"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|l| l["state"] == "active")
                    .collect();
                v["links"] = json!(links);
                if v["teams"].as_array().is_none_or(|a| a.is_empty())
                    && v["users"].as_array().is_none_or(|a| a.is_empty())
                    && links.is_empty()
                {
                    continue;
                }
                v["type"] = json!(rt);
                v["id"] = json!(rid);
                v["title"] = json!(title);
                items.push(v);
            }
            Ok(json!({ "items": items }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `GET /shares/with-me?type=`：别人分享给我的内容（需求、密钥箱、笔记、文件）。
pub async fn shared_with_me(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let only = q_first(&q, "type")
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(t) = &only {
        check_type(t)?;
    }
    let v = st
        .db
        .run(move |c| {
            let parts: [(&'static str, &str, &str); 4] = [
                ("req", "SELECT r.id, r.title, r.updated_at, r.user_id FROM requirements r", "r"),
                ("vault", "SELECT r.id, r.title, r.updated_at, r.user_id FROM vault_items r", "r"),
                (
                    "note",
                    "SELECT r.id, CASE WHEN r.title = '' THEN r.excerpt ELSE r.title END, r.updated_at, r.user_id
                     FROM notes r",
                    "r",
                ),
                ("file", "SELECT r.id, r.name, r.updated_at, r.user_id FROM files r", "r"),
            ];
            let mut items = Vec::new();
            for (rt, select, a) in parts {
                if only.as_deref().is_some_and(|o| o != rt) {
                    continue;
                }
                let extra = match rt {
                    "note" => " AND r.status != 'trash'",
                    "file" => " AND r.kind = 'file' AND r.status = 'ready'",
                    _ => "",
                };
                let sql = format!(
                    "{select} WHERE r.user_id != ?1 AND {}{extra} ORDER BY r.updated_at DESC LIMIT 200",
                    shared_to_sql(rt, &format!("{a}.id"), &format!("{a}.user_id"))
                );
                let mut stmt = c.prepare(&sql)?;
                let rows = stmt
                    .query_map([&uid], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for (id, title, updated, owner) in rows {
                    let (name, email): (String, String) = c.query_row(
                        "SELECT display_name, email FROM users WHERE id = ?",
                        [&owner],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?;
                    items.push(json!({
                        "type": rt,
                        "id": id,
                        "title": title,
                        "updated_at": updated,
                        "owner": { "id": owner, "name": display_name(&name, &email) },
                    }));
                }
            }
            items.sort_by(|a, b| b["updated_at"].as_str().cmp(&a["updated_at"].as_str()));
            Ok(json!({ "items": items }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

// ───────────────────────────── 公网访问（不需要登录） ─────────────────────────────

fn no_store(mut res: Response) -> Response {
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        "x-robots-tag",
        HeaderValue::from_static("noindex, nofollow"),
    );
    res
}

fn gone(state: &str) -> ApiError {
    let (code, msg) = match state {
        "expired" => ("link_expired", "链接已过期"),
        "used_up" => ("link_used_up", "链接的查看次数已用完"),
        "locked" => ("link_locked", "访问码错误次数过多，链接已锁定"),
        _ => ("link_revoked", "链接已被分享人撤销"),
    };
    ApiError::new(410, code, msg)
}

fn find_link(c: &Connection, token: &str) -> ApiResult<LinkRow> {
    if token.is_empty() || token.len() > 100 {
        return Err(not_found("链接不存在"));
    }
    c.query_row(
        &format!("SELECT {LINK_COLS} FROM shares WHERE token_hash = ? AND target_type = 'public'"),
        [sha256_hex(token)],
        link_of,
    )
    .optional()?
    .ok_or_else(|| not_found("链接不存在"))
}

fn take_rate(st: &St, ip: &str) -> ApiResult<()> {
    let key = format!("share:{ip}");
    if st.share_limiter.try_take(&key) {
        Ok(())
    } else {
        Err(ApiError::new(429, "rate_limited", "请求太频繁，请稍后再试")
            .with_extra("retry_after", json!(st.share_limiter.retry_after(&key))))
    }
}

async fn read_public(st: &St, req: Request) -> ApiResult<(String, Option<String>, String)> {
    let remote = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    let ip = client_ip(remote, req.headers());
    take_rate(st, &ip)?;
    let b = read_json(req.into_body()).await?;
    let token = match b.get("token") {
        Some(Value::String(s)) => s.trim().to_string(),
        _ => return Err(bad_request("缺少链接令牌")),
    };
    let code = match b.get("code") {
        Some(Value::String(s)) if !s.is_empty() => Some(s.chars().take(CODE_MAX).collect()),
        _ => None,
    };
    Ok((token, code, ip))
}

/// `POST /public/share/peek {token}`：链接概况（不计查看次数）。设了访问码时不返回标题。
pub async fn public_peek(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let (token, _, _) = read_public(&st, req).await?;
    let v = st
        .db
        .run(move |c| {
            let l = find_link(c, &token)?;
            let state = l.state(now_ms());
            if state != "active" {
                return Err(gone(state));
            }
            let Some((owner, title)) = res_info(c, &l.res_type, &l.res_id)? else {
                return Err(not_found("内容已被删除"));
            };
            let (name, email): (String, String) = c.query_row(
                "SELECT display_name, email FROM users WHERE id = ?",
                [&owner],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok(json!({
                "type": l.res_type,
                "title": if l.code_hash.is_some() { Value::Null } else { json!(title) },
                "owner_name": display_name(&name, &email),
                "needs_code": l.code_hash.is_some(),
                "expires_at": l.expires_at,
                "views_left": l.max_views.map(|m| (m - l.view_count).max(0)),
            }))
        })
        .await?;
    Ok(no_store(ok_json(200, &v)))
}

/// `POST /public/share/open {token, code?}`：校验访问码、计一次查看并返回内容。
pub async fn public_open(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let (token, code, ip) = read_public(&st, req).await?;
    let st2 = st.clone();
    let v = st
        .db
        .run(move |conn| {
            let l = find_link(conn, &token)?;
            let state = l.state(now_ms());
            if state != "active" {
                return Err(gone(state));
            }
            if let Some(expected) = &l.code_hash {
                let ok = code.as_deref().is_some_and(|cd| {
                    code_hash(&st2.config.signing_secret, &l.id, cd)
                        .as_bytes()
                        .ct_eq(expected.as_bytes())
                        .into()
                });
                if !ok {
                    if code.is_none() {
                        return Err(ApiError::new(401, "code_required", "需要访问码"));
                    }
                    conn.execute(
                        "UPDATE shares SET failed_codes = failed_codes + 1 WHERE id = ?",
                        [&l.id],
                    )?;
                    let left = (MAX_FAILED_CODES - l.failed_codes - 1).max(0);
                    if left == 0 {
                        return Err(gone("locked"));
                    }
                    return Err(ApiError::new(403, "code_wrong", "访问码不对")
                        .with_extra("attempts_left", json!(left)));
                }
            }
            crate::db::tx(conn, |c| {
                let n = c.execute(
                    "UPDATE shares SET view_count = view_count + 1, failed_codes = 0
                     WHERE id = ?1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?2)
                       AND (max_views IS NULL OR view_count < max_views) AND failed_codes < ?3",
                    params![l.id, now_iso(), MAX_FAILED_CODES],
                )?;
                if n == 0 {
                    return Err(gone("used_up"));
                }
                let content = public_content(&st2, c, &l, &ip)?;
                let left = l.max_views.map(|m| (m - l.view_count - 1).max(0));
                Ok(json!({
                    "type": l.res_type,
                    "expires_at": l.expires_at,
                    "views_left": left,
                    "content": content,
                }))
            })
        })
        .await?;
    Ok(no_store(ok_json(200, &v)))
}

/// 公网链接打开后返回的内容（各类型只给只读展示需要的字段）。
fn public_content(st: &St, c: &Connection, l: &LinkRow, ip: &str) -> ApiResult<Value> {
    let lang = crate::i18n::current();
    match l.res_type.as_str() {
        "req" => {
            crate::requirements::public_json(st, c, &l.res_id, &l.owner_id, l.file_ttl(), lang)
        }
        "vault" => {
            let r = crate::vault::get_by_id(c, &l.res_id)?
                .filter(|r| r.user_id == l.owner_id)
                .ok_or_else(|| not_found("内容已被删除"))?;
            let mut m = crate::vault::meta_json(&r, None);
            m.remove("version");
            let p = crate::vault::plain(st, &r)?;
            m.insert("secret".into(), p["secret"].clone());
            m.insert("notes".into(), p["notes"].clone());
            crate::vault::log_access(c, &r, None, "public", Some(&l.id), ip)?;
            Ok(Value::Object(m))
        }
        "note" => note_view(st, c, &l.res_id, &l.owner_id, l.file_ttl()),
        "file" => file_view(st, c, &l.res_id, &l.owner_id, l.file_ttl(), lang),
        _ => Err(not_found("内容不存在")),
    }
}

/// 只读笔记（分享接收方与公网）：正文、来源链接、图片（签名地址，只有显示版，原图要令牌）。
pub fn note_view(st: &St, c: &Connection, id: &str, owner: &str, ttl: i64) -> ApiResult<Value> {
    let n = c
        .query_row(
            "SELECT n.id, n.kind, n.title, n.body_md, n.created_at, n.updated_at, u.display_name, u.email
             FROM notes n JOIN users u ON u.id = n.user_id
             WHERE n.id = ? AND n.user_id = ? AND n.status != 'trash'",
            params![id, owner],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    display_name(&r.get::<_, String>(6)?, &r.get::<_, String>(7)?),
                ))
            },
        )
        .optional()?
        .ok_or_else(|| not_found("内容已被删除"))?;
    let source: Option<(Option<String>, Option<String>)> = c
        .query_row(
            "SELECT app, url FROM sources WHERE note_id = ?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let mut stmt = c.prepare(&format!(
        "SELECT {} FROM attachments WHERE note_id = ? AND user_id = ? ORDER BY created_at, id",
        crate::attachments::COLS
    ))?;
    let attachments = stmt
        .query_map(params![id, owner], crate::attachments::row_from)?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .iter()
        .map(|a| {
            let (exp, sig) = crate::attachments::sign_attachment_ttl(
                &st.config.signing_secret,
                owner,
                &a.id,
                ttl,
            );
            a.to_json(&format!(
                "{}/attachments/{}?exp={exp}&sig={sig}",
                st.api_prefix, a.id
            ))
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "id": n.0,
        "kind": n.1,
        "title": n.2,
        "body_md": n.3,
        "created_at": n.4,
        "updated_at": n.5,
        "owner": { "id": owner, "name": n.6 },
        "source": source.map(|(app, url)| json!({ "app": app, "url": url })),
        "attachments": attachments,
    }))
}

/// 只读文件（分享接收方与公网）：名称、大小、类型、短期下载地址。
pub fn file_view(
    st: &St,
    c: &Connection,
    id: &str,
    owner: &str,
    ttl: i64,
    lang: crate::i18n::Lang,
) -> ApiResult<Value> {
    let f = c
        .query_row(
            &format!(
                "SELECT {} FROM files WHERE id = ? AND user_id = ? AND kind = 'file' AND status = 'ready'
                 AND (parent_id IS NULL OR parent_id NOT LIKE 'req:%')",
                crate::files::COLS
            ),
            params![id, owner],
            crate::files::row_of,
        )
        .optional()?
        .ok_or_else(|| not_found("内容已被删除"))?;
    let (name, email): (String, String) = c.query_row(
        "SELECT display_name, email FROM users WHERE id = ?",
        [owner],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let mut v = crate::files::file_json_ttl(st, &f, lang, ttl);
    if let Some(o) = v.as_object_mut() {
        for k in [
            "parent_id",
            "backend",
            "node",
            "node_name",
            "source_url",
            "status",
            "error",
            "progress",
        ] {
            o.remove(k);
        }
        o.insert(
            "owner".into(),
            json!({ "id": owner, "name": display_name(&name, &email) }),
        );
    }
    Ok(v)
}

/// 读者查看分享给自己的笔记或文件：`GET /shares/view/{type}/{id}`（需求、密钥箱用各自的接口）。
pub async fn view_shared(
    State(st): State<St>,
    headers: HeaderMap,
    Path((res_type, res_id)): Path<(String, String)>,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let rt = check_type(&res_type)?;
    if !matches!(rt, "note" | "file") {
        return Err(bad_request("需求和密钥箱请用各自的接口查看"));
    }
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let Some((owner, _)) = res_info(c, rt, &res_id)? else {
                return Err(not_found("内容不存在"));
            };
            if owner != uid && !is_shared_to(c, rt, &res_id, &owner, &uid)? {
                return Err(not_found("内容不存在"));
            }
            let ttl = crate::requirements::READER_LINK_TTL_SECONDS;
            let mut v = if rt == "note" {
                note_view(&st2, c, &res_id, &owner, ttl)?
            } else {
                file_view(&st2, c, &res_id, &owner, ttl, lang)?
            };
            v["mine"] = json!(owner == uid);
            if owner != uid {
                v["via"] = via_json(c, rt, &res_id, &owner, &uid)?;
            }
            Ok(v)
        })
        .await?;
    Ok(ok_json(200, &v))
}
