//! 通用分享与密钥箱：明文权限、加密落库、访问日志、个人 / 团队分享、公网链接（有效期、访问码、次数、撤销）、
//! 笔记与文件的只读视图、密钥文件的启动检查。测试里的「密码」都是一眼能看出来的假值。

mod common;
use common::*;
use serde_json::{Value, json};

const RW: &[&str] = &["read", "usage", "write"];
const FAKE_SECRET: &str = "example-password-not-real";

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

async fn session(env: &TestEnv, email: &str) -> String {
    let r = env.login(email, PASSWORD).await;
    assert_eq!(r.status, 200, "{}", r.text);
    r.data["token"].as_str().unwrap().to_string()
}

async fn team_with(env: &TestEnv, owner: &Who, name: &str, members: &[&Who]) -> String {
    let t = as_(env, owner, "POST", "/teams", Some(json!({ "name": name }))).await;
    assert_eq!(t.status, 201, "{}", t.text);
    let code = t.data["invite_code"].as_str().unwrap().to_string();
    for m in members {
        let j = as_(env, m, "POST", "/teams/join", Some(json!({ "code": code }))).await;
        assert_eq!(j.status, 200, "{}", j.text);
    }
    t.data["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn vault_encryption_reveal_permissions_and_sharing() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");

    let r = as_(
        &env,
        &amy,
        "POST",
        "/vault",
        Some(json!({
            "kind": "login", "title": "测试站点", "url": "https://example.com",
            "username": "amy", "secret": FAKE_SECRET, "notes": "备注也是机密",
        })),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    assert_eq!(r.data["has_secret"], true);
    assert!(r.data.get("secret").is_none(), "详情不带明文");
    assert!(!r.text.contains(FAKE_SECRET));

    // 落库是密文
    {
        let c = env.st.db.get().unwrap();
        let (s, n): (Vec<u8>, Vec<u8>) = c
            .query_row(
                "SELECT secret_enc, notes_enc FROM vault_items WHERE id = ?",
                [&id],
                |x| Ok((x.get(0)?, x.get(1)?)),
            )
            .unwrap();
        assert!(!String::from_utf8_lossy(&s).contains(FAKE_SECRET));
        assert!(!String::from_utf8_lossy(&n).contains("机密"));
    }

    let list = as_(&env, &amy, "GET", "/vault", None).await;
    assert_eq!(list.data["items"][0]["title"], "测试站点");
    assert!(!list.text.contains(FAKE_SECRET));

    let reveal = format!("/vault/{id}/reveal");
    // 普通 API 令牌（含 write）不能取明文
    let r = as_(&env, &amy, "POST", &reveal, None).await;
    assert_eq!(r.status, 403, "{}", r.text);
    // admin 也不隐含 secrets
    let admin_tok = env.token(&["read", "admin"]);
    let r = env.req_as(Some(&admin_tok), "POST", &reveal, None).await;
    assert_eq!(r.status, 403, "admin scope 不能取明文：{}", r.text);
    let own_admin = env.token_for(&amy.id, &["read", "admin"]);
    let r = env.req_as(Some(&own_admin), "POST", &reveal, None).await;
    assert_eq!(r.status, 403, "admin scope 不能取明文：{}", r.text);
    // 单独授予 secrets 的令牌可以
    let sec = env.token_for(&amy.id, &["read", "secrets"]);
    let r = env.req_as(Some(&sec), "POST", &reveal, None).await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["secret"], FAKE_SECRET);
    assert_eq!(r.data["notes"], "备注也是机密");
    assert_eq!(r.header("cache-control").as_deref(), Some("no-store"));
    // 网页登录会话可以
    let web = session(&env, "amy@example.com").await;
    let r = env.req_as(Some(&web), "POST", &reveal, None).await;
    assert_eq!(r.status, 200, "{}", r.text);

    // 修改：不传 secret 保持不变；传空串清空 notes
    let p = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/vault/{id}"),
        Some(json!({ "title": "测试站点 2", "notes": "", "version": 1 })),
    )
    .await;
    assert_eq!(p.status, 200, "{}", p.text);
    assert_eq!(p.data["has_secret"], true);
    assert_eq!(p.data["has_notes"], false);
    let r = env.req_as(Some(&sec), "POST", &reveal, None).await;
    assert_eq!(r.data["secret"], FAKE_SECRET);
    assert_eq!(r.data["notes"], Value::Null);
    // 旧版本号冲突
    let p = as_(
        &env,
        &amy,
        "PATCH",
        &format!("/vault/{id}"),
        Some(json!({ "title": "x", "version": 1 })),
    )
    .await;
    assert_eq!(p.status, 409, "{}", p.text);

    // 未分享：bob 看不到
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/vault/{id}"), None)
            .await
            .status,
        404
    );
    let bob_web = session(&env, "bob@example.com").await;
    assert_eq!(
        env.req_as(Some(&bob_web), "POST", &reveal, None)
            .await
            .status,
        404
    );

    // 分享给团队后 bob 只读、可取明文
    let team = team_with(&env, &amy, "运维组", &[&bob]).await;
    let s = as_(
        &env,
        &amy,
        "PUT",
        &format!("/shares/vault/{id}"),
        Some(json!({ "teams": [team] })),
    )
    .await;
    assert_eq!(s.status, 200, "{}", s.text);
    let g = as_(&env, &bob, "GET", &format!("/vault/{id}"), None).await;
    assert_eq!(g.status, 200, "{}", g.text);
    assert_eq!(g.data["mine"], false);
    assert_eq!(g.data["via"]["teams"][0]["name"], "运维组");
    assert_eq!(
        as_(
            &env,
            &bob,
            "PATCH",
            &format!("/vault/{id}"),
            Some(json!({ "title": "改" }))
        )
        .await
        .status,
        403
    );
    assert_eq!(
        as_(&env, &bob, "DELETE", &format!("/vault/{id}"), None)
            .await
            .status,
        403
    );
    let r = env.req_as(Some(&bob_web), "POST", &reveal, None).await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["secret"], FAKE_SECRET);
    let shared = as_(&env, &bob, "GET", "/vault?scope=shared", None).await;
    assert_eq!(ids(shared.data["items"].as_array().unwrap()), [id.as_str()]);
    let with_me = as_(&env, &bob, "GET", "/shares/with-me", None).await;
    assert_eq!(with_me.data["items"][0]["type"], "vault");

    // 访问日志：所有者能看到 bob 看过；bob 看不到日志
    let log = as_(&env, &amy, "GET", &format!("/vault/{id}/access-log"), None).await;
    assert_eq!(log.status, 200, "{}", log.text);
    let items = log.data["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert_eq!(items[0]["viewer"]["name"], "bob");
    assert_eq!(items[0]["via"], "web");
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/vault/{id}/access-log"), None)
            .await
            .status,
        403
    );

    // bob 退出团队后立即看不到
    let left = as_(
        &env,
        &bob,
        "DELETE",
        &format!("/teams/{team}/members/{}", bob.id),
        None,
    )
    .await;
    assert_eq!(left.status, 204, "{}", left.text);
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/vault/{id}"), None)
            .await
            .status,
        404
    );

    // 删除后分享和日志一并清理
    assert_eq!(
        as_(&env, &amy, "DELETE", &format!("/vault/{id}"), None)
            .await
            .status,
        204
    );
    let c = env.st.db.get().unwrap();
    let n: i64 = c
        .query_row("SELECT (SELECT count(*) FROM shares WHERE res_id = ?1) + (SELECT count(*) FROM vault_access_log WHERE item_id = ?1)", [&id], |x| x.get(0))
        .unwrap();
    assert_eq!(n, 0);
}

#[tokio::test]
async fn public_links_expiry_code_views_and_revoke() {
    let env = TestEnv::new(Opts {
        public_url: Some("https://notes.example.com/note/".into()),
        ..Default::default()
    })
    .await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");

    let v = as_(
        &env,
        &amy,
        "POST",
        "/vault",
        Some(json!({ "title": "临时 Key", "kind": "api_key", "secret": FAKE_SECRET })),
    )
    .await;
    let vid = v.data["id"].as_str().unwrap().to_string();

    // 密钥箱必须设有效期
    let r = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/vault/{vid}/links"),
        Some(json!({})),
    )
    .await;
    assert_eq!(r.status, 400, "{}", r.text);
    let r = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/vault/{vid}/links"),
        Some(json!({ "expires_in_hours": 24 * 31 })),
    )
    .await;
    assert_eq!(r.status, 400, "最长 30 天：{}", r.text);
    // 别人不能给我的条目建链接
    let r = as_(
        &env,
        &bob,
        "POST",
        &format!("/shares/vault/{vid}/links"),
        Some(json!({ "expires_in_hours": 1 })),
    )
    .await;
    assert_eq!(r.status, 404, "{}", r.text);

    let l = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/vault/{vid}/links"),
        Some(json!({ "expires_in_hours": 1, "code": "abcd", "max_views": 1 })),
    )
    .await;
    assert_eq!(l.status, 201, "{}", l.text);
    let token = l.data["token"].as_str().unwrap().to_string();
    assert_eq!(
        l.data["url"].as_str().unwrap(),
        format!("https://notes.example.com/note/#/s/{token}")
    );
    assert_eq!(l.data["has_code"], true);
    assert_eq!(l.data["state"], "active");
    {
        let c = env.st.db.get().unwrap();
        let raw: i64 = c
            .query_row(
                "SELECT count(*) FROM shares WHERE token_hash = ?",
                [&token],
                |x| x.get(0),
            )
            .unwrap();
        assert_eq!(raw, 0, "库里不存令牌明文");
    }

    // 概况：设了访问码时不露标题，也不计次数
    let p = env
        .public_post("/public/share/peek", json!({ "token": token }))
        .await;
    assert_eq!(p.status, 200, "{}", p.text);
    assert_eq!(p.data["type"], "vault");
    assert_eq!(p.data["needs_code"], true);
    assert_eq!(p.data["title"], Value::Null);
    assert_eq!(p.data["views_left"], 1);
    assert_eq!(p.header("cache-control").as_deref(), Some("no-store"));
    assert_eq!(p.header("referrer-policy").as_deref(), Some("no-referrer"));
    let p = env
        .public_post("/public/share/peek", json!({ "token": token }))
        .await;
    assert_eq!(p.data["views_left"], 1);

    let o = env
        .public_post("/public/share/open", json!({ "token": token }))
        .await;
    assert_eq!(
        (o.status, o.data["error"]["code"].as_str()),
        (401, Some("code_required"))
    );
    let o = env
        .public_post(
            "/public/share/open",
            json!({ "token": token, "code": "wrong" }),
        )
        .await;
    assert_eq!(
        (o.status, o.data["error"]["code"].as_str()),
        (403, Some("code_wrong"))
    );
    assert_eq!(o.data["attempts_left"], 9);
    let o = env
        .public_post(
            "/public/share/open",
            json!({ "token": token, "code": "abcd" }),
        )
        .await;
    assert_eq!(o.status, 200, "{}", o.text);
    assert_eq!(o.data["content"]["secret"], FAKE_SECRET);
    assert_eq!(o.data["content"]["title"], "临时 Key");
    assert_eq!(o.data["views_left"], 0);
    let o = env
        .public_post(
            "/public/share/open",
            json!({ "token": token, "code": "abcd" }),
        )
        .await;
    assert_eq!(
        (o.status, o.data["error"]["code"].as_str()),
        (410, Some("link_used_up"))
    );
    // 公网查看也记进访问日志
    let log = as_(&env, &amy, "GET", &format!("/vault/{vid}/access-log"), None).await;
    assert_eq!(log.data["items"][0]["via"], "public");
    assert_eq!(log.data["items"][0]["viewer"], Value::Null);

    // 访问码错 10 次锁定
    let l = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/vault/{vid}/links"),
        Some(json!({ "expires_in_hours": 1, "code": "right-code" })),
    )
    .await;
    let t2 = l.data["token"].as_str().unwrap().to_string();
    for _ in 0..9 {
        let o = env
            .public_post("/public/share/open", json!({ "token": t2, "code": "nope" }))
            .await;
        assert_eq!(o.status, 403, "{}", o.text);
    }
    let o = env
        .public_post("/public/share/open", json!({ "token": t2, "code": "nope" }))
        .await;
    assert_eq!(
        (o.status, o.data["error"]["code"].as_str()),
        (410, Some("link_locked"))
    );
    let o = env
        .public_post(
            "/public/share/open",
            json!({ "token": t2, "code": "right-code" }),
        )
        .await;
    assert_eq!(o.data["error"]["code"], "link_locked");

    // 需求：可以不设有效期；撤销后失效
    let rq = as_(
        &env,
        &amy,
        "POST",
        "/requirements",
        Some(json!({ "title": "公开需求", "body": "正文" })),
    )
    .await;
    let rid = rq.data["id"].as_str().unwrap().to_string();
    let l = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/req/{rid}/links"),
        Some(json!({})),
    )
    .await;
    assert_eq!(l.status, 201, "{}", l.text);
    assert_eq!(l.data["expires_at"], Value::Null);
    let t3 = l.data["token"].as_str().unwrap().to_string();
    let lid = l.data["id"].as_str().unwrap().to_string();
    for _ in 0..2 {
        let o = env
            .public_post("/public/share/open", json!({ "token": t3 }))
            .await;
        assert_eq!(o.status, 200, "{}", o.text);
        assert_eq!(o.data["content"]["body"], "正文");
        assert!(o.data["content"].get("shares").is_none());
    }
    let sh = as_(&env, &amy, "GET", &format!("/shares/req/{rid}"), None).await;
    assert_eq!(sh.data["links"][0]["view_count"], 2);
    assert_eq!(
        sh.data["links"][0]["token"],
        t3.as_str(),
        "所有者可以再次复制"
    );
    assert_eq!(
        as_(&env, &bob, "DELETE", &format!("/shares/links/{lid}"), None)
            .await
            .status,
        404
    );
    assert_eq!(
        as_(&env, &amy, "DELETE", &format!("/shares/links/{lid}"), None)
            .await
            .status,
        204
    );
    let o = env
        .public_post("/public/share/open", json!({ "token": t3 }))
        .await;
    assert_eq!(
        (o.status, o.data["error"]["code"].as_str()),
        (410, Some("link_revoked"))
    );
    let o = env
        .public_post("/public/share/open", json!({ "token": "no-such-token" }))
        .await;
    assert_eq!(o.status, 404);

    // 我的分享总览
    let mine = as_(&env, &amy, "GET", "/shares/mine", None).await;
    assert_eq!(mine.status, 200, "{}", mine.text);
    assert!(
        mine.data["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i["type"] != "req"),
        "撤销后不再列出"
    );
}

#[tokio::test]
async fn notes_and_files_share_read_only() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let bob = user(&env, "bob@example.com");
    let dan = user(&env, "dan@example.com");
    let team = team_with(&env, &amy, "读书会", &[&bob]).await;

    let n = as_(
        &env,
        &amy,
        "POST",
        "/notes",
        Some(json!({ "kind": "memo", "title": "读书笔记", "body_md": "第一章要点" })),
    )
    .await;
    assert_eq!(n.status, 201, "{}", n.text);
    let nid = n.data["id"].as_str().unwrap().to_string();

    assert_eq!(
        as_(&env, &bob, "GET", &format!("/shares/view/note/{nid}"), None)
            .await
            .status,
        404
    );
    let s = as_(
        &env,
        &amy,
        "PUT",
        &format!("/shares/note/{nid}"),
        Some(json!({ "users": [bob.id] })),
    )
    .await;
    assert_eq!(s.status, 200, "{}", s.text);
    assert_eq!(s.data["users"][0]["active"], true);
    // 不同团队的人不能直接分享
    let s = as_(
        &env,
        &amy,
        "PUT",
        &format!("/shares/note/{nid}"),
        Some(json!({ "users": [dan.id] })),
    )
    .await;
    assert_eq!(s.status, 400, "{}", s.text);
    let s = as_(
        &env,
        &amy,
        "PUT",
        &format!("/shares/note/{nid}"),
        Some(json!({ "teams": [team] })),
    )
    .await;
    assert_eq!(s.status, 200, "{}", s.text);

    let v = as_(&env, &bob, "GET", &format!("/shares/view/note/{nid}"), None).await;
    assert_eq!(v.status, 200, "{}", v.text);
    assert_eq!(v.data["body_md"], "第一章要点");
    assert_eq!(v.data["mine"], false);
    assert!(v.data.get("usages").is_none());
    assert_eq!(
        as_(&env, &dan, "GET", &format!("/shares/view/note/{nid}"), None)
            .await
            .status,
        404
    );
    // 读者不能通过笔记接口读写
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/notes/{nid}"), None)
            .await
            .status,
        404
    );

    // 文件
    let up = env
        .req_with(
            "POST",
            "/files/upload?name=readme.txt",
            ReqOpts {
                token: Some(Some(&amy.tok)),
                body: Some(b"hello file".to_vec()),
                headers: vec![("content-type", "text/plain".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(up.status, 201, "{}", up.text);
    let fid = up.data["id"].as_str().unwrap().to_string();
    let l = as_(
        &env,
        &amy,
        "POST",
        &format!("/shares/file/{fid}/links"),
        Some(json!({ "expires_in_hours": 2 })),
    )
    .await;
    assert_eq!(l.status, 201, "{}", l.text);
    let o = env
        .public_post("/public/share/open", json!({ "token": l.data["token"] }))
        .await;
    assert_eq!(o.status, 200, "{}", o.text);
    assert_eq!(o.data["content"]["name"], "readme.txt");
    assert!(o.data["content"].get("parent_id").is_none());
    let url = o.data["content"]["download_url"]
        .as_str()
        .unwrap()
        .to_string();
    let d = env.client.get(env.url(&url)).send().await.unwrap();
    assert_eq!(d.status(), 200);
    assert_eq!(d.text().await.unwrap(), "hello file");

    let with_me = as_(&env, &bob, "GET", "/shares/with-me?type=note", None).await;
    assert_eq!(with_me.data["items"][0]["id"], nid.as_str());

    // 删进回收站后不可见
    assert_eq!(
        as_(&env, &amy, "DELETE", &format!("/notes/{nid}"), None)
            .await
            .status,
        200
    );
    assert_eq!(
        as_(&env, &bob, "GET", &format!("/shares/view/note/{nid}"), None)
            .await
            .status,
        404
    );
}

#[test]
fn vault_key_must_match_existing_data() {
    let dir = tempfile::tempdir().unwrap();
    let db = note_server::db::Db::open(&dir.path().join("note.db"), 1).unwrap();
    let c = db.get().unwrap();
    let key = dir.path().join("vault-key");
    note_server::vaultkey::load(&key, &c).unwrap();
    assert!(key.exists());
    // 同一把钥匙可以再次加载
    note_server::vaultkey::load(&key, &c).unwrap();
    // 钥匙文件丢了：库里已有校验值，拒绝启动，不重新生成
    let missing = dir.path().join("other-key");
    let e = note_server::vaultkey::load(&missing, &c).unwrap_err();
    assert!(e.contains("不存在"), "{e}");
    assert!(!missing.exists());
    // 换了一把钥匙：拒绝启动
    note_server::vaultkey::generate_key_file(&missing).unwrap();
    let e = note_server::vaultkey::load(&missing, &c).unwrap_err();
    assert!(e.contains("不匹配"), "{e}");
}

#[tokio::test]
async fn secrets_scope_is_granted_only_by_session_or_secrets_token() {
    let env = TestEnv::new(Opts::default()).await;
    let amy = user(&env, "amy@example.com");
    let body = json!({ "name": "agent", "scopes": ["read", "secrets"] });
    // 普通 API 令牌、带 admin 的令牌都签不出 secrets
    let r = as_(&env, &amy, "POST", "/me/tokens", Some(body.clone())).await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("invalid_scope")),
        "{}",
        r.text
    );
    let admin_tok = env.token(&["read", "write", "admin"]);
    let r = env
        .req_as(Some(&admin_tok), "POST", "/me/tokens", Some(body.clone()))
        .await;
    assert_eq!(r.status, 400, "admin 令牌不能签出 secrets：{}", r.text);
    // 网页会话可以
    let web = session(&env, "amy@example.com").await;
    let r = env
        .req_as(Some(&web), "POST", "/me/tokens", Some(body))
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    assert_eq!(r.data["scopes"], json!(["read", "secrets"]));
}
