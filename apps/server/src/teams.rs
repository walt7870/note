//! 团队（docs/API.md「团队」）：需求可以分享给团队，或分享给同在某个团队里的个人。
//!
//! - 任何已登录用户都能建团队，建团队的人是所有者（role = owner），其余成员为 member。
//! - 加入靠邀请码：所有者把邀请码发给别人，对方在「团队」里输入后加入；所有者可以重置邀请码让旧码失效。
//! - 所有者可以移除成员、改名、解散团队；成员可以自行退出。所有者不能退出，只能解散。
//! - 成员关系是本服务自己的数据，不从统一登录或其他系统推导。
//! - 非成员访问团队一律 404，不暴露团队是否存在。

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::Response;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use crate::app::{St, authenticate, no_content, ok_json, opt_str, read_json};
use crate::errors::{ApiError, ApiResult, bad_request, not_found};
use crate::jsutil::{js_trim, now_iso};

pub const TEAM_NAME_MAX: usize = 40;
/// 每人最多加入（含创建）的团队数
pub const MAX_TEAMS_PER_USER: i64 = 50;
/// 每个团队最多成员数
pub const MAX_MEMBERS: i64 = 200;
const CODE_LEN: usize = 10;
/// 邀请码字符表：去掉容易看错的 0/O、1/I/L
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone)]
pub struct TeamRow {
    pub id: String,
    pub name: String,
    pub invite_code: String,
    pub created_at: String,
    pub updated_at: String,
}

fn team_of(r: &rusqlite::Row) -> rusqlite::Result<TeamRow> {
    Ok(TeamRow {
        id: r.get(0)?,
        name: r.get(1)?,
        invite_code: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
    })
}

const TEAM_COLS: &str = "t.id, t.name, t.invite_code, t.created_at, t.updated_at";

/// 对外显示的名字：昵称，没有时用邮箱 @ 前面的部分。
pub fn display_name(name: &str, email: &str) -> String {
    let n = js_trim(name);
    if n.is_empty() {
        email.split('@').next().unwrap_or(email).to_string()
    } else {
        n.to_string()
    }
}

fn new_code() -> ApiResult<String> {
    let mut bytes = [0u8; CODE_LEN];
    getrandom::fill(&mut bytes).map_err(ApiError::internal)?;
    Ok(bytes
        .iter()
        .map(|b| CODE_ALPHABET[*b as usize % CODE_ALPHABET.len()] as char)
        .collect())
}

/// 规范化用户输入的邀请码：去空白和连字符，转大写。
fn normalize_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .flat_map(|c| c.to_uppercase())
        .collect()
}

/// 当前用户在团队里的角色；不是成员返回 None。
pub fn role_in(c: &Connection, uid: &str, team_id: &str) -> ApiResult<Option<String>> {
    Ok(c.query_row(
        "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?",
        params![team_id, uid],
        |r| r.get(0),
    )
    .optional()?)
}

/// 取团队，并确认当前用户是成员（否则 404）。
fn must_member(c: &Connection, uid: &str, team_id: &str) -> ApiResult<(TeamRow, String)> {
    let row = c
        .query_row(
            &format!(
                "SELECT {TEAM_COLS}, m.role FROM teams t JOIN team_members m ON m.team_id = t.id
                 WHERE t.id = ? AND m.user_id = ?"
            ),
            params![team_id, uid],
            |r| Ok((team_of(r)?, r.get::<_, String>(5)?)),
        )
        .optional()?;
    row.ok_or_else(|| not_found("团队不存在"))
}

fn must_owner(c: &Connection, uid: &str, team_id: &str) -> ApiResult<TeamRow> {
    let (t, role) = must_member(c, uid, team_id)?;
    if role != "owner" {
        return Err(ApiError::new(403, "forbidden", "只有团队所有者可以这样做"));
    }
    Ok(t)
}

fn member_count(c: &Connection, team_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM team_members WHERE team_id = ?",
        [team_id],
        |r| r.get(0),
    )?)
}

fn team_json(c: &Connection, t: &TeamRow, role: &str) -> ApiResult<Value> {
    let mut v = json!({
        "id": t.id,
        "name": t.name,
        "role": role,
        "member_count": member_count(c, &t.id)?,
        "created_at": t.created_at,
        "updated_at": t.updated_at,
    });
    if role == "owner" {
        v["invite_code"] = json!(t.invite_code);
    }
    Ok(v)
}

fn members_json(c: &Connection, team_id: &str) -> ApiResult<Vec<Value>> {
    let mut stmt = c.prepare(
        "SELECT u.id, u.display_name, u.email, m.role, m.joined_at, u.status
         FROM team_members m JOIN users u ON u.id = m.user_id
         WHERE m.team_id = ? ORDER BY m.role = 'owner' DESC, m.joined_at",
    )?;
    let rows = stmt
        .query_map([team_id], |r| {
            let name: String = r.get(1)?;
            let email: String = r.get(2)?;
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "name": display_name(&name, &email),
                "email": email,
                "role": r.get::<_, String>(3)?,
                "joined_at": r.get::<_, String>(4)?,
                "active": r.get::<_, String>(5)? == "active",
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn detail_json(c: &Connection, t: &TeamRow, role: &str) -> ApiResult<Value> {
    let mut v = team_json(c, t, role)?;
    v["members"] = json!(members_json(c, &t.id)?);
    Ok(v)
}

fn teams_joined(c: &Connection, uid: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT COUNT(*) FROM team_members WHERE user_id = ?",
        [uid],
        |r| r.get(0),
    )?)
}

/// 当前用户所在的团队（按名称排序）：(团队, 角色)。
pub fn my_teams(c: &Connection, uid: &str) -> ApiResult<Vec<(TeamRow, String)>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {TEAM_COLS}, m.role FROM teams t JOIN team_members m ON m.team_id = t.id
         WHERE m.user_id = ? ORDER BY t.name COLLATE NOCASE, t.created_at"
    ))?;
    let rows = stmt
        .query_map([uid], |r| Ok((team_of(r)?, r.get::<_, String>(5)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 和当前用户同在至少一个团队里的其他用户（分享给个人时的候选）：(id, 名字, 邮箱)。
pub fn teammates(c: &Connection, uid: &str) -> ApiResult<Vec<(String, String, String)>> {
    let mut stmt = c.prepare(
        "SELECT DISTINCT u.id, u.display_name, u.email FROM team_members a
         JOIN team_members b ON b.team_id = a.team_id AND b.user_id != a.user_id
         JOIN users u ON u.id = b.user_id
         WHERE a.user_id = ? AND u.status = 'active'",
    )?;
    let mut rows = stmt
        .query_map([uid], |r| {
            let name: String = r.get(1)?;
            let email: String = r.get(2)?;
            Ok((r.get::<_, String>(0)?, display_name(&name, &email), email))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.sort_by_key(|a| a.1.to_lowercase());
    Ok(rows)
}

/// 两个用户是否同在某个团队里。
pub fn share_a_team(c: &Connection, a: &str, b: &str) -> ApiResult<bool> {
    Ok(c.query_row(
        "SELECT EXISTS (SELECT 1 FROM team_members x JOIN team_members y ON y.team_id = x.team_id
                        WHERE x.user_id = ? AND y.user_id = ?)",
        params![a, b],
        |r| r.get(0),
    )?)
}

fn clean_team_name(b: &crate::app::Obj) -> ApiResult<Option<String>> {
    Ok(opt_str(b, "name", TEAM_NAME_MAX)?.map(|s| js_trim(&s).to_string()))
}

// ───────────────────────────── 接口 ─────────────────────────────

/// `GET /teams`：我所在的团队。
pub async fn list_teams(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            let items = my_teams(c, &uid)?
                .iter()
                .map(|(t, role)| team_json(c, t, role))
                .collect::<ApiResult<Vec<_>>>()?;
            Ok(json!({ "items": items }))
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /teams {name}`：新建团队，创建者为所有者。
pub async fn create_team(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = clean_team_name(&b)?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("团队名称不能为空"))?;
    let v = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                if teams_joined(c, &uid)? >= MAX_TEAMS_PER_USER {
                    return Err(bad_request(format!(
                        "最多加入 {MAX_TEAMS_PER_USER} 个团队"
                    )));
                }
                let id = crate::ulid::ulid();
                let t = now_iso();
                c.execute(
                    "INSERT INTO teams (id, name, invite_code, created_by, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?)",
                    params![id, name, new_code()?, uid, t, t],
                )?;
                c.execute(
                    "INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
                    params![id, uid, t],
                )?;
                let (team, role) = must_member(c, &uid, &id)?;
                detail_json(c, &team, &role)
            })
        })
        .await?;
    Ok(ok_json(201, &v))
}

/// `GET /teams/:id`：团队详情与成员（成员可见）。
pub async fn get_team(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            let (t, role) = must_member(c, &uid, &id)?;
            detail_json(c, &t, &role)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `PATCH /teams/:id {name}`：改名（所有者）。
pub async fn patch_team(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = clean_team_name(&b)?;
    if name.as_deref() == Some("") {
        return Err(bad_request("团队名称不能为空"));
    }
    let v = st
        .db
        .run(move |c| {
            must_owner(c, &uid, &id)?;
            if let Some(n) = &name {
                c.execute(
                    "UPDATE teams SET name = ?, updated_at = ? WHERE id = ?",
                    params![n, now_iso(), id],
                )?;
            }
            let (t, role) = must_member(c, &uid, &id)?;
            detail_json(c, &t, &role)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `DELETE /teams/:id`：解散团队（所有者）。分享给这个团队的记录随之删除。
pub async fn delete_team(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    st.db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                must_owner(c, &uid, &id)?;
                c.execute(
                    "DELETE FROM requirement_shares WHERE target_type = 'team' AND target_id = ?",
                    [&id],
                )?;
                c.execute("DELETE FROM team_members WHERE team_id = ?", [&id])?;
                c.execute("DELETE FROM teams WHERE id = ?", [&id])?;
                Ok(())
            })
        })
        .await?;
    Ok(no_content())
}

/// `POST /teams/:id/invite-code`：重置邀请码（所有者），旧码立即失效。
pub async fn reset_invite_code(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let v = st
        .db
        .run(move |c| {
            must_owner(c, &uid, &id)?;
            c.execute(
                "UPDATE teams SET invite_code = ?, updated_at = ? WHERE id = ?",
                params![new_code()?, now_iso(), id],
            )?;
            let (t, role) = must_member(c, &uid, &id)?;
            detail_json(c, &t, &role)
        })
        .await?;
    Ok(ok_json(200, &v))
}

/// `POST /teams/join {code}`：凭邀请码加入。输错按账号限速。
pub async fn join_team(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let key = format!("team-join:{uid}");
    let wait = st.public_limiter.retry_after(&key);
    if wait > 0 {
        return Err(ApiError::new(
            429,
            "rate_limited",
            format!("尝试次数过多，请 {} 分钟后再试", (wait + 59) / 60),
        ));
    }
    let b = read_json(body).await?;
    let code = opt_str(&b, "code", 64)?
        .map(|s| normalize_code(&s))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("请输入邀请码"))?;
    let u2 = uid.clone();
    let res = st
        .db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let team: Option<TeamRow> = c
                    .query_row(
                        &format!("SELECT {TEAM_COLS} FROM teams t WHERE t.invite_code = ?"),
                        [&code],
                        team_of,
                    )
                    .optional()?;
                let Some(t) = team else {
                    return Ok(None);
                };
                if role_in(c, &u2, &t.id)?.is_none() {
                    if teams_joined(c, &u2)? >= MAX_TEAMS_PER_USER {
                        return Err(bad_request(format!(
                            "最多加入 {MAX_TEAMS_PER_USER} 个团队"
                        )));
                    }
                    if member_count(c, &t.id)? >= MAX_MEMBERS {
                        return Err(bad_request(format!(
                            "这个团队已满（最多 {MAX_MEMBERS} 人）"
                        )));
                    }
                    c.execute(
                        "INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
                        params![t.id, u2, now_iso()],
                    )?;
                }
                let (t, role) = must_member(c, &u2, &t.id)?;
                Ok(Some(detail_json(c, &t, &role)?))
            })
        })
        .await?;
    match res {
        Some(v) => Ok(ok_json(200, &v)),
        None => {
            st.public_limiter.record(&key);
            Err(ApiError::new(
                404,
                "invalid_code",
                "邀请码无效，请向团队所有者确认",
            ))
        }
    }
}

/// `DELETE /teams/:id/members/:uid`：所有者移除成员，或成员自己退出（uid 为自己）。
pub async fn remove_member(
    State(st): State<St>,
    headers: HeaderMap,
    Path((id, member)): Path<(String, String)>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    st.db
        .run(move |conn| {
            crate::db::tx(conn, |c| {
                let (_, my_role) = must_member(c, &uid, &id)?;
                if member == uid {
                    if my_role == "owner" {
                        return Err(bad_request(
                            "所有者不能退出团队；不再需要这个团队时可以解散它",
                        ));
                    }
                } else {
                    if my_role != "owner" {
                        return Err(ApiError::new(403, "forbidden", "只有团队所有者可以这样做"));
                    }
                    if role_in(c, &member, &id)?.is_none() {
                        return Err(not_found("成员不存在"));
                    }
                }
                c.execute(
                    "DELETE FROM team_members WHERE team_id = ? AND user_id = ?",
                    params![id, member],
                )?;
                Ok(())
            })
        })
        .await?;
    Ok(no_content())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_normalization() {
        assert_eq!(normalize_code(" abcd-ef 23 "), "ABCDEF23");
        let c = new_code().unwrap();
        assert_eq!(c.len(), CODE_LEN);
        assert!(c.bytes().all(|b| CODE_ALPHABET.contains(&b)));
    }

    #[test]
    fn names() {
        assert_eq!(display_name("  ", "amy@example.com"), "amy");
        assert_eq!(display_name("小明", "amy@example.com"), "小明");
    }
}
