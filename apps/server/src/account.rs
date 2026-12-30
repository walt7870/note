//! 账号相关接口：注册、邮箱验证、登录、找回密码、当前用户、个人令牌、管理员接口。
//! 契约见 docs/API.md「多用户与账号（v1）」。
//!
//! 不暴露账号是否存在：
//! - 登录：账号不存在或已停用时，对一个固定的假哈希做同样参数的 scrypt，响应时间与密码错误一致，
//!   错误统一 401 `invalid_credentials`；只有密码正确后才会返回 403 `email_not_verified`；
//! - 注册：邮箱已占用时同样返回 201，给该邮箱发提醒邮件；邀请码在两种情况下都占用一次；
//! - 找回密码、重发验证：总是 200，邮件在后台发送，不影响响应时间。
//!
//! 限速：登录按 IP 与按账号（规范化邮箱，不论是否存在）双重限速；其余公开接口按 IP 限速；
//! 每个收件邮箱每小时最多 5 封邮件（超出静默不发）。

use axum::body::Body;
use axum::extract::{ConnectInfo, Path, Request, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use std::net::SocketAddr;

use crate::app::{
    ADMIN_SESSION_SCOPES, MEMBER_SESSION_SCOPES, Obj, SESSION_TTL_DAYS, St, authenticate,
    client_ip, no_content, ok_json, opt_str, read_json,
};
use crate::auth::{
    create_token, dummy_hash, hash_password, list_user_api_tokens, revoke_user_token,
    verify_password,
};
use crate::db::tx;
use crate::errors::{ApiError, ApiResult, bad_request, bad_request_code, not_found};
use crate::jsutil::js_trim;
use crate::mail::{Mail, register_attempt_mail, reset_mail, verify_mail};
use crate::users::{
    DISPLAY_NAME_MAX, RESET_TTL_MINUTES, ROLES, STATUSES, VERIFY_TTL_MINUTES, consume_email_token,
    create_email_token, create_invite, email_token_expired, get_user, get_user_by_email,
    insert_user, list_invites, list_users, mark_verified, normalize_email, peek_email_token,
    registration_mode, revoke_invite, revoke_sessions, set_password_hash, set_registration_mode,
    set_site_name, site_name, site_settings_json, touch_login, update_user_admin, valid_email,
    validate_password,
};

/// 每个用户最多同时持有的有效 API 令牌数。
pub const MAX_API_TOKENS: usize = 50;
/// 个人令牌能授予的 scope（admin 只随管理员的会话令牌签发）。
/// 个人 API 令牌可选的权限；`secrets`（读密钥箱明文）只能由网页会话或本身带 secrets 的令牌签出
pub const API_TOKEN_SCOPES: [&str; 4] = ["read", "usage", "write", "secrets"];

fn rate_limited(wait: i64) -> Response {
    let mut res = ApiError::new(
        429,
        "rate_limited",
        format!("尝试次数过多，请 {} 分钟后再试", (wait + 59) / 60),
    )
    .into_response();
    res.headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from(wait.max(1)));
    res
}

fn ip_of(req: &Request) -> String {
    let remote = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0);
    client_ip(remote, req.headers())
}

/// 公开接口的 IP 限速：每次调用都计数。
fn take_public(st: &St, ip: &str) -> Option<Response> {
    let key = format!("public:{ip}");
    if st.public_limiter.try_take(&key) {
        None
    } else {
        Some(rate_limited(st.public_limiter.retry_after(&key)))
    }
}

/// 邮件链接前缀：NOTE_PUBLIC_URL，未设置时退回相对路径（邮件里不可点击，启动日志会提示）。
fn link_base(st: &St) -> String {
    st.config
        .public_url
        .clone()
        .unwrap_or_else(|| format!("{}/", st.config.base_path))
}

pub fn invite_url(st: &St, code: &str) -> String {
    format!("{}#/register?invite={code}", link_base(st))
}

/// 按收件人配额发送；超出配额只记日志，不影响响应。
fn send_mail(st: &St, mail: Mail) {
    if !st.mail_limiter.try_take(&format!("mail:{}", mail.to)) {
        tracing::warn!("发信过于频繁，跳过一封邮件「{}」", mail.subject);
        return;
    }
    st.mailer.send(mail);
}

async fn hash_pw(st: &St, password: String) -> ApiResult<String> {
    let _permit = st.scrypt_gate.acquire().await.map_err(ApiError::internal)?;
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await?
        .map_err(ApiError::internal)
}

/// 校验密码；`hash` 为 None 时对假哈希做一次等价计算并返回 false。
async fn check_pw(st: &St, password: String, hash: Option<String>) -> ApiResult<bool> {
    let _permit = st.scrypt_gate.acquire().await.map_err(ApiError::internal)?;
    Ok(tokio::task::spawn_blocking(move || match hash {
        Some(h) => verify_password(&password, &h),
        None => {
            verify_password(&password, dummy_hash());
            false
        }
    })
    .await?)
}

fn str_field(b: &Obj, key: &str, max: usize) -> ApiResult<String> {
    Ok(opt_str(b, key, max)?.unwrap_or_default())
}

fn display_name_field(b: &Obj) -> ApiResult<Option<String>> {
    match opt_str(b, "display_name", 200)? {
        None => Ok(None),
        Some(s) => {
            let s = js_trim(&s).to_string();
            if s.chars().count() > DISPLAY_NAME_MAX {
                return Err(bad_request(format!(
                    "display_name 最多 {DISPLAY_NAME_MAX} 个字符"
                )));
            }
            Ok(Some(s))
        }
    }
}

// ---------- 公开接口 ----------

pub async fn auth_config(State(st): State<St>) -> ApiResult<Response> {
    let (registration, name) = st
        .db
        .run(|c| Ok((registration_mode(c)?, site_name(c)?)))
        .await?;
    // 站点名没改过（默认「笔记」）时，英文界面显示英文产品名
    let name = if name == crate::users::DEFAULT_SITE_NAME {
        crate::i18n::current().texts().default_site_name.to_string()
    } else {
        name
    };
    let mut body = json!({ "registration": registration, "site_name": name, "mail_enabled": st.mailer.enabled() });
    // 统一账号登录入口（NOTE_SSO_URL）：只接受 http(s) 地址或站内绝对路径，空则不返回该字段
    if let Some(u) = st.env.non_empty("NOTE_SSO_URL") {
        let u = js_trim(&u).to_string();
        if u.starts_with("https://")
            || u.starts_with("http://")
            || (u.starts_with('/') && !u.starts_with("//"))
        {
            body["sso_url"] = json!(u);
        }
    }
    let mut res = ok_json(200, &body);
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(res)
}

enum RegisterOutcome {
    Created { email: String, token: String },
    Existing { email: String },
}

pub async fn register(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return Ok(r);
    }
    let b = read_json(req.into_body()).await?;
    let email = normalize_email(&str_field(&b, "email", 320)?);
    let password = str_field(&b, "password", 1024)?;
    let invite = str_field(&b, "invite_code", 100)?;
    let display_name = display_name_field(&b)?.unwrap_or_default();
    let mode = st.db.run(|c| registration_mode(c)).await?;
    if mode == "closed" {
        return Err(ApiError::new(403, "registration_closed", "暂不开放注册"));
    }
    if !valid_email(&email) {
        return Err(bad_request_code("邮箱格式不正确", "invalid_email"));
    }
    validate_password(&password, &email)?;
    if mode == "invite" && js_trim(&invite).is_empty() {
        return Err(bad_request_code("需要邀请码", "invalid_invite"));
    }
    // 无论邮箱是否已占用都先做哈希，两种情况耗时一致
    let hash = hash_pw(&st, password).await?;
    let outcome = st
        .db
        .run(move |conn| {
            tx(conn, |c| {
                let invite_id = if mode == "invite" {
                    match crate::users::use_invite(c, &invite)? {
                        Some(id) => Some(id),
                        None => {
                            return Err(bad_request_code(
                                "邀请码无效、已过期或已用完",
                                "invalid_invite",
                            ));
                        }
                    }
                } else {
                    None
                };
                if get_user_by_email(c, &email)?.is_some() {
                    return Ok(RegisterOutcome::Existing { email });
                }
                let u = insert_user(c, &email, &hash, &display_name, "member", false)?;
                if let Some(id) = &invite_id {
                    crate::users::record_invite_use(c, id, &u.id)?;
                }
                let token = create_email_token(c, &u.id, "verify", VERIFY_TTL_MINUTES)?;
                Ok(RegisterOutcome::Created { email, token })
            })
        })
        .await?;
    let site = st.db.run(|c| site_name(c)).await?;
    let lang = crate::i18n::current();
    match outcome {
        RegisterOutcome::Created { email, token } => {
            let link = format!("{}#/verify?token={token}", link_base(&st));
            send_mail(&st, verify_mail(lang, &email, &site, &link));
        }
        RegisterOutcome::Existing { email } => {
            send_mail(
                &st,
                register_attempt_mail(lang, &email, &site, &format!("{}#/login", link_base(&st))),
            );
        }
    }
    Ok(ok_json(201, &json!({ "status": "verification_sent" })))
}

pub async fn verify_email(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return Ok(r);
    }
    let b = read_json(req.into_body()).await?;
    let token = js_trim(&str_field(&b, "token", 200)?).to_string();
    let ok = st
        .db
        .run(move |conn| {
            tx(conn, |c| match consume_email_token(c, "verify", &token)? {
                Some(uid) => {
                    mark_verified(c, &uid)?;
                    Ok(None)
                }
                None => Ok(Some(email_token_expired(c, "verify", &token)?)),
            })
        })
        .await?;
    match ok {
        None => {}
        Some(true) => {
            return Err(bad_request_code(
                "验证链接已过期，请在登录页重新发送验证邮件",
                "token_expired",
            ));
        }
        Some(false) => {
            return Err(bad_request_code(
                "验证链接无效或已使用，请在登录页重新发送验证邮件",
                "invalid_token",
            ));
        }
    }
    Ok(ok_json(200, &json!({ "ok": true })))
}

pub async fn resend_verification(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return Ok(r);
    }
    let b = read_json(req.into_body()).await?;
    let email = normalize_email(&str_field(&b, "email", 320)?);
    if valid_email(&email) && st.mailer.enabled() {
        let e2 = email.clone();
        let token = st
            .db
            .run(move |conn| {
                tx(conn, |c| match get_user_by_email(c, &e2)? {
                    Some(u) if u.is_active() && u.email_verified_at.is_none() => Ok(Some(
                        create_email_token(c, &u.id, "verify", VERIFY_TTL_MINUTES)?,
                    )),
                    _ => Ok(None),
                })
            })
            .await?;
        if let Some(token) = token {
            let site = st.db.run(|c| site_name(c)).await?;
            let lang = crate::i18n::current();
            let link = format!("{}#/verify?token={token}", link_base(&st));
            send_mail(&st, verify_mail(lang, &email, &site, &link));
        }
    }
    Ok(ok_json(200, &json!({ "ok": true })))
}

pub async fn login(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    let ip_key = ip.clone();
    let wait = st.limiter.retry_after(&ip_key);
    if wait > 0 {
        return Ok(rate_limited(wait));
    }
    let b = read_json(req.into_body()).await?;
    let email = normalize_email(&str_field(&b, "email", 320)?);
    let password = str_field(&b, "password", 1024)?;
    let acct_key = format!("acct:{email}");
    let wait = st.account_limiter.retry_after(&acct_key);
    if wait > 0 {
        return Ok(rate_limited(wait));
    }
    let e2 = email.clone();
    let user = st.db.run(move |c| get_user_by_email(c, &e2)).await?;
    // 账号不存在时也做一次等价的 scrypt，响应时间与密码错误一致
    let ok = check_pw(
        &st,
        password,
        user.as_ref().map(|u| u.password_hash.clone()),
    )
    .await?;
    let Some(user) = user.filter(|_| ok) else {
        st.limiter.record(&ip_key);
        st.account_limiter.record(&acct_key);
        return Err(ApiError::new(401, "invalid_credentials", "邮箱或密码错误"));
    };
    // 密码正确后才说明账号状态（与 email_not_verified 相同），不能用来探测账号是否存在
    if !user.is_active() {
        return Err(ApiError::new(
            403,
            "account_disabled",
            "账号已被停用，请联系管理员",
        ));
    }
    if user.email_verified_at.is_none() {
        return Err(ApiError::new(
            403,
            "email_not_verified",
            "邮箱尚未验证，请查收验证邮件",
        ));
    }
    let scopes: Vec<String> = if user.is_admin() {
        ADMIN_SESSION_SCOPES.iter().map(|s| s.to_string()).collect()
    } else {
        MEMBER_SESSION_SCOPES
            .iter()
            .map(|s| s.to_string())
            .collect()
    };
    let name = format!("web 登录 {ip}");
    let uid = user.id.clone();
    let t = st
        .db
        .run(move |c| {
            touch_login(c, &uid)?;
            create_token(c, &uid, &name, &scopes, "session", Some(SESSION_TTL_DAYS))
        })
        .await?;
    Ok(ok_json(
        200,
        &json!({ "token": t.token, "scopes": t.scopes, "expires_at": t.expires_at, "user": user.public_json() }),
    ))
}

// ---------- 统一账号登录（linked 模式） ----------
//
// 身份服务在反代层完成登录后，向本机上游注入 X-Auth-User / X-Auth-Tenant / X-Auth-Role / X-Auth-Name。
// 只在本路由、且连接来自回环地址（本机反代）时才读取这些头；其余路由完全不看它们。
// 只做映射（sso_identities，由 `note-server sso-link` 维护），不自动建号。
// 网页的会话令牌放在浏览器 localStorage，所以这里把新建的会话令牌放进一个 2 分钟有效的 `note_sso` cookie，
// 网页启动时取走、写入 localStorage 并立即删除该 cookie（见 apps/web/src/lib/sso.ts）。

/// 登录后只回到本站 `/note/` 下的路径，其余一律回 `<base>/`。
pub fn safe_next(base_path: &str, raw: &str) -> String {
    let prefix = format!("{base_path}/");
    let ok = raw.starts_with(&prefix)
        && !raw.contains("//")
        && !raw.contains('\\')
        && !raw.chars().any(|c| c.is_control())
        && !raw.to_ascii_lowercase().contains("%2f")
        && !raw.to_ascii_lowercase().contains("%5c")
        && !raw.to_ascii_lowercase().contains("%2e")
        && !raw.contains("..");
    if ok { raw.to_string() } else { prefix }
}

fn sso_header(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|v| js_trim(v).to_string())
        .unwrap_or_default()
}

fn sso_error(headers: &HeaderMap, e: ApiError) -> Response {
    let wants_html = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.contains("text/html"));
    if !wants_html {
        return e.into_response();
    }
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    // 浏览器直接打开：语言先看 cookie nwc_lang，再看 Accept-Language（见 i18n::detect）
    let lang = crate::i18n::current();
    let t = lang.texts();
    let html = format!(
        "<!doctype html><html lang=\"{}\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{}</title><body style=\"font:16px/1.7 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem\"><h1 style=\"font-size:1.25rem\">{}</h1><p>{}</p><p><a href=\"./\">{}</a></p></body></html>",
        t.sso_html_lang,
        esc(t.sso_title),
        esc(t.sso_heading),
        esc(&crate::i18n::tr(lang, &e.message)),
        esc(t.sso_back),
    );
    let mut res = (
        axum::http::StatusCode::from_u16(e.status).unwrap_or(axum::http::StatusCode::FORBIDDEN),
        html,
    )
        .into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    res
}

/// 统一账号登录的核心（`peer` 为 TCP 对端地址，测试可传入任意地址）。
pub async fn sso_login(
    st: &St,
    peer: Option<std::net::IpAddr>,
    headers: &HeaderMap,
    next: &str,
    ip: &str,
    secure: bool,
) -> ApiResult<Response> {
    let trusted = peer.is_some_and(|p| p.to_canonical().is_loopback());
    let ext_user = sso_header(headers, "x-auth-user");
    let tenant = sso_header(headers, "x-auth-tenant");
    if !trusted
        || !crate::users::valid_sso_part(&ext_user)
        || !crate::users::valid_sso_part(&tenant)
    {
        return Err(ApiError::new(401, "sso_required", "需要先通过统一账号登录"));
    }
    let t2 = tenant.clone();
    let e2 = ext_user.clone();
    let user = st
        .db
        .run(move |c| crate::users::find_sso_user(c, &t2, &e2))
        .await?;
    let Some(user) = user else {
        return Err(ApiError::new(
            403,
            "sso_not_linked",
            "该统一账号暂时无法登录笔记。请联系管理员确认是否已开通。",
        ));
    };
    if !user.is_active() {
        return Err(ApiError::new(
            403,
            "account_disabled",
            "账号已被停用，请联系管理员",
        ));
    }
    let scopes: Vec<String> = if user.is_admin() {
        ADMIN_SESSION_SCOPES.iter().map(|s| s.to_string()).collect()
    } else {
        MEMBER_SESSION_SCOPES
            .iter()
            .map(|s| s.to_string())
            .collect()
    };
    let name = format!("web 统一登录 {ip}");
    let uid = user.id.clone();
    let sc = scopes.clone();
    let t = st
        .db
        .run(move |c| {
            touch_login(c, &uid)?;
            create_token(c, &uid, &name, &sc, "session", Some(SESSION_TTL_DAYS))
        })
        .await?;
    let payload = json!({
        "token": t.token,
        "scopes": scopes.join(","),
        "user": user.public_json(),
    });
    let b64 = base64::Engine::encode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        payload.to_string(),
    );
    let path = format!("{}/", st.config.base_path);
    let cookie = format!(
        "note_sso={b64}; Path={path}; Max-Age=120; SameSite=Lax{}",
        if secure { "; Secure" } else { "" }
    );
    let mut res = Response::new(Body::empty());
    *res.status_mut() = axum::http::StatusCode::SEE_OTHER;
    let h = res.headers_mut();
    h.insert(
        header::LOCATION,
        HeaderValue::from_str(&safe_next(&st.config.base_path, next))
            .map_err(ApiError::internal)?,
    );
    h.insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(ApiError::internal)?,
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

pub async fn sso(State(st): State<St>, req: Request) -> Response {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return r;
    }
    let peer = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|c| c.0.ip());
    let next =
        axum::extract::Query::<std::collections::HashMap<String, String>>::try_from_uri(req.uri())
            .ok()
            .and_then(|q| q.0.get("next").cloned())
            .unwrap_or_default();
    let secure = req
        .headers()
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("https"));
    match sso_login(&st, peer, req.headers(), &next, &ip, secure).await {
        Ok(r) => r,
        Err(e) => sso_error(req.headers(), e),
    }
}

pub async fn forgot_password(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return Ok(r);
    }
    if !st.mailer.enabled() {
        return Err(ApiError::new(
            501,
            "mail_disabled",
            "服务端未配置邮件，暂不能找回密码，请联系管理员",
        ));
    }
    let b = read_json(req.into_body()).await?;
    let email = normalize_email(&str_field(&b, "email", 320)?);
    if valid_email(&email) {
        let e2 = email.clone();
        let token = st
            .db
            .run(move |conn| {
                tx(conn, |c| match get_user_by_email(c, &e2)? {
                    Some(u) if u.is_active() => Ok(Some(create_email_token(
                        c,
                        &u.id,
                        "reset",
                        RESET_TTL_MINUTES,
                    )?)),
                    _ => Ok(None),
                })
            })
            .await?;
        if let Some(token) = token {
            let site = st.db.run(|c| site_name(c)).await?;
            let lang = crate::i18n::current();
            let link = format!("{}#/reset?token={token}", link_base(&st));
            send_mail(&st, reset_mail(lang, &email, &site, &link));
        }
    }
    Ok(ok_json(200, &json!({ "ok": true })))
}

pub async fn reset_password(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let ip = ip_of(&req);
    if let Some(r) = take_public(&st, &ip) {
        return Ok(r);
    }
    let b = read_json(req.into_body()).await?;
    let token = js_trim(&str_field(&b, "token", 200)?).to_string();
    let password = str_field(&b, "password", 1024)?;
    let invalid = || bad_request_code("重置链接无效或已使用，请重新申请", "invalid_token");
    let t2 = token.clone();
    let (user, expired) = st
        .db
        .run(move |c| match peek_email_token(c, "reset", &t2)? {
            Some(uid) => Ok((get_user(c, &uid)?, false)),
            None => Ok((None, email_token_expired(c, "reset", &t2)?)),
        })
        .await?;
    let Some(user) = user else {
        if expired {
            return Err(bad_request_code(
                "重置链接已过期（30 分钟有效），请重新申请",
                "token_expired",
            ));
        }
        return Err(invalid());
    };
    validate_password(&password, &user.email)?;
    let hash = hash_pw(&st, password).await?;
    let ok = st
        .db
        .run(move |conn| {
            tx(conn, |c| {
                // 在事务里正式消费；并发的第二次使用在这里失败
                if consume_email_token(c, "reset", &token)?.as_deref() != Some(user.id.as_str()) {
                    return Ok(false);
                }
                set_password_hash(c, &user.id, &hash)?;
                // 能收到重置邮件即证明拥有该邮箱
                mark_verified(c, &user.id)?;
                revoke_sessions(c, &user.id, None)?;
                Ok(true)
            })
        })
        .await?;
    if !ok {
        return Err(invalid());
    }
    Ok(ok_json(200, &json!({ "ok": true })))
}

// ---------- 当前用户 ----------

pub async fn get_me(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "read").await?;
    Ok(ok_json(200, &auth.user.public_json()))
}

pub async fn patch_me(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let b = read_json(body).await?;
    let name = display_name_field(&b)?;
    let u = st
        .db
        .run(move |c| {
            if let Some(n) = name {
                c.execute(
                    "UPDATE users SET display_name = ? WHERE id = ?",
                    rusqlite::params![n, uid],
                )?;
            }
            get_user(c, &uid)?.ok_or_else(|| not_found("用户不存在"))
        })
        .await?;
    Ok(ok_json(200, &u.public_json()))
}

pub async fn change_password(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "write").await?;
    let key = format!("acct:{}", auth.user.email);
    let wait = st.account_limiter.retry_after(&key);
    if wait > 0 {
        return Ok(rate_limited(wait));
    }
    let b = read_json(body).await?;
    let current = str_field(&b, "current_password", 1024)?;
    let new = str_field(&b, "new_password", 1024)?;
    if !check_pw(&st, current, Some(auth.user.password_hash.clone())).await? {
        st.account_limiter.record(&key);
        return Err(ApiError::new(403, "wrong_password", "当前密码不正确"));
    }
    validate_password(&new, &auth.user.email)?;
    let hash = hash_pw(&st, new).await?;
    let (uid, keep) = (auth.user.id.clone(), auth.token.id.clone());
    st.db
        .run(move |conn| {
            tx(conn, |c| {
                set_password_hash(c, &uid, &hash)?;
                revoke_sessions(c, &uid, Some(&keep))?;
                Ok(())
            })
        })
        .await?;
    Ok(ok_json(200, &json!({ "ok": true })))
}

pub async fn logout(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "any").await?;
    let (uid, id) = (auth.user.id.clone(), auth.token.id.clone());
    st.db
        .run(move |c| revoke_user_token(c, &uid, &id, None))
        .await?;
    crate::personal::messages::logout(&st, &auth.token.id).await;
    Ok(no_content())
}

pub async fn list_my_tokens(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let list = st.db.run(move |c| list_user_api_tokens(c, &uid)).await?;
    Ok(ok_json(
        200,
        &Value::Array(list.iter().map(|t| t.json()).collect()),
    ))
}

fn parse_api_scopes(v: Option<&Value>) -> ApiResult<Vec<String>> {
    let raw: Vec<String> = match v {
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| x.as_str().map(String::from))
            .collect::<Option<_>>()
            .ok_or_else(|| bad_request("scopes 必须是字符串数组"))?,
        Some(Value::String(s)) => s.split(',').map(|x| js_trim(x).to_string()).collect(),
        _ => return Err(bad_request("scopes 必填")),
    };
    let mut out: Vec<String> = Vec::new();
    for s in raw.into_iter().filter(|s| !s.is_empty()) {
        if !API_TOKEN_SCOPES.contains(&s.as_str()) {
            return Err(bad_request_code(
                format!("scope 只能是 read、usage、write、secrets：{s}"),
                "invalid_scope",
            ));
        }
        if !out.contains(&s) {
            out.push(s);
        }
    }
    if out.is_empty() {
        return Err(bad_request_code("scopes 不能为空", "invalid_scope"));
    }
    Ok(out)
}

pub async fn create_my_token(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "write").await?;
    let uid = auth.user.id.clone();
    let b = read_json(body).await?;
    let name = js_trim(&str_field(&b, "name", 100)?).to_string();
    if name.is_empty() {
        return Err(bad_request("name 必填"));
    }
    let scopes = parse_api_scopes(b.get("scopes"))?;
    // 新令牌的权限不能超过发起请求的令牌（只有 write 的令牌不能签出带 read 的令牌）
    // secrets 不随 admin 继承：只有网页会话或本身带 secrets 的令牌能签出
    if let Some(s) = scopes.iter().find(|s| {
        if s.as_str() == "secrets" {
            !crate::vault::can_reveal(&auth)
        } else {
            !crate::auth::has_scope(&auth.scopes, s)
        }
    }) {
        return Err(bad_request_code(
            format!("新令牌的 scope 不能超过当前令牌：缺少 {s}"),
            "invalid_scope",
        ));
    }
    let v = st
        .db
        .run(move |conn| {
            tx(conn, |c| {
                if list_user_api_tokens(c, &uid)?.len() >= MAX_API_TOKENS {
                    return Err(ApiError::new(
                        409,
                        "too_many_tokens",
                        format!("每个账号最多 {MAX_API_TOKENS} 个有效令牌，请先吊销不用的"),
                    ));
                }
                let t = create_token(c, &uid, &name, &scopes, "api", None)?;
                Ok(json!({
                    "id": t.id, "name": name, "token": t.token, "scopes": t.scopes,
                    "kind": "api", "created_at": crate::jsutil::now_iso(), "expires_at": t.expires_at,
                }))
            })
        })
        .await?;
    Ok(ok_json(201, &v))
}

pub async fn delete_my_token(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let ok = st
        .db
        .run(move |c| revoke_user_token(c, &uid, &id, Some("api")))
        .await?;
    if !ok {
        return Err(not_found("令牌不存在"));
    }
    Ok(no_content())
}

// ---------- 管理员 ----------

pub async fn admin_list_invites(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let list = st
        .db
        .run(|c| {
            list_invites(c)?
                .into_iter()
                .map(|i| {
                    let used_by = crate::users::invite_used_by(c, &i.id)?;
                    Ok((i, used_by))
                })
                .collect::<ApiResult<Vec<_>>>()
        })
        .await?;
    Ok(ok_json(
        200,
        &Value::Array(
            list.into_iter()
                .map(|(i, used_by)| i.json(&invite_url(&st, &i.code), used_by))
                .collect(),
        ),
    ))
}

fn int_in(b: &Obj, key: &str, min: i64, max: i64, def: i64) -> ApiResult<i64> {
    match b.get(key) {
        None | Some(Value::Null) => Ok(def),
        Some(Value::Number(n)) => match n.as_f64() {
            Some(v) if v.fract() == 0.0 && v >= min as f64 && v <= max as f64 => Ok(v as i64),
            _ => Err(bad_request(format!("{key} 必须是 {min}–{max} 的整数"))),
        },
        Some(_) => Err(bad_request(format!("{key} 必须是 {min}–{max} 的整数"))),
    }
}

pub async fn admin_create_invite(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "admin").await?.user.id;
    let b = read_json(body).await?;
    let max_uses = int_in(&b, "max_uses", 1, 100, 1)?;
    let days = int_in(&b, "expires_in_days", 1, 90, 7)?;
    let note = js_trim(&opt_str(&b, "note", 200)?.unwrap_or_default()).to_string();
    let inv = st
        .db
        .run(move |c| create_invite(c, max_uses, days, &note, Some(&uid)))
        .await?;
    Ok(ok_json(
        201,
        &inv.json(&invite_url(&st, &inv.code), Value::Array(vec![])),
    ))
}

pub async fn admin_revoke_invite(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    if !st.db.run(move |c| revoke_invite(c, &id)).await? {
        return Err(not_found("邀请码不存在"));
    }
    Ok(no_content())
}

pub async fn admin_list_users(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let default = st.config.media.default_quota;
    let files_default = st.config.files.default_quota;
    let list = st
        .db
        .run(move |c| {
            list_users(c)?
                .iter()
                .map(|u| with_all_storage(c, u.admin_json(), &u.id, default, files_default))
                .collect::<ApiResult<Vec<_>>>()
        })
        .await?;
    Ok(ok_json(200, &Value::Array(list)))
}

/// 在用户 JSON 里加上图片空间：已用、上限、是否单独设置过。
fn with_storage(
    c: &rusqlite::Connection,
    mut v: Value,
    uid: &str,
    default: i64,
) -> ApiResult<Value> {
    let (used, count) = crate::attachments::storage_used(c, uid)?;
    let custom: Option<i64> =
        c.query_row("SELECT storage_quota FROM users WHERE id = ?", [uid], |r| {
            r.get(0)
        })?;
    v["storage"] = json!({
        "used_bytes": used,
        "count": count,
        "quota_bytes": custom.unwrap_or(default),
        "custom": custom.is_some(),
    });
    Ok(v)
}

/// 管理员看到的用户 JSON：图片空间 + 文件空间。
fn with_all_storage(
    c: &rusqlite::Connection,
    v: Value,
    uid: &str,
    default: i64,
    files_default: i64,
) -> ApiResult<Value> {
    let mut v = with_storage(c, v, uid, default)?;
    v["files_storage"] = crate::files::files_storage_json(c, uid, files_default)?;
    Ok(v)
}

/// `GET /me/storage`：自己的图片空间。
pub async fn get_my_storage(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let default = st.config.media.default_quota;
    let v = st
        .db
        .run(move |c| with_storage(c, json!({}), &uid, default))
        .await?;
    Ok(ok_json(200, &v["storage"]))
}

pub async fn admin_patch_user(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let actor = authenticate(&st, &headers, "admin").await?.user.id;
    let b = read_json(body).await?;
    let pick = |key: &str, list: &[&str]| -> ApiResult<Option<String>> {
        match b.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) if list.contains(&s.as_str()) => Ok(Some(s.clone())),
            Some(_) => Err(bad_request(format!(
                "{key} 必须是 {} 之一",
                list.join(" / ")
            ))),
        }
    };
    let status = pick("status", &STATUSES)?;
    let role = pick("role", &ROLES)?;
    let verified = match b.get("email_verified") {
        None | Some(Value::Null) => None,
        Some(Value::Bool(v)) => Some(*v),
        Some(_) => return Err(bad_request("email_verified 必须是布尔值")),
    };
    // 图片空间（MB）：数字为单独设置，null 恢复默认，不给则不改
    let quota: Option<Option<i64>> = match b.get("storage_quota_mb") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => match v.as_f64() {
            Some(n) if n.fract() == 0.0 && (1.0..=1_048_576.0).contains(&n) => {
                Some(Some(n as i64 * 1024 * 1024))
            }
            _ => {
                return Err(bad_request(
                    "storage_quota_mb 必须是 1 到 1048576 之间的整数，或 null",
                ));
            }
        },
    };
    // 文件空间（MB），规则同上
    let files_quota: Option<Option<i64>> = match b.get("files_quota_mb") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => match v.as_f64() {
            Some(n) if n.fract() == 0.0 && (1.0..=16_777_216.0).contains(&n) => {
                Some(Some(n as i64 * 1024 * 1024))
            }
            _ => {
                return Err(bad_request(
                    "files_quota_mb 必须是 1 到 16777216 之间的整数，或 null",
                ));
            }
        },
    };
    let default = st.config.media.default_quota;
    let files_default = st.config.files.default_quota;
    let v = st
        .db
        .run(move |conn| {
            tx(conn, |c| {
                let u = update_user_admin(
                    c,
                    &id,
                    status.as_deref(),
                    role.as_deref(),
                    verified,
                    Some(&actor),
                )?;
                if let Some(q) = quota {
                    c.execute(
                        "UPDATE users SET storage_quota = ? WHERE id = ?",
                        rusqlite::params![q, id],
                    )?;
                }
                if let Some(q) = files_quota {
                    c.execute(
                        "UPDATE users SET files_quota = ? WHERE id = ?",
                        rusqlite::params![q, id],
                    )?;
                }
                with_all_storage(c, u.admin_json(), &u.id, default, files_default)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}

pub async fn admin_get_settings(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    Ok(ok_json(200, &st.db.run(|c| site_settings_json(c)).await?))
}

pub async fn admin_put_settings(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    authenticate(&st, &headers, "admin").await?;
    let b = read_json(body).await?;
    let registration = opt_str(&b, "registration", 20)?;
    let name = opt_str(&b, "site_name", 200)?;
    let v = st
        .db
        .run(move |conn| {
            tx(conn, |c| {
                if let Some(r) = registration {
                    set_registration_mode(c, &r)?;
                }
                if let Some(n) = name {
                    set_site_name(c, &n)?;
                }
                site_settings_json(c)
            })
        })
        .await?;
    Ok(ok_json(200, &v))
}
