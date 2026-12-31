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
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::Duration;

pub mod events;
pub mod knowledge;
pub mod messages;
const WINDOW: i64 = 12 * 3600;
const LIMIT: i64 = 7 * 86400;
const TOO_LARGE: &str = "笔记正文合计超过 128 KB，请减少资料";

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
    #[serde(default)]
    tracked: bool,
    space: Option<String>,
    id: String,
}

fn artifact_origin(st: &St) -> Option<String> {
    let origin = st
        .env
        .non_empty("NOTE_FLOW_ARTIFACT_ORIGIN")
        .or_else(|| st.env.non_empty("NOTE_FLOW_IM_ORIGIN"))?;
    messages::origin(&origin).ok()
}

fn work_instruction(st: &St, mut task: Option<String>) -> Option<String> {
    if let (Some(text), Some(origin)) = (&mut task, artifact_origin(st)) {
        text.push('\n');
        text.push_str(&crate::i18n::tr_current("若已生成网页作品，请附上实际的 Flow 作品详情链接。不要创建公开分享或附上临时预览凭据。链接格式"));
        text.push_str(&format!(" {origin}/#artifacts?id=art_…"));
    }
    task
}

fn delivery(
    st: &St,
    job: &Job,
    name: String,
    content: Option<String>,
    task: Option<String>,
    exp: i64,
    pending: bool,
) -> ApiResult<Value> {
    let secret = &st.config.signing_secret;
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(job).map_err(ApiError::internal)?);
    let sig = crate::attachments::sign_until(secret, "work-result", &payload, exp);
    let mut response = json!({
        "job":job.id, "name":name, "expires":exp,
        "download":if job.note {None}else{Some(download(st,job,exp))},
        "content":content, "receipt":format!("{payload}.{exp}.{sig}"), "task":work_instruction(st,task),
    });
    if pending {
        response["code"] = json!(crate::attachments::sign_until(
            secret,
            "work-claim",
            &job.id,
            exp
        ));
    }
    Ok(response)
}

fn download(st: &St, job: &Job, exp: i64) -> String {
    let sig = crate::attachments::sign_until(
        &st.config.signing_secret,
        &job.user,
        &format!("work-file:{}:{}", job.id, job.file),
        exp,
    );
    format!(
        "{}/files/{}/download?job={}&exp={exp}&sig={sig}",
        st.api_prefix, job.file, job.id
    )
}

fn material(
    c: &rusqlite::Connection,
    st: &St,
    job: &Job,
) -> ApiResult<(String, Option<String>, Option<i64>)> {
    if !job.note {
        let f = get_file(c, &job.user, &job.file)?
            .filter(|f| f.kind == "file" && f.status == "ready")
            .ok_or_else(|| not_found("文件不存在"))?;
        return Ok((f.name, None, None));
    }
    let row = st.store.must_get_note(c, &job.user, &job.file)?;
    let body = row["body_md"].as_str().unwrap_or("");
    if row["status"] == "trash" || body.trim().is_empty() {
        return Err(bad_request("无效数据"));
    }
    Ok((
        row["title"].as_str().unwrap_or("").to_owned(),
        Some(body.to_owned()),
        row["version"].as_i64(),
    ))
}

// Only the deployment flag is shared. Work checks account access and the selected device.
async fn cloud_enabled(st: &St) -> Option<bool> {
    let Some(url) = st.env.non_empty("NOTE_WORK_CONFIG_URL") else {
        return Some(false);
    };
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?;
    let mut res = client.get(url).send().await.ok()?.error_for_status().ok()?;
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if data.len() + chunk.len() > 128 * 1024 {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice::<Value>(&data).ok()?["cloud"].as_bool()
}

pub async fn capabilities(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    session(&st, &headers).await?;
    Ok(private(json!({"cloud":cloud_enabled(&st).await})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    kind: String,
    id: String,
}

pub async fn create_job(
    State(st): State<St>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Response> {
    create(st, headers, body, None).await
}

pub async fn handoff(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    create(st, headers, body, Some(id)).await
}

async fn create(
    st: St,
    headers: HeaderMap,
    body: Body,
    legacy: Option<String>,
) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let input = read_json(body).await?;
    let task = opt_str(&input, "task", 4000)?;
    let target = opt_str(&input, "target", 16)?.unwrap_or_else(|| "work".into());
    if !matches!(target.as_str(), "dsh" | "work" | "cloud") {
        return Err(bad_request("无效数据"));
    }
    if target == "cloud" && cloud_enabled(&st).await != Some(true) {
        return Err(ApiError::new(
            503,
            "cloud_unavailable",
            "云端工作区暂不可用",
        ));
    }
    let legacy_delivery = legacy.is_some();
    let sources = if let Some(id) = legacy {
        let note = input.get("note").and_then(Value::as_bool).unwrap_or(false);
        vec![Source {
            kind: if note { "note" } else { "file" }.into(),
            id,
        }]
    } else {
        if task.as_deref().is_none_or(|t| t.trim().is_empty()) || target == "dsh" {
            return Err(bad_request("无效数据"));
        }
        serde_json::from_value(input.get("sources").cloned().unwrap_or_default())
            .map_err(|_| bad_request("无效数据"))?
    };
    let mut unique = std::collections::HashSet::new();
    if !(1..=20).contains(&sources.len())
        || sources.iter().any(|s| {
            !matches!(s.kind.as_str(), "file" | "note")
                || !WorkClaim::valid_id(&s.id)
                || !unique.insert((&s.kind, &s.id))
        })
    {
        return Err(bad_request("请选择 1 至 20 份不同的资料"));
    }
    let mut job = Job {
        user: auth.user.id,
        session: auth.token.id,
        file: sources[0].id.clone(),
        note: sources[0].kind == "note",
        dsh: target == "dsh",
        tracked: true,
        space: opt_str(&input, "space_id", 100)?,
        id: crate::ulid::ulid(),
    };
    let app = st.clone();
    let response = st
        .db
        .run(move |c| {
            crate::db::tx(c, |c| {
                let mut materials = Vec::new();
                let mut bytes = 0;
                for source in &sources {
                    job.file.clone_from(&source.id);
                    job.note = source.kind == "note";
                    let entry = material(c, &app, &job)?;
                    bytes += entry.1.as_ref().map_or(0, String::len);
                    if bytes > 128 * 1024 {
                        return Err(bad_request(TOO_LARGE));
                    }
                    materials.push(entry);
                }
                // Mirror the first source for protocol 0 and pre-migration clients.
                job.file.clone_from(&sources[0].id);
                job.note = sources[0].kind == "note";
                let (name, content, revision) = materials[0].clone();
                if let Some(space) = &job.space {
                    app.store.get_space(c, &job.user, space)?;
                }
                let now = now_ms() / 1000;
                let exp = now + 1800;
                c.execute(
                    "UPDATE work_jobs SET claim_hash=NULL,instruction=NULL
                 WHERE expires<=? AND claim_hash IS NOT NULL",
                    [now],
                )?;
                let count: i64 = c.query_row(
                    "SELECT COUNT(*) FROM work_jobs WHERE user_id=? AND claim_hash IS NOT NULL",
                    [&job.user],
                    |r| r.get(0),
                )?;
                if count >= 16 && task.is_some() {
                    return Err(ApiError::new(429, "rate_limited", "请求过于频繁"));
                }
                let data = if legacy_delivery {
                    delivery(&app, &job, name, content, task.clone(), exp, task.is_some())?
                } else {
                    pending_info(&app, &job, task.as_deref(), exp)
                };
                let hash = data["code"].as_str().map(crate::auth::sha256_hex);
                c.execute(
                    "INSERT INTO work_jobs (id,user_id,session_id,source_id,note,revision,
                 target,space_id,instruction,claim_hash,created,expires)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    rusqlite::params![
                        job.id,
                        job.user,
                        job.session,
                        job.file,
                        job.note,
                        revision,
                        target,
                        job.space,
                        task,
                        hash,
                        now,
                        exp
                    ],
                )?;
                for (position, source) in sources.iter().enumerate() {
                    c.execute("INSERT INTO work_job_sources(job_id,position,kind,source_id,revision) VALUES(?,?,?,?,?)",
                        rusqlite::params![job.id, position as i64, source.kind, source.id, materials[position].2])?;
                }
                Ok(data)
            })
        })
        .await?;
    Ok(private(response))
}

fn pending_info(st: &St, job: &Job, task: Option<&str>, expires: i64) -> Value {
    let code =
        crate::attachments::sign_until(&st.config.signing_secret, "work-claim", &job.id, expires);
    json!({"job":job.id,"code":code,"expires":expires,"task":task})
}

pub(crate) fn authorizes(
    c: &rusqlite::Connection,
    user: &str,
    id: &str,
    source: &str,
) -> ApiResult<bool> {
    let session:Option<String>=c.query_row(
        "SELECT session_id FROM work_jobs j WHERE user_id=? AND id=? AND EXISTS(SELECT 1 FROM work_job_sources WHERE job_id=j.id AND source_id=?)
         AND revoked IS NULL AND expires>?
         AND NOT EXISTS(SELECT 1 FROM work_job_sources s WHERE s.job_id=j.id AND
            ((kind='file' AND NOT EXISTS(SELECT 1 FROM files f WHERE f.id=s.source_id AND f.user_id=j.user_id AND f.kind='file' AND f.status='ready'))
             OR (kind='note' AND NOT EXISTS(SELECT 1 FROM notes n WHERE n.id=s.source_id AND n.user_id=j.user_id AND n.status!='trash'))))
         AND (completed=0 OR EXISTS(SELECT 1 FROM notes WHERE user_id=j.user_id AND client_id='work-'||j.id AND status!='trash'))",
        rusqlite::params![user,id,source,now_ms()/1000],|row|row.get(0)).optional()?;
    match session {
        Some(session) => crate::auth::live_session(c, user, &session),
        None => Ok(false),
    }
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
                if !crate::auth::live_session(c, &job.user, &job.session)?
                    || (job.tracked && !authorizes(c, &job.user, &job.id, &job.file)?)
                {
                    return Err(denied());
                }
                if job.tracked
                    && c.query_row(
                        "SELECT token_hash IS NOT NULL FROM work_jobs WHERE id=?",
                        [&job.id],
                        |r| r.get::<_, bool>(0),
                    )?
                {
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkClaim {
    #[serde(default)]
    protocol: u8,
    #[serde(default)]
    preview: bool,
    code: String,
    device: String,
    chat: Option<String>,
    cloud: bool,
}

impl WorkClaim {
    fn valid_id(id: &str) -> bool {
        !id.is_empty()
            && id.len() <= 256
            && !matches!(id, "." | "..")
            && !id
                .chars()
                .any(|c| c.is_control() || matches!(c, '/' | '\\' | '?' | '#'))
    }
}

// Re-read the exact source revision. The database contains no copies of note bodies or bearer tokens.
fn load_pending(
    c: &rusqlite::Connection,
    st: &St,
    id: &str,
    uid: &str,
    claim: Option<(&str, Option<&WorkClaim>)>,
) -> ApiResult<Value> {
    let now = now_ms() / 1000;
    let (mut job, instruction, expires, target) = c.query_row(
        "SELECT j.session_id,s.source_id,s.kind='note',j.target,j.space_id,j.instruction,s.revision,j.expires
         FROM work_jobs j JOIN work_job_sources s ON j.id=s.job_id AND s.position=0
         WHERE j.id=? AND user_id=? AND claim_hash IS NOT NULL AND revoked IS NULL AND expires>?
         AND NOT EXISTS(SELECT 1 FROM notes WHERE user_id=? AND client_id='work-'||?)",
        rusqlite::params![id, uid, now, uid, id],
        |r| {
            let job = Job {
                id: id.to_owned(),
                user: uid.to_owned(),
                session: r.get(0)?,
                file: r.get(1)?,
                note: r.get(2)?,
                dsh: r.get::<_, String>(3)? == "dsh",
                space: r.get(4)?,
                tracked: true,
            };
            Ok((job, r.get::<_, Option<String>>(5)?, r.get::<_, i64>(7)?, r.get::<_, String>(3)?))
        },
    ).optional()?.ok_or_else(denied)?;
    if !crate::auth::live_session(c, uid, &job.session)? {
        return Err(denied());
    }
    if let Some((origin, chat)) = claim {
        let expected = if job.dsh {
            "https://www.niuwancheng.cn"
        } else {
            "https://work.niuwancheng.cn"
        };
        if origin != expected || chat.is_some_and(|c| job.dsh || c.cloud != (target == "cloud")) {
            return Err(denied());
        }
    }
    let chat = claim.and_then(|(_, c)| c);
    let formal = chat.is_some_and(|c| c.protocol == 1);
    let preview = chat.is_some_and(|c| c.preview);
    let mut query = c.prepare(
        "SELECT kind,source_id,revision FROM work_job_sources WHERE job_id=? ORDER BY position",
    )?;
    let mut rows = query.query([id])?;
    let mut sources = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        job.note = kind == "note";
        job.file = row.get(1)?;
        let (name, content, revision) = material(c, st, &job)?;
        if revision != row.get::<_, Option<i64>>(2)? {
            return Err(ApiError::new(
                409,
                "source_changed",
                "原资料已修改，请重新生成任务",
            ));
        }
        bytes += content.as_ref().map_or(0, String::len);
        if bytes > 128 * 1024 {
            return Err(bad_request(TOO_LARGE));
        }
        let mut source = json!({"kind":kind,"name":name});
        if !preview {
            source["id"] = json!(job.file);
            if job.note {
                source["content"] = json!(content);
            } else if formal {
                source["download"] = json!(download(st, &job, now + LIMIT));
            }
        }
        sources.push(source);
    }
    if sources.is_empty() {
        return Err(denied());
    }
    if preview {
        return Ok(json!({"sources":sources,"task":work_instruction(st,instruction)}));
    }
    if formal {
        let mut random = [0u8; 32];
        getrandom::fill(&mut random).map_err(ApiError::internal)?;
        let token = URL_SAFE_NO_PAD.encode(random);
        let expires = now + WINDOW;
        c.execute("UPDATE work_jobs SET claimed=?,expires=?,claim_hash=NULL,instruction=NULL,work_device=?,token_hash=? WHERE id=?",
            rusqlite::params![now,expires,chat.map(|v|&v.device),crate::auth::sha256_hex(&token),id])?;
        return Ok(
            json!({"job":id,"token":token,"expires":expires,"sources":sources,"task":work_instruction(st,instruction)}),
        );
    }
    if sources.len() > 1 {
        if claim.is_some() {
            return Err(bad_request("多份资料需要使用新版客户端"));
        }
        return Ok(pending_info(st, &job, instruction.as_deref(), expires));
    }
    if claim.is_some() {
        c.execute("UPDATE work_jobs SET claimed=?,claim_hash=NULL,instruction=NULL,work_device=?,work_chat=? WHERE id=?",
            rusqlite::params![now,chat.map(|v|&v.device),chat.and_then(|v|v.chat.as_ref()),id])?;
    }
    let mut source = sources.remove(0);
    delivery(
        st,
        &job,
        source["name"].as_str().unwrap_or_default().to_owned(),
        source["content"].take().as_str().map(String::from),
        instruction,
        expires,
        claim.is_none(),
    )
}

pub async fn claim(State(st): State<St>, headers: HeaderMap, body: Body) -> ApiResult<Response> {
    let raw = axum::body::to_bytes(body, 2048)
        .await
        .map_err(|_| denied())?;
    let text = std::str::from_utf8(&raw).map_err(|_| denied())?;
    // DSH 和旧版 Work 直接发送领取码，新版 Work 用 text/plain 携带会话定位信息。
    let chat = if text.starts_with('{') {
        let data: WorkClaim = serde_json::from_str(text).map_err(|_| denied())?;
        let valid = match data.protocol {
            0 => !data.preview && data.chat.as_deref().is_some_and(WorkClaim::valid_id),
            1 => data.chat.is_none(),
            _ => false,
        };
        if !WorkClaim::valid_id(&data.device) || !valid {
            return Err(denied());
        }
        Some(data)
    } else {
        None
    };
    let hash = crate::auth::sha256_hex(chat.as_ref().map_or(text, |c| c.code.as_str()));
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(denied)?
        .to_owned();
    let app = st.clone();
    let data = st
        .db
        .run(move |c| {
            crate::db::tx(c, |c| {
                let (id, uid): (String, String) = c
                    .query_row(
                        "SELECT id,user_id FROM work_jobs WHERE claim_hash=?",
                        [hash],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?
                    .ok_or_else(denied)?;
                load_pending(c, &app, &id, &uid, Some((&origin, chat.as_ref())))
            })
        })
        .await?;
    Ok(private(data))
}

pub async fn resume(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = session(&st, &headers).await?.user.id;
    let app = st.clone();
    let data = st
        .db
        .run(move |c| crate::db::tx(c, |c| load_pending(c, &app, &id, &uid, None)))
        .await?;
    Ok(private(data))
}

pub async fn revoke(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let uid = session(&st, &headers).await?.user.id;
    st.db
        .run(move |c| {
            let changed = c.execute(
                "UPDATE work_jobs SET revoked=COALESCE(revoked,?),token_hash=NULL,claim_hash=NULL,instruction=NULL
             WHERE id=? AND user_id=?",
                rusqlite::params![now_ms() / 1000, id, uid],
            )?;
            if changed == 0 {
                return Err(denied());
            }
            Ok(())
        })
        .await?;
    Ok(private(json!({"revoked":true})))
}

pub async fn jobs(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = session(&st, &headers).await?.user.id;
    let links = artifact_origin(&st).map(|origin| {
        let prefix = regex::escape(&origin);
        regex::Regex::new(&format!(
            r#"(?:^|[\s(<])({prefix}/#artifacts\?id=art_[0-9a-f]{{32}})(?:$|[\s)>，。])"#
        ))
        .expect("escaped origin")
    });
    let items = st
        .db
        .run(move |c| list_jobs(c, &uid, links.as_ref()))
        .await?;
    Ok(private(json!({"items":items})))
}

fn list_jobs(
    c: &rusqlite::Connection,
    uid: &str,
    links: Option<&regex::Regex>,
) -> ApiResult<Vec<Value>> {
    let mut query = c.prepare(
            "SELECT j.id,s.source_id,s.kind='note',j.target,j.space_id,j.created,j.expires,j.claimed,j.revoked,
                COALESCE(n.title,f.name),r.id,j.session_id,s.revision,n.version,j.claim_hash IS NOT NULL,
                j.work_device,j.work_chat,j.completed,j.token_hash IS NOT NULL,j.stop_requested,r.body_md
            FROM work_jobs j JOIN work_job_sources s ON s.job_id=j.id AND s.position=0
            LEFT JOIN notes n ON s.kind='note' AND n.id=s.source_id AND n.user_id=j.user_id AND n.status!='trash'
            LEFT JOIN files f ON s.kind='file' AND f.id=s.source_id AND f.user_id=j.user_id AND f.status='ready'
            LEFT JOIN notes r ON r.user_id=j.user_id AND r.client_id='work-'||j.id AND r.status!='trash'
            WHERE j.user_id=? ORDER BY j.created DESC,j.id DESC LIMIT 100")?;
    let mut rows = query.query([&uid])?;
    let mut items = Vec::new();
    let now = now_ms() / 1000;
    while let Some(r) = rows.next()? {
        let result: Option<String> = r.get(10)?;
        let name: Option<String> = r.get(9)?;
        let expires: i64 = r.get(6)?;
        let revoked = r.get::<_, Option<i64>>(8)?.is_some();
        let id: String = r.get(0)?;
        let formal: bool = r.get(18)?;
        let mut changed = false;
        let mut sources = vec![];
        let mut source_query=c.prepare_cached("SELECT s.kind,s.source_id,COALESCE(n.title,f.name),s.revision IS NOT n.version
                FROM work_job_sources s
                LEFT JOIN notes n ON s.kind='note' AND n.id=s.source_id AND n.user_id=? AND n.status!='trash'
                LEFT JOIN files f ON s.kind='file' AND f.id=s.source_id AND f.user_id=? AND f.status='ready'
                WHERE job_id=? ORDER BY position")?;
        let mut source_rows = source_query.query([uid, uid, &id])?;
        while let Some(row) = source_rows.next()? {
            changed |= row.get::<_, bool>(3)?;
            sources.push(json!({"kind":row.get::<_,String>(0)?,"id":row.get::<_,String>(1)?,"name":row.get::<_,Option<String>>(2)?}));
        }
        let mut turns = vec![];
        let mut turn_query=c.prepare_cached("SELECT turn,state,result,result_note_id,updated FROM work_job_turns WHERE job_id=? ORDER BY turn")?;
        let mut turn_rows = turn_query.query([&id])?;
        while let Some(row) = turn_rows.next()? {
            let turn: i64 = row.get(0)?;
            let removed = turn == 1 && r.get::<_, bool>(17)? && result.is_none();
            turns.push(json!({"turn":turn,"state":row.get::<_,String>(1)?,
                    "result":if removed {None}else{row.get::<_,Option<String>>(2)?},
                    "resultNoteId":if removed {None}else{row.get::<_,Option<String>>(3)?},"updated":row.get::<_,i64>(4)?}));
        }
        let expired =
            expires <= now || !crate::auth::live_session(c, &uid, &r.get::<_, String>(11)?)?;
        let missing = sources.iter().any(|s| s["name"].is_null());
        let claimed: Option<i64> = r.get(7)?;
        let status = if !formal && result.is_some() && !revoked {
            "saved"
        } else if r.get::<_, bool>(17)? && result.is_none() {
            "removed"
        } else if revoked {
            "revoked"
        } else if expired {
            "expired"
        } else if missing {
            "missing"
        } else if claimed.is_some() {
            "claimed"
        } else if changed {
            "changed"
        } else if r.get::<_, bool>(14)? {
            "pending"
        } else {
            "generated"
        };
        // Use the live result note for the first turn, including legacy Markdown callbacks.
        let mut artifacts = Vec::new();
        if let Some(pattern) = links {
            let first = r.get_ref(20)?.as_str().unwrap_or_default();
            let later = turns
                .iter()
                .filter(|t| t["turn"] != 1 && t["state"] == "completed")
                .filter_map(|t| t["result"].as_str());
            for text in std::iter::once(first).chain(later) {
                for capture in pattern.captures_iter(text) {
                    let url = capture[1].to_owned();
                    if !artifacts.contains(&url) && artifacts.len() < 12 {
                        artifacts.push(url);
                    }
                }
            }
        }
        let latest = turns.last();
        let active = formal
            && status == "claimed"
            && !latest.is_some_and(|v| events::terminal(v["state"].as_str().unwrap_or_default()));
        let last = latest.and_then(|v| v["updated"].as_i64()).or(claimed);
        let disconnected = active && last.is_some_and(|v| now - v >= 180);
        items.push(json!({
                "id":id,"artifacts":artifacts,"sources":sources,"turns":turns,"disconnected":disconnected,
                "canStop":active && latest.is_some(),"stopRequested":r.get::<_,bool>(19)?,
                "source":r.get::<_,String>(1)?,"note":r.get::<_,bool>(2)?,
                "target":r.get::<_,String>(3)?,"space":r.get::<_,Option<String>>(4)?,
                "created":r.get::<_,i64>(5)?,"expires":expires,"name":name,"status":status,"result":result,"revoked":revoked,
                "device":r.get::<_, Option<String>>(15)?, "chat":r.get::<_, Option<String>>(16)?
            }));
    }
    Ok(items)
}

pub async fn state(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let auth = session(&st, &headers).await?;
    let store = st.store.clone();
    let (note, expires) = st
        .db
        .run(move |c| {
            let expires: Option<i64> = c
                .query_row(
                    "SELECT expires FROM work_jobs WHERE id=? AND user_id=? AND revoked IS NULL",
                    [&id, &auth.user.id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok((
                store.find_by_client_id(c, &auth.user.id, &format!("work-{id}"))?,
                expires,
            ))
        })
        .await?;
    Ok(private(
        json!({"expires":expires,"note":note.filter(|n| n["status"] != "trash").map(|n|n["id"].clone())}),
    ))
}
