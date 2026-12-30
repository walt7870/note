mod common;
use common::*;
use serde_json::{Value, json};

async fn command(env: &TestEnv, token: &str, device: &str, mut body: Value) -> Res {
    body["secret"] = json!(device.repeat(36));
    env.req_as(Some(token), "POST", "/files/transfer", Some(body))
        .await
}

#[tokio::test]
async fn pairing_is_exclusive_scoped_and_single_use() {
    let env = TestEnv::new(Opts::default()).await;
    let owner = env.login("owner@example.com", PASSWORD).await;
    let token = owner.data["token"].as_str().unwrap();
    env.create_user("other@example.test", "member");
    let other = env.login("other@example.test", PASSWORD).await;
    let outsider = other.data["token"].as_str().unwrap();
    let join = json!({"action":"join","settings":{"label":"test","limit":12,"strict":false}});
    let pc = command(&env, token, "a", join.clone()).await.data["id"].clone();
    let phone = command(&env, token, "b", join.clone()).await.data["id"].clone();
    let third = command(&env, token, "c", join.clone()).await.data["id"].clone();
    assert_eq!(command(&env, outsider, "d", join).await.status, 200);
    let poll = json!({"action":"poll"});
    let state = command(&env, token, "a", poll.clone()).await.data;
    let code = state["pairCode"].as_str().unwrap();
    assert!(!state["peers"].to_string().contains("pairCode"));
    let pair = json!({"action":"pair","code":code});
    for (user, device) in [(outsider, "d"), (token, "a")] {
        assert_eq!(command(&env, user, device, pair.clone()).await.status, 409);
    }
    assert_eq!(command(&env, token, "b", pair.clone()).await.status, 200);
    let offer = |to: &Value| json!({"action":"send","job":"j".repeat(36),"to":to,"message":{"kind":"offer","name":"a.txt","size":2}});
    assert_eq!(command(&env, token, "c", offer(&pc)).await.status, 409);
    assert_eq!(command(&env, token, "b", offer(&third)).await.status, 409);
    let configure =
        json!({"action":"configure","settings":{"label":"phone","limit":5,"strict":true}});
    assert_eq!(command(&env, token, "b", configure).await.status, 200);
    let paired = command(&env, token, "a", poll.clone()).await.data;
    assert_eq!(paired["paired"], phone);
    assert_eq!(paired["peers"].as_array().unwrap().len(), 1);
    assert_eq!(paired["peers"][0]["settings"]["strict"], true);
    assert_ne!(paired["pairCode"], code);
    assert_eq!(
        command(&env, token, "b", json!({"action":"unpair","to":pc}))
            .await
            .status,
        200
    );
    assert_eq!(command(&env, token, "c", pair).await.status, 409);
    let fresh = json!({"action":"pair","code":paired["pairCode"]});
    assert_eq!(command(&env, token, "c", fresh).await.status, 200);
    assert_eq!(
        command(&env, token, "a", json!({"action":"leave"}))
            .await
            .status,
        200
    );
    assert!(command(&env, token, "c", poll).await.data["paired"].is_null());
    assert_eq!(command(&env, token, "c", offer(&phone)).await.status, 200);
}
