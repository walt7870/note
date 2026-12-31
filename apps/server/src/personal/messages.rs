//! Flow 令牌只留在服务端，每个 Note 登录会话单独授权、轮换与断开。
use super::{private, session};
use crate::{
    app::St,
    errors::{ApiError, ApiResult, bad_request},
    jsutil::now_ms,
    users::random_token,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::HeaderMap,
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::Mutex;
use url::Url;

#[derive(Default)]
pub struct Sessions {
    entries: Mutex<HashMap<String, Arc<Mutex<Entry>>>>,
    callbacks: Mutex<HashMap<String, (String, i64)>>,
}

struct Entry {
    owner: String,
    account: String,
    valid_until: i64,
    pending: Option<Pending>,
    grant: Option<Grant>,
}
struct Pending {
    nonce: String,
    verifier: String,
    client: String,
    expires: i64,
}
struct Grant {
    client: String,
    token: String,
    refresh: Option<String>,
    expires: i64,
    writable: bool,
}
struct Flow {
    http: Client,
    inbox: Option<Client>,
    base: String,
    callback: String,
    tenant: String,
}
fn offline() -> ApiError {
    ApiError::new(502, "im_unavailable", "消息服务暂时无法连接")
}
fn reconnect() -> ApiError {
    ApiError::new(403, "im_reconnect", "请重新连接消息")
}
fn refused() -> ApiError {
    ApiError::new(403, "im_refused", "请检查账号和消息权限")
}
fn readonly() -> ApiError {
    ApiError::new(403, "im_readonly", "此服务尚未开启仅站内投递")
}
fn invalid() -> ApiError {
    bad_request("请检查消息内容和收件人")
}

pub(super) fn origin(s: &str) -> ApiResult<String> {
    let u = Url::parse(s).map_err(|_| offline())?;
    let local = u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost"));
    if (!local && u.scheme() != "https")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.path() != "/"
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err(offline());
    }
    Ok(u.origin().ascii_serialization())
}

async fn response(req: reqwest::RequestBuilder) -> ApiResult<Value> {
    let mut res = req.send().await.map_err(|_| offline())?;
    if matches!(res.status().as_u16(), 401 | 403) {
        return Err(reconnect());
    }
    if !res.status().is_success() {
        return Err(offline());
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| offline())? {
        if buf.len() + chunk.len() > 8 * 1024 * 1024 {
            return Err(offline());
        }
        buf.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&buf).map_err(|_| offline())
}

fn alias(tool: &str) -> String {
    let hash = crate::auth::sha256_hex(&format!("flow\0{tool}"));
    format!("flow__{tool}_{}", &hash[..14])
}

impl Flow {
    fn config(st: &St) -> ApiResult<Option<Self>> {
        let Some(url) = st.env.non_empty("NOTE_FLOW_IM_ORIGIN") else {
            return Ok(None);
        };
        let base = origin(&url)?;
        let site = origin(
            &st.env
                .non_empty("NOTE_FLOW_IM_CALLBACK_ORIGIN")
                .ok_or_else(offline)?,
        )?;
        let tenant = st
            .env
            .non_empty("NOTE_FLOW_IM_TENANT")
            .ok_or_else(offline)?;
        let http = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(18))
            .build()
            .map_err(|_| offline())?;
        Ok(Some(Self {
            http,
            inbox: st
                .env
                .non_empty("NOTE_FLOW_IM_SOCKET")
                .map(|path| {
                    super::directory_client(path)?
                        .no_proxy()
                        .redirect(reqwest::redirect::Policy::none())
                        .timeout(Duration::from_secs(18))
                        .build()
                        .map_err(|_| offline())
                })
                .transpose()?,
            base,
            tenant,
            callback: format!("{site}{}/messages/callback", st.api_prefix),
        }))
    }
    async fn identity(&self, st: &St, uid: String, sid: String) -> ApiResult<String> {
        let tenant = self.tenant.clone();
        let subject = st
            .db
            .run(move |c| {
                if !crate::auth::live_session(c, &uid, &sid)? {
                    return Err(refused());
                }
                let mut stmt = c.prepare(
                    "SELECT ext_user FROM sso_identities WHERE tenant_key=? AND user_id=? LIMIT 2",
                )?;
                let users = stmt
                    .query_map([tenant, uid], |r| r.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                match users.as_slice() {
                    [subject] => Ok(subject.clone()),
                    _ => Err(refused()),
                }
            })
            .await?;
        if let Some(raw) = st.env.non_empty("NOTE_FLOW_IM_ACCOUNTS") {
            let mut map: HashMap<String, String> =
                serde_json::from_str(&raw).map_err(|_| offline())?;
            return map
                .remove(&subject)
                .filter(|s| !s.is_empty())
                .ok_or_else(refused);
        }
        Ok(subject)
    }
    fn resolve_link(&self, data: &mut Value) -> ApiResult<()> {
        let base = Url::parse(&self.base).map_err(|_| offline())?;
        let url = base
            .join(data["url"].as_str().ok_or_else(offline)?)
            .map_err(|_| offline())?;
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
            return Err(offline());
        }
        data["url"] = json!(url.as_str());
        Ok(())
    }

    async fn start(&self, entry: &mut Entry) -> ApiResult<String> {
        let registration = json!({
            "client_name": "Note", "redirect_uris": [self.callback],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"]
        });
        let reg = response(
            self.http
                .post(format!("{}/oauth/register", self.base))
                .header("content-type", "application/json")
                .body(registration.to_string()),
        )
        .await?;
        let client = reg["client_id"].as_str().ok_or_else(offline)?.to_owned();
        let verifier = random_token()?;
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let nonce = random_token()?;
        let mut url =
            Url::parse(&format!("{}/oauth/authorize", self.base)).map_err(|_| offline())?;
        url.query_pairs_mut().extend_pairs([
            ("client_id", client.as_str()),
            ("redirect_uri", &self.callback),
            ("response_type", "code"),
            ("scope", "flow"),
            ("state", &nonce),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ]);
        entry.pending = Some(Pending {
            client,
            verifier,
            nonce,
            expires: now_ms() + 600_000,
        });
        Ok(url.to_string())
    }
    fn form(&self, path: &str, fields: &[(&str, &str)]) -> reqwest::RequestBuilder {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields)
            .finish();
        self.http
            .post(format!("{}/oauth/{path}", self.base))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
    }
    async fn exchange(&self, client: String, fields: &[(&str, &str)]) -> ApiResult<Grant> {
        let mut params = fields.to_vec();
        params.push(("client_id", &client));
        let data = response(self.form("token", &params))
            .await
            .map_err(|_| reconnect())?;
        let token = data["access_token"]
            .as_str()
            .filter(|token| !token.is_empty())
            .ok_or_else(reconnect)?
            .to_string();
        let lifetime = data["expires_in"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(reconnect)?
            .min(86400);
        Ok(Grant {
            client,
            token,
            refresh: data["refresh_token"].as_str().map(String::from),
            expires: now_ms() + lifetime * 1000,
            writable: false,
        })
    }
    async fn revoke(&self, g: Grant) {
        let _ = self
            .form(
                "revoke",
                &[
                    ("client_id", &g.client),
                    ("token", g.refresh.as_deref().unwrap_or(&g.token)),
                ],
            )
            .send()
            .await;
    }
    async fn rpc(&self, token: &str, method: &str, params: Value, inbox: bool) -> ApiResult<Value> {
        let req = match self.inbox.as_ref().filter(|_| inbox) {
            Some(client) => client.post("http://localhost/gateway"),
            None => self
                .http
                .post(format!("{}/api/mcp-auth/gateway", self.base)),
        };
        let result = response(
            req.bearer_auth(token)
                .header("accept", "application/json, text/event-stream")
                .header("content-type", "application/json")
                .body(json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string()),
        )
        .await?;
        result.get("result").cloned().ok_or_else(offline)
    }
    async fn call(&self, token: &str, name: &str, args: Value) -> ApiResult<Value> {
        let res = self
            .rpc(
                token,
                "tools/call",
                json!({"name":alias(name),"arguments":args}),
                name == "message_send",
            )
            .await?;
        if res["_meta"].get("flow/review").is_some() {
            return Err(ApiError::new(409, "im_review", "请检查消息内容后再发送"));
        }
        if res["isError"] == true {
            return Err(ApiError::new(
                409,
                "im_rejected",
                "操作未完成，请核对成员、内容和授权",
            ));
        }
        let payload = if let Some(v) = res.get("structuredContent").filter(|v| v.is_object()) {
            v.clone()
        } else {
            serde_json::from_str(res["content"][0]["text"].as_str().ok_or_else(offline)?)
                .map_err(|_| offline())?
        };
        if payload.get("pendingId").is_some() {
            return Err(ApiError::new(
                409,
                "im_pending",
                "需要在 Flow 确认，请先核对操作状态",
            ));
        }
        Ok(payload)
    }
    async fn verify(&self, g: &mut Grant, account: &str) -> ApiResult<()> {
        let user = self.call(&g.token, "me_permissions", json!({})).await?;
        if user["account"]["id"] != account || user["account"]["enabled"] != true {
            return Err(refused());
        }
        let list = self.rpc(&g.token, "tools/list", json!({}), false).await?;
        let tools = list["tools"].as_array().ok_or_else(offline)?;
        if !tools.iter().any(|t| t["name"] == alias("message_chats")) {
            return Err(refused());
        }
        if !tools.iter().any(|t| t["name"] == alias("message_send")) {
            g.writable = false;
            return Ok(());
        }
        let gateway = if self.inbox.is_some() {
            self.rpc(&g.token, "tools/list", json!({}), true)
                .await
                .unwrap_or(Value::Null)
        } else {
            list
        };
        g.writable = gateway["tools"].as_array().is_some_and(|tools| {
            tools.iter().any(|t| {
                t["name"] == alias("message_send")
                    && t["inputSchema"]["properties"]["inbox_only"]["type"] == "boolean"
            })
        });
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct Callback {
    state: String,
    code: Option<String>,
}
pub async fn callback(State(st): State<St>, Query(q): Query<Callback>) -> ApiResult<Response> {
    let flow = Flow::config(&st)?.ok_or_else(offline)?;
    let (sid, _) = st
        .messages
        .callbacks
        .lock()
        .await
        .remove(&q.state)
        .ok_or_else(refused)?;
    let slot = st
        .messages
        .entries
        .lock()
        .await
        .get(&sid)
        .cloned()
        .ok_or_else(refused)?;
    {
        let mut e = slot.lock().await;
        if !e.pending.as_ref().is_some_and(|p| p.nonce == q.state) {
            return Err(refused());
        }
        let p = e.pending.take().unwrap();
        if p.expires < now_ms() || flow.identity(&st, e.owner.clone(), sid).await? != e.account {
            return Err(refused());
        }
        let code = q.code.ok_or_else(refused)?;
        let mut g = flow
            .exchange(
                p.client,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("redirect_uri", &flow.callback),
                    ("code_verifier", &p.verifier),
                ],
            )
            .await?;
        if let Err(err) = flow.verify(&mut g, &e.account).await {
            flow.revoke(g).await;
            return Err(err);
        }
        e.grant = Some(g);
        let mut res = Redirect::to(&format!("{}/#/messages", st.config.base_path)).into_response();
        res.headers_mut()
            .insert("referrer-policy", "no-referrer".parse().unwrap());
        Ok(res)
    }
}

pub async fn handle(
    State(st): State<St>,
    Path(action): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let Some(flow) = Flow::config(&st)? else {
        if action == "status" {
            return Ok(private(json!({"state":"disabled"})));
        }
        return Err(refused());
    };
    let sid = auth.token.id;
    let owner = auth.user.id;
    let account = flow.identity(&st, owner.clone(), sid.clone()).await?;
    let bytes = axum::body::to_bytes(body, 65536)
        .await
        .map_err(|_| invalid())?;
    let slot = {
        let mut map = st.messages.entries.lock().await;
        map.retain(|_, slot| slot.try_lock().map_or(true, |e| e.valid_until > now_ms()));
        map.entry(sid.clone())
            .or_insert_with(|| {
                Arc::new(Mutex::new(Entry {
                    account: account.clone(),
                    owner: owner.clone(),
                    valid_until: now_ms() + 600_000,
                    pending: None,
                    grant: None,
                }))
            })
            .clone()
    };
    let mut e = slot.lock().await;
    if e.owner != owner || e.account != account {
        e.pending = None;
        e.grant = None;
        e.valid_until = 0;
        return Err(refused());
    }
    e.valid_until = now_ms() + 12 * 3600_000;
    match action.as_str() {
        "status" => {
            return Ok(private(match &e.grant {
                Some(g) => json!({"state":"connected","account":account,"writable":g.writable}),
                None => json!({"state":"disconnected"}),
            }));
        }
        "connect" if e.grant.is_none() => {
            let url = flow.start(&mut e).await?;
            let pending = e.pending.as_ref().ok_or_else(offline)?;
            let mut callbacks = st.messages.callbacks.lock().await;
            callbacks.retain(|_, (id, until)| *until > now_ms() && id != &sid);
            callbacks.insert(pending.nonce.clone(), (sid, pending.expires));
            return Ok(private(json!({"url":url})));
        }
        "disconnect" => {
            e.pending = None;
            if let Some(g) = e.grant.take() {
                flow.revoke(g).await
            }
            return Ok(private(json!({"state":"disconnected"})));
        }
        _ => {}
    }
    let args = Value::Object(crate::app::parse_json_obj(&bytes)?);
    let (tool, args) = operation(&action, args)?;
    let mut grant = e.grant.take().ok_or_else(reconnect)?;
    if grant.expires <= now_ms() + 30_000 {
        let refresh = grant.refresh.take().ok_or_else(reconnect)?;
        grant = flow
            .exchange(
                grant.client,
                &[("grant_type", "refresh_token"), ("refresh_token", &refresh)],
            )
            .await?;
        if let Err(err) = flow.verify(&mut grant, &account).await {
            flow.revoke(grant).await;
            return Err(err);
        }
    }
    e.grant = Some(grant);
    let g = e.grant.as_ref().ok_or_else(reconnect)?;
    if matches!(action.as_str(), "send" | "group" | "upload" | "finish") && !g.writable {
        return Err(readonly());
    }
    if flow.identity(&st, owner.clone(), sid.clone()).await? != account {
        return Err(refused());
    }
    let result = flow.call(&g.token, tool, args).await;
    if result
        .as_ref()
        .is_err_and(|error| error.code == "im_reconnect")
    {
        e.grant = None
    }
    let mut data = result?;
    if action == "download" {
        flow.resolve_link(&mut data)?;
    }
    if action == "upload" {
        for part in data["urls"].as_array_mut().ok_or_else(offline)? {
            flow.resolve_link(part)?;
        }
    }
    if flow.identity(&st, owner, sid).await? != account {
        return Err(refused());
    }
    if action == "send" && (data["sent"] != true || data["inboxOnly"] != true) {
        return Err(offline());
    }
    Ok(private(data))
}

// 客户端只可调用列出的消息操作。外投选项、代发身份和网关地址一律由服务端控制。
fn operation(action: &str, mut args: Value) -> ApiResult<(&'static str, Value)> {
    let (name, keys): (&str, &[&str]) = match action {
        "chats" => (
            "message_chats",
            &["since", "before", "before_chat", "limit"],
        ),
        "history" => ("message_history", &["chat", "with", "before", "limit"]),
        "read" => ("message_chat_read", &["chat", "upto"]),
        "send" => (
            "message_send",
            &["to", "chat", "text", "reply_to", "attachments"],
        ),
        "group" => ("message_group_create", &["title", "members"]),
        "notifications" => ("my_notifications", &["limit", "unread"]),
        "notification" => ("notification_read", &["id"]),
        "upload" => ("message_attachment_start", &["name", "size"]),
        "finish" => ("message_attachment_finish", &["upload"]),
        "download" => ("message_attachment_url", &["id"]),
        _ => return Err(invalid()),
    };
    if !args
        .as_object()
        .is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())))
    {
        return Err(invalid());
    }
    if action == "send" {
        args["inbox_only"] = json!(true);
    }
    Ok((name, args))
}

pub async fn logout(st: &St, sid: &str) {
    let slot = st.messages.entries.lock().await.remove(sid);
    if let Some(slot) = slot {
        let state = st.clone();
        tokio::spawn(async move {
            let mut entry = slot.lock().await;
            entry.pending = None;
            if let (Some(g), Ok(Some(flow))) = (entry.grant.take(), Flow::config(&state)) {
                flow.revoke(g).await;
            }
        });
    }
}
