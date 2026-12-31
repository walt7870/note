//! Note 与个人 Work 的一次性领取和结果去重。
mod common;
use common::*;
use serde_json::{Value, json};

async fn claim_code(env: &TestEnv, body: String, dsh: bool) -> Res {
    env.req_with(
        "POST",
        "/work/claim",
        ReqOpts {
            token: Some(None),
            body: Some(body.into_bytes()),
            headers: vec![("origin", {
                let work = "https://work.niuwancheng.cn";
                if dsh {
                    work.replace("work.", "www.")
                } else {
                    work.into()
                }
            })],
            ..Default::default()
        },
    )
    .await
}

#[tokio::test]
async fn work_claim_and_result_lifecycle() {
    let env = TestEnv::new(Opts::default()).await;
    let session = env.login("owner@example.com", PASSWORD).await;
    let token = session.data["token"].as_str().unwrap();
    let source = env
        .post("/notes", json!({"kind":"memo","body_md":"original"}))
        .await;
    let path = format!("/files/{}/work", source.data["id"].as_str().unwrap());
    let task = json!({"target":"work","note":true,"task":"summarize"});
    let handoff = env
        .req_as(Some(token), "POST", &path, Some(task.clone()))
        .await
        .data;
    let claim = |body: String| claim_code(&env, body, false);
    let chat = |id: &str, cloud: bool| {
        json!({"code":handoff["code"],"device":"desktop","chat":id,"cloud":cloud}).to_string()
    };
    assert_eq!(claim(chat("../x", false)).await.status, 403);
    assert_eq!(claim(chat("chat-1", true)).await.status, 403);
    let (a, b) = tokio::join!(claim(chat("chat-1", false)), claim(chat("chat-1", false)));
    assert!(matches!((a.status, b.status), (200, 403) | (403, 200)));
    let callback = || {
        env.req_with(
            "POST",
            "/work/result",
            ReqOpts {
                token: Some(handoff["receipt"].as_str()),
                body: Some(b"automatic".to_vec()),
                ..Default::default()
            },
        )
    };
    let client_id = format!("work-{}", handoff["job"].as_str().unwrap());
    let manual = json!({"kind":"memo","body_md":"manual","client_id":client_id});
    let (saved, returned) = tokio::join!(
        env.req_as(Some(token), "POST", "/notes", Some(manual)),
        callback()
    );
    assert!(matches!(saved.status, 200 | 201));
    assert_eq!(returned.status, 200);
    assert_eq!(callback().await.status, 200);
    let jobs = env.req_as(Some(token), "GET", "/work/jobs", None).await;
    let row = &jobs.data["items"][0];
    assert_eq!(row["chat"], "chat-1");
    assert_eq!(row["device"], "desktop");
    assert_eq!(row["status"], "saved");
    assert_eq!(row["result"], saved.data["id"]);
    let other = "member@example.com";
    env.create_user(other, "member");
    let second = env.login(other, PASSWORD).await;
    let other_jobs = env
        .req_as(second.data["token"].as_str(), "GET", "/work/jobs", None)
        .await;
    assert_eq!(other_jobs.data["items"], json!([]));
    let revoke = format!("/work/jobs/{}/revoke", handoff["job"].as_str().unwrap());
    assert_eq!(
        env.req_as(Some(token), "POST", &revoke, None).await.status,
        200
    );
    assert_eq!(callback().await.status, 403);

    // 未领取时手动保存后再彻底删除，旧领取码及回执均不得复用。
    let pending = env
        .req_as(Some(token), "POST", &path, Some(task.clone()))
        .await
        .data;
    let id = format!("work-{}", pending["job"].as_str().unwrap());
    env.post(
        "/notes",
        json!({"kind":"memo","body_md":"manual","client_id":id}),
    )
    .await;
    let count = env
        .st
        .db
        .get()
        .unwrap()
        .execute("DELETE FROM notes WHERE client_id=?", [id])
        .unwrap();
    assert_eq!(count, 1);
    assert_eq!(
        claim(pending["code"].as_str().unwrap().into()).await.status,
        403
    );
    assert_eq!(
        env.req_with(
            "POST",
            "/work/result",
            ReqOpts {
                token: Some(pending["receipt"].as_str()),
                body: Some(b"late".to_vec()),
                ..Default::default()
            }
        )
        .await
        .status,
        403
    );
    let legacy = env
        .req_as(Some(token), "POST", &path, Some(task))
        .await
        .data;
    assert_eq!(
        claim(legacy["code"].as_str().unwrap().into()).await.status,
        200
    );
}

async fn create(env: &TestEnv, token: &str, sources: &Value) -> Value {
    let r = env
        .req_as(
            Some(token),
            "POST",
            "/work/jobs",
            Some(json!({"target":"work","task":"read","sources":sources})),
        )
        .await;
    assert_eq!(r.status, 200);
    r.data
}

async fn receive(env: &TestEnv, pending: &Value) -> Value {
    let request = json!({"code":pending["code"],"device":"pc","protocol":1,"cloud":false});
    let mut preview = request.clone();
    preview["preview"] = json!(true);
    let info = claim_code(env, preview.to_string(), false).await;
    assert_eq!(info.status, 200);
    assert!(info.data.get("token").is_none());
    assert!(info.data["sources"][0].get("content").is_none());
    let r = claim_code(env, request.to_string(), false).await;
    assert_eq!(r.status, 200);
    assert_eq!(
        claim_code(env, request.to_string(), false).await.status,
        403
    );
    assert!(r.data.get("receipt").is_none());
    r.data
}

async fn fixture(env: &TestEnv) -> (String, Value) {
    let session = env.login("owner@example.com", PASSWORD).await;
    let token = session.data["token"].as_str().unwrap().to_owned();
    let note = env
        .post("/notes", json!({"kind":"memo","body_md":"original"}))
        .await;
    let file = env
        .req_with(
            "POST",
            "/files/upload?name=task.txt",
            ReqOpts {
                body: Some(b"sample".to_vec()),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(file.status, 201);
    (
        token,
        json!([{"kind":"note","id":note.data["id"]},{"kind":"file","id":file.data["id"]}]),
    )
}

fn event(seq: i64, turn: i64, state: &str) -> Value {
    json!({"seq":seq,"turn":turn,"state":state,"chat":"thread"})
}
async fn report(env: &TestEnv, grant: &Value, body: Value) -> Res {
    let path = format!("/work/jobs/{}/events", grant["job"].as_str().unwrap());
    env.req_as(grant["token"].as_str(), "POST", &path, Some(body))
        .await
}
async fn item(env: &TestEnv, token: &str, id: &str) -> Value {
    let list = env.req_as(Some(token), "GET", "/work/jobs", None).await;
    list.data["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
        .clone()
}

#[tokio::test]
async fn multi_source_turns_replay_stop_and_atomic_result() {
    let env = TestEnv::new(Opts::default()).await;
    let (token, sources) = fixture(&env).await;
    let pending = create(&env, &token, &sources).await;
    assert_eq!(
        claim_code(&env, pending["code"].as_str().unwrap().into(), false)
            .await
            .status,
        400
    );
    let grant = receive(&env, &pending).await;
    let id = grant["job"].as_str().unwrap();
    let stop = format!("/work/jobs/{id}/stop");
    let link = grant["sources"][1]["download"].as_str().unwrap();
    assert_eq!(grant["sources"][0]["content"], "original");
    assert_eq!(env.req_as(None, "GET", link, None).await.text, "sample");
    let sent = event(1, 1, "sent");
    let ack = report(&env, &grant, sent.clone()).await;
    assert_eq!(ack.status, 200);
    assert_eq!(
        report(&env, &grant, event(1, 1, "running")).await.status,
        409
    );
    assert_eq!(
        report(&env, &grant, event(3, 1, "running")).await.status,
        409
    );
    assert_eq!(report(&env, &grant, event(2, 2, "sent")).await.status, 409);
    let mut wrong = event(2, 1, "running");
    wrong["chat"] = json!("other");
    assert_eq!(report(&env, &grant, wrong).await.status, 409);
    assert_eq!(
        env.req_as(Some(&token), "POST", &stop, Some(json!({"turn":1})))
            .await
            .status,
        200
    );
    assert_eq!(report(&env, &grant, sent.clone()).await.data, ack.data);
    assert_eq!(
        report(&env, &grant, event(2, 1, "running")).await.data["stop"],
        true
    );
    assert_eq!(report(&env, &grant, sent).await.status, 409);
    let mut end = event(3, 1, "completed");
    end["result"] = json!("first result");
    env.st.db.get().unwrap().execute_batch("CREATE TRIGGER fail_turn BEFORE UPDATE ON work_job_turns BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(report(&env, &grant, end.clone()).await.status >= 400);
    let row = item(&env, &token, id).await;
    assert_eq!(row["turns"][0]["state"], "running");
    assert!(row["result"].is_null());
    env.st
        .db
        .get()
        .unwrap()
        .execute_batch("DROP TRIGGER fail_turn;")
        .unwrap();
    let (a, b) = tokio::join!(report(&env, &grant, end.clone()), report(&env, &grant, end));
    assert_eq!((a.status, b.status), (200, 200));
    assert_eq!(a.data, b.data);
    assert_eq!(a.data["stop"], false);
    assert_eq!(
        report(&env, &grant, event(4, 2, "sent")).await.data["stop"],
        false
    );
    assert_eq!(
        env.req_as(Some(&token), "POST", &stop, Some(json!({"turn":1})))
            .await
            .status,
        409
    );
    for (seq, state) in [
        (5, "running"),
        (6, "approval"),
        (7, "running"),
        (8, "question"),
    ] {
        assert_eq!(report(&env, &grant, event(seq, 2, state)).await.status, 200);
    }
    let mut later = event(9, 2, "completed");
    later["result"] = json!("second result");
    assert_eq!(report(&env, &grant, later).await.status, 200);
    let row = item(&env, &token, id).await;
    assert_eq!(row["turns"][1]["result"], "second result");
    assert!(row["turns"][1]["resultNoteId"].is_null());
    assert_eq!(row["turns"][0]["resultNoteId"], row["result"]);
    assert_eq!(row["sources"].as_array().unwrap().len(), 2);
    let saved = env
        .get(&format!("/notes/{}", row["result"].as_str().unwrap()))
        .await;
    assert_eq!(saved.data["body_md"], "first result");
    assert!(!row.to_string().contains(grant["token"].as_str().unwrap()));
}

#[tokio::test]
async fn sliding_grant_and_hard_deadline() {
    let env = TestEnv::new(Opts::default()).await;
    let (token, sources) = fixture(&env).await;
    let pending = create(&env, &token, &sources).await;
    let id = pending["job"].as_str().unwrap();
    let row = item(&env, &token, id).await;
    assert_eq!(
        row["expires"].as_i64().unwrap() - row["created"].as_i64().unwrap(),
        1800
    );
    let grant = receive(&env, &pending).await;
    let claimed: i64 = env
        .st
        .db
        .get()
        .unwrap()
        .query_row("SELECT claimed FROM work_jobs WHERE id=?", [id], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(grant["expires"], claimed + 43200);
    env.st.db.get().unwrap().execute("UPDATE work_jobs SET created=created-1860,claimed=claimed-1860,expires=expires-1860 WHERE id=?",[id]).unwrap();
    assert_eq!(item(&env, &token, id).await["disconnected"], true);
    let ack = report(&env, &grant, event(1, 1, "sent")).await;
    assert!(ack.data["expires"].as_i64().unwrap() >= claimed + 43200);
    assert_eq!(item(&env, &token, id).await["disconnected"], false);
    let stop = format!("/work/jobs/{id}/stop");
    assert_eq!(
        env.req_as(Some(&token), "POST", &stop, None).await.status,
        200
    );
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE work_jobs SET claimed=?-604800+300 WHERE id=?",
            rusqlite::params![claimed, id],
        )
        .unwrap();
    let mut done = event(2, 1, "completed");
    done["result"] = json!("done");
    let ack = report(&env, &grant, done).await;
    assert_eq!(ack.data["expires"], claimed + 300);
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE work_jobs SET claimed=claimed-300,expires=expires-300 WHERE id=?",
            [id],
        )
        .unwrap();
    assert_eq!(report(&env, &grant, event(3, 2, "sent")).await.status, 403);
    assert_eq!(
        env.req_as(Some(&token), "POST", &stop, None).await.status,
        403
    );
    assert_ne!(
        env.req_as(
            None,
            "GET",
            grant["sources"][1]["download"].as_str().unwrap(),
            None
        )
        .await
        .status,
        200
    );
}

#[tokio::test]
async fn grant_isolation_revocation_logout_and_missing_material() {
    let env = TestEnv::new(Opts::default()).await;
    let (token, sources) = fixture(&env).await;
    let start = || async { receive(&env, &create(&env, &token, &sources).await).await };
    let grant = start().await;
    let other = start().await;
    assert_ne!(grant["token"], other["token"]);
    let mut swapped = grant.clone();
    swapped["token"] = other["token"].clone();
    assert_eq!(
        report(&env, &swapped, event(1, 1, "sent")).await.status,
        403
    );
    env.create_user("other@example.com", "member");
    let other_session = env.login("other@example.com", PASSWORD).await;
    let path = format!("/work/jobs/{}/stop", grant["job"].as_str().unwrap());
    assert_eq!(report(&env, &grant, event(1, 1, "sent")).await.status, 200);
    assert_eq!(
        env.req_as(other_session.data["token"].as_str(), "POST", &path, None)
            .await
            .status,
        403
    );
    let revoke = format!("/work/jobs/{}/revoke", grant["job"].as_str().unwrap());
    assert_eq!(
        env.req_as(Some(&token), "POST", &revoke, None).await.status,
        200
    );
    assert_eq!(
        report(&env, &grant, event(2, 1, "running")).await.status,
        403
    );
    assert_eq!(report(&env, &other, event(1, 1, "sent")).await.status, 200);
    assert_eq!(
        env.req_as(Some(&token), "POST", "/auth/logout", None)
            .await
            .status,
        204
    );
    assert_eq!(
        report(&env, &other, event(2, 1, "running")).await.status,
        403
    );
    let session = env.login("owner@example.com", PASSWORD).await;
    let token = session.data["token"].as_str().unwrap();
    let third = receive(&env, &create(&env, token, &sources).await).await;
    let link = third["sources"][1]["download"].as_str().unwrap();
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE notes SET status='trash' WHERE id=?",
            [sources[0]["id"].as_str().unwrap()],
        )
        .unwrap();
    assert_ne!(env.req_as(None, "GET", link, None).await.status, 200);
    assert_eq!(report(&env, &third, event(1, 1, "sent")).await.status, 403);
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE notes SET status='inbox' WHERE id=?",
            [sources[0]["id"].as_str().unwrap()],
        )
        .unwrap();
    assert_eq!(report(&env, &third, event(1, 1, "sent")).await.status, 403);
    let fourth = receive(&env, &create(&env, token, &sources).await).await;
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "DELETE FROM files WHERE id=?",
            [sources[1]["id"].as_str().unwrap()],
        )
        .unwrap();
    assert_eq!(report(&env, &fourth, event(1, 1, "sent")).await.status, 403);
}

#[tokio::test]
async fn limits_and_legacy_dsh() {
    let env = TestEnv::new(Opts::default()).await;
    let (token, sources) = fixture(&env).await;
    let mut ids = vec![];
    for _ in 0..2 {
        let note = env
            .post("/notes", json!({"kind":"memo","body_md":"a".repeat(65537)}))
            .await;
        ids.push(json!({"kind":"note","id":note.data["id"]}));
    }
    let r = env
        .req_as(
            Some(&token),
            "POST",
            "/work/jobs",
            Some(json!({"sources":ids,"task":"read"})),
        )
        .await;
    assert_eq!(r.status, 400);
    assert!(r.text.contains("128 KB"));
    for bad in [
        vec![],
        vec![sources[0].clone(); 2],
        vec![sources[0].clone(); 21],
    ] {
        assert_eq!(
            env.req_as(
                Some(&token),
                "POST",
                "/work/jobs",
                Some(json!({"sources":bad,"task":"read"}))
            )
            .await
            .status,
            400
        );
    }
    let path = format!("/files/{}/work", sources[1]["id"].as_str().unwrap());
    let pending = env
        .req_as(
            Some(&token),
            "POST",
            &path,
            Some(json!({"target":"dsh","task":"read"})),
        )
        .await
        .data;
    let dsh = claim_code(&env, pending["code"].as_str().unwrap().into(), true).await;
    assert_eq!(dsh.status, 200);
    assert_eq!(dsh.data["expires"], pending["expires"]);
    assert_eq!(dsh.data["receipt"], pending["receipt"]);
    assert!(dsh.data.get("token").is_none());
}

#[tokio::test]
async fn knowledge_is_live_and_owner_scoped() {
    let env = TestEnv::new(Opts::default()).await;
    let (_, sources) = fixture(&env).await;
    let list = env.get("/me/knowledge").await;
    assert_eq!(list.status, 200);
    assert_eq!(list.data["items"].as_array().unwrap().len(), 2);
    assert!(!list.data.to_string().contains("original"));
    let uid = env.create_user("another@example.test", "member");
    let other = env.token_for(&uid, &["read"]);
    for (i, kind, expected) in [(0, "n", "original"), (1, "f", "sample")] {
        let id = sources[i]["id"].as_str().unwrap();
        let path = format!("/me/knowledge?id={kind}:{id}&content=1");
        let own = env.get(&path).await;
        assert_eq!(own.data["items"][0]["document"]["text"], expected);
        let foreign = env.req_as(Some(&other), "GET", &path, None).await;
        assert_eq!(foreign.data["items"], json!([]));
    }
    let id = sources[0]["id"].as_str().unwrap();
    env.req("DELETE", &format!("/notes/{id}"), None).await;
    assert_eq!(
        env.get(&format!("/me/knowledge?id=n:{id}")).await.data["items"],
        json!([])
    );
    assert_eq!(
        env.req_as(None, "GET", "/me/knowledge", None).await.status,
        401
    );
}

#[tokio::test]
async fn artifact_links_use_only_configured_private_details() {
    let env = TestEnv::new(Opts {
        env: Some(
            [(
                "NOTE_FLOW_ARTIFACT_ORIGIN".into(),
                "https://flow.example.test".into(),
            )]
            .into(),
        ),
        ..Default::default()
    })
    .await;
    let (token, sources) = fixture(&env).await;
    let pending = create(&env, &token, &sources).await;
    let grant = receive(&env, &pending).await;
    let url = "https://flow.example.test/#artifacts?id=art_0123456789abcdef0123456789abcdef";
    assert_eq!(report(&env, &grant, event(1, 1, "sent")).await.status, 200);
    assert_eq!(
        report(&env, &grant, event(2, 1, "running")).await.status,
        200
    );
    let mut done = event(3, 1, "completed");
    done["result"] = json!(format!(
        "[查看]({url})\n{url}\nhttps://flow.example.test/#artifacts?share=private\nhttps://wrong.test/#artifacts?id=art_11111111111111111111111111111111"
    ));
    assert_eq!(report(&env, &grant, done.clone()).await.status, 200);
    assert_eq!(report(&env, &grant, done).await.status, 200);
    let id = grant["job"].as_str().unwrap();
    let job = item(&env, &token, id).await;
    assert_eq!(job["artifacts"], json!([url]));
    env.req(
        "DELETE",
        &format!("/notes/{}", job["result"].as_str().unwrap()),
        None,
    )
    .await;
    assert_eq!(item(&env, &token, id).await["artifacts"], json!([]));
}

#[tokio::test]
async fn admin_backup_status_filters_unknown_fields_and_rejects_invalid_data() {
    let env = TestEnv::new(Opts::default()).await;
    let dir = env.st.config.data_dir.join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    let raw = json!({"passed":true,"at":123,"extra":"private marker"});
    std::fs::write(dir.join("snapshot.json"), raw.to_string()).unwrap();
    std::fs::write(dir.join("restore-check.json"), b"corrupt").unwrap();
    let uid = env.create_user("member@example.test", "member");
    let other = env.token_for(&uid, &["read"]);
    let response = env
        .req_as(Some(&other), "GET", "/admin/storage", None)
        .await;
    assert_eq!(response.status, 403);
    let login = env.login("owner@example.com", PASSWORD).await;
    let admin = env
        .req_as(login.data["token"].as_str(), "GET", "/admin/storage", None)
        .await;
    assert_eq!(admin.data["snapshot"]["passed"], true);
    assert!(admin.data["drill"].is_null());
    assert!(!admin.text.contains("private marker"));
}
