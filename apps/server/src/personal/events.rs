//! Protocol 1. The last acknowledged event and its response are committed with its result.
use super::*;
use rusqlite::{Connection, params};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Event {
    seq: i64,
    turn: i64,
    state: String,
    chat: Option<String>,
    result: Option<String>,
}

pub(super) fn terminal(state: &str) -> bool {
    matches!(state, "completed" | "failed" | "stopped" | "lost")
}

fn conflict() -> ApiError {
    ApiError::new(409, "invalid_transition", "任务轮次或状态已变化")
}

fn accept(
    c: &Connection,
    st: &St,
    id: &str,
    digest: &str,
    event: Event,
    now: i64,
) -> ApiResult<Value> {
    let (uid,claimed,expires,seq,last_hash,last_stop,stop,chat,space,source)=c.query_row(
        "SELECT j.user_id,j.claimed,j.expires,j.event_seq,j.event_hash,j.event_stop,j.stop_requested,
         j.work_chat,j.space_id,s.source_id FROM work_jobs j JOIN work_job_sources s ON s.job_id=j.id
         WHERE j.id=? AND j.token_hash=? AND s.position=0 AND j.claimed IS NOT NULL",
        [id,digest], |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,
        r.get::<_,i64>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,bool>(5)?,r.get::<_,bool>(6)?,
        r.get::<_,Option<String>>(7)?,r.get::<_,Option<String>>(8)?,r.get::<_,String>(9)?))
    ).optional()?.ok_or_else(denied)?;
    if expires <= now || now >= claimed + LIMIT || !authorizes(c, &uid, id, &source)? {
        return Err(denied());
    }
    let hash = crate::auth::sha256_hex(&serde_json::to_string(&event).map_err(ApiError::internal)?);
    if event.seq == seq && last_hash.as_ref() == Some(&hash) {
        return Ok(json!({"stop":last_stop,"expires":expires}));
    }
    if event.seq != seq + 1 || (seq > 0 && chat != event.chat) {
        return Err(conflict());
    }
    let previous = c
        .query_row(
            "SELECT turn,state FROM work_job_turns WHERE job_id=? ORDER BY turn DESC LIMIT 1",
            [id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    let state = event.state.as_str();
    let valid = match previous {
        None => event.turn == 1 && matches!(state, "sent" | "failed" | "lost"),
        Some((turn, prev)) if terminal(&prev) => {
            prev != "lost" && chat.is_some() && event.turn == turn + 1 && state == "sent"
        }
        Some((turn, prev)) => {
            event.turn == turn
                && (terminal(state)
                    || matches!(state, "running" | "approval" | "question")
                    || (state == "sent" && prev == "sent"))
        }
    };
    if !valid {
        return Err(conflict());
    }
    let mut note_id = None;
    if event.turn == 1
        && state == "completed"
        && let Some(text) = event.result.as_ref()
    {
        let (name, kind): (String, String) = c.query_row(
            "SELECT COALESCE(n.title,f.name,''),s.kind FROM work_job_sources s
            LEFT JOIN notes n ON s.kind='note' AND n.id=s.source_id
            LEFT JOIN files f ON s.kind='file' AND f.id=s.source_id
            WHERE s.job_id=? AND s.position=0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let input = CreateNoteInput {
            kind: if space.is_some() { "doc" } else { "memo" }.into(),
            title: Some(format!("New Work · {name}")),
            body_md: Some(text.clone()),
            status: Some(if space.is_some() { "filed" } else { "inbox" }.into()),
            space_id: space,
            client_id: Some(format!("work-{id}")),
            source: Some(SourceInput {
                app: "agent".into(),
                device: Some("New Work".into()),
                raw_payload: Some(json!({"kind":kind,"id":source,"job":id}).to_string()),
                ..Default::default()
            }),
            tags: Some(vec!["New Work".into()]),
            ..Default::default()
        };
        let (note, _) = st.store.create_note_in(c, &uid, &input)?;
        note_id = Some(note["id"].as_str().ok_or_else(conflict)?.to_owned());
    }
    c.execute("INSERT INTO work_job_turns(job_id,turn,state,result,result_note_id,updated) VALUES(?,?,?,?,?,?)
        ON CONFLICT(job_id,turn) DO UPDATE SET state=excluded.state,result=excluded.result,
        result_note_id=excluded.result_note_id,updated=excluded.updated",
        params![id,event.turn,state,event.result,note_id,now])?;
    let expires = (now + WINDOW).min(claimed + LIMIT);
    let stop = stop && !terminal(state);
    c.execute("UPDATE work_jobs SET event_seq=?,event_hash=?,event_stop=?,work_chat=?,stop_requested=?,expires=? WHERE id=?",
        params![event.seq,hash,stop,event.chat,stop,expires,id])?;
    Ok(json!({"stop":stop,"expires":expires}))
}

pub async fn post(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| s.len() == 43)
        .ok_or_else(denied)?;
    let digest = crate::auth::sha256_hex(token);
    let raw = axum::body::to_bytes(body, 4 * 1024 * 1024)
        .await
        .map_err(|_| bad_request("消息过长"))?;
    let event: Event = serde_json::from_slice(&raw).map_err(|_| bad_request("无效数据"))?;
    if event
        .chat
        .as_deref()
        .is_some_and(|s| !WorkClaim::valid_id(s))
        || (event.chat.is_none() && !matches!(event.state.as_str(), "failed" | "lost"))
        || event
            .result
            .as_ref()
            .is_some_and(|s| !terminal(&event.state) || s.trim().is_empty() || s.len() > 512 * 1024)
    {
        return Err(bad_request("无效数据"));
    }
    let app = st.clone();
    let response = st
        .db
        .run(move |c| crate::db::tx(c, |c| accept(c, &app, &id, &digest, event, now_ms() / 1000)))
        .await?;
    Ok(private(response))
}

pub async fn stop(
    State(st): State<St>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = session(&st, &headers).await?.user.id;
    let raw = axum::body::to_bytes(body, 1024)
        .await
        .map_err(|_| bad_request("无效数据"))?;
    #[derive(Default, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Stop {
        turn: Option<i64>,
    }
    let request: Stop = if raw.is_empty() {
        Stop::default()
    } else {
        serde_json::from_slice(&raw).map_err(|_| bad_request("无效数据"))?
    };
    st.db.run(move|c|crate::db::tx(c,|c|{
        let (source,turn,state)=c.query_row("SELECT s.source_id,t.turn,t.state FROM work_jobs j
            JOIN work_job_sources s ON s.job_id=j.id AND s.position=0
            JOIN work_job_turns t ON t.job_id=j.id WHERE j.id=? AND j.user_id=? AND j.token_hash IS NOT NULL
            ORDER BY t.turn DESC LIMIT 1",[&id,&uid],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?)))
            .optional()?.ok_or_else(denied)?;
        if !authorizes(c,&uid,&id,&source)? {return Err(denied());}
        if terminal(&state)||request.turn.is_some_and(|v|v!=turn){return Err(conflict());}
        c.execute("UPDATE work_jobs SET stop_requested=1 WHERE id=?",[id])?;
        Ok(())
    })).await?;
    Ok(private(json!({"stop":true})))
}
