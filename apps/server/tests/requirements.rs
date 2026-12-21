//! 需求与团队：可见范围（作者、团队、个人）、只读、移出团队与取消分享后立即不可见、附件隐藏与清理、邀请码。

mod common;
use common::*;
use serde_json::{Value, json};

const RW: &[&str] = &["read", "usage", "write"];

struct Who {
    id: String,
    tok: String,
}

fn user(env: &TestEnv, email: &str) -> Who {
    let id = env.create_user(email, "member");
    let tok = env.token_for(&id, RW);
    Who { id, tok }
}

async fn as_(env: &TestEnv, w: &Who, method: &str, p: &str, body: Option<Value>) -> Res {
    env.req_as(Some(&w.tok), method, p, body).await
}

async fn upload_to_req(env: &TestEnv, w: &Who, req: &str, name: &str, data: &[u8]) -> Res {
    env.req_with(
        "POST",
        &format!("/files/upload?req_id={req}&name={}", urlencode(name)),
        ReqOpts {
            token: Some(Some(&w.tok)),
            body: Some(data.to_vec()),
            headers: vec![("content-type", "application/octet-stream".into())],
            ..Default::default()
        },
    )
    .await
}

fn ids_of(r: &Res) -> Vec<String> {
    ids(r.data["items"].as_array().unwrap())
}

/// 建团队并让其他人凭邀请码加入，返回团队 id。
async fn team_with(env: &TestEnv, owner: &Who, name: &str, members: &[&Who]) -> String {
    let t = as_(env, owner, "POST", "/teams", Some(json!({ "name": name }))).await;
    assert_eq!(t.status, 201, "{}", t.text);
    assert_eq!(t.data["role"], "owner");
    let code = t.data["invite_code"].as_str().unwrap().to_string();
    for m in members {
        // 邀请码大小写、空格、连字符都容忍
        let typed = format!(" {}-{} ", code[..5].to_lowercase(), &code[5..]);
        let j = as_(
            env,
            m,
            "POST",
            "/teams/join",
            Some(json!({ "code": typed })),
        )
        .await;
        assert_eq!(j.status, 200, "{}", j.text);
        assert_eq!(j.data["role"], "member");
        assert!(j.data.get("invite_code").is_none(), "成员看不到邀请码");
    }
    t.data["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn sharing_visibility_and_read_only() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let cat = user(&env, "cat@example.com");
    let dan = user(&env, "dan@example.com"); // 不在任何团队

    let team = team_with(&env, &amy, "产品组", &[&bob, &cat]).await;

    let r = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "导出 PDF", "body": "希望能把笔记导出成 **PDF**", "priority": "high" })),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    assert_eq!(r.data["status"], "draft");
    assert_eq!(r.data["mine"], true);
    assert_eq!(r.data["version"], 1);

    // 未分享：只有作者能看到
    for w in [&bob, &cat, &dan] {
        assert_eq!(
            as_(&env, w, "GET", &format!("/requirements/{id}"), None)
                .await
                .status,
            404
        );
        assert!(
            ids_of(&as_(&env, w, "GET", "/requirements", None).await).is_empty(),
            "列表不泄漏"
        );
    }

    // 分享给团队
    let s = as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "teams": [team] })),
    )
    .await;
    assert_eq!(s.status, 200, "{}", s.text);
    assert_eq!(s.data["shares"]["teams"][0]["name"], "产品组");

    let g = as_(&env, &bob, "GET", &format!("/requirements/{id}"), None).await;
    assert_eq!(g.status, 200, "{}", g.text);
    assert_eq!(g.data["mine"], false);
    assert_eq!(g.data["owner"]["name"], "amy");
    assert_eq!(g.data["via"]["teams"][0]["id"], team.as_str());
    assert!(g.data.get("shares").is_none(), "读者看不到分享名单");
    assert_eq!(
        ids_of(&as_(&env, &bob, "GET", "/requirements?scope=shared", None).await),
        vec![id.clone()]
    );
    assert!(ids_of(&as_(&env, &bob, "GET", "/requirements?scope=mine", None).await).is_empty());
    assert_eq!(
        ids_of(
            &as_(
                &env,
                &bob,
                "GET",
                &format!("/requirements?team_id={team}"),
                None
            )
            .await
        ),
        vec![id.clone()]
    );
    // 非成员按团队筛选：404
    assert_eq!(
        as_(
            &env,
            &dan,
            "GET",
            &format!("/requirements?team_id={team}"),
            None
        )
        .await
        .status,
        404
    );
    assert_eq!(
        as_(&env, &dan, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );

    // 读者只读
    for (m, p, b) in [
        (
            "PATCH",
            format!("/requirements/{id}"),
            Some(json!({ "title": "改掉" })),
        ),
        ("DELETE", format!("/requirements/{id}"), None),
        (
            "PUT",
            format!("/requirements/{id}/shares"),
            Some(json!({ "teams": [] })),
        ),
    ] {
        let r = as_(&env, &bob, m, &p, b).await;
        assert_eq!(r.status, 403, "{m} {p}: {}", r.text);
    }
    let r = upload_to_req(&env, &bob, &id, "x.txt", b"x").await;
    assert_eq!(r.status, 403, "{}", r.text);

    // 搜索与状态筛选
    assert_eq!(
        ids_of(
            &as_(
                &env,
                &cat,
                "GET",
                &format!("/requirements?q={}", urlencode("PDF")),
                None
            )
            .await
        ),
        vec![id.clone()]
    );
    assert!(ids_of(&as_(&env, &cat, "GET", "/requirements?status=done", None).await).is_empty());

    // 移出团队后立即不可见
    let rm = as_(
        &env,
        &amy,
        "DELETE",
        &format!("/teams/{team}/members/{}", cat.id),
        None,
    )
    .await;
    assert_eq!(rm.status, 204, "{}", rm.text);
    assert_eq!(
        as_(&env, &cat, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );
    assert_eq!(
        as_(&env, &cat, "GET", &format!("/teams/{team}"), None)
            .await
            .status,
        404
    );

    // 成员自己退出
    let lv = as_(
        &env,
        &bob,
        "DELETE",
        &format!("/teams/{team}/members/{}", bob.id),
        None,
    )
    .await;
    assert_eq!(lv.status, 204);
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );
    // 所有者不能退出
    let lv = as_(
        &env,
        &amy,
        "DELETE",
        &format!("/teams/{team}/members/{}", amy.id),
        None,
    )
    .await;
    assert_eq!(lv.status, 400);
}

#[tokio::test]
async fn direct_share_needs_common_team() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let dan = user(&env, "dan@example.com");
    let team = team_with(&env, &amy, "两人组", &[&bob]).await;

    let id = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "单独给 Bob" })),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();

    // 候选人只有同团队成员
    let t = as_(&env, &amy, "GET", "/requirements/share-targets", None).await;
    assert_eq!(t.status, 200);
    let people: Vec<&str> = t.data["users"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["id"].as_str().unwrap())
        .collect();
    assert_eq!(people, vec![bob.id.as_str()]);

    // 不能分享给不同团队的人、不能分享给不在其中的团队
    let bad = as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "users": [dan.id] })),
    )
    .await;
    assert_eq!(bad.status, 400);
    let other = team_with(&env, &dan, "别人的组", &[]).await;
    let bad = as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "teams": [other] })),
    )
    .await;
    assert_eq!(bad.status, 400);

    let ok = as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "users": [bob.id] })),
    )
    .await;
    assert_eq!(ok.status, 200, "{}", ok.text);
    let g = as_(&env, &bob, "GET", &format!("/requirements/{id}"), None).await;
    assert_eq!(g.status, 200);
    assert_eq!(g.data["via"]["direct"], true);

    // 取消分享后立即不可见
    let off = as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "users": [] })),
    )
    .await;
    assert_eq!(off.status, 200);
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );

    // 再分享，然后解散团队：两人不再同团队，个人分享也失效
    as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "users": [bob.id], "teams": [team] })),
    )
    .await;
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        200
    );
    let d = as_(&env, &amy, "DELETE", &format!("/teams/{team}"), None).await;
    assert_eq!(d.status, 204);
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );
    let mine = as_(&env, &amy, "GET", &format!("/requirements/{id}"), None).await;
    assert_eq!(mine.data["shares"]["teams"].as_array().unwrap().len(), 0);
    assert_eq!(mine.data["shares"]["users"][0]["active"], false);
}

#[tokio::test]
async fn author_leaving_team_hides_team_share() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let team = team_with(&env, &bob, "Bob 的组", &[&amy]).await;
    let id = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "给 Bob 的组" })),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "teams": [team] })),
    )
    .await;
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        200
    );
    // 作者退出团队后，分享到这个团队的内容不再可见
    as_(
        &env,
        &amy,
        "DELETE",
        &format!("/teams/{team}/members/{}", amy.id),
        None,
    )
    .await;
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn attachments_hidden_shared_and_cleaned() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let dan = user(&env, "dan@example.com");
    let team = team_with(&env, &amy, "组", &[&bob]).await;
    let id = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "带附件" })),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();

    let up = upload_to_req(&env, &amy, &id, "说明.md", "# 背景\n需要导出".as_bytes()).await;
    assert_eq!(up.status, 201, "{}", up.text);
    let fid = up.data["id"].as_str().unwrap().to_string();
    // 别人的需求、不存在的需求不能挂附件
    assert_eq!(
        upload_to_req(&env, &dan, &id, "x.txt", b"x").await.status,
        404
    );

    // 不出现在「文件」列表与搜索里，但占作者的空间
    let files = as_(&env, &amy, "GET", "/files", None).await;
    assert!(files.data["items"].as_array().unwrap().is_empty());
    let found = as_(
        &env,
        &amy,
        "GET",
        &format!("/files?q={}", urlencode("说明")),
        None,
    )
    .await;
    assert!(found.data["items"].as_array().unwrap().is_empty());
    assert!(files.data["usage"]["used_bytes"].as_i64().unwrap() > 0);

    as_(
        &env,
        &amy,
        "PUT",
        &format!("/requirements/{id}/shares"),
        Some(json!({ "teams": [team] })),
    )
    .await;
    let g = as_(&env, &bob, "GET", &format!("/requirements/{id}"), None).await;
    let att = &g.data["attachments"][0];
    assert_eq!(att["name"], "说明.md");
    assert!(att.get("parent_id").is_none());
    // 读者拿到的是 24 小时内的签名地址，能直接下载
    let url = att["download_url"].as_str().unwrap();
    let exp: i64 = url
        .split("exp=")
        .nth(1)
        .unwrap()
        .split('&')
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    assert!(exp - now <= 25 * 3600, "读者链接有效期应不超过约 24 小时");
    let dl = env.client.get(env.url(url)).send().await.unwrap();
    assert_eq!(dl.status(), 200);
    assert_eq!(dl.text().await.unwrap(), "# 背景\n需要导出");
    // 读者不能经「文件」接口读取
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/files/{fid}"), None)
            .await
            .status,
        404
    );
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/files/{fid}/text"), None)
            .await
            .status,
        404
    );
    // 但能经需求接口读文本内容
    let t = as_(
        &env,
        &bob,
        "GET",
        &format!("/requirements/{id}/attachments/{fid}/text"),
        None,
    )
    .await;
    assert_eq!(t.status, 200, "{}", t.text);
    assert_eq!(t.data["text"], "# 背景\n需要导出");
    assert_eq!(
        as_(
            &env,
            &dan,
            "GET",
            &format!("/requirements/{id}/attachments/{fid}/text"),
            None
        )
        .await
        .status,
        404
    );
    // 读者不能删附件
    assert_eq!(
        as_(
            &env,
            &bob,
            "DELETE",
            &format!("/requirements/{id}/attachments/{fid}"),
            None
        )
        .await
        .status,
        403
    );

    // 列表里的附件数
    let list = as_(&env, &bob, "GET", "/requirements", None).await;
    assert_eq!(list.data["items"][0]["attachment_count"], 1);

    // 作者删除需求：附件记录与对象一并删除
    let key: String = {
        let c = env.st.db.get().unwrap();
        c.query_row("SELECT object_key FROM files WHERE id = ?", [&fid], |r| {
            r.get(0)
        })
        .unwrap()
    };
    let path = env.st.files.0.store.local_path(&key);
    assert!(path.exists());
    assert_eq!(
        as_(&env, &amy, "DELETE", &format!("/requirements/{id}"), None)
            .await
            .status,
        204
    );
    let left: i64 = {
        let c = env.st.db.get().unwrap();
        c.query_row("SELECT COUNT(*) FROM files WHERE id = ?", [&fid], |r| {
            r.get(0)
        })
        .unwrap()
    };
    assert_eq!(left, 0);
    for _ in 0..50 {
        if !path.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(!path.exists(), "对象文件应被删除");
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/requirements/{id}"), None)
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn delete_single_attachment_and_conflict() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let id = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "冲突" })),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let fid = upload_to_req(&env, &amy, &id, "a.txt", b"a").await.data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let d = as_(
        &env,
        &amy,
        "DELETE",
        &format!("/requirements/{id}/attachments/{fid}"),
        None,
    )
    .await;
    assert_eq!(d.status, 204);
    let g = as_(&env, &amy, "GET", &format!("/requirements/{id}"), None).await;
    assert!(g.data["attachments"].as_array().unwrap().is_empty());

    let p = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/requirements/{id}"),
        Some(json!({ "status": "open", "version": 1 })),
    )
    .await;
    assert_eq!(p.status, 200, "{}", p.text);
    assert_eq!(p.data["version"], 2);
    assert_eq!(p.data["status"], "open");
    let stale = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/requirements/{id}"),
        Some(json!({ "body": "旧稿", "version": 1 })),
    )
    .await;
    assert_eq!(stale.status, 409);
    assert_eq!(stale.data["error"]["code"], "version_conflict");
    assert_eq!(stale.data["current"]["version"], 2);

    let bad = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/requirements/{id}"),
        Some(json!({ "status": "nope" })),
    )
    .await;
    assert_eq!(bad.status, 400);
    let empty = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "  " })),
    )
    .await;
    assert_eq!(empty.status, 400);
}

#[tokio::test]
async fn teams_invite_and_owner_actions() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let team = team_with(&env, &amy, "A 组", &[&bob]).await;

    let list = as_(&env, &bob, "GET", "/teams", None).await;
    assert_eq!(list.data["items"][0]["member_count"], 2);
    let detail = as_(&env, &bob, "GET", &format!("/teams/{team}"), None).await;
    assert_eq!(detail.data["members"].as_array().unwrap().len(), 2);
    assert_eq!(detail.data["members"][0]["role"], "owner");

    // 成员不能改名、重置邀请码、移除别人、解散
    assert_eq!(
        as_(
            &env,
            &bob,
            "PATCH",
            &format!("/teams/{team}"),
            Some(json!({ "name": "x" }))
        )
        .await
        .status,
        403
    );
    assert_eq!(
        as_(
            &env,
            &bob,
            "POST",
            &format!("/teams/{team}/invite-code"),
            None
        )
        .await
        .status,
        403
    );
    assert_eq!(
        as_(
            &env,
            &bob,
            "DELETE",
            &format!("/teams/{team}/members/{}", amy.id),
            None
        )
        .await
        .status,
        403
    );
    assert_eq!(
        as_(&env, &bob, "DELETE", &format!("/teams/{team}"), None)
            .await
            .status,
        403
    );

    // 重置邀请码后旧码失效
    let old = as_(&env, &amy, "GET", &format!("/teams/{team}"), None)
        .await
        .data["invite_code"]
        .as_str()
        .unwrap()
        .to_string();
    let reset = as_(
        &env,
        &amy,
        "POST",
        &format!("/teams/{team}/invite-code"),
        None,
    )
    .await;
    assert_eq!(reset.status, 200);
    assert_ne!(reset.data["invite_code"], old.as_str());
    let cat = user(&env, "cat@example.com");
    let j = as_(
        &env,
        &cat,
        "POST",
        "/teams/join",
        Some(json!({ "code": old })),
    )
    .await;
    assert_eq!(j.status, 404);
    assert_eq!(j.data["error"]["code"], "invalid_code");

    // 改名
    let r = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/teams/{team}"),
        Some(json!({ "name": "B 组" })),
    )
    .await;
    assert_eq!(r.data["name"], "B 组");

    // 输错邀请码按账号限速（公开接口限速器 30 次 / 小时）
    let mut last = 0;
    for _ in 0..31 {
        last = as_(
            &env,
            &cat,
            "POST",
            "/teams/join",
            Some(json!({ "code": "WRONGCODE" })),
        )
        .await
        .status;
    }
    assert_eq!(last, 429);
}

#[tokio::test]
async fn read_scope_and_english_errors() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let ro = env.token_for(&amy.id, &["read"]);
    let r = env
        .req_as(
            Some(&ro),
            "POST",
            "/requirements",
            Some(json!({ "title": "x" })),
        )
        .await;
    assert_eq!(r.status, 403);
    assert_eq!(
        env.req_as(Some(&ro), "GET", "/requirements", None)
            .await
            .status,
        200
    );

    let r = env
        .req_with(
            "GET",
            "/requirements/nope",
            ReqOpts {
                token: Some(Some(&amy.tok)),
                headers: vec![("accept-language", "en".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 404);
    assert_eq!(r.data["error"]["message"], "Requirement not found.");
}
