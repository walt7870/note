//! 分类服务（对应 Node 版 classifier.test.ts）：四家 provider 的请求格式与响应解析，用本地模拟上游。

mod common;
use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::routing::post;
use common::*;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// (路径, 请求头, 请求体)
type Call = (String, HashMap<String, String>, Value);

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<Call>>>);

const ANSWER: &str = r#"{"suggestions":[{"space_id":"__SPACE__","tags":["topic:kv-cache"],"title":"建议标题","reason":"讲 KV Cache"}]}"#;

async fn upstream(
    State((cap, space)): State<(Captured, String)>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> (StatusCode, String) {
    let h: HashMap<String, String> = headers
        .iter()
        .map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("").to_string()))
        .collect();
    let b: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let path = uri.path().to_string();
    cap.0.lock().unwrap().push((path.clone(), h, b));
    let answer = ANSWER.replace("__SPACE__", &space);
    let resp = if path.starts_with("/fail") {
        return (StatusCode::INTERNAL_SERVER_ERROR, "upstream boom".into());
    } else if path.starts_with("/garbage") {
        return (StatusCode::OK, "not json".into());
    } else if path.ends_with("/v1/messages") {
        json!({"content": [{"type": "text", "text": answer}]})
    } else if path.contains(":generateContent") {
        json!({"candidates": [{"content": {"parts": [{"text": answer}]}}]})
    } else if path.starts_with("/relay") {
        json!({"choices": [{"message": {"content": format!("```json\n{answer}\n```")}}]})
    } else {
        json!({"choices": [{"message": {"content": answer}}]})
    };
    (StatusCode::OK, resp.to_string())
}

#[tokio::test]
async fn classify_four_providers_and_errors() {
    let env = TestEnv::new(Opts {
        env: Some(HashMap::from([
            ("KEY".to_string(), "sk-test".to_string()),
            ("RELAY_KEY".into(), "secret-value".into()),
        ])),
        ..Default::default()
    })
    .await;
    let space = env.post("/spaces", json!({"name": "技术"})).await.data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let n = env.post("/notes", json!({"kind": "memo", "title": "手推 KV Cache", "body_md": "正文", "tags": ["topic:llm"]})).await.data;
    let nid = n["id"].as_str().unwrap().to_string();

    // 未配置 501
    let r = env.post(&format!("/notes/{nid}/classify"), json!({})).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (501, Some("classifier_not_configured"))
    );

    let cap = Captured::default();
    let app = Router::new()
        .fallback(post(upstream))
        .with_state((cap.clone(), space.clone()));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let up = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });

    let cfg = json!({"default": "relay", "providers": [
        {"id": "o", "type": "openai", "base_url": format!("{up}/v1"), "api_key_env": "KEY", "model": "gpt-x"},
        {"id": "relay", "type": "openai-compatible", "base_url": format!("{up}/relay/v1/"), "api_key_env": "RELAY_KEY", "model": "m"},
        {"id": "a", "type": "anthropic", "base_url": up, "api_key_env": "KEY", "model": "claude-x"},
        {"id": "g", "type": "gemini", "base_url": format!("{up}/v1beta"), "api_key_env": "KEY", "model": "gemini-x"},
        {"id": "nokey", "type": "openai", "base_url": up, "api_key_env": "MISSING", "model": "m"},
        {"id": "fail", "type": "openai-compatible", "base_url": format!("{up}/fail"), "api_key_env": "KEY", "model": "m"},
        {"id": "garbage", "type": "openai-compatible", "base_url": format!("{up}/garbage"), "api_key_env": "KEY", "model": "m"},
        {"id": "down", "type": "openai-compatible", "base_url": "http://127.0.0.1:9/v1", "api_key_env": "KEY", "model": "m"}
    ]});
    std::fs::write(env.dir.path().join("classifier.json"), cfg.to_string()).unwrap();
    let expected = json!([{"tags": ["topic:kv-cache"], "reason": "讲 KV Cache", "space_id": space, "title": "建议标题"}]);

    // 默认 provider（relay），不带请求体
    let def = env
        .req("POST", &format!("/notes/{nid}/classify"), None)
        .await;
    assert_eq!(def.status, 200, "{}", def.text);
    assert_eq!(def.data["provider"], "relay");
    assert_eq!(def.data["suggestions"], expected);
    {
        let c = cap.0.lock().unwrap();
        let (path, h, b) = c.last().unwrap();
        assert_eq!(path, "/relay/v1/chat/completions");
        assert_eq!(h["authorization"], "Bearer secret-value");
        assert_eq!(b.get("response_format"), None);
    }

    for (id, path) in [
        ("o", "/v1/chat/completions"),
        ("a", "/v1/messages"),
        ("g", "/v1beta/models/gemini-x:generateContent"),
    ] {
        let r = env
            .post(&format!("/notes/{nid}/classify"), json!({"provider": id}))
            .await;
        assert_eq!(r.status, 200, "{id}: {}", r.text);
        assert_eq!(r.data["provider"], id);
        assert_eq!(r.data["suggestions"], expected, "{id}");
        let c = cap.0.lock().unwrap();
        let (p, h, b) = c.last().unwrap();
        assert_eq!(p, path, "{id}");
        assert_eq!(h["content-type"], "application/json");
        match id {
            "o" => {
                assert_eq!(h["authorization"], "Bearer sk-test");
                assert_eq!(b["model"], "gpt-x");
                assert_eq!(b["response_format"], json!({"type": "json_object"}));
                assert_eq!(b["messages"][0]["role"], "system");
                let user = b["messages"][1]["content"].as_str().unwrap();
                assert!(user.contains(&format!("- id={space} 名称=技术")), "{user}");
                assert!(
                    user.contains("标题：手推 KV Cache")
                        && user.contains("当前标签：topic:llm")
                        && user.ends_with("正文：\n正文")
                );
            }
            "a" => {
                assert_eq!(h["x-api-key"], "sk-test");
                assert_eq!(h["anthropic-version"], "2023-06-01");
                assert!(b["system"].is_string());
                assert_eq!(b["messages"][0]["role"], "user");
                assert!(b["max_tokens"].as_i64().unwrap() > 0);
            }
            _ => {
                assert_eq!(h["x-goog-api-key"], "sk-test");
                assert_eq!(
                    b["generationConfig"]["responseMimeType"],
                    "application/json"
                );
            }
        }
    }

    let cls = |p: &'static str| {
        let env = &env;
        let nid = nid.clone();
        async move {
            env.post(&format!("/notes/{nid}/classify"), json!({"provider": p}))
                .await
        }
    };
    let r = cls("nokey").await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (501, Some("classifier_not_configured"))
    );
    assert_eq!(r.data["error"]["message"], "环境变量 MISSING 未设置");
    for p in ["fail", "garbage", "down"] {
        let r = cls(p).await;
        assert_eq!(
            (r.status, r.data["error"]["code"].as_str()),
            (502, Some("classifier_failed")),
            "{p}: {}",
            r.text
        );
    }
    assert!(
        cls("fail").await.data["error"]["message"]
            .as_str()
            .unwrap()
            .contains("HTTP 500：upstream boom")
    );
    assert_eq!(cls("unknown").await.status, 404);
    assert_eq!(
        env.post("/notes/NOPE/classify", json!({})).await.status,
        404
    );

    // /classifier/providers 不返回密钥
    let admin = env.token(&["admin"]);
    let p = env
        .req_with(
            "GET",
            "/classifier/providers",
            ReqOpts {
                token: Some(Some(&admin)),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(p.data["default"], "relay");
    assert_eq!(
        p.data["providers"][1],
        json!({"id": "relay", "type": "openai-compatible", "model": "m", "base_url": format!("{up}/relay/v1/"), "api_key_env": "RELAY_KEY", "key_present": true})
    );
    assert_eq!(p.data["providers"][4]["key_present"], false);
    assert!(!p.text.contains("secret-value") && !p.text.contains("sk-test"));

    // 配置文件格式错误 501
    std::fs::write(
        env.dir.path().join("classifier.json"),
        r#"{"providers":[{"id":"x","type":"bad","api_key_env":"K","model":"m"}]}"#,
    )
    .unwrap();
    let r = env.post(&format!("/notes/{nid}/classify"), json!({})).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (501, Some("classifier_misconfigured"))
    );
    std::fs::write(env.dir.path().join("classifier.json"), "{").unwrap();
    assert_eq!(
        env.req_with(
            "GET",
            "/classifier/providers",
            ReqOpts {
                token: Some(Some(&admin)),
                ..Default::default()
            }
        )
        .await
        .status,
        501
    );
}
