//! Note 与个人 Work 的一次性领取和结果去重。
mod common;
use common::*;
use serde_json::json;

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
    let claim = |body: String| {
        env.req_with(
            "POST",
            "/work/claim",
            ReqOpts {
                token: Some(None),
                body: Some(body.into_bytes()),
                headers: vec![("origin", "https://work.niuwancheng.cn".into())],
                ..Default::default()
            },
        )
    };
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
