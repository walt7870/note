//! 仅开放会声纪要的设备授权、列出会议和读取纪要。只将所需字段返回客户端。
use crate::{
    app::{St, authenticate, ok_json, opt_str, read_json},
    errors::{ApiError, ApiResult, bad_request},
};
use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, header},
    response::Response,
};
use serde_json::{Value, json};
use std::time::Duration;

fn offline() -> ApiError {
    ApiError::new(502, "meeting_unavailable", "会声纪要暂不可用")
}

pub async fn call(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let auth = authenticate(&st, &headers, "write").await?;
    if auth.token.kind != "session" {
        return Err(ApiError::new(403, "forbidden", "请先登录"));
    }
    let data = read_json(body).await?;
    let field = |key: &str, len: usize| {
        opt_str(&data, key, len)?
            .filter(|s| !s.is_empty())
            .ok_or_else(|| bad_request("无效数据"))
    };
    let action = field("action", 16)?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(16))
        .build()
        .map_err(|_| offline())?;
    let mut base = "https://www.niuwancheng.cn/memo-ai/".to_owned();
    if let Some(local) = st.env.non_empty("NOTE_MEETING_LOCAL") {
        let port = local.parse::<u16>().map_err(|_| offline())?;
        base = format!("http://127.0.0.1:{port}/");
    }
    let req = match action.as_str() {
        "start" => client
            .post(format!("{base}api/integrations/mcp/device"))
            .body(
            json!({"name":"Note","scopes":["meetings.read"],"challenge":field("challenge",64)?})
                .to_string(),
        ),
        "exchange" => {
            let id = field("id", 32)?;
            if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(bad_request("无效数据"));
            }
            client
                .post(format!("{base}api/integrations/mcp/device/{id}/token"))
                .body(json!({"verifier":field("verifier",64)?}).to_string())
        }
        "list" | "read" => {
            let (tool, args) = if action == "list" {
                (
                    "list_meetings",
                    json!({
                        "q":opt_str(&data,"query",120)?.unwrap_or_default(),
                        "page":data.get("page").and_then(Value::as_u64).unwrap_or(1).clamp(1,10000),
                        "page_size":20
                    }),
                )
            } else {
                ("read_meeting", json!({"id":field("id",128)?,"limit":1}))
            };
            client.post(format!("{base}mcp")).bearer_auth(field("token",512)?)
                .header("MCP-Protocol-Version","2025-11-25")
                .header(header::ACCEPT,"application/json, text/event-stream")
                .body(json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":tool,"arguments":args}}).to_string())
        }
        _ => return Err(bad_request("无效数据")),
    };
    let mut res = req
        .header(header::CONTENT_TYPE, "application/json")
        .send()
        .await
        .map_err(|_| offline())?;
    let status = res.status().as_u16();
    let mut bytes = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|_| offline())? {
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(offline());
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| offline())?;
    let body = match (action.as_str(), status) {
        ("exchange", 202 | 429) => json!({"pending":true}),
        (_, 401 | 403 | 410) => json!({"denied":true}),
        ("start", 201) => {
            json!({"id":value["request_id"],"code":value["verification_code"],"expires":value["expires_in"]})
        }
        ("exchange", 200) => json!({"token":value["access_token"],"expires":value["expires_in"]}),
        ("list" | "read", 200) => {
            let result = &value["result"]["structuredContent"];
            if !result.is_object() {
                return Err(offline());
            }
            if action == "list" {
                let items = result["items"]
                    .as_array()
                    .ok_or_else(offline)?
                    .iter()
                    .map(|item| {
                        json!({
                            "id":item["id"], "title":item["title"], "created_at":item["created_at"]
                        })
                    })
                    .collect::<Vec<_>>();
                json!({"items":items,"total":result["total"]})
            } else {
                json!({
                    "id":result["id"],"title":result["title"],"summary":result["summary"]["text"],
                    "notes":result["notes"],"actions":result["action_items"],"revision":result["revision"]
                })
            }
        }
        _ => return Err(offline()),
    };
    let mut response = ok_json(200, &body);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("private, no-store"),
    );
    Ok(response)
}
