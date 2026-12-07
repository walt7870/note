//! 账号：注册（邀请码）、邮箱验证、登录、限速、不暴露账号是否存在、找回密码、当前用户、个人令牌、管理员接口。

mod common;
use common::*;
use note_server::auth::RateLimiter;
use serde_json::{Value, json};
use std::sync::Arc;

const NEW_PW: &str = "another-long-password";

async fn admin_invite(env: &TestEnv, body: Value) -> Value {
    let admin = env.token(&["admin"]);
    let r = env
        .req_as(Some(&admin), "POST", "/admin/invites", Some(body))
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    r.data
}

fn user_count(env: &TestEnv) -> i64 {
    env.st
        .db
        .get()
        .unwrap()
        .query_row("SELECT count(*) FROM users", [], |r| r.get(0))
        .unwrap()
}

async fn register(env: &TestEnv, email: &str, pw: &str, invite: &str) -> Res {
    env.public_post(
        "/auth/register",
        json!({"email": email, "password": pw, "invite_code": invite, "display_name": "新人"}),
    )
    .await
}

#[tokio::test]
async fn config_and_invite_register_verify_login() {
    let env = TestEnv::new(Opts {
        public_url: Some("https://notes.example.com/note/".into()),
        ..Default::default()
    })
    .await;
    let cfg = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(
        cfg.data,
        json!({"registration": "invite", "site_name": "笔记", "mail_enabled": true})
    );

    let inv = admin_invite(&env, json!({"max_uses": 1, "note": "给 Dave"})).await;
    let code = inv["code"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 12);
    assert!(!code.contains(['0', 'O', '1', 'I', 'L']));
    assert_eq!(
        inv["invite_url"],
        json!(format!(
            "https://notes.example.com/note/#/register?invite={code}"
        ))
    );
    assert_eq!(inv["status"], "active");

    // 输入校验
    let r = register(&env, "dave@example.com", PASSWORD, "").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_invite"))
    );
    let r = register(&env, "dave@example.com", PASSWORD, "WRONGWRONG23").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_invite"))
    );
    let r = register(&env, "not-an-email", PASSWORD, &code).await;
    assert_eq!(r.data["error"]["code"], "invalid_email");
    let r = register(&env, "dave@example.com", "short", &code).await;
    assert_eq!(r.data["error"]["code"], "invalid_password");
    let r = register(&env, "dave@example.com", &"x".repeat(129), &code).await;
    assert_eq!(r.data["error"]["code"], "invalid_password");
    let r = register(
        &env,
        "Dave.Long@Example.com",
        "dave.long@example.com",
        &code,
    )
    .await;
    assert_eq!(
        r.data["error"]["code"], "invalid_password",
        "密码不能与邮箱相同"
    );
    assert_eq!(user_count(&env), 1, "校验失败不应建账号");

    // 正常注册：邮箱规范化、邀请码大小写与连字符不敏感
    let fancy = format!("{}-{}", &code[..6], &code[6..]).to_lowercase();
    let r = register(&env, "  Dave@Example.COM ", PASSWORD, &fancy).await;
    assert_eq!(r.status, 201, "{}", r.text);
    assert_eq!(r.data, json!({"status": "verification_sent"}));
    let mails = env.mailer.captured();
    let m = mails.last().unwrap();
    assert_eq!(m.to, "dave@example.com");
    assert!(m.subject.contains("验证"));
    assert!(
        m.text
            .contains("https://notes.example.com/note/#/verify?token=")
    );
    assert!(m.html.contains("<a href="));
    let vtoken = env.mail_token("dave@example.com", "verify").unwrap();
    // 数据库里只存哈希
    let stored: String = env
        .st
        .db
        .get()
        .unwrap()
        .query_row("SELECT token_hash FROM email_tokens", [], |r| r.get(0))
        .unwrap();
    assert_ne!(stored, vtoken);
    assert_eq!(stored, note_server::auth::sha256_hex(&vtoken));

    // 邀请码已用完
    let r = register(&env, "erin@example.com", PASSWORD, &code).await;
    assert_eq!(r.data["error"]["code"], "invalid_invite");

    // 未验证：密码错 401，密码对 403
    let r = env.login("dave@example.com", "wrong-password-xx").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (401, Some("invalid_credentials"))
    );
    let r = env.login("DAVE@example.com", PASSWORD).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (403, Some("email_not_verified"))
    );

    // 验证（一次性）
    let r = env
        .public_post("/auth/verify-email", json!({"token": vtoken}))
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    let r = env
        .public_post("/auth/verify-email", json!({"token": vtoken}))
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_token"))
    );
    let r = env
        .public_post("/auth/verify-email", json!({"token": "nope"}))
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_token");

    let r = env.login("dave@example.com", PASSWORD).await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["scopes"], json!(["read", "usage", "write"]));
    assert_eq!(r.data["user"]["email"], "dave@example.com");
    assert_eq!(r.data["user"]["display_name"], "新人");
    assert_eq!(r.data["user"]["role"], "member");
    assert!(r.data["user"].get("password_hash").is_none());
    assert!(r.data["expires_at"].as_str().unwrap().ends_with('Z'));
    let session = r.data["token"].as_str().unwrap();
    let me = env.req_as(Some(session), "GET", "/me", None).await;
    assert_eq!(me.data["email"], "dave@example.com");
    // 新用户的数据是空的
    let notes = env.req_as(Some(session), "GET", "/notes", None).await;
    assert_eq!(notes.data["items"], json!([]));

    // 邀请列表里计数为 1/1
    let admin = env.token(&["admin"]);
    let list = env
        .req_as(Some(&admin), "GET", "/admin/invites", None)
        .await;
    assert_eq!(list.data[0]["used_count"], 1);
    assert_eq!(list.data[0]["status"], "used_up");
    assert_eq!(list.data[0]["used_by"][0]["email"], "dave@example.com");
    assert!(
        list.data[0]["used_by"][0]["at"]
            .as_str()
            .unwrap()
            .ends_with('Z')
    );
    assert_eq!(list.data[0]["used_by"].as_array().unwrap().len(), 1);
    assert!(
        list.data[0]["invite_url"]
            .as_str()
            .unwrap()
            .contains("#/register?invite=")
    );
}

#[tokio::test]
async fn register_existing_email_does_not_reveal() {
    let env = TestEnv::new(Opts::default()).await;
    let inv = admin_invite(&env, json!({"max_uses": 5})).await;
    let code = inv["code"].as_str().unwrap();
    let before = user_count(&env);
    let r = register(&env, "OWNER@example.com", PASSWORD, code).await;
    assert_eq!(r.status, 201);
    assert_eq!(r.data, json!({"status": "verification_sent"}));
    assert_eq!(user_count(&env), before);
    let m = env.mailer.captured().pop().unwrap();
    assert_eq!(m.to, "owner@example.com");
    assert!(
        m.subject.contains("有人尝试用你的邮箱注册"),
        "{}",
        m.subject
    );
    assert!(!m.text.contains("token="));
    // 原账号的密码没变
    assert_eq!(env.login("owner@example.com", PASSWORD).await.status, 200);
    // 邀请码在两种情况下都计一次，避免用邀请码的剩余次数探测账号是否存在
    let admin = env.token(&["admin"]);
    let list = env
        .req_as(Some(&admin), "GET", "/admin/invites", None)
        .await;
    assert_eq!(list.data[0]["used_count"], 1);
    // 已存在的邮箱不出现在 used_by 里（没有新建账号）
    assert_eq!(list.data[0]["used_by"], json!([]));
}

#[tokio::test]
async fn registration_modes() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    let r = env
        .req_as(
            Some(&admin),
            "PUT",
            "/admin/settings",
            Some(json!({"registration": "closed", "site_name": "团队笔记"})),
        )
        .await;
    assert_eq!(
        r.data,
        json!({"registration": "closed", "site_name": "团队笔记"})
    );
    let cfg = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(cfg.data["registration"], "closed");
    assert_eq!(cfg.data["site_name"], "团队笔记");
    let r = register(&env, "x@example.com", PASSWORD, "").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (403, Some("registration_closed"))
    );
    let r = env
        .req_as(
            Some(&admin),
            "PUT",
            "/admin/settings",
            Some(json!({"registration": "open"})),
        )
        .await;
    assert_eq!(r.data["registration"], "open");
    let r = register(&env, "x@example.com", PASSWORD, "").await;
    assert_eq!(r.status, 201, "{}", r.text);
    let m = env.mailer.captured().pop().unwrap();
    assert!(m.subject.starts_with("【团队笔记】"));
    let r = env
        .req_as(
            Some(&admin),
            "PUT",
            "/admin/settings",
            Some(json!({"registration": "maybe"})),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = env
        .req_as(Some(&admin), "GET", "/admin/settings", None)
        .await;
    assert_eq!(r.data["registration"], "open");
}

#[tokio::test]
async fn invite_use_is_atomic_and_revocable() {
    let env = TestEnv::new(Opts::default()).await;
    let inv = admin_invite(&env, json!({"max_uses": 2, "expires_in_days": 1})).await;
    let code = inv["code"].as_str().unwrap().to_string();
    // 8 个并发注册只有 2 个成功
    let futs = (0..8).map(|i| {
        let env = &env;
        let code = code.clone();
        async move {
            register(env, &format!("c{i}@example.com"), PASSWORD, &code)
                .await
                .status
        }
    });
    let statuses = futures_util::future::join_all(futs).await;
    assert_eq!(
        statuses.iter().filter(|s| **s == 201).count(),
        2,
        "{statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == 400).count(),
        6,
        "{statuses:?}"
    );
    assert_eq!(user_count(&env), 3);

    // 作废后不能再用；过期的也不能用
    let inv = admin_invite(&env, json!({"max_uses": 5})).await;
    let admin = env.token(&["admin"]);
    let id = inv["id"].as_str().unwrap();
    assert_eq!(
        env.req_as(
            Some(&admin),
            "DELETE",
            &format!("/admin/invites/{id}"),
            None
        )
        .await
        .status,
        204
    );
    let r = register(
        &env,
        "z@example.com",
        PASSWORD,
        inv["code"].as_str().unwrap(),
    )
    .await;
    assert_eq!(r.data["error"]["code"], "invalid_invite");
    let inv = admin_invite(&env, json!({})).await;
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
            [inv["id"].as_str().unwrap()],
        )
        .unwrap();
    let r = register(
        &env,
        "z@example.com",
        PASSWORD,
        inv["code"].as_str().unwrap(),
    )
    .await;
    assert_eq!(r.data["error"]["code"], "invalid_invite");
    // 参数范围
    for bad in [
        json!({"max_uses": 0}),
        json!({"max_uses": 101}),
        json!({"expires_in_days": 91}),
        json!({"max_uses": 1.5}),
    ] {
        let r = env
            .req_as(Some(&admin), "POST", "/admin/invites", Some(bad.clone()))
            .await;
        assert_eq!(r.status, 400, "{bad}");
    }
    assert_eq!(
        env.req_as(Some(&admin), "DELETE", "/admin/invites/NOPE", None)
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn resend_verification_and_expiry() {
    let env = TestEnv::new(Opts::default()).await;
    let inv = admin_invite(&env, json!({})).await;
    register(
        &env,
        "f@example.com",
        PASSWORD,
        inv["code"].as_str().unwrap(),
    )
    .await;
    let first = env.mail_token("f@example.com", "verify").unwrap();
    let n0 = env.mailer.captured().len();
    // 不存在的邮箱、已验证的邮箱：200，不发信
    for e in ["ghost@example.com", "owner@example.com", "bad"] {
        let r = env
            .public_post("/auth/resend-verification", json!({"email": e}))
            .await;
        assert_eq!(r.status, 200);
    }
    assert_eq!(env.mailer.captured().len(), n0);
    let r = env
        .public_post(
            "/auth/resend-verification",
            json!({"email": "F@example.com"}),
        )
        .await;
    assert_eq!(r.status, 200);
    let second = env.mail_token("f@example.com", "verify").unwrap();
    assert_ne!(first, second);
    // 重发后旧链接作废
    let r = env
        .public_post("/auth/verify-email", json!({"token": first}))
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_token");
    // 过期的链接
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE email_tokens SET expires_at = '2000-01-01T00:00:00.000Z'",
            [],
        )
        .unwrap();
    let r = env
        .public_post("/auth/verify-email", json!({"token": second}))
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("token_expired"))
    );
}

#[tokio::test]
async fn forgot_and_reset_password() {
    let env = TestEnv::new(Opts::default()).await;
    let uid = env.create_user("gina@example.com", "member");
    let api = env.token_for(&uid, &["read"]);
    let s1 = env.login("gina@example.com", PASSWORD).await.data["token"]
        .as_str()
        .unwrap()
        .to_string();
    let n0 = env.mailer.captured().len();
    let r = env
        .public_post(
            "/auth/forgot-password",
            json!({"email": "nobody@example.com"}),
        )
        .await;
    assert_eq!((r.status, &r.data), (200, &json!({"ok": true})));
    assert_eq!(env.mailer.captured().len(), n0, "不存在的账号不发信");
    let r = env
        .public_post(
            "/auth/forgot-password",
            json!({"email": " GINA@example.com"}),
        )
        .await;
    assert_eq!((r.status, &r.data), (200, &json!({"ok": true})));
    let token = env.mail_token("gina@example.com", "reset").unwrap();
    let m = env.mailer.captured().pop().unwrap();
    assert!(m.text.contains("30 分钟"));

    // 新密码不合规：400，链接仍可用
    let r = env
        .public_post(
            "/auth/reset-password",
            json!({"token": token, "password": "short"}),
        )
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_password");
    let r = env
        .public_post(
            "/auth/reset-password",
            json!({"token": "bogus", "password": NEW_PW}),
        )
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_token");
    let r = env
        .public_post(
            "/auth/reset-password",
            json!({"token": token, "password": NEW_PW}),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    // 一次性
    let r = env
        .public_post(
            "/auth/reset-password",
            json!({"token": token, "password": NEW_PW}),
        )
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_token");
    // 旧会话被吊销；API 令牌不受影响
    assert_eq!(
        env.req_as(Some(&s1), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.req_as(Some(&api), "GET", "/notes", None).await.status,
        200
    );
    assert_eq!(env.login("gina@example.com", PASSWORD).await.status, 401);
    assert_eq!(env.login("gina@example.com", NEW_PW).await.status, 200);

    // 过期的重置链接
    env.public_post(
        "/auth/forgot-password",
        json!({"email": "gina@example.com"}),
    )
    .await;
    let t2 = env.mail_token("gina@example.com", "reset").unwrap();
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE email_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'reset'",
            [],
        )
        .unwrap();
    let r = env
        .public_post(
            "/auth/reset-password",
            json!({"token": t2, "password": PASSWORD}),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("token_expired"))
    );
}

#[tokio::test]
async fn mail_disabled() {
    let env = TestEnv::new(Opts {
        mailer: Some(note_server::mail::Mailer::disabled()),
        ..Default::default()
    })
    .await;
    let cfg = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(cfg.data["mail_enabled"], false);
    let r = env
        .public_post(
            "/auth/forgot-password",
            json!({"email": "owner@example.com"}),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (501, Some("mail_disabled"))
    );
    // 注册照常，管理员手动标记验证
    let inv = admin_invite(&env, json!({})).await;
    let r = register(
        &env,
        "h@example.com",
        PASSWORD,
        inv["code"].as_str().unwrap(),
    )
    .await;
    assert_eq!(r.status, 201);
    assert_eq!(env.login("h@example.com", PASSWORD).await.status, 403);
    let admin = env.token(&["admin"]);
    let users = env
        .req_as(Some(&admin), "GET", "/admin/users", None)
        .await
        .data;
    let h = users
        .as_array()
        .unwrap()
        .iter()
        .find(|u| u["email"] == "h@example.com")
        .unwrap()
        .clone();
    assert_eq!(h["email_verified"], false);
    assert!(h.get("password_hash").is_none());
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{}", h["id"].as_str().unwrap()),
            Some(json!({"email_verified": true})),
        )
        .await;
    assert_eq!(r.data["email_verified"], true);
    assert_eq!(env.login("h@example.com", PASSWORD).await.status, 200);
}

#[tokio::test]
async fn login_rate_limits_by_ip_and_account() {
    let env = TestEnv::new(Opts {
        limiter: Some(Arc::new(RateLimiter::new(3, 60_000))),
        account_limiter: Some(Arc::new(RateLimiter::new(4, 60_000))),
        ..Default::default()
    })
    .await;
    let login_from = |email: &'static str, pw: &'static str, ip: String| {
        let env = &env;
        async move {
            env.req_with(
                "POST",
                "/auth/login",
                ReqOpts {
                    token: Some(None),
                    json: Some(json!({"email": email, "password": pw})),
                    headers: vec![("x-real-ip", ip)],
                    ..Default::default()
                },
            )
            .await
        }
    };
    // 按 IP：同一 IP 3 次失败后 429（正确密码也被挡），其他 IP 不受影响
    for _ in 0..3 {
        assert_eq!(
            login_from("owner@example.com", "bad-password-1", "203.0.113.9".into())
                .await
                .status,
            401
        );
    }
    let r = login_from("owner@example.com", PASSWORD, "203.0.113.9".into()).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (429, Some("rate_limited"))
    );
    assert!(r.header("retry-after").unwrap().parse::<i64>().unwrap() > 0);
    let r = login_from("owner@example.com", PASSWORD, "198.51.100.1".into()).await;
    assert_eq!(r.status, 200);

    // 按账号：换着 IP 猜同一个账号，第 5 次起 429（第一个 IP 已贡献 3 次失败，再 1 次即达 4）
    let r = login_from("owner@example.com", "bad-password-2", "198.51.100.2".into()).await;
    assert_eq!(r.status, 401);
    let r = login_from("owner@example.com", PASSWORD, "198.51.100.3".into()).await;
    assert_eq!(r.status, 429, "账号已被锁定：{}", r.text);
    // 不存在的账号同样计数、同样被限速（不暴露是否存在）
    for i in 0..4 {
        let r = login_from(
            "ghost@example.com",
            "bad-password-3",
            format!("192.0.2.{i}"),
        )
        .await;
        assert_eq!(
            (r.status, r.data["error"]["code"].as_str()),
            (401, Some("invalid_credentials"))
        );
    }
    let r = login_from("ghost@example.com", "bad-password-3", "192.0.2.99".into()).await;
    assert_eq!(r.status, 429);
    // 邮箱大小写与空白视为同一账号
    let r = login_from("  OWNER@EXAMPLE.COM ", PASSWORD, "198.51.100.4".into()).await;
    assert_eq!(r.status, 429);
    // 非 JSON
    let bad = env
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                body: Some(b"[1]".to_vec()),
                headers: vec![("x-real-ip", "198.51.100.5".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(bad.status, 400);
}

/// 账号不存在、已停用时也做一次等价的 scrypt：响应时间与密码错误同一量级。
#[tokio::test]
async fn login_timing_does_not_reveal_account() {
    let env = TestEnv::new(Opts {
        limiter: Some(Arc::new(RateLimiter::new(1000, 60_000))),
        account_limiter: Some(Arc::new(RateLimiter::new(1000, 60_000))),
        ..Default::default()
    })
    .await;
    let disabled = env.create_user("off@example.com", "member");
    let admin = env.token(&["admin"]);
    env.req_as(
        Some(&admin),
        "PATCH",
        &format!("/admin/users/{disabled}"),
        Some(json!({"status": "disabled"})),
    )
    .await;
    env.login("warmup@example.com", "x-x-x-x-x-x").await;
    async fn median(env: &TestEnv, email: &str) -> f64 {
        let mut v = Vec::new();
        for _ in 0..5 {
            let t = std::time::Instant::now();
            let r = env.login(email, "wrong-password-zz").await;
            assert_eq!(r.status, 401);
            assert_eq!(r.data["error"]["code"], "invalid_credentials");
            v.push(t.elapsed().as_secs_f64());
        }
        v.sort_by(|a, b| a.partial_cmp(b).unwrap());
        v[2]
    }
    let exists = median(&env, "owner@example.com").await;
    let missing = median(&env, "nobody@example.com").await;
    let off = median(&env, "off@example.com").await;
    // scrypt N=32768 至少要几毫秒；没做哈希的话会快一两个数量级
    assert!(
        missing > exists * 0.5,
        "不存在 {missing:.4}s vs 存在 {exists:.4}s"
    );
    assert!(off > exists * 0.5, "已停用 {off:.4}s vs 存在 {exists:.4}s");
    assert!(exists > 0.002, "{exists}");
}

#[tokio::test]
async fn node_generated_hash_still_verifies() {
    let env = TestEnv::new(Opts::default()).await;
    let node_hash = include_str!("fixtures/node-password-hash.txt")
        .trim()
        .to_string();
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE users SET password_hash = ? WHERE email = 'owner@example.com'",
            [&node_hash],
        )
        .unwrap();
    assert_eq!(
        env.login("owner@example.com", "node-generated-密码")
            .await
            .status,
        200
    );
    assert_eq!(env.login("owner@example.com", "wrong").await.status, 401);
}

#[tokio::test]
async fn me_password_logout_and_tokens() {
    let env = TestEnv::new(Opts::default()).await;
    let ivy = env.create_user("ivy@example.com", "member");
    let s1 = env.login("ivy@example.com", PASSWORD).await.data["token"]
        .as_str()
        .unwrap()
        .to_string();
    let s2 = env.login("ivy@example.com", PASSWORD).await.data["token"]
        .as_str()
        .unwrap()
        .to_string();

    let r = env
        .req_as(
            Some(&s1),
            "PATCH",
            "/me",
            Some(json!({"display_name": "  小艾 "})),
        )
        .await;
    assert_eq!(r.data["display_name"], "小艾");
    let r = env
        .req_as(
            Some(&s1),
            "PATCH",
            "/me",
            Some(json!({"display_name": "长".repeat(51)})),
        )
        .await;
    assert_eq!(r.status, 400);
    let me = env.req_as(Some(&s1), "GET", "/me", None).await.data;
    assert_eq!(
        me.as_object().unwrap().keys().cloned().collect::<Vec<_>>(),
        vec!["id", "email", "display_name", "role", "created_at"]
    );

    // 个人令牌：只能是 read/usage/write 的子集
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/tokens",
            Some(json!({"name": "x", "scopes": ["read", "admin"]})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_scope"))
    );
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/tokens",
            Some(json!({"name": "x", "scopes": []})),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/tokens",
            Some(json!({"name": "", "scopes": ["read"]})),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/tokens",
            Some(json!({"name": "claude", "scopes": ["read", "usage"]})),
        )
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let agent = r.data["token"].as_str().unwrap().to_string();
    let agent_id = r.data["id"].as_str().unwrap().to_string();
    assert!(agent.starts_with("note_"));
    let list = env.req_as(Some(&s1), "GET", "/me/tokens", None).await.data;
    assert_eq!(list.as_array().unwrap().len(), 1, "会话令牌不出现在列表里");
    assert!(list[0].get("token").is_none() && list[0].get("token_hash").is_none());
    assert_eq!(list[0]["scopes"], json!(["read", "usage"]));
    assert!(list[0].as_object().unwrap().contains_key("last_used_at"));
    // 只有 write 的令牌不能签出权限更大的令牌
    let w_only = env.token_for(&ivy, &["write"]);
    let r = env
        .req_as(
            Some(&w_only),
            "POST",
            "/me/tokens",
            Some(json!({"name": "esc", "scopes": ["read", "write"]})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_scope"))
    );
    let r = env
        .req_as(
            Some(&w_only),
            "POST",
            "/me/tokens",
            Some(json!({"name": "same", "scopes": ["write"]})),
        )
        .await;
    assert_eq!(r.status, 201);
    // read,usage 令牌：能读 /me，不能管理令牌、不能写
    assert_eq!(
        env.req_as(Some(&agent), "GET", "/me", None).await.data["email"],
        "ivy@example.com"
    );
    assert_eq!(
        env.req_as(Some(&agent), "GET", "/me/tokens", None)
            .await
            .status,
        403
    );
    assert_eq!(
        env.req_as(
            Some(&agent),
            "POST",
            "/notes",
            Some(json!({"kind": "memo"}))
        )
        .await
        .status,
        403
    );

    // 修改密码：当前密码错 403；成功后吊销其他会话，保留当前会话与 API 令牌
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/password",
            Some(json!({"current_password": "nope-nope-nope", "new_password": NEW_PW})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (403, Some("wrong_password"))
    );
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/password",
            Some(json!({"current_password": PASSWORD, "new_password": "ivy@example.com"})),
        )
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_password");
    let r = env
        .req_as(
            Some(&s1),
            "POST",
            "/me/password",
            Some(json!({"current_password": PASSWORD, "new_password": NEW_PW})),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        env.req_as(Some(&s1), "GET", "/notes", None).await.status,
        200
    );
    assert_eq!(
        env.req_as(Some(&s2), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.req_as(Some(&agent), "GET", "/notes", None).await.status,
        200
    );
    assert_eq!(env.login("ivy@example.com", NEW_PW).await.status, 200);

    // 吊销 API 令牌
    assert_eq!(
        env.req_as(Some(&s1), "DELETE", &format!("/me/tokens/{agent_id}"), None)
            .await
            .status,
        204
    );
    assert_eq!(
        env.req_as(Some(&agent), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.req_as(Some(&s1), "DELETE", &format!("/me/tokens/{agent_id}"), None)
            .await
            .status,
        404
    );

    // 登出：当前会话失效
    assert_eq!(
        env.req_as(Some(&s1), "POST", "/auth/logout", None)
            .await
            .status,
        204
    );
    assert_eq!(
        env.req_as(Some(&s1), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.req_as(None, "POST", "/auth/logout", None).await.status,
        401
    );
}

#[tokio::test]
async fn disable_demote_and_last_admin() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    let jay = env.create_user("jay@example.com", "member");
    let jay_api = env.token_for(&jay, &["read", "usage"]);
    let jay_s = env.login("jay@example.com", PASSWORD).await.data["token"]
        .as_str()
        .unwrap()
        .to_string();

    // 停用：令牌与会话立即失效，登录 401（不区分原因）
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{jay}"),
            Some(json!({"status": "disabled"})),
        )
        .await;
    assert_eq!(r.data["status"], "disabled");
    assert_eq!(
        env.req_as(Some(&jay_api), "GET", "/notes", None)
            .await
            .status,
        401
    );
    assert_eq!(
        env.req_as(Some(&jay_s), "GET", "/notes", None).await.status,
        401
    );
    // 密码正确才说明已停用（403），密码错误仍是 401，不能用来探测
    let r = env.login("jay@example.com", PASSWORD).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (403, Some("account_disabled"))
    );
    let r = env.login("jay@example.com", "wrong-password-q").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (401, Some("invalid_credentials"))
    );
    // 找回密码对停用账号不发信
    let n0 = env.mailer.captured().len();
    env.public_post("/auth/forgot-password", json!({"email": "jay@example.com"}))
        .await;
    assert_eq!(env.mailer.captured().len(), n0);
    // 重新启用：API 令牌恢复，会话已被吊销
    env.req_as(
        Some(&admin),
        "PATCH",
        &format!("/admin/users/{jay}"),
        Some(json!({"status": "active"})),
    )
    .await;
    assert_eq!(
        env.req_as(Some(&jay_api), "GET", "/notes", None)
            .await
            .status,
        200
    );
    assert_eq!(
        env.req_as(Some(&jay_s), "GET", "/notes", None).await.status,
        401
    );

    // 不能停用自己，不能降级最后一个管理员
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{}", env.uid),
            Some(json!({"status": "disabled"})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("cannot_disable_self"))
    );
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{}", env.uid),
            Some(json!({"role": "member"})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (409, Some("last_admin"))
    );
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{jay}"),
            Some(json!({"role": "root"})),
        )
        .await;
    assert_eq!(r.status, 400);
    assert_eq!(
        env.req_as(
            Some(&admin),
            "PATCH",
            "/admin/users/NOPE",
            Some(json!({"role": "member"}))
        )
        .await
        .status,
        404
    );

    // 提升 jay 为管理员后，可以降级原管理员；降级后其旧的 admin 会话立刻失去管理权限
    env.req_as(
        Some(&admin),
        "PATCH",
        &format!("/admin/users/{jay}"),
        Some(json!({"role": "admin"})),
    )
    .await;
    let owner_s = env.login("owner@example.com", PASSWORD).await.data["token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        env.req_as(Some(&owner_s), "GET", "/admin/users", None)
            .await
            .status,
        200
    );
    let jay_admin = env.login("jay@example.com", PASSWORD).await;
    assert_eq!(
        jay_admin.data["scopes"],
        json!(["read", "usage", "write", "admin"])
    );
    let jay_admin = jay_admin.data["token"].as_str().unwrap().to_string();
    let r = env
        .req_as(
            Some(&jay_admin),
            "PATCH",
            &format!("/admin/users/{}", env.uid),
            Some(json!({"role": "member"})),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        env.req_as(Some(&owner_s), "GET", "/admin/users", None)
            .await
            .status,
        403
    );
    assert_eq!(
        env.req_as(Some(&admin), "GET", "/classifier/providers", None)
            .await
            .status,
        403
    );
    // 降级后的用户仍能读写自己的数据
    assert_eq!(
        env.req_as(Some(&owner_s), "GET", "/notes", None)
            .await
            .status,
        200
    );
}

#[tokio::test]
async fn public_endpoints_rate_limited_by_ip() {
    let env = TestEnv::new(Opts {
        public_limiter: Some(Arc::new(RateLimiter::new(2, 60_000))),
        ..Default::default()
    })
    .await;
    for _ in 0..2 {
        let r = env
            .public_post("/auth/forgot-password", json!({"email": "a@b.co"}))
            .await;
        assert_eq!(r.status, 200);
    }
    let r = env
        .public_post("/auth/resend-verification", json!({"email": "a@b.co"}))
        .await;
    assert_eq!(r.status, 429);
    let r = env.public_post("/auth/register", json!({})).await;
    assert_eq!(r.status, 429);
}

#[tokio::test]
async fn mail_quota_per_recipient() {
    let env = TestEnv::new(Opts::default()).await;
    for _ in 0..8 {
        env.public_post(
            "/auth/forgot-password",
            json!({"email": "owner@example.com"}),
        )
        .await;
    }
    let n = env
        .mailer
        .captured()
        .iter()
        .filter(|m| m.to == "owner@example.com")
        .count();
    assert_eq!(n, 5, "每个收件人每小时最多 5 封");
}
