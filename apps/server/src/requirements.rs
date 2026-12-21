//! 需求（docs/API.md「需求」、docs/PLAN-requirements.md）：每个用户整理自己的需求说明（标题、Markdown 正文、
//! 状态、优先级、附件），可以分享给自己所在的团队，或分享给同在某个团队里的个人。
//!
//! 权限只在本模块收口：
//! - 作者可读写；接收方只读。读不到一律 404，不暴露需求是否存在。
//! - 分享给团队：作者和读者当前都还是这个团队的成员才可见（退出或被移出后立即不可见）。
//! - 分享给个人：两人当前仍同在某个团队里才可见。
//! - 附件是作者「文件」里 parent_id 为 `req:<id>` 的记录，占作者的文件空间；作者拿到 7 天有效的下载地址，
//!   读者拿到 24 小时有效的地址（取消分享后，已发出的地址最多再用 24 小时）。

use axum::body::Body;
use axum::extract::{Path, RawQuery, State};
use axum::http::HeaderMap;
use axum::response::Response;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde_json::{Map, Value, json};

use crate::app::{St, authenticate, no_content, ok_json, opt_str, parse_query, q_first, read_json};
use crate::attachments::SIGNATURE_TTL_SECONDS;
use crate::errors::{ApiError, ApiResult, bad_request, conflict, not_found};
use crate::files::{COLS as FILE_COLS, FileRow, file_json_ttl, req_parent, row_of as file_row};
use crate::jsutil::{js_trim, now_iso, truncate};
use crate::teams::{display_name, my_teams, role_in, share_a_team, teammates};
use crate::text::make_excerpt;

pub const STATUSES: [&str; 5] = ["draft", "open", "doing", "done", "closed"];
pub const PRIORITIES: [&str; 4] = ["low", "normal", "high", "urgent"];
pub const TITLE_MAX: usize = 200;
pub const BODY_MAX: usize = 200_000;
/// 每条需求最多附件数
pub const MAX_ATTACHMENTS: i64 = 50;
/// 每条需求最多分享目标数（团队 + 个人）
pub const MAX_SHARES: usize = 100;
/// 读者拿到的附件下载地址有效期
pub const READER_LINK_TTL_SECONDS: i64 = 24 * 3600;
const LIST_DEFAULT: i64 = 50;
const LIST_MAX: i64 = 200;

#[derive(Debug, Clone)]
pub struct ReqRow {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub body: String,
    pub status: String,
    pub priority: String,
    pub version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub owner_name: String,
}

const COLS: &str = "r.id, r.user_id, r.title, r.body, r.status, r.priority, r.version, r.created_at, r.updated_at, u.display_name, u.email";

fn req_of(r: &rusqlite::Row) -> rusqlite::Result<ReqRow> {
    let name: String = r.get(9)?;
    let email: String = r.get(10)?;
    Ok(ReqRow {
        id: r.get(0)?,
        user_id: r.get(1)?,
        title: r.get(2)?,
        body: r.get(3)?,
        status: r.get(4)?,
        priority: r.get(5)?,
        version: r.get(6)?,
        created_at: r.get(7)?,
        updated_at: r.get(8)?,
        owner_name: display_name(&name, &email),
    })
}

/// 可见条件（`?1` 为当前用户 id）：作者本人；或分享给了作者与读者共同所在的团队；
/// 或分享给了读者本人，且两人仍同在某个团队里。
const VISIBLE: &str = "(r.user_id = ?1 OR EXISTS (
    SELECT 1 FROM requirement_shares s WHERE s.req_id = r.id AND (
      (s.target_type = 'team'
        AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = s.target_id AND m.user_id = ?1)
        AND EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = s.target_id AND o.user_id = r.user_id))
      OR (s.target_type = 'user' AND s.target_id = ?1
        AND EXISTS (SELECT 1 FROM team_members x JOIN team_members y ON y.team_id = x.team_id
                    WHERE x.user_id = r.user_id AND y.user_id = ?1)))))";

/// 读取一条需求（当前用户可见时）。
pub fn get_visible(c: &Connection, uid: &str, id: &str) -> ApiResult<Option<ReqRow>> {
    Ok(c.query_row(
        &format!(
            "SELECT {COLS} FROM requirements r JOIN users u ON u.id = r.user_id WHERE r.id = ?2 AND {VISIBLE}"
        ),
        params![uid, id],
        req_of,
    )
    .optional()?)
}

fn must_visible(c: &Connection, uid: &str, id: &str) -> ApiResult<ReqRow> {
    get_visible(c, uid, id)?.ok_or_else(|| not_found("需求不存在"))
}

/// 只有作者能改：别人能看到时返回 403，看不到时 404。
fn must_own(c: &Connection, uid: &str, id: &str) -> ApiResult<ReqRow> {
    let r = must_visible(c, uid, id)?;
    if r.user_id != uid {
        return Err(ApiError::new(403, "forbidden", "只有作者可以修改这条需求"));
    }
    Ok(r)
}

/// 上传附件前的检查（files.rs 调用）：需求属于当前用户，且附件数没有超过上限。
pub fn check_attachment_slot(c: &Connection, uid: &str, req_id: &str) -> ApiResult<()> {
    must_own(c, uid, req_id)?;
    if attachment_count(c, uid, req_id)? >= MAX_ATTACHMENTS {
        return Err(bad_request(format!(
            "每条需求最多 {MAX_ATTACHMENTS} 个附件"
        )));
    }
    Ok(())
}

fn attachment_count(c: &Connection, owner: &str, req_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM files WHERE user_id = ? AND parent_id = ?",
        params![owner, req_parent(req_id)],
        |r| r.get(0),
    )?)
}

fn attachments(c: &Connection, r: &ReqRow) -> ApiResult<Vec<FileRow>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {FILE_COLS} FROM files WHERE user_id = ? AND parent_id = ? ORDER BY created_at, id"
    ))?;
    let rows = stmt
        .query_map(params![r.user_id, req_parent(&r.id)], file_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn must_attachment(c: &Connection, r: &ReqRow, fid: &str) -> ApiResult<FileRow> {
    c.query_row(
        &format!("SELECT {FILE_COLS} FROM files WHERE id = ? AND user_id = ? AND parent_id = ?"),
        params![fid, r.user_id, req_parent(&r.id)],
        file_row,
    )
    .optional()?
    .ok_or_else(|| not_found("附件不存在"))
}

/// 作者视角的分享目标：团队（作者仍是成员的）与个人。
fn shares_json(c: &Connection, r: &ReqRow) -> ApiResult<Value> {
    let mut stmt = c.prepare(
        "SELECT t.id, t.name, EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = ?2)
         FROM requirement_shares s JOIN teams t ON t.id = s.target_id
         WHERE s.req_id = ?1 AND s.target_type = 'team' ORDER BY t.name COLLATE NOCASE",
    )?;
    let teams = stmt
        .query_map(params![r.id, r.user_id], |x| {
            Ok(json!({ "id": x.get::<_, String>(0)?, "name": x.get::<_, String>(1)?, "active": x.get::<_, bool>(2)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = c.prepare(
        "SELECT u.id, u.display_name, u.email FROM requirement_shares s JOIN users u ON u.id = s.target_id
         WHERE s.req_id = ? AND s.target_type = 'user'",
    )?;
    let raw = stmt
        .query_map([&r.id], |x| {
            Ok((
                x.get::<_, String>(0)?,
                x.get::<_, String>(1)?,
                x.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut users = Vec::new();
    for (id, name, email) in raw {
        let active = share_a_team(c, &r.user_id, &id)?;
        users.push(json!({ "id": id, "name": display_name(&name, &email), "active": active }));
    }
    Ok(json!({ "teams": teams, "users": users }))
}

/// 读者视角：经由哪些团队、是否直接分享给了自己。
fn via_json(c: &Connection, r: &ReqRow, uid: &str) -> ApiResult<Value> {
    let mut stmt = c.prepare(
        "SELECT t.id, t.name FROM requirement_shares s JOIN teams t ON t.id = s.target_id
         WHERE s.req_id = ?1 AND s.target_type = 'team'
           AND EXISTS (SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = ?2)
           AND EXISTS (SELECT 1 FROM team_members o WHERE o.team_id = t.id AND o.user_id = ?3)
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let teams = stmt
        .query_map(params![r.id, uid, r.user_id], |x| {
            Ok(json!({ "id": x.get::<_, String>(0)?, "name": x.get::<_, String>(1)? }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let direct: bool = c.query_row(
        "SELECT EXISTS (SELECT 1 FROM requirement_shares WHERE req_id = ? AND target_type = 'user' AND target_id = ?)",
        params![r.id, uid],
        |x| x.get(0),
    )?;
    Ok(json!({ "teams": teams, "direct": direct }))
}

fn share_counts(c: &Connection, id: &str) -> ApiResult<(i64, i64)> {
    Ok(c.query_row(
        "SELECT IFNULL(SUM(target_type = 'team'), 0), IFNULL(SUM(target_type = 'user'), 0)
         FROM requirement_shares WHERE req_id = ?",
        [id],
        |x| Ok((x.get(0)?, x.get(1)?)),
    )?)
}

fn base_json(r: &ReqRow, uid: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("id".into(), json!(r.id));
    m.insert("title".into(), json!(r.title));
    m.insert("status".into(), json!(r.status));
    m.insert("priority".into(), json!(r.priority));
    m.insert("version".into(), json!(r.version));
    m.insert(
        "owner".into(),
        json!({ "id": r.user_id, "name": r.owner_name }),
    );
    m.insert("mine".into(), json!(r.user_id == uid));
    m.insert("created_at".into(), json!(r.created_at));
    m.insert("updated_at".into(), json!(r.updated_at));
    m
}

fn summary_json(c: &Connection, r: &ReqRow, uid: &str) -> ApiResult<Value> {
    let mut m = base_json(r, uid);
    m.insert("excerpt".into(), json!(make_excerpt(&r.body)));
    m.insert(
        "attachment_count".into(),
        json!(attachment_count(c, &r.user_id, &r.id)?),
    );
    if r.user_id == uid {
        let (teams, users) = share_counts(c, &r.id)?;
        m.insert("shared".into(), json!({ "teams": teams, "users": users }));
    }
    Ok(Value::Object(m))
}

fn detail_json(
    c: &Connection,
    st: &St,
    r: &ReqRow,
    uid: &str,
    lang: crate::i18n::Lang,
) -> ApiResult<Value> {
    let mine = r.user_id == uid;
    let ttl = if mine {
        SIGNATURE_TTL_SECONDS
    } else {
        READER_LINK_TTL_SECONDS
    };
    let mut m = base_json(r, uid);
    m.insert("body".into(), json!(r.body));
    m.insert(
        "attachments".into(),
        json!(
            attachments(c, r)?
                .iter()
                .map(|f| {
                    let mut v = file_json_ttl(st, f, lang, ttl);
                    if let Some(o) = v.as_object_mut() {
                        o.remove("parent_id");
                        o.remove("backend");
                    }
                    v
                })
                .collect::<Vec<_>>()
        ),
    );
    if mine {
        m.insert("shares".into(), shares_json(c, r)?);
    } else {
        m.insert("via".into(), via_json(c, r, uid)?);
    }
    Ok(Value::Object(m))
}

fn opt_enum(b: &Map<String, Value>, key: &str, list: &[&str]) -> ApiResult<Option<String>> {
    match b.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if list.contains(&s.as_str()) => Ok(Some(s.clone())),
        Some(_) => Err(bad_request(format!(
            "{key} 必须是 {} 之一",
            list.join(" / ")
        ))),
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

fn delete_objects(st: &St, objects: Vec<(String, String)>) {
    if objects.is_empty() {
        return;
    }
    let files = st.files.clone();
    tokio::spawn(async move {
        for (backend, key) in objects {
            if let Err(e) = files.0.store.delete(&backend, &key).await {
                tracing::warn!("删除对象失败（{backend} {key}）：{e}");
            }
        }
    });
}

// ───────────────────────────── 接口 ─────────────────────────────

/// `GET /requirements?scope=mine|shared|all&team_id=&status=&q=&limit=&offset=`
pub async fn list_requirements(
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
    let team = q_first(&q, "team_id")
        .filter(|s| !s.is_empty())
        .map(String::from);
    let status = q_first(&q, "status")
        .filter(|s| !s.is_empty())
        .map(String::from);
    if let Some(s) = &status {
        if !STATUSES.contains(&s.as_str()) {
            return Err(bad_request(format!(
                "status 必须是 {} 之一",
                STATUSES.join(" / ")
            )));
        }
    }
    let search = q_first(&q, "q")
        .map(|s| js_trim(s).to_string())
        .filter(|s| !s.is_empty());
    let limit = q_first(&q, "limit")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(LIST_DEFAULT)
        .clamp(1, LIST_MAX);
    let offset = q_first(&q, "offset")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);
    let v = st
        .db
        .run(move |c| {
            let mut sql = format!(
                "SELECT {COLS} FROM requirements r JOIN users u ON u.id = r.user_id WHERE {VISIBLE}"
            );
            let mut args: Vec<SqlValue> = vec![SqlValue::Text(uid.clone())];
            let mut push = |sql: &mut String, frag: &str, v: SqlValue| {
                args.push(v);
                sql.push_str(&frag.replace("?N", &format!("?{}", args.len())));
            };
            match scope.as_str() {
                "mine" => sql.push_str(" AND r.user_id = ?1"),
                "shared" => sql.push_str(" AND r.user_id != ?1"),
                _ => {}
            }
            if let Some(t) = &team {
                if role_in(c, &uid, t)?.is_none() {
                    return Err(not_found("团队不存在"));
                }
                push(
                    &mut sql,
                    " AND EXISTS (SELECT 1 FROM requirement_shares s2 WHERE s2.req_id = r.id AND s2.target_type = 'team' AND s2.target_id = ?N)
                      AND EXISTS (SELECT 1 FROM team_members o2 WHERE o2.team_id = ?N AND o2.user_id = r.user_id)",
                    SqlValue::Text(t.clone()),
                );
            }
            if let Some(s) = &status {
                push(&mut sql, " AND r.status = ?N", SqlValue::Text(s.clone()));
            }
            if let Some(s) = &search {
                push(
                    &mut sql,
                    " AND (r.title LIKE ?N ESCAPE '\\' OR r.body LIKE ?N ESCAPE '\\')",
                    SqlValue::Text(like_pattern(s)),
                );
            }
            sql.push_str(" ORDER BY r.updated_at DESC, r.id DESC");
            push(&mut sql, " LIMIT ?N", SqlValue::Integer(limit + 1));
            push(&mut sql, " OFFSET ?N", SqlValue::Integer(offset));
            let mut stmt = c.prepare(&sql)?;
            let mut rows = stmt
                .query_map(params_from_iter(args.iter()), req_of)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let more = rows.len() as i64 > limit;
            rows.truncate(limit as usize);
            let items = rows
                .iter()
                .map(|r| summary_json(c, r, &uid))
                .collect::<ApiResult<Vec<_>>>()?;
            Ok(json!({
                "items": items,
                "next_offset": if more { Some(offset + limit) } else { None },
            }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /requirements {title, body?, status?, priority?}`
pub async fn create_requirement(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let title = opt_str(&b, "title", TITLE_MAX)?
        .map(|s| js_trim(&s).to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("需求标题不能为空"))?;
    let text = opt_str(&b, "body", BODY_MAX)?.unwrap_or_default();
    let status = opt_enum(&b, "status", &STATUSES)?.unwrap_or_else(|| "draft".into());
    let priority = opt_enum(&b, "priority", &PRIORITIES)?.unwrap_or_else(|| "normal".into());
    let st2 = st.clone();
    let v = st
        .db
        .run(move |c| {
            let id = crate::ulid::ulid();
            let t = now_iso();
            c.execute(
                "INSERT INTO requirements (id, user_id, title, body, status, priority, version, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
                params![id, uid, truncate(&title, TITLE_MAX), text, status, priority, t, t],
            )?;
            let r = must_visible(c, &uid, &id)?;
            detail_json(c, &st2, &r, &uid, lang)
        })
        .await?;
    Ok(ok_json(201, &v))
}

/// `GET /requirements/:id`
pub async fn get_requirement(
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
            let r = must_visible(c, &uid, &id)?;
            detail_json(c, &st2, &r, &uid, lang)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `PATCH /requirements/:id {title?, body?, status?, priority?, version?}`：作者修改。
/// 带 `version` 时做乐观并发检查，不一致返回 409 和当前内容。
pub async fn patch_requirement(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let title = opt_str(&b, "title", TITLE_MAX)?.map(|s| js_trim(&s).to_string());
    if title.as_deref() == Some("") {
        return Err(bad_request("需求标题不能为空"));
    }
    let text = opt_str(&b, "body", BODY_MAX)?;
    let status = opt_enum(&b, "status", &STATUSES)?;
    let priority = opt_enum(&b, "priority", &PRIORITIES)?;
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
                        let current = detail_json(c, &st2, &r, &uid, lang)?;
                        return Err(
                            conflict("版本冲突：需求已在其他地方修改", "version_conflict")
                                .with_extra("current", current),
                        );
                    }
                }
                if title.is_none() && text.is_none() && status.is_none() && priority.is_none() {
                    return detail_json(c, &st2, &r, &uid, lang);
                }
                c.execute(
                    "UPDATE requirements SET title = ?, body = ?, status = ?, priority = ?,
                       version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?",
                    params![
                        title.as_deref().unwrap_or(&r.title),
                        text.as_deref().unwrap_or(&r.body),
                        status.as_deref().unwrap_or(&r.status),
                        priority.as_deref().unwrap_or(&r.priority),
                        now_iso(),
                        r.id,
                        uid
                    ],
                )?;
                let r = must_visible(c, &uid, &r.id)?;
                detail_json(c, &st2, &r, &uid, lang)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `DELETE /requirements/:id`：作者删除，附件一并删除。
pub async fn delete_requirement(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let objects = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let r = must_own(c, &uid, &id)?;
                let files = attachments(c, &r)?;
                c.execute(
                    "DELETE FROM files WHERE user_id = ? AND parent_id = ?",
                    params![uid, req_parent(&r.id)],
                )?;
                c.execute(
                    "DELETE FROM requirements WHERE id = ? AND user_id = ?",
                    params![r.id, uid],
                )?;
                Ok(files
                    .into_iter()
                    .filter_map(|f| Some((f.backend?, f.object_key?)))
                    .collect::<Vec<_>>())
            })
        })
        .await?;
    delete_objects(&st, objects);
    Ok(no_content())
}

fn id_list(b: &Map<String, Value>, key: &str) -> ApiResult<Vec<String>> {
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

/// `PUT /requirements/:id/shares {teams: [id], users: [id]}`：作者设置分享目标（整体替换）。
/// 团队必须是作者所在的团队；个人必须和作者同在某个团队里。
pub async fn put_shares(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let lang = crate::i18n::current();
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let teams = id_list(&b, "teams")?;
    let users = id_list(&b, "users")?;
    if teams.len() + users.len() > MAX_SHARES {
        return Err(bad_request(format!("最多分享给 {MAX_SHARES} 个团队或成员")));
    }
    let st2 = st.clone();
    let v = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let r = must_own(c, &uid, &id)?;
                for t in &teams {
                    if role_in(c, &uid, t)?.is_none() {
                        return Err(bad_request("只能分享给自己所在的团队"));
                    }
                }
                for u in &users {
                    if u == &uid || !share_a_team(c, &uid, u)? {
                        return Err(bad_request("只能分享给同一团队的成员"));
                    }
                }
                c.execute("DELETE FROM requirement_shares WHERE req_id = ?", [&r.id])?;
                let t = now_iso();
                for (kind, list) in [("team", &teams), ("user", &users)] {
                    for target in list {
                        c.execute(
                            "INSERT INTO requirement_shares (req_id, target_type, target_id, created_at) VALUES (?, ?, ?, ?)",
                            params![r.id, kind, target, t],
                        )?;
                    }
                }
                detail_json(c, &st2, &r, &uid, lang)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `GET /requirements/share-targets`：可以分享的团队和个人（同团队成员）。
pub async fn share_targets(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            let teams = my_teams(c, &uid)?
                .into_iter()
                .map(|(t, _)| json!({ "id": t.id, "name": t.name }))
                .collect::<Vec<_>>();
            let people = teammates(c, &uid)?
                .into_iter()
                .map(|(id, name, email)| json!({ "id": id, "name": name, "email": email }))
                .collect::<Vec<_>>();
            Ok(json!({ "teams": teams, "users": people }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `GET /requirements/:id/attachments/:fid/text?max=`：读者也能读的文本附件内容（给 agent 用）。
pub async fn attachment_text(
    State(st): State<St>,
    headers: HeaderMap,
    Path((id, fid)): Path<(String, String)>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let q = parse_query(raw.as_deref());
    let max = q_first(&q, "max")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(200_000)
        .clamp(1, crate::files::MAX_TEXT_BYTES);
    let f = st
        .db
        .run(move |c| {
            let r = must_visible(c, &uid, &id)?;
            must_attachment(c, &r, &fid)
        })
        .await?;
    let mime = f.mime.clone().unwrap_or_default();
    if !crate::files::is_text(&mime) {
        return Err(ApiError::new(
            415,
            "not_text",
            format!("这个文件不是文本（{mime}），请下载后查看"),
        ));
    }
    Ok(ok_json(200, &crate::files::read_text(&st, &f, max).await?))
}

/// `DELETE /requirements/:id/attachments/:fid`：作者删除附件。
pub async fn delete_attachment(
    State(st): State<St>,
    headers: HeaderMap,
    Path((id, fid)): Path<(String, String)>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let objects = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let r = must_own(c, &uid, &id)?;
                let f = must_attachment(c, &r, &fid)?;
                c.execute(
                    "DELETE FROM files WHERE id = ? AND user_id = ?",
                    params![f.id, uid],
                )?;
                c.execute(
                    "UPDATE requirements SET updated_at = ? WHERE id = ?",
                    params![now_iso(), r.id],
                )?;
                Ok(f.backend.zip(f.object_key).into_iter().collect::<Vec<_>>())
            })
        })
        .await?;
    delete_objects(&st, objects);
    Ok(no_content())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_escapes() {
        assert_eq!(like_pattern("50%_a\\"), "%50\\%\\_a\\\\%");
    }
}
