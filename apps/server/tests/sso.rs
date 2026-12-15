//! 统一账号登录（linked 模式）：只信回环来源的 X-Auth-* 头、只做映射不建号、next 收敛、伪造头在其他路由无效。

mod common;
use axum::http::{HeaderMap, HeaderValue};
use base64::Engine;
use common::*;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::IpAddr;

fn idp_headers(tenant: &str, user: &str) -> Vec<(&'static str, String)> {
    vec![
        ("x-auth-user", user.to_string()),
        ("x-auth-tenant", tenant.to_string()),
        ("x-auth-role", "member".to_string()),
        ("x-auth-name", "Alice".to_string()),
    ]
}

async fn sso_get(env: &TestEnv, next: Option<&str>, headers: Vec<(&'static str, String)>) -> Res {
    let p = match next {
        Some(n) => format!("/auth/sso?next={}", urlencode(n)),
        None => "/auth/sso".to_string(),
    };
    env.req_with(
        "GET",
        &p,
        ReqOpts {
            token: Some(None),
            headers,
            ..Default::default()
        },
    )
    .await
}

fn link(env: &TestEnv, tenant: &str, ext: &str, uid: &str) {
    let c = env.st.db.get().unwrap();
    note_server::users::link_sso(&c, tenant, ext, uid).unwrap();
}

/// 从 Set-Cookie 里取出 note_sso 载荷。
fn cookie_payload(r: &Res) -> Value {
    let sc = r.header("set-cookie").expect("应设置 note_sso cookie");
    let v = sc
        .strip_prefix("note_sso=")
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(v)
        .unwrap();
    serde_json::from_slice(&raw).unwrap()
}

#[tokio::test]
async fn non_loopback_peer_is_rejected_even_with_headers() {
    let env = TestEnv::new(Default::default()).await;
    link(&env, "t1", "alice", &env.uid);
    let mut h = HeaderMap::new();
    for (k, v) in idp_headers("t1", "alice") {
        h.insert(k, HeaderValue::from_str(&v).unwrap());
    }
    for peer in ["203.0.113.9", "192.168.1.5", "2001:db8::1", "10.0.0.2"] {
        let ip: IpAddr = peer.parse().unwrap();
        let e = note_server::account::sso_login(&env.st, Some(ip), &h, "", peer, false)
            .await
            .unwrap_err();
        assert_eq!(e.status, 401, "{peer}");
    }
    // 没有对端地址同样拒绝
    let e = note_server::account::sso_login(&env.st, None, &h, "", "x", false)
        .await
        .unwrap_err();
    assert_eq!(e.status, 401);
    // 回环（含 IPv6 与映射地址）放行
    for peer in ["127.0.0.1", "::1", "::ffff:127.0.0.1"] {
        let ip: IpAddr = peer.parse().unwrap();
        let r = note_server::account::sso_login(&env.st, Some(ip), &h, "", peer, false)
            .await
            .unwrap();
        assert_eq!(r.status().as_u16(), 303, "{peer}");
    }
}

#[tokio::test]
async fn missing_headers_are_401() {
    let env = TestEnv::new(Default::default()).await;
    assert_eq!(sso_get(&env, None, vec![]).await.status, 401);
    assert_eq!(
        sso_get(&env, None, vec![("x-auth-user", "alice".into())])
            .await
            .status,
        401
    );
    assert_eq!(
        sso_get(&env, None, vec![("x-auth-tenant", "t1".into())])
            .await
            .status,
        401
    );
    // 反代对未登录请求会置空头
    assert_eq!(sso_get(&env, None, idp_headers("", "")).await.status, 401);
}

#[tokio::test]
async fn unmapped_is_403_and_never_creates_account() {
    let env = TestEnv::new(Default::default()).await;
    let before: i64 = env
        .st
        .db
        .get()
        .unwrap()
        .query_row("SELECT count(*) FROM users", [], |r| r.get(0))
        .unwrap();
    let r = sso_get(&env, None, idp_headers("t1", "nobody")).await;
    assert_eq!(r.status, 403, "{}", r.text);
    assert_eq!(r.data["error"]["code"], "sso_not_linked");
    assert!(r.header("set-cookie").is_none());
    assert!(!r.text.contains("owner@example.com"));
    let after: i64 = env
        .st
        .db
        .get()
        .unwrap()
        .query_row("SELECT count(*) FROM users", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, after);
    // 浏览器访问得到中文 HTML 提示
    let r = sso_get(
        &env,
        None,
        [
            idp_headers("t1", "nobody"),
            vec![("accept", "text/html".into())],
        ]
        .concat(),
    )
    .await;
    assert_eq!(r.status, 403);
    assert!(r.text.contains("<html") && r.text.contains("统一账号"));
}

#[tokio::test]
async fn mapped_user_gets_session_and_redirect() {
    let env = TestEnv::new(Default::default()).await;
    let uid = env.create_user("alice@example.com", "member");
    link(&env, "t1", "alice", &uid);
    // 身份键是 (tenant, user)：同名用户在别的租户下不命中
    assert_eq!(
        sso_get(&env, None, idp_headers("t2", "alice")).await.status,
        403
    );
    let r = sso_get(
        &env,
        Some("/note/#/inbox"),
        [
            idp_headers("t1", "alice"),
            vec![("x-forwarded-proto", "https".into())],
        ]
        .concat(),
    )
    .await;
    assert_eq!(r.status, 303, "{}", r.text);
    assert_eq!(r.header("location").unwrap(), "/note/#/inbox");
    assert_eq!(r.header("cache-control").unwrap(), "no-store");
    let sc = r.header("set-cookie").unwrap();
    assert!(sc.contains("Path=/note/") && sc.contains("Max-Age=120") && sc.contains("Secure"));
    let p = cookie_payload(&r);
    let token = p["token"].as_str().unwrap();
    assert_eq!(p["user"]["email"], "alice@example.com");
    assert_eq!(p["scopes"], "read,usage,write");
    // 会话令牌与登录签发的一样可用于 /me，且是 session 类型
    let me = env.req_as(Some(token), "GET", "/me", None).await;
    assert_eq!(me.status, 200, "{}", me.text);
    assert_eq!(me.data["email"], "alice@example.com");
    let kind: String = env
        .st
        .db
        .get()
        .unwrap()
        .query_row(
            "SELECT kind FROM tokens WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            [&uid],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kind, "session");
    // 管理员映射得到 admin scope
    link(&env, "t1", "root", &env.uid);
    let r = sso_get(&env, None, idp_headers("t1", "root")).await;
    assert_eq!(r.header("location").unwrap(), "/note/");
    assert!(!r.header("set-cookie").unwrap().contains("Secure"));
    assert_eq!(cookie_payload(&r)["scopes"], "read,usage,write,admin");
}

#[tokio::test]
async fn disabled_user_is_403() {
    let env = TestEnv::new(Default::default()).await;
    let uid = env.create_user("bob@example.com", "member");
    link(&env, "t1", "bob", &uid);
    assert_eq!(
        sso_get(&env, None, idp_headers("t1", "bob")).await.status,
        303
    );
    env.st
        .db
        .get()
        .unwrap()
        .execute("UPDATE users SET status = 'disabled' WHERE id = ?", [&uid])
        .unwrap();
    let r = sso_get(&env, None, idp_headers("t1", "bob")).await;
    assert_eq!(r.status, 403);
    assert_eq!(r.data["error"]["code"], "account_disabled");
    assert!(r.header("set-cookie").is_none());
}

#[tokio::test]
async fn next_is_confined_to_note_paths() {
    let env = TestEnv::new(Default::default()).await;
    link(&env, "t1", "alice", &env.uid);
    let bad = [
        "//evil.com",
        "/note//evil.com",
        "https://evil.com/note/",
        "http://evil.com",
        "/other/",
        "/note",
        "/notes/x",
        "note/x",
        "\\\\evil.com",
        "/note/\\evil.com",
        "/note/a\nSet-Cookie: x=1",
        "/note/a\r\nX: y",
        "/note/../admin",
        "/note/%2e%2e/admin",
        "/note/%2F/evil.com",
        "/note/%5Cevil.com",
        "",
    ];
    for n in bad {
        let r = sso_get(&env, Some(n), idp_headers("t1", "alice")).await;
        assert_eq!(r.status, 303, "{n:?}");
        assert_eq!(r.header("location").unwrap(), "/note/", "{n:?}");
    }
    // 缺省 next
    let r = sso_get(&env, None, idp_headers("t1", "alice")).await;
    assert_eq!(r.header("location").unwrap(), "/note/");
    for good in ["/note/", "/note/#/space/abc", "/note/some/page?x=1#/y"] {
        let r = sso_get(&env, Some(good), idp_headers("t1", "alice")).await;
        assert_eq!(r.header("location").unwrap(), good);
    }
}

#[tokio::test]
async fn forged_headers_have_no_effect_elsewhere() {
    let env = TestEnv::new(Default::default()).await;
    let uid = env.create_user("alice@example.com", "member");
    link(&env, "t1", "alice", &uid);
    let h = || {
        let mut v = idp_headers("t1", "alice");
        v.push(("x-auth-role", "admin".into()));
        v
    };
    // 不带令牌：伪造头不能当作登录
    for p in ["/me", "/notes", "/admin/users", "/spaces"] {
        let r = env
            .req_with(
                "GET",
                p,
                ReqOpts {
                    token: Some(None),
                    headers: h(),
                    ..Default::default()
                },
            )
            .await;
        assert_eq!(r.status, 401, "{p}");
    }
    // 带别人的令牌：身份仍以令牌为准，头里的账号与角色不起作用
    let tok = env.token(&["read"]);
    let r = env
        .req_with(
            "GET",
            "/me",
            ReqOpts {
                token: Some(Some(&tok)),
                headers: h(),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.data["email"], "owner@example.com");
    // 登录接口不因头而变化
    let r = env
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                json: Some(json!({"email": "alice@example.com", "password": "wrong-password"})),
                headers: h(),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 401);
}

#[tokio::test]
async fn auth_config_sso_url_only_when_set() {
    let env = TestEnv::new(Default::default()).await;
    let r = env.req_as(None, "GET", "/auth/config", None).await;
    assert!(r.data.get("sso_url").is_none());

    let env = TestEnv::new(Opts {
        env: Some(HashMap::from([(
            "NOTE_SSO_URL".to_string(),
            "https://note-sso.example.com/note/api/v1/auth/sso?next=%2Fnote%2F".to_string(),
        )])),
        ..Default::default()
    })
    .await;
    let r = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(
        r.data["sso_url"],
        "https://note-sso.example.com/note/api/v1/auth/sso?next=%2Fnote%2F"
    );
    // 不是 http(s) 或站内路径的值被忽略
    for bad in ["javascript:alert(1)", "//evil.com", "  "] {
        let env = TestEnv::new(Opts {
            env: Some(HashMap::from([(
                "NOTE_SSO_URL".to_string(),
                bad.to_string(),
            )])),
            ..Default::default()
        })
        .await;
        let r = env.req_as(None, "GET", "/auth/config", None).await;
        assert!(r.data.get("sso_url").is_none(), "{bad}");
    }
}

#[tokio::test]
async fn cli_link_and_unlink() {
    use std::io::Cursor;
    let env = TestEnv::new(Default::default()).await;
    let uid = env.create_user("alice@example.com", "member");
    let run = |args: &[&str]| {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let mut input = Cursor::new(Vec::<u8>::new());
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = note_server::admin::run_with(
            &args,
            env.dir.path(),
            &mut note_server::admin::Io {
                input: &mut input,
                interactive: false,
                out: &mut out,
                err: &mut err,
            },
        );
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    };
    // 邮箱必须是已有账号
    let (code, _, err) = run(&["sso-link", "t1", "alice", "ghost@example.com"]);
    assert_eq!(code, 3, "{err}");
    assert!(sso_get(&env, None, idp_headers("t1", "alice")).await.status == 403);
    let (code, out, err) = run(&["sso-link", "t1", "alice", "Alice@Example.com"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("alice@example.com"));
    assert_eq!(
        sso_get(&env, None, idp_headers("t1", "alice")).await.status,
        303
    );
    // 用法错误
    assert_eq!(run(&["sso-link", "t1"]).0, 2);
    assert_eq!(run(&["sso-link", "", "alice", "alice@example.com"]).0, 2);
    // 改绑
    let (code, _, _) = run(&["sso-link", "t1", "alice", "owner@example.com"]);
    assert_eq!(code, 0);
    let r = sso_get(&env, None, idp_headers("t1", "alice")).await;
    assert_eq!(cookie_payload(&r)["user"]["email"], "owner@example.com");
    // 解除
    assert_eq!(run(&["sso-unlink", "t1", "alice"]).0, 0);
    assert_eq!(run(&["sso-unlink", "t1", "alice"]).0, 3);
    assert_eq!(
        sso_get(&env, None, idp_headers("t1", "alice")).await.status,
        403
    );
    let _ = uid;
}
