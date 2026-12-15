//! 多用户：用户、邀请码、邮箱验证/重置令牌、站点设置与个人设置、旧数据认领。
//! 契约见 docs/API.md「多用户与账号（v1）」。
//!
//! 安全要点：
//! - 邮箱一律 trim + 小写后保存与比较；
//! - 验证、重置令牌只存 SHA-256，一次性，有过期时间；同类新令牌签发时作废旧的；
//! - 邀请码使用计数用一条带条件的 UPDATE 原子递增（调用方在 BEGIN IMMEDIATE 事务里执行）。

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};

use crate::auth::sha256_hex;
use crate::errors::{ApiError, ApiResult, bad_request_code};
use crate::jsutil::{iso, js_trim, now_iso};
use crate::theme::{get_setting, put_setting};
use crate::ulid::ulid;

pub const ROLES: [&str; 2] = ["admin", "member"];
pub const STATUSES: [&str; 2] = ["active", "disabled"];
pub const REGISTRATION_MODES: [&str; 3] = ["invite", "open", "closed"];

pub const PASSWORD_MIN_CHARS: usize = 6;
pub const PASSWORD_MAX_CHARS: usize = 128;
pub const DISPLAY_NAME_MAX: usize = 50;
pub const SITE_NAME_MAX: usize = 40;
pub const DEFAULT_SITE_NAME: &str = "笔记";

/// 验证邮件 24 小时有效，重置链接 30 分钟有效。
pub const VERIFY_TTL_MINUTES: i64 = 24 * 60;
pub const RESET_TTL_MINUTES: i64 = 30;

pub const SETTING_REGISTRATION: &str = "site.registration";
pub const SETTING_SITE_NAME: &str = "site.name";

/// 邀请码字母表：去掉易混的 0/O、1/I/L。
const INVITE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
pub const INVITE_CODE_LEN: usize = 12;

#[derive(Debug, Clone)]
pub struct User {
    pub id: String,
    pub email: String,
    pub password_hash: String,
    pub display_name: String,
    pub role: String,
    pub status: String,
    pub email_verified_at: Option<String>,
    pub created_at: String,
    pub last_login_at: Option<String>,
}

impl User {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
    pub fn is_active(&self) -> bool {
        self.status == "active"
    }
    /// `GET /me` 与登录响应里的 user。
    pub fn public_json(&self) -> Value {
        json!({
            "id": self.id,
            "email": self.email,
            "display_name": self.display_name,
            "role": self.role,
            "created_at": self.created_at,
        })
    }
    /// 管理员用户列表（不含密码哈希）。
    pub fn admin_json(&self) -> Value {
        json!({
            "id": self.id,
            "email": self.email,
            "display_name": self.display_name,
            "role": self.role,
            "status": self.status,
            "email_verified": self.email_verified_at.is_some(),
            "email_verified_at": self.email_verified_at,
            "created_at": self.created_at,
            "last_login_at": self.last_login_at,
        })
    }
}

pub const USER_COLS: &str = "id, email, password_hash, display_name, role, status, email_verified_at, created_at, last_login_at";

pub fn user_from_row(r: &Row) -> rusqlite::Result<User> {
    Ok(User {
        id: r.get(0)?,
        email: r.get(1)?,
        password_hash: r.get(2)?,
        display_name: r.get(3)?,
        role: r.get(4)?,
        status: r.get(5)?,
        email_verified_at: r.get(6)?,
        created_at: r.get(7)?,
        last_login_at: r.get(8)?,
    })
}

// ---------- 校验 ----------

/// 邮箱规范化：去掉首尾空白并转小写。
pub fn normalize_email(raw: &str) -> String {
    js_trim(raw).to_lowercase()
}

/// 简单的邮箱格式检查（不做 RFC 全量校验）：一个 @，两侧非空，域名含点，无空白与控制字符，总长 ≤ 254。
pub fn valid_email(email: &str) -> bool {
    if email.is_empty() || email.len() > 254 {
        return false;
    }
    if email
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | ',' | ';'))
    {
        return false;
    }
    let mut parts = email.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains("..")
}

/// 密码规则：6–128 个字符（按 Unicode 字符计）。暴力尝试靠 scrypt 与登录限速挡住。
pub fn validate_password(password: &str, _email: &str) -> ApiResult<()> {
    let n = password.chars().count();
    if n < PASSWORD_MIN_CHARS {
        return Err(bad_request_code(
            format!("密码至少 {PASSWORD_MIN_CHARS} 个字符"),
            "invalid_password",
        ));
    }
    if n > PASSWORD_MAX_CHARS {
        return Err(bad_request_code(
            format!("密码最多 {PASSWORD_MAX_CHARS} 个字符"),
            "invalid_password",
        ));
    }
    Ok(())
}

pub fn random_token() -> ApiResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(ApiError::internal)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

// ---------- 用户 ----------

pub fn get_user(c: &Connection, id: &str) -> ApiResult<Option<User>> {
    Ok(c.query_row(
        &format!("SELECT {USER_COLS} FROM users WHERE id = ?"),
        [id],
        user_from_row,
    )
    .optional()?)
}

/// 按邮箱查找（参数会先规范化）。
pub fn get_user_by_email(c: &Connection, email: &str) -> ApiResult<Option<User>> {
    Ok(c.query_row(
        &format!("SELECT {USER_COLS} FROM users WHERE email = ?"),
        [normalize_email(email)],
        user_from_row,
    )
    .optional()?)
}

pub fn list_users(c: &Connection) -> ApiResult<Vec<User>> {
    Ok(c.prepare(&format!(
        "SELECT {USER_COLS} FROM users ORDER BY created_at, id"
    ))?
    .query_map([], user_from_row)?
    .collect::<Result<_, _>>()?)
}

pub fn count_active_admins(c: &Connection) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT count(*) FROM users WHERE role = 'admin' AND status = 'active'",
        [],
        |r| r.get(0),
    )?)
}

pub fn count_admins(c: &Connection) -> ApiResult<i64> {
    Ok(
        c.query_row("SELECT count(*) FROM users WHERE role = 'admin'", [], |r| {
            r.get(0)
        })?,
    )
}

/// 新建用户。邮箱已存在返回 409 `email_taken`（只用于管理命令；注册接口自己处理，不暴露）。
pub fn insert_user(
    c: &Connection,
    email: &str,
    password_hash: &str,
    display_name: &str,
    role: &str,
    verified: bool,
) -> ApiResult<User> {
    let email = normalize_email(email);
    if get_user_by_email(c, &email)?.is_some() {
        return Err(ApiError::new(409, "email_taken", "该邮箱已注册"));
    }
    let now = now_iso();
    let id = ulid();
    c.execute(
        "INSERT INTO users (id, email, password_hash, display_name, role, status, email_verified_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
        params![
            id,
            email,
            password_hash,
            display_name,
            role,
            verified.then(|| now.clone()),
            now
        ],
    )?;
    get_user(c, &id)?.ok_or_else(|| ApiError::internal("新建用户后读取失败"))
}

pub fn set_password_hash(c: &Connection, uid: &str, hash: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET password_hash = ? WHERE id = ?",
        params![hash, uid],
    )?;
    Ok(())
}

pub fn mark_verified(c: &Connection, uid: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?",
        params![now_iso(), uid],
    )?;
    Ok(())
}

pub fn touch_login(c: &Connection, uid: &str) -> ApiResult<()> {
    c.execute(
        "UPDATE users SET last_login_at = ? WHERE id = ?",
        params![now_iso(), uid],
    )?;
    Ok(())
}

/// 吊销某用户的会话令牌（kind = session），`except` 为保留的令牌 id。返回吊销数量。
pub fn revoke_sessions(c: &Connection, uid: &str, except: Option<&str>) -> ApiResult<usize> {
    Ok(c.execute(
        "UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND kind = 'session' AND revoked_at IS NULL AND id IS NOT ?",
        params![now_iso(), uid, except],
    )?)
}

/// 修改角色或状态，带「最后一个管理员」保护。`actor` 为执行操作的用户（管理命令为 None）。
pub fn update_user_admin(
    c: &Connection,
    target: &str,
    status: Option<&str>,
    role: Option<&str>,
    verified: Option<bool>,
    actor: Option<&str>,
) -> ApiResult<User> {
    let Some(u) = get_user(c, target)? else {
        return Err(crate::errors::not_found("用户不存在"));
    };
    if status == Some("disabled") && actor == Some(u.id.as_str()) {
        return Err(ApiError::new(400, "cannot_disable_self", "不能停用自己"));
    }
    let loses_admin =
        u.is_admin() && u.is_active() && (status == Some("disabled") || role == Some("member"));
    if loses_admin && count_active_admins(c)? <= 1 {
        return Err(ApiError::new(
            409,
            "last_admin",
            "不能停用或降级最后一个管理员",
        ));
    }
    if let Some(s) = status {
        c.execute("UPDATE users SET status = ? WHERE id = ?", params![s, u.id])?;
        if s == "disabled" {
            // 令牌验证时会检查用户状态，停用即刻生效；会话令牌另外直接吊销，重新启用后也不会恢复
            revoke_sessions(c, &u.id, None)?;
        }
    }
    if let Some(r) = role {
        c.execute("UPDATE users SET role = ? WHERE id = ?", params![r, u.id])?;
    }
    match verified {
        Some(true) => mark_verified(c, &u.id)?,
        Some(false) => {
            c.execute(
                "UPDATE users SET email_verified_at = NULL WHERE id = ?",
                [&u.id],
            )?;
        }
        None => {}
    }
    get_user(c, &u.id)?.ok_or_else(|| ApiError::internal("读取用户失败"))
}

// ---------- 旧数据认领 ----------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ClaimCounts {
    pub spaces: usize,
    pub notes: usize,
    pub tags: usize,
    pub usages: usize,
    pub attachments: usize,
    pub tokens: usize,
    pub prefs: usize,
}

impl ClaimCounts {
    pub fn total(&self) -> usize {
        self.spaces + self.notes + self.usages + self.attachments + self.tokens + self.prefs
    }
}

/// 把所有无主（user_id 为 NULL）的数据和令牌归给 `uid`。单人版升级后由第一个管理员调用，需在事务内执行。
pub fn claim_orphans(c: &Connection, uid: &str) -> ApiResult<ClaimCounts> {
    let mut n = ClaimCounts {
        spaces: c.execute("UPDATE spaces SET user_id = ? WHERE user_id IS NULL", [uid])?,
        notes: c.execute("UPDATE notes SET user_id = ? WHERE user_id IS NULL", [uid])?,
        ..Default::default()
    };
    n.tags = c.execute(
        "UPDATE note_tags SET user_id = (SELECT n.user_id FROM notes n WHERE n.id = note_tags.note_id) WHERE user_id IS NULL",
        [],
    )?;
    n.usages = c.execute("UPDATE usages SET user_id = ? WHERE user_id IS NULL", [uid])?;
    n.attachments = c.execute(
        "UPDATE attachments SET user_id = ? WHERE user_id IS NULL",
        [uid],
    )?;
    n.tokens = c.execute("UPDATE tokens SET user_id = ? WHERE user_id IS NULL", [uid])?;
    // 单人版的个人模板存在全局 settings 表里，移到该用户名下
    if let Some((v, _)) = get_setting(c, crate::theme::PREFS_THEME_KEY)? {
        put_user_setting(c, uid, crate::theme::PREFS_THEME_KEY, &v)?;
        c.execute(
            "DELETE FROM settings WHERE key = ?",
            [crate::theme::PREFS_THEME_KEY],
        )?;
        n.prefs = 1;
    }
    Ok(n)
}

// ---------- 邮箱验证 / 重置令牌 ----------

/// 签发一次性令牌（verify 或 reset），作废该用户同类的旧令牌。返回原始令牌（只用于邮件链接）。
pub fn create_email_token(
    c: &Connection,
    uid: &str,
    kind: &str,
    ttl_minutes: i64,
) -> ApiResult<String> {
    let now = now_iso();
    c.execute(
        "UPDATE email_tokens SET used_at = ? WHERE user_id = ? AND kind = ? AND used_at IS NULL",
        params![now, uid, kind],
    )?;
    let raw = random_token()?;
    let expires = iso(chrono::Utc::now() + chrono::Duration::minutes(ttl_minutes));
    c.execute(
        "INSERT INTO email_tokens (id, user_id, kind, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        params![ulid(), uid, kind, sha256_hex(&raw), now, expires],
    )?;
    Ok(raw)
}

/// 查看令牌是否有效（不消费），返回 user_id。用于先校验新密码、再在事务里消费。
pub fn peek_email_token(c: &Connection, kind: &str, raw: &str) -> ApiResult<Option<String>> {
    if raw.is_empty() || raw.len() > 200 {
        return Ok(None);
    }
    Ok(c.query_row(
        "SELECT user_id FROM email_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?",
        params![sha256_hex(raw), kind, now_iso()],
        |r| r.get(0),
    )
    .optional()?)
}

/// 令牌存在、类型匹配、未使用但已过期（用于区分 `token_expired` 与 `invalid_token`）。
pub fn email_token_expired(c: &Connection, kind: &str, raw: &str) -> ApiResult<bool> {
    if raw.is_empty() || raw.len() > 200 {
        return Ok(false);
    }
    Ok(c
        .query_row(
            "SELECT 1 FROM email_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at <= ?",
            params![sha256_hex(raw), kind, now_iso()],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// 消费一次性令牌：存在、类型匹配、未用、未过期时标记已用并返回 user_id。
pub fn consume_email_token(c: &Connection, kind: &str, raw: &str) -> ApiResult<Option<String>> {
    if raw.is_empty() || raw.len() > 200 {
        return Ok(None);
    }
    let now = now_iso();
    let row: Option<(String, String)> = c
        .query_row(
            "SELECT id, user_id FROM email_tokens WHERE token_hash = ? AND kind = ? AND used_at IS NULL AND expires_at > ?",
            params![sha256_hex(raw), kind, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, uid)) = row else {
        return Ok(None);
    };
    let n = c.execute(
        "UPDATE email_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL",
        params![now, id],
    )?;
    Ok((n == 1).then_some(uid))
}

// ---------- 邀请码 ----------

pub fn generate_invite_code() -> ApiResult<String> {
    let mut out = String::with_capacity(INVITE_CODE_LEN);
    let n = INVITE_ALPHABET.len();
    // 拒绝采样，避免取模偏差
    let limit = (256 / n * n) as u8;
    while out.len() < INVITE_CODE_LEN {
        let mut buf = [0u8; 32];
        getrandom::fill(&mut buf).map_err(ApiError::internal)?;
        for b in buf {
            if b < limit && out.len() < INVITE_CODE_LEN {
                out.push(INVITE_ALPHABET[b as usize % n] as char);
            }
        }
    }
    Ok(out)
}

/// 用户输入的邀请码：去掉空白和连字符，转大写。
pub fn normalize_invite_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_uppercase()
}

#[derive(Debug, Clone)]
pub struct Invite {
    pub id: String,
    pub code: String,
    pub max_uses: i64,
    pub used_count: i64,
    pub expires_at: String,
    pub note: String,
    pub created_by: Option<String>,
    pub created_at: String,
    pub revoked_at: Option<String>,
}

const INVITE_COLS: &str =
    "id, code, max_uses, used_count, expires_at, note, created_by, created_at, revoked_at";

fn invite_from_row(r: &Row) -> rusqlite::Result<Invite> {
    Ok(Invite {
        id: r.get(0)?,
        code: r.get(1)?,
        max_uses: r.get(2)?,
        used_count: r.get(3)?,
        expires_at: r.get(4)?,
        note: r.get(5)?,
        created_by: r.get(6)?,
        created_at: r.get(7)?,
        revoked_at: r.get(8)?,
    })
}

impl Invite {
    pub fn state(&self) -> &'static str {
        if self.revoked_at.is_some() {
            "revoked"
        } else if self.used_count >= self.max_uses {
            "used_up"
        } else if self.expires_at.as_str() <= now_iso().as_str() {
            "expired"
        } else {
            "active"
        }
    }

    pub fn json(&self, invite_url: &str, used_by: Value) -> Value {
        json!({
            "id": self.id,
            "code": self.code,
            "invite_url": invite_url,
            "max_uses": self.max_uses,
            "used_count": self.used_count,
            "expires_at": self.expires_at,
            "note": self.note,
            "created_by": self.created_by,
            "created_at": self.created_at,
            "revoked_at": self.revoked_at,
            "status": self.state(),
            "used_by": used_by,
        })
    }
}

pub fn create_invite(
    c: &Connection,
    max_uses: i64,
    days: i64,
    note: &str,
    created_by: Option<&str>,
) -> ApiResult<Invite> {
    let id = ulid();
    let expires = iso(chrono::Utc::now() + chrono::Duration::days(days));
    // 12 位、31 个字符的空间约 2^59，碰撞几乎不可能；仍然处理唯一约束冲突
    for _ in 0..5 {
        let code = generate_invite_code()?;
        let r = c.execute(
            "INSERT INTO invites (id, code, max_uses, used_count, expires_at, note, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)",
            params![id, code, max_uses, expires, note, created_by, now_iso()],
        );
        match r {
            Ok(_) => {
                return c
                    .query_row(
                        &format!("SELECT {INVITE_COLS} FROM invites WHERE id = ?"),
                        [&id],
                        invite_from_row,
                    )
                    .map_err(ApiError::from);
            }
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation => {}
            Err(e) => return Err(e.into()),
        }
    }
    Err(ApiError::internal("生成邀请码失败"))
}

pub fn list_invites(c: &Connection) -> ApiResult<Vec<Invite>> {
    Ok(c.prepare(&format!(
        "SELECT {INVITE_COLS} FROM invites ORDER BY created_at DESC, id DESC"
    ))?
    .query_map([], invite_from_row)?
    .collect::<Result<_, _>>()?)
}

pub fn revoke_invite(c: &Connection, id: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
        params![now_iso(), id],
    )? > 0)
}

/// 原子地占用一次邀请码：未作废、未过期、未用完时 used_count + 1 并返回 true。
/// 原子地使用一次邀请码（条件 UPDATE，并发时不会超过 max_uses）；成功时返回邀请 id。
pub fn use_invite(c: &Connection, raw_code: &str) -> ApiResult<Option<String>> {
    let code = normalize_invite_code(raw_code);
    if code.is_empty() || code.len() > 64 {
        return Ok(None);
    }
    Ok(c.query_row(
        "UPDATE invites SET used_count = used_count + 1
         WHERE code = ? AND revoked_at IS NULL AND expires_at > ? AND used_count < max_uses
         RETURNING id",
        params![code, now_iso()],
        |r| r.get(0),
    )
    .optional()?)
}

/// 记录某个新账号是用哪个邀请码注册的。
pub fn record_invite_use(c: &Connection, invite_id: &str, user_id: &str) -> ApiResult<()> {
    c.execute(
        "INSERT OR IGNORE INTO invite_uses (invite_id, user_id, used_at) VALUES (?, ?, ?)",
        params![invite_id, user_id, now_iso()],
    )?;
    Ok(())
}

/// 邀请码的使用记录 `[{email, at}]`，按时间先后。
pub fn invite_used_by(c: &Connection, invite_id: &str) -> ApiResult<Value> {
    let rows = c
        .prepare(
            "SELECT u.email, iu.used_at FROM invite_uses iu JOIN users u ON u.id = iu.user_id
             WHERE iu.invite_id = ? ORDER BY iu.used_at, u.email",
        )?
        .query_map([invite_id], |r| {
            Ok(serde_json::json!({ "email": r.get::<_, String>(0)?, "at": r.get::<_, String>(1)? }))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Value::Array(rows))
}

// ---------- 站点设置 ----------

pub fn registration_mode(c: &Connection) -> ApiResult<String> {
    Ok(match get_setting(c, SETTING_REGISTRATION)? {
        Some((Value::String(s), _)) if REGISTRATION_MODES.contains(&s.as_str()) => s,
        _ => "invite".into(),
    })
}

pub fn site_name(c: &Connection) -> ApiResult<String> {
    Ok(match get_setting(c, SETTING_SITE_NAME)? {
        Some((Value::String(s), _)) if !s.is_empty() => s,
        _ => DEFAULT_SITE_NAME.into(),
    })
}

pub fn set_registration_mode(c: &Connection, mode: &str) -> ApiResult<()> {
    if !REGISTRATION_MODES.contains(&mode) {
        return Err(crate::errors::bad_request(
            "registration 必须是 invite / open / closed 之一",
        ));
    }
    put_setting(c, SETTING_REGISTRATION, &Value::String(mode.into()))?;
    Ok(())
}

pub fn set_site_name(c: &Connection, name: &str) -> ApiResult<()> {
    let name = js_trim(name);
    let n = name.chars().count();
    if n == 0 || n > SITE_NAME_MAX {
        return Err(crate::errors::bad_request(format!(
            "site_name 为 1–{SITE_NAME_MAX} 个字符"
        )));
    }
    put_setting(c, SETTING_SITE_NAME, &Value::String(name.into()))?;
    Ok(())
}

pub fn site_settings_json(c: &Connection) -> ApiResult<Value> {
    Ok(json!({ "registration": registration_mode(c)?, "site_name": site_name(c)? }))
}

// ---------- 个人设置 ----------

pub fn get_user_setting(
    c: &Connection,
    uid: &str,
    key: &str,
) -> ApiResult<Option<(Value, String)>> {
    let row: Option<(String, String)> = c
        .query_row(
            "SELECT value, updated_at FROM user_settings WHERE user_id = ? AND key = ?",
            params![uid, key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(v, t)| (serde_json::from_str(&v).unwrap_or(Value::Null), t)))
}

pub fn put_user_setting(c: &Connection, uid: &str, key: &str, value: &Value) -> ApiResult<String> {
    let now = now_iso();
    let text = serde_json::to_string(value).map_err(ApiError::internal)?;
    c.execute(
        "INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![uid, key, text, now],
    )?;
    Ok(now)
}

/// `GET /prefs`：`{theme: Theme|null, updated_at}`。
pub fn prefs_view(c: &Connection, uid: &str) -> ApiResult<Value> {
    let (theme, updated_at) = match get_user_setting(c, uid, crate::theme::PREFS_THEME_KEY)? {
        Some((v, t)) => (v, Value::String(t)),
        None => (Value::Null, Value::Null),
    };
    Ok(json!({ "theme": theme, "updated_at": updated_at }))
}

// ---------- 统一身份映射（sso_identities） ----------

/// 外部身份键 (tenant, user) 的长度上限与字符约束：非空、无控制字符。
pub fn valid_sso_part(s: &str) -> bool {
    !s.is_empty() && s.chars().count() <= 200 && !s.chars().any(|c| c.is_control())
}

/// 按外部身份查映射到的笔记用户。
pub fn find_sso_user(c: &Connection, tenant: &str, ext_user: &str) -> ApiResult<Option<User>> {
    let cols = USER_COLS
        .split(", ")
        .map(|col| format!("u.{col}"))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(c.query_row(
        &format!(
            "SELECT {cols} FROM sso_identities s JOIN users u ON u.id = s.user_id WHERE s.tenant_key = ? AND s.ext_user = ?"
        ),
        params![tenant, ext_user],
        user_from_row,
    )
    .optional()?)
}

/// 建立或改绑映射（同一外部身份只对应一个账号；一个账号可以有多个外部身份）。
pub fn link_sso(c: &Connection, tenant: &str, ext_user: &str, uid: &str) -> ApiResult<()> {
    c.execute(
        "INSERT INTO sso_identities (tenant_key, ext_user, user_id, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_key, ext_user) DO UPDATE SET user_id = excluded.user_id",
        params![tenant, ext_user, uid, now_iso()],
    )?;
    Ok(())
}

/// 解除映射，返回是否删除了记录。
pub fn unlink_sso(c: &Connection, tenant: &str, ext_user: &str) -> ApiResult<bool> {
    Ok(c.execute(
        "DELETE FROM sso_identities WHERE tenant_key = ? AND ext_user = ?",
        params![tenant, ext_user],
    )? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_rules() {
        assert_eq!(normalize_email("  A.B@Example.COM \n"), "a.b@example.com");
        assert!(valid_email("a@b.co"));
        assert!(!valid_email("a@b"));
        assert!(!valid_email("a b@c.com"));
        assert!(!valid_email("a@@c.com"));
        assert!(!valid_email("@c.com"));
        assert!(!valid_email("a@.com"));
        assert!(!valid_email("a@c..com"));
    }

    #[test]
    fn password_rules() {
        assert!(validate_password("短密码短密", "a@b.co").is_err());
        assert!(validate_password("0123456789", "a@b.co").is_ok());
        assert!(validate_password("密码密码密码密码密码", "a@b.co").is_ok());
        assert!(validate_password(&"x".repeat(129), "a@b.co").is_err());
        assert!(validate_password(&"x".repeat(128), "a@b.co").is_ok());
        assert!(validate_password("12345", "a@b.co").is_err());
        assert!(validate_password("123456", "a@b.co").is_ok());
    }

    #[test]
    fn invite_codes() {
        for _ in 0..50 {
            let c = generate_invite_code().unwrap();
            assert_eq!(c.len(), INVITE_CODE_LEN);
            assert!(c.bytes().all(|b| INVITE_ALPHABET.contains(&b)), "{c}");
            assert!(!c.contains(['0', 'O', '1', 'I', 'L']));
        }
        assert_eq!(normalize_invite_code(" abcd-efgh-jkmn "), "ABCDEFGHJKMN");
    }
}
