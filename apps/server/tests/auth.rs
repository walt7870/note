//! scope、登录、限速、CORS（对应 Node 版 auth.test.ts）。

mod common;
use common::*;
use note_server::auth::{RateLimiter, create_token, hash_password, revoke_token};
use serde_json::json;
use std::sync::Arc;

fn tok(t: Option<&str>) -> Option<Option<&str>> {
    Some(t)
}

#[tokio::test]
async fn scopes_401_403_admin_all() {
    let env = TestEnv::new(Opts::default()).await;
    let read = env.token(&["read"]);
    let usage = env.token(&["read", "usage"]);
    let admin = env.token(&["admin"]);
    let r = |method: &'static str, p: String, t: Option<String>, j: Option<serde_json::Value>| {
        let env = &env;
        async move {
            env.req_with(
                method,
                &p,
                ReqOpts {
                    token: Some(t.as_deref()),
                    json: j,
                    ..Default::default()
                },
            )
            .await
            .status
        }
    };
    assert_eq!(r("GET", "/health".into(), None, None).await, 200);
    let h = env
        .req_with(
            "GET",
            "/health",
            ReqOpts {
                token: tok(None),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(h.data, json!({"ok": true, "version": "0.0.0-test"}));
    assert_eq!(r("GET", "/notes".into(), None, None).await, 401);
    assert_eq!(
        r("GET", "/notes".into(), Some("note_wrong".into()), None).await,
        401
    );
    assert_eq!(
        r("GET", "/notes".into(), Some(read.clone()), None).await,
        200
    );
    let w = env
        .req_with(
            "POST",
            "/notes",
            ReqOpts {
                token: tok(Some(&read)),
                json: Some(json!({"kind": "memo", "body_md": "x"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(w.status, 403);
    assert_eq!(w.data["error"]["code"], "forbidden");
    let n = env
        .post("/notes", json!({"kind": "memo", "body_md": "x"}))
        .await
        .data;
    let nid = n["id"].as_str().unwrap().to_string();
    assert_eq!(
        r(
            "POST",
            format!("/notes/{nid}/usage"),
            Some(read.clone()),
            Some(json!({"project": "p"}))
        )
        .await,
        403
    );
    assert_eq!(
        r(
            "POST",
            format!("/notes/{nid}/usage"),
            Some(usage.clone()),
            Some(json!({"project": "p"}))
        )
        .await,
        201
    );
    assert_eq!(
        r(
            "PATCH",
            format!("/notes/{nid}"),
            Some(usage.clone()),
            Some(json!({"version": 1, "title": "x"}))
        )
        .await,
        403
    );
    assert_eq!(
        r(
            "POST",
            "/share".into(),
            Some(usage.clone()),
            Some(json!({"text": "x"}))
        )
        .await,
        403
    );
    assert_eq!(
        env.get("/classifier/providers").await.status,
        403,
        "没有 admin 的令牌（read,usage,write）不能访问管理接口"
    );
    assert_eq!(
        r(
            "GET",
            "/classifier/providers".into(),
            Some(admin.clone()),
            None
        )
        .await,
        200
    );
    assert_eq!(
        r("GET", "/notes".into(), Some(admin.clone()), None).await,
        200
    );
    assert_eq!(
        r(
            "POST",
            "/notes".into(),
            Some(admin.clone()),
            Some(json!({"kind": "memo"}))
        )
        .await,
        201
    );
    // 认证先于请求体校验
    assert_eq!(
        r("POST", "/notes".into(), None, Some(json!({"kind": "bad"}))).await,
        401
    );
    // Bearer 不区分大小写
    let lower = env
        .req_with(
            "GET",
            "/notes",
            ReqOpts {
                token: tok(None),
                headers: vec![("authorization", format!("bearer {read}"))],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(lower.status, 200);

    // 吊销后失效；数据库里只存哈希
    let (tid, ttoken, hash) = {
        let c = env.st.db.get().unwrap();
        let t = create_token(&c, "tmp", &["read".into()], "api", None).unwrap();
        let hash: String = c
            .query_row("SELECT token_hash FROM tokens WHERE id = ?", [&t.id], |r| {
                r.get(0)
            })
            .unwrap();
        (t.id, t.token, hash)
    };
    assert_eq!(
        r("GET", "/notes".into(), Some(ttoken.clone()), None).await,
        200
    );
    assert!(revoke_token(&env.st.db.get().unwrap(), &tid).unwrap());
    assert_eq!(
        r("GET", "/notes".into(), Some(ttoken.clone()), None).await,
        401
    );
    assert_ne!(hash, ttoken);
    assert!(regex::Regex::new("^[0-9a-f]{64}$").unwrap().is_match(&hash));
    // 过期令牌
    let expired = {
        let c = env.st.db.get().unwrap();
        let t = create_token(&c, "old", &["read".into()], "session", Some(1)).unwrap();
        c.execute(
            "UPDATE tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
            [&t.id],
        )
        .unwrap();
        t.token
    };
    assert_eq!(r("GET", "/notes".into(), Some(expired), None).await, 401);
}

#[tokio::test]
async fn login_session_401_and_rate_limit_429() {
    let hash = hash_password("pw").unwrap();
    let env = TestEnv::new(Opts {
        password_hash: Some(hash),
        limiter: Some(Arc::new(RateLimiter::new(3, 60_000))),
        ..Default::default()
    })
    .await;
    let login = |pw: &'static str, headers: Vec<(&'static str, String)>| {
        let env = &env;
        async move {
            env.req_with(
                "POST",
                "/auth/login",
                ReqOpts {
                    token: Some(None),
                    json: Some(json!({"password": pw})),
                    headers,
                    ..Default::default()
                },
            )
            .await
        }
    };
    let ok = login("pw", vec![]).await;
    assert_eq!(ok.status, 200);
    assert_eq!(
        ok.data["scopes"],
        json!(["read", "usage", "write", "admin"])
    );
    assert!(ok.data["expires_at"].as_str().unwrap().ends_with('Z'));
    let session = ok.data["token"].as_str().unwrap().to_string();
    assert!(session.starts_with("note_"));
    let s = env
        .req_with(
            "GET",
            "/notes",
            ReqOpts {
                token: Some(Some(&session)),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(s.status, 200);
    let name: String = env
        .st
        .db
        .get()
        .unwrap()
        .query_row("SELECT name FROM tokens WHERE kind = 'session'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(name, "web 登录 127.0.0.1");

    let ip_a = || vec![("x-real-ip", "203.0.113.9".to_string())];
    for _ in 0..3 {
        let r = login("bad", ip_a()).await;
        assert_eq!(r.status, 401);
        assert_eq!(r.data["error"]["code"], "invalid_password");
    }
    let limited = login("pw", ip_a()).await;
    assert_eq!(limited.status, 429);
    assert_eq!(limited.data["error"]["code"], "rate_limited");
    assert!(
        limited
            .header("retry-after")
            .unwrap()
            .parse::<i64>()
            .unwrap()
            > 0
    );
    let mut h = ip_a();
    h.push(("origin", "http://localhost".into()));
    let limited_cors = login("pw", h).await;
    assert_eq!(limited_cors.status, 429);
    assert_eq!(
        limited_cors
            .header("access-control-allow-origin")
            .as_deref(),
        Some("http://localhost")
    );
    // 其他 IP 不受影响（X-Forwarded-For 取第一个）
    assert_eq!(
        login(
            "pw",
            vec![("x-forwarded-for", "198.51.100.7, 10.0.0.1".into())]
        )
        .await
        .status,
        200
    );
    // 空密码、非 JSON
    assert_eq!(
        login("", vec![("x-real-ip", "198.51.100.8".into())])
            .await
            .status,
        401
    );
    let bad = env
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                body: Some(b"[1]".to_vec()),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(bad.status, 400);

    let no_pw = TestEnv::new(Opts::default()).await;
    let r = no_pw
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                json: Some(json!({"password": "x"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 501);
    assert_eq!(r.data["error"]["code"], "login_disabled");
}

/// Node 版生成的哈希（`node src/admin.ts password hash`，密码 node-generated-密码），Rust 版必须能校验。
#[tokio::test]
async fn login_with_node_generated_hash() {
    let node_hash = include_str!("fixtures/node-password-hash.txt")
        .trim()
        .to_string();
    let env = TestEnv::new(Opts {
        password_hash: Some(node_hash),
        ..Default::default()
    })
    .await;
    let ok = env
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                json: Some(json!({"password": "node-generated-密码"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(ok.status, 200, "{}", ok.text);
    let bad = env
        .req_with(
            "POST",
            "/auth/login",
            ReqOpts {
                token: Some(None),
                json: Some(json!({"password": "wrong"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(bad.status, 401);
}

#[tokio::test]
async fn cors_allowed_origins_and_errors() {
    let env = TestEnv::new(Opts::default()).await;
    let pre = env
        .req_with(
            "OPTIONS",
            "/notes",
            ReqOpts {
                token: Some(None),
                headers: vec![
                    ("origin", "capacitor://localhost".into()),
                    ("access-control-request-method", "POST".into()),
                ],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(pre.status, 204);
    assert_eq!(
        pre.header("access-control-allow-origin").as_deref(),
        Some("capacitor://localhost")
    );
    assert_eq!(
        pre.header("access-control-allow-methods").as_deref(),
        Some("GET, POST, PUT, PATCH, DELETE, OPTIONS")
    );
    assert_eq!(
        pre.header("access-control-allow-headers").as_deref(),
        Some("Authorization, Content-Type")
    );
    assert_eq!(
        pre.header("access-control-max-age").as_deref(),
        Some("86400")
    );
    let evil_pre = env
        .req_with(
            "OPTIONS",
            "/notes",
            ReqOpts {
                token: Some(None),
                headers: vec![("origin", "https://evil.example".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(evil_pre.status, 204);
    assert_eq!(evil_pre.header("access-control-allow-origin"), None);

    let with_origin = |o: &str| vec![("origin", o.to_string())];
    let r = env
        .req_with(
            "GET",
            "/health",
            ReqOpts {
                headers: with_origin("http://localhost:5173"),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(
        r.header("access-control-allow-origin").as_deref(),
        Some("http://localhost:5173")
    );
    assert_eq!(r.header("vary").as_deref(), Some("Origin"));
    // 错误响应也要带 CORS 头
    let o = "capacitor://localhost";
    let r401 = env
        .req_with(
            "GET",
            "/notes",
            ReqOpts {
                token: Some(None),
                headers: with_origin(o),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r401.status, 401);
    assert_eq!(
        r401.header("access-control-allow-origin").as_deref(),
        Some(o)
    );
    let n = env
        .post("/notes", json!({"kind": "memo", "body_md": "x"}))
        .await
        .data;
    let c409 = env
        .req_with(
            "PATCH",
            &format!("/notes/{}", n["id"].as_str().unwrap()),
            ReqOpts {
                headers: with_origin(o),
                json: Some(json!({"version": 99, "title": "y"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(c409.status, 409);
    assert_eq!(
        c409.header("access-control-allow-origin").as_deref(),
        Some(o)
    );
    let r404 = env
        .req_with(
            "GET",
            "/nope",
            ReqOpts {
                headers: with_origin(o),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(
        r404.header("access-control-allow-origin").as_deref(),
        Some(o)
    );
    // 413（按 Content-Length 判断，在认证之前）
    let big = vec![b'a'; note_server::app::BODY_LIMIT + 1];
    let r413 = env
        .req_with(
            "POST",
            "/notes",
            ReqOpts {
                token: Some(None),
                headers: with_origin(o),
                body: Some(big),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r413.status, 413);
    assert_eq!(r413.data["error"]["code"], "payload_too_large");
    assert_eq!(
        r413.header("access-control-allow-origin").as_deref(),
        Some(o)
    );
    let evil = env
        .req_with(
            "GET",
            "/health",
            ReqOpts {
                headers: with_origin("https://evil.example"),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(evil.header("access-control-allow-origin"), None);
}
