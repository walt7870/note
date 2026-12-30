mod common;
use axum::{Router, routing::post};
use common::{Opts, PASSWORD, TestEnv};
use serde_json::{Value, json};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

fn gateway(body: &str, account: &str, writable: bool, sent: &AtomicUsize) -> String {
    let req: Value = serde_json::from_str(body).unwrap();
    if req["method"] == "tools/list" {
        let schema = if writable {
            json!({"inbox_only": {"type": "boolean"}})
        } else {
            json!({})
        };
        return json!({"result": {"tools": [
            {"name": "flow__message_chats_b813419aa88a8a"},
            {"name": "flow__message_send_29df621b0371cf", "inputSchema": {"properties": schema}}
        ]}})
        .to_string();
    }
    let op = req["params"]["name"].as_str().unwrap();
    let result = match op {
        "flow__me_permissions_51071a65824599" => {
            json!({"account": {"id": account, "enabled": true}})
        }
        "flow__message_chats_b813419aa88a8a" => json!({"clock": 1, "items": []}),
        "flow__message_send_29df621b0371cf" => {
            assert_eq!(req["params"]["arguments"]["inbox_only"], true);
            sent.fetch_add(1, Ordering::SeqCst);
            json!({"sent": true, "inboxOnly": true, "id": 3})
        }
        _ => panic!("unexpected operation {op}"),
    };
    json!({"result":{"content":[{"type":"text","text":result.to_string()}]}}).to_string()
}

async fn fixture(writable: bool, account: &'static str) -> (TestEnv, String, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let sent = calls.clone();
    let app = Router::new()
        .route(
            "/oauth/register",
            post(|| async { r#"{"client_id":"note-client"}"# }),
        )
        .route(
            "/oauth/token",
            post(|form: String| async move {
                if form.contains("grant_type=refresh_token") {
                    assert!(form.contains("refresh_token=test-refresh"));
                    return json!({"access_token":"rotated", "expires_in":3600}).to_string();
                }
                assert!(form.contains("code_verifier="));
                json!({"access_token":"test-access","refresh_token":"test-refresh","expires_in":15})
                    .to_string()
            }),
        )
        .route("/oauth/revoke", post(|| async { "{}" }))
        .route(
            "/api/mcp-auth/gateway",
            post(move |headers: axum::http::HeaderMap, body: String| {
                let sent = sent.clone();
                async move {
                    if body.contains("flow__message_chats_") || body.contains("flow__message_send_")
                    {
                        assert_eq!(headers["authorization"], "Bearer rotated");
                    }
                    let current = if account == "switch"
                        && headers["authorization"] == "Bearer test-access"
                    {
                        "user1"
                    } else {
                        account
                    };
                    gateway(&body, current, writable, &sent)
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let env = TestEnv::new(Opts {
        env: Some(
            [
                ("NOTE_FLOW_IM_ORIGIN".into(), base.clone()),
                ("NOTE_FLOW_IM_CALLBACK_ORIGIN".into(), base),
                ("NOTE_FLOW_IM_TENANT".into(), "personal".to_string()),
            ]
            .into(),
        ),
        ..Default::default()
    })
    .await;
    note_server::users::link_sso(&env.st.db.get().unwrap(), "personal", "user1", &env.uid).unwrap();
    let login = env.login("owner@example.com", PASSWORD).await;
    let token = login.data["token"].as_str().unwrap().to_owned();
    (env, token, calls)
}
async fn begin(env: &TestEnv, token: &str) -> String {
    let res = env
        .req_as(Some(token), "POST", "/messages/connect", Some(json!({})))
        .await;
    assert_eq!(res.status, 200, "{}", res.text);
    let url = url::Url::parse(res.data["url"].as_str().unwrap()).unwrap();
    let q: std::collections::HashMap<_, _> = url.query_pairs().collect();
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["scope"], "flow");
    format!("/messages/callback?code=fixture&state={}", q["state"])
}
#[tokio::test]
async fn only_session_owner_can_connect_and_send_inbox_only() {
    let (env, token, calls) = fixture(true, "user1").await;
    assert_eq!(env.post("/messages/connect", json!({})).await.status, 403);
    let callback = begin(&env, &token).await;
    assert_eq!(env.req("GET", &callback, None).await.status, 303);
    assert_eq!(env.req("GET", &callback, None).await.status, 403);
    let other = env.login("owner@example.com", PASSWORD).await;
    assert_eq!(
        env.req_as(
            other.data["token"].as_str(),
            "POST",
            "/messages/chats",
            Some(json!({}))
        )
        .await
        .status,
        403
    );
    let page = env
        .req_as(Some(&token), "POST", "/messages/chats", Some(json!({})))
        .await;
    assert_eq!(page.data["clock"], 1);
    assert_eq!(page.header("cache-control").unwrap(), "private, no-store");
    for bad in [json!({"inbox_only":false}), json!({"assistant":true})] {
        assert_eq!(
            env.req_as(Some(&token), "POST", "/messages/send", Some(bad))
                .await
                .status,
            400
        );
    }
    let send = env
        .req_as(
            Some(&token),
            "POST",
            "/messages/send",
            Some(json!({"to":["user1"],"text":"测试"})),
        )
        .await;
    assert_eq!(send.status, 200);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        env.req_as(Some(&token), "POST", "/auth/logout", None)
            .await
            .status,
        204
    );
    assert_eq!(
        env.req_as(Some(&token), "POST", "/messages/chats", Some(json!({})))
            .await
            .status,
        401
    );
}
#[tokio::test]
async fn refuse_mismatched_flow_and_logged_out_callbacks() {
    let (env, token, _) = fixture(true, "user2").await;
    let callback = begin(&env, &token).await;
    assert_eq!(env.req("GET", &callback, None).await.status, 403);
    let callback = begin(&env, &token).await;
    env.req_as(Some(&token), "POST", "/auth/logout", None).await;
    assert_eq!(env.req("GET", &callback, None).await.status, 403);
}
#[tokio::test]
async fn old_flow_can_read_but_cannot_send() {
    let (env, token, calls) = fixture(false, "user1").await;
    let callback = begin(&env, &token).await;
    assert_eq!(env.req("GET", &callback, None).await.status, 303);
    assert_eq!(
        env.req_as(Some(&token), "POST", "/messages/chats", Some(json!({})))
            .await
            .status,
        200
    );
    assert_eq!(
        env.req_as(
            Some(&token),
            "POST",
            "/messages/send",
            Some(json!({"text":"测试","to":["user1"]}))
        )
        .await
        .status,
        403
    );
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn refresh_rejects_changed_account_and_drops_session_grant() {
    let (env, token, calls) = fixture(true, "switch").await;
    let callback = begin(&env, &token).await;
    assert_eq!(env.req("GET", &callback, None).await.status, 303);
    let send = env
        .req_as(
            Some(&token),
            "POST",
            "/messages/send",
            Some(json!({"to":["user1"],"text":"测试"})),
        )
        .await;
    assert_eq!(send.status, 403);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let status = env
        .req_as(Some(&token), "POST", "/messages/status", Some(json!({})))
        .await;
    assert_eq!(status.data["state"], "disconnected");
}
