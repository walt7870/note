//! scope、令牌、CORS（对应 Node 版 auth.test.ts）。登录、注册等账号接口见 accounts.rs。

mod common;
use common::*;
use note_server::auth::{create_token, revoke_token};
use serde_json::json;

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
        let t = create_token(&c, &env.uid, "tmp", &["read".into()], "api", None).unwrap();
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
        let t = create_token(&c, &env.uid, "old", &["read".into()], "session", Some(1)).unwrap();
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
    // 413（按 Content-Length 判断，在认证之前）。只发请求头：服务端不读请求体就回 413，
    // 若真的上传 10 MB，客户端写请求体时可能被连接重置（与时序有关的偶发失败）。
    let raw = {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut sock = tokio::net::TcpStream::connect(env.addr).await.unwrap();
        let req = format!(
            "POST /note/api/v1/notes HTTP/1.1\r\nHost: x\r\nOrigin: {o}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            note_server::app::BODY_LIMIT + 1
        );
        sock.write_all(req.as_bytes()).await.unwrap();
        let mut buf = Vec::new();
        let _ = sock.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).to_string()
    };
    assert!(raw.starts_with("HTTP/1.1 413"), "{raw}");
    assert!(raw.contains("payload_too_large"), "{raw}");
    assert!(
        raw.to_ascii_lowercase()
            .contains(&format!("access-control-allow-origin: {o}")),
        "{raw}"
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
