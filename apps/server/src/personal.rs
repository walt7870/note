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
    let space = opt_str(&read_json(body).await?, "space_id", 100)?;
    let job = Job {
        user: auth.user.id,
        session: auth.token.id,
        file: id,
        space,
        id: crate::ulid::ulid(),
    };
    let store = st.store.clone();
    let job = st
        .db
        .run(move |c| {
            get_file(c, &job.user, &job.file)?
                .filter(|f| f.kind == "file" && f.status == "ready")
                .ok_or_else(|| not_found("文件不存在"))?;
            if let Some(space) = &job.space {
                store.get_space(c, &job.user, space)?;
            }
            Ok(job)
        })
        .await?;
    let exp = now_ms() / 1000 + 1800;
    let secret = &st.config.signing_secret;
    let file_sig =
        crate::attachments::sign_until(secret, &job.user, &crate::files::sig_id(&job.file), exp);
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&job).map_err(ApiError::internal)?);
    let sig = crate::attachments::sign_until(secret, "work-result", &payload, exp);
    Ok(private(json!({
        "job":job.id,
        "expires":exp,
        "download":format!("{}/files/{}/download?exp={exp}&sig={file_sig}",st.api_prefix,job.file),
        "receipt":format!("{payload}.{exp}.{sig}")
    })))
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
                let f = get_file(c, &job.user, &job.file)?
                    .filter(|f| f.status == "ready")
                    .ok_or_else(denied)?;
                let input = CreateNoteInput {
                    kind: if job.space.is_some() { "doc" } else { "memo" }.into(),
                    title: Some(format!("Work · {}", f.name)),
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
                        device: Some("Work".into()),
                        ..Default::default()
                    }),
                    tags: Some(vec!["Work".into()]),
                    ..Default::default()
                };
                store.create_note_in(c, &job.user, &input)?;
                Ok(())
            })
        })
        .await?;
    Ok(private(json!({"saved":true})))
}
