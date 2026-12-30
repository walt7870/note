//! 同账号设备发现与快传。只保留活跃窗口和有界的待取消息。
use crate::{
    app::{St, authenticate, ok_json},
    auth::sha256_hex,
    errors::{ApiError, ApiResult, bad_request},
};
use axum::{
    extract::{Request, State},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify};

#[derive(Default)]
pub struct Devices(Mutex<HashMap<String, Device>>);

#[derive(Deserialize, Serialize, Clone)]
struct Settings {
    label: String,
    limit: u64,
    strict: bool,
    #[serde(default)]
    pipelined: bool,
    #[serde(default)]
    no_rtc: bool,
    #[serde(default)]
    restart: bool,
    #[serde(default)]
    device: Option<String>,
}

struct Device {
    uid: String,
    session: String,
    settings: Settings,
    last: Instant,
    wake: Arc<Notify>,
    messages: Vec<Value>,
    queued: usize,
    holding: bool,
    pair_code: String,
    paired: Option<String>,
    // 轮询响应丢失时，按相同请求号重放最后一次收件确认。
    receipt: Option<(u64, Value)>,
    // 接收端同意后才允许中转，额度按实际剩余字节数计算。
    incoming: Option<Incoming>,
}

struct Incoming {
    from: String,
    job: String,
    remaining: u64,
    accepted: bool,
    strict: bool,
}

#[derive(Deserialize)]
struct Command {
    secret: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Action {
    Join {
        settings: Settings,
    },
    Leave,
    Poll {
        sequence: Option<u64>,
    },
    Ready,
    Configure {
        settings: Settings,
    },
    Pair {
        code: String,
    },
    Unpair {
        to: String,
    },
    Send {
        to: String,
        job: String,
        message: Message,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Message {
    Offer {
        name: String,
        size: u64,
    },
    Seen,
    Accept,
    Sdp {
        sdp: String,
    },
    Chunk {
        data: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        offset: Option<u64>,
    },
    Ack,
    End,
    Received,
    Cancel,
}

fn gone() -> ApiError {
    ApiError::new(409, "transfer_unavailable", "设备已断开或正在忙")
}

fn pair_code() -> ApiResult<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(ApiError::internal)?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

fn pair(devices: &mut HashMap<String, Device>, id: &str, code: &str) -> ApiResult<()> {
    let me = &devices[id];
    let (to, other) = devices
        .iter()
        .find(|(key, d)| {
            *key != id
                && d.uid == me.uid
                && d.pair_code == code
                && d.last.elapsed() <= Duration::from_secs(15)
        })
        .ok_or_else(gone)?;
    // 同一把锁内检查两个方向，避免扫码抢占已发出的传输邀请。
    if [me, other]
        .iter()
        .any(|d| d.paired.is_some() || d.holding || d.incoming.is_some())
        || devices.values().any(|d| {
            d.incoming
                .as_ref()
                .is_some_and(|r| r.from == id || r.from == *to)
        })
    {
        return Err(gone());
    }
    let to = to.clone();
    let codes = [pair_code()?, pair_code()?];
    for ((key, peer), fresh) in [(id, to.as_str()), (to.as_str(), id)]
        .into_iter()
        .zip(codes)
    {
        let d = devices.get_mut(key).unwrap();
        d.paired = Some(peer.to_owned());
        d.pair_code = fresh;
    }
    Ok(())
}

fn forward(
    devices: &mut HashMap<String, Device>,
    id: &str,
    to: &str,
    job: &str,
    msg: Message,
    bytes: usize,
) -> ApiResult<()> {
    let sender = devices.get(id).ok_or_else(gone)?;
    let target = devices
        .get(to)
        .filter(|d| {
            d.uid == sender.uid
                && id != to
                && sender.paired.as_deref().is_none_or(|peer| peer == to)
                && d.paired.as_deref().is_none_or(|peer| peer == id)
        })
        .ok_or_else(gone)?;
    // 新版最多同时在途四个分块，每块编码后约 512 KiB，另留控制消息空间。
    let pipelined = sender.settings.pipelined && target.settings.pipelined;
    let queue_limit = if pipelined { 3 } else { 1 } * 1024 * 1024;
    if job.len() != 36 || target.messages.len() >= 32 || target.queued + bytes > queue_limit {
        return Err(gone());
    }
    let strict = sender.settings.strict || target.settings.strict;
    let limit = sender.settings.limit.min(target.settings.limit) * 1024 * 1024;
    let target = devices.get_mut(to).unwrap();
    match &msg {
        Message::Offer { name, size } => {
            if name.is_empty()
                || name.len() > 1024
                || *size > limit
                || target.holding
                || target.incoming.is_some()
            {
                return Err(gone());
            }
            target.incoming = Some(Incoming {
                from: id.into(),
                job: job.into(),
                remaining: *size,
                accepted: false,
                strict,
            });
        }
        Message::Chunk { data, offset } => {
            if offset.is_some() && !pipelined {
                return Err(gone());
            }
            use base64::Engine;
            let incoming = target
                .incoming
                .as_mut()
                .filter(|r| r.from == id && r.job == job && r.accepted && !r.strict && !strict)
                .ok_or_else(gone)?;
            let len = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| bad_request("无效数据"))?
                .len();
            if len == 0 || len > 384 * 1024 || len as u64 > incoming.remaining {
                return Err(gone());
            }
            incoming.remaining -= len as u64;
        }
        Message::Sdp { sdp } if sdp.len() > 32768 => return Err(gone()),
        Message::Cancel
            if target
                .incoming
                .as_ref()
                .is_some_and(|r| r.job == job && r.from == id) =>
        {
            target.incoming = None
        }
        _ => (),
    }
    let sender = devices.get_mut(id).unwrap();
    if let Some(r) = sender
        .incoming
        .as_mut()
        .filter(|r| r.from == to && r.job == job)
    {
        match msg {
            Message::Accept => r.accepted = true,
            Message::Cancel => sender.incoming = None,
            Message::Received => {
                sender.incoming = None;
                sender.holding = sender.settings.pipelined;
            }
            _ => (),
        }
    } else if matches!(msg, Message::Accept) {
        return Err(gone());
    }
    let target = devices.get_mut(to).unwrap();
    target
        .messages
        .push(json!({"from":id,"job":job,"message":msg}));
    target.queued += bytes;
    target.wake.notify_one();
    if devices[id].holding {
        for device in devices.values().filter(|d| d.uid == devices[id].uid) {
            device.wake.notify_one();
        }
    }
    Ok(())
}

fn remove(devices: &mut HashMap<String, Device>, id: &str) {
    if let Some(old) = devices.remove(id) {
        old.wake.notify_one();
        for d in devices.values_mut().filter(|d| d.uid == old.uid) {
            if d.paired.as_deref() == Some(id) {
                d.paired = None;
            }
            if d.incoming.as_ref().is_some_and(|r| r.from == id) {
                d.incoming = None;
            }
            d.wake.notify_one();
        }
    }
}

pub async fn transfer(State(st): State<St>, req: Request) -> ApiResult<Response> {
    let auth = authenticate(&st, req.headers(), "write").await?;
    if auth.token.kind != "session" {
        return Err(ApiError::new(403, "forbidden", "请先登录"));
    }
    let raw = axum::body::to_bytes(req.into_body(), 540 * 1024)
        .await
        .map_err(|_| bad_request("消息过长"))?;
    let cmd: Command = serde_json::from_slice(&raw).map_err(|_| bad_request("无效消息"))?;
    if cmd.secret.len() != 36 {
        return Err(bad_request("无效设备"));
    }
    let id = sha256_hex(&cmd.secret);
    let uid = auth.user.id;
    let mut devices = st.devices.0.lock().await;
    let stale: Vec<_> = devices
        .iter()
        .filter(|(_, d)| d.last.elapsed() > Duration::from_secs(35))
        .map(|(k, _)| k.clone())
        .collect();
    for key in stale {
        remove(&mut devices, &key);
    }
    if let Action::Join { settings } | Action::Configure { settings } = &cmd.action {
        if settings
            .device
            .as_ref()
            .is_some_and(|s| s.len() != 36 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
            || settings.label.len() > 100
            || !(1..=1024).contains(&settings.limit)
        {
            return Err(bad_request("无效设置"));
        }
    }
    if let Action::Join { settings } = cmd.action {
        if devices.len() >= 128
            || devices.contains_key(&id)
            || devices.values().filter(|d| d.uid == uid).count() >= 12
        {
            return Err(gone());
        }
        for d in devices.values().filter(|d| d.uid == uid) {
            d.wake.notify_one();
        }
        devices.insert(
            id.clone(),
            Device {
                uid,
                session: auth.token.id,
                settings,
                last: Instant::now(),
                wake: Arc::default(),
                messages: Vec::new(),
                queued: 0,
                holding: false,
                pair_code: pair_code()?,
                paired: None,
                receipt: None,
                incoming: None,
            },
        );
        devices[&id].wake.notify_one();
        let weak = Arc::downgrade(&st);
        let key = id.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(35)).await;
                let Some(st) = weak.upgrade() else { break };
                let mut devices = st.devices.0.lock().await;
                let Some(d) = devices.get(&key) else { break };
                if d.last.elapsed() >= Duration::from_secs(35) {
                    remove(&mut devices, &key);
                    break;
                }
            }
        });
        return Ok(ok_json(200, &json!({"id":id,"pipelined":true})));
    }
    let me = devices
        .get_mut(&id)
        .filter(|d| d.uid == uid && d.session == auth.token.id)
        .ok_or_else(gone)?;
    me.last = Instant::now();
    match cmd.action {
        Action::Ready => me.holding = false,
        Action::Configure { settings } => {
            me.settings.label = settings.label;
            me.settings.limit = settings.limit;
            me.settings.strict = settings.strict;
        }
        Action::Pair { code } => pair(&mut devices, &id, &code)?,
        Action::Unpair { to } => {
            if me.paired.as_ref() != Some(&to) {
                return Err(gone());
            }
            me.paired = None;
            devices.get_mut(&to).unwrap().paired = None;
        }
        Action::Leave => {
            remove(&mut devices, &id);
            return Ok(ok_json(200, &json!({})));
        }
        Action::Send { to, job, message } => {
            forward(&mut devices, &id, &to, &job, message, raw.len())?;
            return Ok(ok_json(200, &json!({})));
        }
        Action::Poll { sequence } => {
            let replay = me.receipt.take().filter(|(seq, _)| Some(*seq) == sequence);
            if replay.is_none() && me.messages.is_empty() {
                let wake = me.wake.clone();
                drop(devices);
                let _ = tokio::time::timeout(Duration::from_secs(6), wake.notified()).await;
                devices = st.devices.0.lock().await;
            }
            let paired = devices.get(&id).ok_or_else(gone)?.paired.clone();
            let peers: Vec<_> = devices
                .iter()
                .filter(|(key, d)| {
                    **key != id
                        && d.uid == uid
                        && d.last.elapsed() <= Duration::from_secs(15)
                        && paired.as_ref().is_none_or(|to| to == *key)
                        && d.paired.as_ref().is_none_or(|to| to == &id)
                })
                .map(|(key, d)| json!({"id":key,"settings":d.settings,"busy":d.holding}))
                .collect();
            let me = devices
                .get_mut(&id)
                .filter(|d| d.uid == uid && d.session == auth.token.id)
                .ok_or_else(gone)?;
            me.queued = 0;
            let mut messages = std::mem::take(&mut me.messages);
            if let Some((_, receipt)) = replay {
                messages.insert(0, receipt);
            }
            if let Some(seq) = sequence {
                me.receipt = messages
                    .iter()
                    .rev()
                    .find(|event| event["message"]["kind"] == "received")
                    .map(|event| (seq, event.clone()));
            }
            let code = me.pair_code.clone();
            drop(devices);
            return Ok(ok_json(
                200,
                &json!({"peers":peers,"messages":messages,"paired":paired,"pairCode":code}),
            ));
        }
        Action::Join { .. } => unreachable!(),
    }
    for d in devices.values().filter(|d| d.uid == uid) {
        d.wake.notify_one();
    }
    Ok(ok_json(200, &json!({})))
}
