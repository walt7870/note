mod common;
use common::*;
use serde_json::json;

#[tokio::test]
async fn materials_to_knowledge_and_incremental_review() {
    let e = TestEnv::new(Opts::default()).await;
    let sp = e.post("/spaces", json!({"name":"人工智能"})).await.data["id"].clone();
    let a = e
        .post(
            "/notes",
            json!({"kind":"clip","title":"入门","body_md":"显存占用"}),
        )
        .await
        .data["id"]
        .clone();
    let b = e
        .post("/notes", json!({"kind":"memo","body_md":"个人记录"}))
        .await
        .data["id"]
        .clone();
    let refs = json!([{"id":a,"version":1},{"id":b,"version":1}]);
    let mut input = json!({"space_id":sp,"key":"kv","title":"推理","body_md":"显存估算","materials":refs,"tags":["缓存"]});
    let pending = "/notes?scope=pending";
    assert_eq!(
        e.get(pending).await.data["items"].as_array().unwrap().len(),
        2
    );
    let r = e.post("/knowledge", input.clone()).await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = &r.data["id"];
    assert_eq!(r.data["materials"].as_array().unwrap().len(), 2);
    assert_eq!(e.post("/knowledge", input.clone()).await.status, 200);
    assert_eq!(e.get(pending).await.data["items"], json!([]));
    let hits = e
        .get(&format!(
            "/notes?scope=knowledge&q=显存&tag=缓存&space_id={}",
            sp.as_str().unwrap()
        ))
        .await
        .data;
    assert_eq!(&hits["items"][0]["id"], id);
    assert_eq!(hits["items"].as_array().unwrap().len(), 1);
    let path = format!("/notes/{}", a.as_str().unwrap());
    let material = e.get(&path).await.data;
    assert_eq!(material["status"], "inbox");
    assert_eq!(material["version"], 1);
    assert_eq!(&material["used_in"][0]["id"], id);
    input["key"] = json!("kv2");
    assert_eq!(e.post("/knowledge", input.clone()).await.status, 201);
    assert_eq!(
        e.get(&path).await.data["used_in"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        e.req("PATCH", &path, Some(json!({"body_md":"实测","version":1})))
            .await
            .status,
        200
    );
    assert_eq!(e.get(pending).await.data["items"][0]["id"], a);
    assert_eq!(e.get(&path).await.data["used_in"][0]["outdated"], true);
    let mut update = json!({"id":id,"version":1,"title":"推理","body_md":"修订版","materials":[{"id":a,"version":1}]});
    assert_eq!(e.post("/knowledge", update.clone()).await.status, 409);
    update["materials"][0]["version"] = json!(2);
    let r = e.post("/knowledge", update.clone()).await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["materials"].as_array().unwrap().len(), 2);
    assert_eq!(r.data["tags"], json!(["缓存"]));
    assert_eq!(e.post("/knowledge", update).await.status, 409);
    assert_eq!(e.get(pending).await.data["items"], json!([]));
    assert_eq!(
        e.get("/notes?scope=materials").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn reject_foreign_missing_stale_materials_and_missing_scopes() {
    let e = TestEnv::new(Opts::default()).await;
    let bob = e.create_user("bob@example.com", "member");
    let token = e.token_for(&bob, &["read", "write"]);
    let a = e
        .req_as(
            Some(&token),
            "POST",
            "/notes",
            Some(json!({"kind":"memo","body_md":"private"})),
        )
        .await
        .data;
    let sp = e.post("/spaces", json!({"name":"生活"})).await.data;
    let input = json!({"space_id":sp["id"],"key":"demo","title":"生活","body_md":"摘要","materials":[{"id":a["id"],"version":1}]});
    for scope in ["write", "read"] {
        let tok = e.token_for(&e.uid, &[scope]);
        assert_eq!(
            e.req_as(Some(&tok), "POST", "/knowledge", Some(input.clone()))
                .await
                .status,
            403
        );
    }
    assert_eq!(e.post("/knowledge", input).await.status, 404);
    assert_eq!(
        e.get("/notes?scope=knowledge").await.data["items"],
        json!([])
    );
    assert_eq!(e.get("/notes?scope=pending").await.data["items"], json!([]));
    assert_eq!(e.get("/notes?scope=no").await.status, 400);
}
