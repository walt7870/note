//! 认证：scrypt 密码校验、令牌（数据库只存 SHA-256）、登录限速。
//! 密码哈希格式与 Node 版相同：`scrypt$N$r$p$盐$哈希`（盐和哈希为无填充 base64url），两边互相可校验。

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::Mutex;
use subtle::ConstantTimeEq;

use crate::errors::ApiResult;
use crate::jsutil::{iso, now_iso, now_ms, parse_iso_ms};
use crate::types::SCOPES;
use crate::ulid::ulid;
use crate::users::User;

/// scrypt 计算允许的最大内存（与 Node 版 maxmem 相同）。
const SCRYPT_MAXMEM: u64 = 256 * 1024 * 1024;

/// 宽松的 base64url 解码（兼容带填充或标准 base64 字符的写法）。
fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    let cleaned: String = s
        .chars()
        .filter(|c| *c != '=')
        .map(|c| match c {
            '+' => '-',
            '/' => '_',
            other => other,
        })
        .collect();
    URL_SAFE_NO_PAD.decode(cleaned.as_bytes()).ok()
}

fn scrypt_raw(
    password: &[u8],
    salt: &[u8],
    n: u64,
    r: u32,
    p: u32,
    out: &mut [u8],
) -> Result<(), String> {
    if n < 2 || !n.is_power_of_two() {
        return Err("N 必须是大于 1 的 2 的幂".into());
    }
    if 128u64.saturating_mul(n).saturating_mul(r as u64) > SCRYPT_MAXMEM {
        return Err("scrypt 参数所需内存超过上限".into());
    }
    let params = scrypt::Params::new(n.trailing_zeros() as u8, r, p).map_err(|e| e.to_string())?;
    scrypt::scrypt(password, salt, &params, out).map_err(|e| e.to_string())
}

/// 生成密码哈希：scrypt$N$r$p$盐$哈希（base64url），保存在 users.password_hash。
pub fn hash_password(password: &str) -> Result<String, String> {
    let (n, r, p) = (32768u64, 8u32, 1u32);
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| e.to_string())?;
    let mut key = [0u8; 64];
    scrypt_raw(password.as_bytes(), &salt, n, r, p, &mut key)?;
    Ok(format!(
        "scrypt${n}${r}${p}${}${}",
        URL_SAFE_NO_PAD.encode(salt),
        URL_SAFE_NO_PAD.encode(key)
    ))
}

/// 校验密码。格式不对、参数非法都返回 false。CPU 密集，调用方应放在阻塞线程中执行。
pub fn verify_password(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    if parts.len() != 6 || parts[0] != "scrypt" {
        return false;
    }
    let num = |s: &str| -> Option<u64> {
        let v = crate::jsutil::js_number(s);
        (v.is_finite() && v.fract() == 0.0 && v > 0.0 && v < 4_294_967_296.0).then_some(v as u64)
    };
    let (Some(n), Some(r), Some(p)) = (num(parts[1]), num(parts[2]), num(parts[3])) else {
        return false;
    };
    let (Some(salt), Some(expected)) = (b64url_decode(parts[4]), b64url_decode(parts[5])) else {
        return false;
    };
    if expected.is_empty() {
        return false;
    }
    let mut key = vec![0u8; expected.len()];
    if scrypt_raw(password.as_bytes(), &salt, n, r as u32, p as u32, &mut key).is_err() {
        return false;
    }
    key.ct_eq(&expected).into()
}

/// 账号不存在（或已停用）时用来做一次等价 scrypt 的哈希，使登录响应时间与账号存在时一致。
/// 参数与 `hash_password` 相同；首次使用时生成（服务启动时会预先生成）。
pub fn dummy_hash() -> &'static str {
    static DUMMY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    DUMMY.get_or_init(|| {
        hash_password("dummy-password-for-timing").unwrap_or_else(|_| {
            // 生成失败时退回固定值（同样的参数，盐为全零）
            "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".into()
        })
    })
}

pub fn sha256_hex(s: &str) -> String {
    let d = Sha256::digest(s.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn parse_scopes(raw: &str) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for s in raw
        .split(',')
        .map(crate::jsutil::js_trim)
        .filter(|s| !s.is_empty())
    {
        if !SCOPES.contains(&s) {
            return Err(format!("未知 scope：{s}（可选 {}）", SCOPES.join(",")));
        }
        if !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

/// admin 视为拥有全部权限；其余 scope 需显式授予。
pub fn has_scope(scopes: &[String], need: &str) -> bool {
    scopes.iter().any(|s| s == need || s == "admin")
}

#[derive(Debug, Clone)]
pub struct TokenRecord {
    pub id: String,
    pub name: String,
    pub scopes: Vec<String>,
    pub kind: String,
    pub created_at: String,
    pub expires_at: Option<String>,
    pub last_used_at: Option<String>,
    pub revoked_at: Option<String>,
    pub user_id: Option<String>,
}

fn record_from_row(r: &rusqlite::Row) -> rusqlite::Result<TokenRecord> {
    let scopes: String = r.get(2)?;
    Ok(TokenRecord {
        id: r.get(0)?,
        name: r.get(1)?,
        scopes: scopes
            .split(',')
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect(),
        kind: r.get(3)?,
        created_at: r.get(4)?,
        expires_at: r.get(5)?,
        last_used_at: r.get(6)?,
        revoked_at: r.get(7)?,
        user_id: r.get(8)?,
    })
}

const TOKEN_COLS: &str = "t.id, t.name, t.scopes, t.kind, t.created_at, t.expires_at, t.last_used_at, t.revoked_at, t.user_id";

impl TokenRecord {
    pub fn is_live(&self, now: i64) -> bool {
        self.revoked_at.is_none()
            && !self
                .expires_at
                .as_deref()
                .and_then(parse_iso_ms)
                .is_some_and(|e| e < now)
    }

    /// `GET /me/tokens` 的条目（不含令牌值）。
    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "name": self.name,
            "scopes": self.scopes,
            "kind": self.kind,
            "created_at": self.created_at,
            "expires_at": self.expires_at,
            "last_used_at": self.last_used_at,
        })
    }
}

pub struct CreatedToken {
    pub id: String,
    pub token: String,
    pub scopes: Vec<String>,
    pub expires_at: Option<String>,
}

/// 为某用户签发令牌。数据库只存 SHA-256，令牌值只返回这一次。
pub fn create_token(
    c: &Connection,
    user_id: &str,
    name: &str,
    scopes: &[String],
    kind: &str,
    ttl_days: Option<i64>,
) -> ApiResult<CreatedToken> {
    let id = ulid();
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(crate::errors::ApiError::internal)?;
    let token = format!("note_{}", URL_SAFE_NO_PAD.encode(bytes));
    let expires = ttl_days.map(|d| iso(chrono::Utc::now() + chrono::Duration::days(d)));
    c.execute(
        "INSERT INTO tokens (id, name, token_hash, scopes, kind, created_at, expires_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        params![id, name, sha256_hex(&token), scopes.join(","), kind, now_iso(), expires, user_id],
    )?;
    Ok(CreatedToken {
        id,
        token,
        scopes: scopes.to_vec(),
        expires_at: expires,
    })
}

/// 认证结果：令牌、所属用户、实际生效的 scope。
#[derive(Debug, Clone)]
pub struct AuthContext {
    pub token: TokenRecord,
    pub user: User,
    /// 令牌上的 admin scope 只在用户当前角色为 admin 时生效（降级后旧会话随即失去管理权限）。
    pub scopes: Vec<String>,
}

impl AuthContext {
    pub fn uid(&self) -> &str {
        &self.user.id
    }
}

/// 校验令牌：存在、未吊销、未过期，且归属一个状态为 active 的用户。无主令牌（单人版遗留、尚未认领）一律无效。
pub fn verify_token(c: &Connection, token: &str) -> ApiResult<Option<AuthContext>> {
    if token.is_empty() || token.len() > 200 {
        return Ok(None);
    }
    let row = c
        .query_row(
            &format!(
                "SELECT {TOKEN_COLS}, {} FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?",
                crate::users::USER_COLS
                    .split(", ")
                    .map(|col| format!("u.{col}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            [sha256_hex(token)],
            |r| {
                let rec = record_from_row(r)?;
                let user = User {
                    id: r.get(9)?,
                    email: r.get(10)?,
                    password_hash: r.get(11)?,
                    display_name: r.get(12)?,
                    role: r.get(13)?,
                    status: r.get(14)?,
                    email_verified_at: r.get(15)?,
                    created_at: r.get(16)?,
                    last_login_at: r.get(17)?,
                };
                Ok((rec, user))
            },
        )
        .optional()?;
    let Some((rec, user)) = row else {
        return Ok(None);
    };
    let now = now_ms();
    if !rec.is_live(now) || !user.is_active() {
        return Ok(None);
    }
    // 每分钟最多记录一次最近使用时间，减少写入
    let stale = match rec.last_used_at.as_deref().and_then(parse_iso_ms) {
        Some(t) => now - t > 60_000,
        None => true,
    };
    if stale {
        c.execute(
            "UPDATE tokens SET last_used_at = ? WHERE id = ?",
            params![now_iso(), rec.id],
        )?;
    }
    let scopes = rec
        .scopes
        .iter()
        .filter(|s| s.as_str() != "admin" || user.is_admin())
        .cloned()
        .collect();
    Ok(Some(AuthContext {
        token: rec,
        user,
        scopes,
    }))
}

/// 全部令牌及其所属用户邮箱（管理命令用）。
pub(crate) fn live_session(c: &Connection, uid: &str, id: &str) -> ApiResult<bool> {
    let rec = c.query_row(
        &format!("SELECT {TOKEN_COLS} FROM tokens t WHERE t.user_id = ? AND t.id = ? AND t.kind = 'session'"),
        [uid, id],
        record_from_row,
    ).optional()?;
    Ok(rec.is_some_and(|r| r.is_live(now_ms()))
        && crate::users::get_user(c, uid)?.is_some_and(|user| user.is_active()))
}

pub fn list_tokens(c: &Connection) -> ApiResult<Vec<(TokenRecord, Option<String>)>> {
    Ok(c.prepare(&format!(
        "SELECT {TOKEN_COLS}, u.email FROM tokens t LEFT JOIN users u ON u.id = t.user_id ORDER BY t.created_at"
    ))?
    .query_map([], |r| Ok((record_from_row(r)?, r.get(9)?)))?
    .collect::<Result<_, _>>()?)
}

/// 某用户未吊销、未过期的长期令牌（kind = api）。
pub fn list_user_api_tokens(c: &Connection, uid: &str) -> ApiResult<Vec<TokenRecord>> {
    let now = now_ms();
    let all: Vec<TokenRecord> = c
        .prepare(&format!(
            "SELECT {TOKEN_COLS} FROM tokens t WHERE t.user_id = ? AND t.kind = 'api' AND t.revoked_at IS NULL ORDER BY t.created_at, t.id"
        ))?
        .query_map([uid], record_from_row)?
        .collect::<Result<_, _>>()?;
    Ok(all.into_iter().filter(|t| t.is_live(now)).collect())
}

/// 管理命令：按 id 吊销任意令牌。
pub fn revoke_token(c: &Connection, id: &str) -> ApiResult<bool> {
    let n = c.execute(
        "UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
        params![now_iso(), id],
    )?;
    Ok(n > 0)
}

/// 吊销属于 uid 的令牌；`kind` 为 Some 时还要求类型匹配。别人的令牌视为不存在。
pub fn revoke_user_token(
    c: &Connection,
    uid: &str,
    id: &str,
    kind: Option<&str>,
) -> ApiResult<bool> {
    let n = c.execute(
        "UPDATE tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND (? IS NULL OR kind = ?)",
        params![now_iso(), id, uid, kind, kind],
    )?;
    Ok(n > 0)
}

/// 按键（IP 或账号）限速：窗口内记录次数达到上限后拒绝。进程内存保存，访问时顺带清理。
pub struct RateLimiter {
    limit: usize,
    window_ms: i64,
    hits: Mutex<HashMap<String, Vec<i64>>>,
}

impl RateLimiter {
    pub fn new(limit: usize, window_ms: i64) -> Self {
        RateLimiter {
            limit,
            window_ms,
            hits: Mutex::new(HashMap::new()),
        }
    }

    fn recent(map: &mut HashMap<String, Vec<i64>>, key: &str, now: i64, window: i64) -> Vec<i64> {
        let list: Vec<i64> = map
            .get(key)
            .map(|l| l.iter().copied().filter(|t| now - t < window).collect())
            .unwrap_or_default();
        if list.is_empty() {
            map.remove(key);
        } else {
            map.insert(key.to_string(), list.clone());
        }
        list
    }

    /// 返回距离可再次尝试的秒数；0 表示允许。
    pub fn retry_after_at(&self, key: &str, now: i64) -> i64 {
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        let list = Self::recent(&mut map, key, now, self.window_ms);
        if list.len() < self.limit {
            return 0;
        }
        (list[0] + self.window_ms - now + 999).div_euclid(1000)
    }

    pub fn retry_after(&self, key: &str) -> i64 {
        self.retry_after_at(key, now_ms())
    }

    pub fn record_at(&self, key: &str, now: i64) {
        let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
        let mut list = Self::recent(&mut map, key, now, self.window_ms);
        list.push(now);
        map.insert(key.to_string(), list);
        if map.len() > 10_000 {
            let keys: Vec<String> = map.keys().cloned().collect();
            for k in keys {
                Self::recent(&mut map, &k, now, self.window_ms);
                if map.len() <= 5_000 {
                    break;
                }
            }
        }
    }

    pub fn record(&self, key: &str) {
        self.record_at(key, now_ms())
    }

    /// 配额内则记一次并返回 true，否则返回 false（用于发信等「每次都计数」的场景）。
    pub fn try_take(&self, key: &str) -> bool {
        let now = now_ms();
        {
            let mut map = self.hits.lock().unwrap_or_else(|e| e.into_inner());
            if Self::recent(&mut map, key, now, self.window_ms).len() >= self.limit {
                return false;
            }
        }
        self.record_at(key, now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip() {
        let h = hash_password("正确的密码").unwrap();
        let re = regex::Regex::new(r"^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$").unwrap();
        assert!(re.is_match(&h), "{h}");
        assert!(verify_password("正确的密码", &h));
        assert!(!verify_password("错误", &h));
        assert!(!verify_password("x", "garbage"));
        assert!(!verify_password("x", "scrypt$3$8$1$AAAA$AAAA"));
        assert!(!verify_password("x", "scrypt$1073741824$8$1$AAAA$AAAA"));
    }

    #[test]
    fn scopes() {
        assert!(parse_scopes("read,root").is_err());
        assert_eq!(
            parse_scopes("read, usage,read").unwrap(),
            vec!["read", "usage"]
        );
        assert!(has_scope(&["admin".into()], "write"));
        assert!(!has_scope(&["read".into(), "usage".into()], "write"));
    }

    #[test]
    fn limiter_window() {
        let l = RateLimiter::new(2, 1000);
        l.record_at("a", 0);
        l.record_at("a", 10);
        assert!(l.retry_after_at("a", 20) > 0);
        assert_eq!(l.retry_after_at("a", 1500), 0);
    }
}
