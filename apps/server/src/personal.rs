//! 个人应用目录与文件交接。身份只取自登录会话，回传只接受本次交接的结果。
use crate::{
    app::{St, authenticate, ok_json, opt_str, read_json},
    auth::AuthContext,
    errors::{ApiError, ApiResult, bad_request, not_found},
    files::get_file,
    jsutil::now_ms,
    store::{CreateNoteInput, SourceInput},
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, header},
    response::Response,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

fn denied() -> ApiError {
    ApiError::new(403, "forbidden", "请先登录")
}

async fn session(st: &St, headers: &HeaderMap) -> ApiResult<AuthContext> {
    let auth = authenticate(st, headers, "write").await?;
    if auth.token.kind != "session" || !crate::auth::has_scope(&auth.scopes, "read") {
        return Err(denied());
    }
    Ok(auth)
}

fn private(body: Value) -> Response {
    let mut res = ok_json(200, &body);
    res.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("private, no-store"),
    );
    res
}

#[derive(Deserialize, Serialize)]
struct Entry {
    id: String,
    name: String,
    url: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    group: String,
}

#[derive(Deserialize)]
struct Directory {
    apps: Vec<Entry>,
}

fn unavailable() -> ApiError {
    ApiError::new(502, "directory_unavailable", "应用目录暂不可用")
}

#[cfg(unix)]
fn directory_client(path: String) -> ApiResult<reqwest::ClientBuilder> {
    Ok(reqwest::Client::builder().unix_socket(std::path::PathBuf::from(path)))
}

#[cfg(not(unix))]
fn directory_client(_path: String) -> ApiResult<reqwest::ClientBuilder> {
    Err(unavailable())
}

pub async fn directory(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let Some(path) = st.env.non_empty("NOTE_DIRECTORY_SOCKET") else {
        return Ok(private(json!({"state":"disabled","apps":[]})));
    };
    let user = auth.user.id;
    let identities = st
        .db
        .run(move |c| {
            let mut stmt = c.prepare(
                "SELECT tenant_key,ext_user FROM sso_identities WHERE user_id=? LIMIT 2",
            )?;
            let rows = stmt.query_map([user], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?;
            Ok(rows.collect::<Result<Vec<_>, _>>()?)
        })
        .await?;
    // 避免把同一个 Note 账户下多个身份的授权合并。
    let [(tenant, subject)] = identities.as_slice() else {
        return Ok(private(json!({"state":"unlinked","apps":[]})));
    };
    let mut url = url::Url::parse("http://localhost/apps").unwrap();
    url.query_pairs_mut()
        .append_pair("tenant", tenant)
        .append_pair("subject", subject);
    let client = directory_client(path)?
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|_| unavailable())?;
    let mut res = client.get(url).send().await.map_err(|_| unavailable())?;
    if !res.status().is_success() {
        return Err(unavailable());
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| unavailable())? {
        if data.len() + chunk.len() > 1024 * 1024 {
            return Err(unavailable());
        }
        data.extend_from_slice(&chunk);
    }
    let directory: Directory = serde_json::from_slice(&data).map_err(|_| unavailable())?;
    let apps: Vec<_> = directory
        .apps
        .into_iter()
        .filter(|app| {
            !app.id.is_empty()
                && app.id.len() <= 64
                && app.id != "note"
                && !app.name.trim().is_empty()
                && app
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                && url::Url::parse(&app.url).is_ok_and(|url| {
                    url.scheme() == "https"
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.host_str().is_some()
                })
        })
        .take(200)
        .collect();
    Ok(private(json!({"state":"ready","apps":apps})))
}

#[derive(Serialize, Deserialize)]
struct Job {
    user: String,
    session: String,
    file: String,
    #[serde(default)]
    note: bool,
    #[serde(default)]
    dsh: bool,
    space: Option<String>,
    id: String,
}

pub async fn handoff(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let input = read_json(body).await?;
    let space = opt_str(&input, "space_id", 100)?;
    let note = input.get("note").and_then(Value::as_bool).unwrap_or(false);
    let task = opt_str(&input, "task", 4000)?;
    let dsh = input.get("target").and_then(Value::as_str) == Some("dsh");
    let job = Job {
        user: auth.user.id,
        session: auth.token.id,
        file: id,
        note,
        dsh,
        space,
        id: crate::ulid::ulid(),
    };
    let store = st.store.clone();
    let (job, name, content) = st
        .db
        .run(move |c| {
            let (name, content) = if note {
                let row = store.must_get_note(c, &job.user, &job.file)?;
                let body = row["body_md"].as_str().unwrap_or("");
                if row["status"] == "trash" || body.trim().is_empty() || body.len() > 128 * 1024 {
                    return Err(bad_request("无效数据"));
                }
                (
                    row["title"].as_str().unwrap_or("").to_owned(),
                    Some(body.to_owned()),
                )
            } else {
                let file = get_file(c, &job.user, &job.file)?
                    .filter(|f| f.kind == "file" && f.status == "ready")
                    .ok_or_else(|| not_found("文件不存在"))?;
                (file.name, None)
            };
            if let Some(space) = &job.space {
                store.get_space(c, &job.user, space)?;
            }
            Ok((job, name, content))
        })
        .await?;
    let exp = now_ms() / 1000 + 1800;
    let secret = &st.config.signing_secret;
    let file_sig =
        crate::attachments::sign_until(secret, &job.user, &crate::files::sig_id(&job.file), exp);
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&job).map_err(ApiError::internal)?);
    let sig = crate::attachments::sign_until(secret, "work-result", &payload, exp);
    let mut response = json!({
        "job":job.id, "name":name, "expires":exp,
        "download":if note {None}else{Some(format!("{}/files/{}/download?exp={exp}&sig={file_sig}",st.api_prefix,job.file))},
        "content":content, "receipt":format!("{payload}.{exp}.{sig}"), "task":task,
    });
    if task.is_some() {
        let code = st.tickets.issue(&st, &job, response.clone(), exp)?;
        response["code"] = json!(code);
    }
    Ok(private(response))
}

pub async fn result(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let receipt = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| s.len() < 2048)
        .ok_or_else(denied)?;
    let mut parts = receipt.split('.');
    let payload = parts.next().ok_or_else(denied)?;
    if !crate::attachments::verify_attachment_sig(
        &st.config.signing_secret,
        "work-result",
        payload,
        parts.next(),
        parts.next(),
    ) || parts.next().is_some()
    {
        return Err(denied());
    }
    let job: Job = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).map_err(|_| denied())?)
        .map_err(|_| denied())?;
    let data = axum::body::to_bytes(body, 512 * 1024)
        .await
        .map_err(|_| bad_request("消息过长"))?;
    let text = std::str::from_utf8(&data)
        .map_err(|_| bad_request("无效数据"))?
        .trim()
        .to_owned();
    if text.is_empty() {
        return Err(bad_request("无效数据"));
    }
    let store = st.store.clone();
    st.db
        .run(move |c| {
            crate::db::tx(c, |c| {
                if !crate::auth::live_session(c, &job.user, &job.session)? {
                    return Err(denied());
                }
                let agent = if job.dsh { "DSH" } else { "Work" };
                let name = if job.note {
                    let row = store.must_get_note(c, &job.user, &job.file)?;
                    if row["status"] == "trash" {
                        return Err(denied());
                    }
                    row["title"].as_str().unwrap_or("").to_owned()
                } else {
                    get_file(c, &job.user, &job.file)?
                        .filter(|f| f.status == "ready")
                        .ok_or_else(denied)?
                        .name
                };
                let input = CreateNoteInput {
                    kind: if job.space.is_some() { "doc" } else { "memo" }.into(),
                    title: Some(format!("{agent} · {name}")),
                    body_md: Some(text),
                    status: Some(
                        if job.space.is_some() {
                            "filed"
                        } else {
                            "inbox"
                        }
                        .into(),
                    ),
                    space_id: job.space,
                    client_id: Some(format!("work-{}", job.id)),
                    source: Some(SourceInput {
                        app: "agent".into(),
                        device: Some(agent.into()),
                        raw_payload: Some(
                            json!({"kind":if job.note {"note"} else {"file"},"id":job.file})
                                .to_string(),
                        ),
                        ..Default::default()
                    }),
                    tags: Some(vec![agent.into()]),
                    ..Default::default()
                };
                store.create_note_in(c, &job.user, &input)?;
                Ok(())
            })
        })
        .await?;
    Ok(private(json!({"saved":true})))
}

// Only an opaque one-use handle crosses the browser address bar. Keep the
// pending text out of URLs, cookies, logs and persistent browser storage.
#[derive(Default)]
pub(crate) struct Tickets(std::sync::Mutex<std::collections::HashMap<String, Ticket>>);
struct Ticket {
    user: String,
    session: String,
    data: Value,
    expires: i64,
    dsh: bool,
}

impl Tickets {
    fn issue(&self, st: &St, job: &Job, data: Value, expires: i64) -> ApiResult<String> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|_| unavailable())?;
        let code = URL_SAFE_NO_PAD.encode(bytes);
        let mut tickets = self.0.lock().unwrap();
        tickets.retain(|_, t| t.expires > now_ms() / 1000);
        if tickets.len() >= 256 || tickets.values().filter(|t| t.user == job.user).count() >= 16 {
            return Err(ApiError::new(429, "rate_limited", "请求过于频繁"));
        }
        tickets.insert(
            code.clone(),
            Ticket {
                user: job.user.clone(),
                session: job.session.clone(),
                data,
                expires,
                dsh: job.dsh,
            },
        );
        let weak = std::sync::Arc::downgrade(st);
        let key = code.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(1800)).await;
            if let Some(st) = weak.upgrade() {
                st.tickets.0.lock().unwrap().remove(&key);
            }
        });
        Ok(code)
    }
}

pub async fn claim(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let raw = axum::body::to_bytes(body, 64).await.map_err(|_| denied())?;
    let key = std::str::from_utf8(&raw).map_err(|_| denied())?;
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(denied)?;
    let ticket = {
        let mut tickets = st.tickets.0.lock().unwrap();
        let ticket = tickets.get(key).ok_or_else(denied)?;
        let expected = if ticket.dsh {
            "https://www.niuwancheng.cn"
        } else {
            "https://work.niuwancheng.cn"
        };
        if origin != expected || ticket.expires <= now_ms() / 1000 {
            return Err(denied());
        }
        tickets.remove(key).unwrap()
    };
    let ok = st
        .db
        .run(move |c| crate::auth::live_session(c, &ticket.user, &ticket.session))
        .await?;
    if !ok {
        return Err(denied());
    }
    Ok(private(ticket.data))
}

pub async fn state(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let store = st.store.clone();
    let note = st
        .db
        .run(move |c| store.find_by_client_id(c, &auth.user.id, &format!("work-{id}")))
        .await?;
    Ok(private(json!({"note":note.map(|n|n["id"].clone())})))
}
