//! 越权测试：一个用户用自己的令牌访问、修改、移动、删除、检索另一个用户的每一类资源，
//! 逐个接口覆盖（按 app.rs 中 build_app 的路由表），全部得到 404、空结果，或与「不存在的 id」完全相同的 400。
//! 每轮攻击前后对受害者的全部数据做快照比对，确认没有任何改动。两个方向各跑一遍。

mod common;
use common::*;
use serde_json::{Value, json};

/// 受害者的数据。
struct Victim {
    token: String,
    space: String,
    folder: String,
    note: String,
    clip_client_id: String,
    share_client_id: String,
    attachment: String,
    attachment_url: String,
    api_token_id: String,
    api_token: String,
    secret_word: String,
    secret_tag: String,
}

/// 攻击者自己的数据（用来构造「把自己的笔记挂到别人目录下」等请求）。
struct Attacker {
    token: String,
    space: String,
    note: String,
}

async fn post_as(env: &TestEnv, t: &str, p: &str, body: Value) -> Res {
    env.req_as(Some(t), "POST", p, Some(body)).await
}

async fn get_as(env: &TestEnv, t: &str, p: &str) -> Res {
    env.req_as(Some(t), "GET", p, None).await
}

async fn seed_victim(env: &TestEnv, uid: &str, tag: &str) -> Victim {
    let token = env.token_for(uid, &["read", "usage", "write"]);
    let secret_word = format!("绝密{tag}方案");
    let secret_tag = format!("secret-{tag}");
    let space = post_as(
        env,
        &token,
        "/spaces",
        json!({"name": format!("{tag} 的知识库")}),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let folder = post_as(
        env,
        &token,
        "/notes",
        json!({"kind": "folder", "title": "目录", "space_id": space, "status": "filed"}),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let clip_client_id = format!("shared-client-id-{tag}");
    let n = post_as(
        env,
        &token,
        "/notes",
        json!({"kind": "doc", "title": "受害者文档", "body_md": format!("正文 {secret_word}"),
               "tags": [secret_tag], "space_id": space, "parent_id": folder, "status": "filed",
               "client_id": clip_client_id}),
    )
    .await;
    assert_eq!(n.status, 201, "{}", n.text);
    let note = n.data["id"].as_str().unwrap().to_string();
    // 第二个子节点，供 reorder 用
    post_as(
        env,
        &token,
        "/notes",
        json!({"kind": "doc", "title": "第二篇", "space_id": space, "parent_id": folder, "status": "filed"}),
    )
    .await;
    let share_client_id = format!("shared-share-id-{tag}");
    let s = post_as(
        env,
        &token,
        "/share",
        json!({"text": format!("分享 {secret_word}"), "client_id": share_client_id}),
    )
    .await;
    assert_eq!(s.status, 201, "{}", s.text);
    let u = post_as(
        env,
        &token,
        &format!("/notes/{note}/usage"),
        json!({"project": "blog", "ref": "victim.md"}),
    )
    .await;
    assert_eq!(u.status, 201);
    let a = env
        .upload(&png(), "v.png", "image/png", Some(&note), Some(&token))
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    let attachment = a.data["id"].as_str().unwrap().to_string();
    let attachment_url = a.data["url"].as_str().unwrap().to_string();
    let p = env
        .req_with(
            "PUT",
            "/prefs/theme",
            ReqOpts {
                token: Some(Some(&token)),
                json: Some(json!({"schema": 1, "id": "v", "name": format!("{tag} 的模板"), "base": "paper"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(p.status, 200, "{}", p.text);
    let t = post_as(
        env,
        &token,
        "/me/tokens",
        json!({"name": "agent", "scopes": ["read", "usage"]}),
    )
    .await;
    assert_eq!(t.status, 201, "{}", t.text);
    Victim {
        token,
        space,
        folder,
        note,
        clip_client_id,
        share_client_id,
        attachment,
        attachment_url,
        api_token_id: t.data["id"].as_str().unwrap().to_string(),
        api_token: t.data["token"].as_str().unwrap().to_string(),
        secret_word,
        secret_tag,
    }
}

async fn seed_attacker(env: &TestEnv, uid: &str) -> Attacker {
    let token = env.token_for(uid, &["read", "usage", "write"]);
    let space = post_as(env, &token, "/spaces", json!({"name": "攻击者的知识库"}))
        .await
        .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let note = post_as(
        env,
        &token,
        "/notes",
        json!({"kind": "doc", "title": "攻击者笔记", "space_id": space, "status": "filed"}),
    )
    .await
    .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    Attacker { token, space, note }
}

/// 受害者全部可见数据的快照（附件签名 URL 去掉查询参数，避免跨整点时签名变化）。
async fn snapshot(env: &TestEnv, v: &Victim) -> Value {
    let t = &v.token;
    let mut notes = Vec::new();
    let list = get_as(env, t, "/notes?status=inbox,filed,archived,trash&limit=100")
        .await
        .data;
    for item in list["items"].as_array().unwrap() {
        let id = item["id"].as_str().unwrap();
        let mut n = get_as(env, t, &format!("/notes/{id}")).await.data;
        for a in n["attachments"].as_array_mut().unwrap() {
            let u = a["url"]
                .as_str()
                .unwrap()
                .split('?')
                .next()
                .unwrap()
                .to_string();
            a["url"] = json!(u);
        }
        notes.push(n);
    }
    json!({
        "notes": notes,
        "spaces": get_as(env, t, "/spaces").await.data,
        "tree": get_as(env, t, &format!("/spaces/{}/tree", v.space)).await.data,
        "tags": get_as(env, t, "/tags").await.data,
        "prefs": get_as(env, t, "/prefs").await.data["theme"],
        // last_used_at 会因测试本身使用令牌而变化，不参与比对
        "tokens": get_as(env, t, "/me/tokens")
            .await
            .data
            .as_array()
            .unwrap()
            .iter()
            .map(|x| json!([x["id"], x["name"], x["scopes"], x["expires_at"]]))
            .collect::<Vec<_>>(),
        "me": get_as(env, t, "/me").await.data,
    })
}

fn assert_404(r: &Res, what: &str) {
    assert_eq!(r.status, 404, "{what}：{}", r.text);
    assert_eq!(r.data["error"]["code"], "not_found", "{what}");
}

/// 与「完全不存在的 id」得到同样的响应（状态码与错误码）。
fn assert_same(r: &Res, fake: &Res, what: &str) {
    assert_eq!(
        (r.status, &r.data["error"]["code"]),
        (fake.status, &fake.data["error"]["code"]),
        "{what}：越权响应 {} 与不存在 id 的响应 {} 不同",
        r.text,
        fake.text
    );
    assert!(r.status >= 400, "{what} 应该失败");
}

const FAKE: &str = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";

async fn attack(env: &TestEnv, a: &Attacker, v: &Victim) {
    let t = a.token.as_str();
    let before = snapshot(env, v).await;

    // ---- GET /notes：列表、全文检索、各种过滤都看不到 ----
    // (查询, 是否必须为空)：带受害者独有关键词、标签、知识库、目录的查询必须为空；
    // 其余查询可能返回攻击者自己的笔记，但不能含受害者的
    for (q, must_be_empty) in [
        ("/notes".to_string(), false),
        ("/notes?status=inbox,filed,archived,trash".into(), false),
        (format!("/notes?q={}", urlencode(&v.secret_word)), true),
        (format!("/notes?q={}", urlencode("受害者文档")), false),
        (format!("/notes?q={}", urlencode("绝")), false),
        (format!("/notes?tag={}", urlencode(&v.secret_tag)), true),
        (format!("/notes?space_id={}", v.space), true),
        (format!("/notes?parent_id={}", v.folder), true),
        ("/notes?app=manual".into(), false),
        ("/notes?kind=folder".into(), false),
        ("/notes?since=2000-01-01T00:00:00Z".into(), false),
    ] {
        let r = get_as(env, t, &q).await;
        assert_eq!(r.status, 200, "{q}");
        let ids = ids(r.data["items"].as_array().unwrap());
        assert!(
            !ids.contains(&v.note) && !ids.contains(&v.folder),
            "{q} 泄露了别人的笔记：{ids:?}"
        );
        if must_be_empty {
            assert!(ids.is_empty(), "{q} 应该为空：{ids:?}");
        }
        // 返回的每一条都必须是攻击者自己能读到的
        for id in &ids {
            assert_eq!(get_as(env, t, &format!("/notes/{id}")).await.status, 200);
        }
    }

    // ---- GET /notes/:id ----
    assert_404(
        &get_as(env, t, &format!("/notes/{}", v.note)).await,
        "读取笔记",
    );
    assert_404(
        &get_as(env, t, &format!("/notes/{}", v.folder)).await,
        "读取目录",
    );

    // ---- PATCH /notes/:id（版本号正确也不行） ----
    let r = env
        .req_as(
            Some(t),
            "PATCH",
            &format!("/notes/{}", v.note),
            Some(json!({"version": 1, "title": "被改了", "status": "trash"})),
        )
        .await;
    assert_404(&r, "修改笔记");

    // ---- DELETE /notes/:id 与 ?purge=1 ----
    assert_404(
        &env.req_as(Some(t), "DELETE", &format!("/notes/{}", v.note), None)
            .await,
        "删除到回收站",
    );
    assert_404(
        &env.req_as(
            Some(t),
            "DELETE",
            &format!("/notes/{}?purge=1", v.note),
            None,
        )
        .await,
        "彻底删除",
    );

    // ---- POST /notes/:id/move ----
    assert_404(
        &post_as(
            env,
            t,
            &format!("/notes/{}/move", v.note),
            json!({"space_id": a.space, "parent_id": null}),
        )
        .await,
        "移动别人的笔记到自己的知识库",
    );
    assert_404(
        &post_as(
            env,
            t,
            &format!("/notes/{}/move", v.note),
            json!({"space_id": null, "parent_id": null}),
        )
        .await,
        "把别人的笔记移出知识库",
    );
    // 把自己的笔记放进别人的知识库 / 目录：与不存在的 id 同样的 400
    let r = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": v.space}),
    )
    .await;
    let f = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": FAKE}),
    )
    .await;
    assert_same(&r, &f, "移到别人的知识库");
    let r = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": a.space, "parent_id": v.folder}),
    )
    .await;
    let f = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": a.space, "parent_id": FAKE}),
    )
    .await;
    assert_same(&r, &f, "挂到别人的目录下");
    let r = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": v.space, "parent_id": v.folder}),
    )
    .await;
    let f = post_as(
        env,
        t,
        &format!("/notes/{}/move", a.note),
        json!({"space_id": FAKE, "parent_id": FAKE}),
    )
    .await;
    assert_same(&r, &f, "挂到别人的知识库和目录下");

    // ---- POST /notes：在别人的知识库/目录下新建；同一个 client_id 不会拿到别人的笔记 ----
    let r = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "x", "space_id": v.space}),
    )
    .await;
    let f = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "x", "space_id": FAKE}),
    )
    .await;
    assert_same(&r, &f, "新建到别人的知识库");
    let r = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "x", "parent_id": v.folder}),
    )
    .await;
    let f = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "x", "parent_id": FAKE}),
    )
    .await;
    assert_same(&r, &f, "新建到别人的目录（只给 parent_id）");
    let r = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "x", "space_id": a.space, "parent_id": v.folder}),
    )
    .await;
    assert_same(&r, &f, "新建到别人的目录（自己的知识库 + 别人的目录）");
    let r = post_as(
        env,
        t,
        "/notes",
        json!({"kind": "memo", "body_md": "攻击者自己的", "client_id": v.clip_client_id}),
    )
    .await;
    assert_eq!(
        r.status, 201,
        "相同 client_id 应为攻击者新建自己的笔记：{}",
        r.text
    );
    assert_ne!(r.data["id"], json!(v.note));
    assert_eq!(r.data["body_md"], "攻击者自己的");

    // ---- POST /notes/:id/usage ----
    assert_404(
        &post_as(
            env,
            t,
            &format!("/notes/{}/usage", v.note),
            json!({"project": "x", "ref": "y"}),
        )
        .await,
        "登记用途",
    );
    // ---- POST /notes/:id/enrich ----
    assert_404(
        &post_as(env, t, &format!("/notes/{}/enrich", v.note), json!({})).await,
        "补全来源",
    );
    // ---- POST /notes/:id/classify ----
    assert_404(
        &post_as(env, t, &format!("/notes/{}/classify", v.note), json!({})).await,
        "分类建议",
    );

    // ---- 知识库 ----
    let r = get_as(env, t, "/spaces").await;
    assert!(
        !ids(r.data.as_array().unwrap()).contains(&v.space),
        "知识库列表泄露"
    );
    assert_404(
        &env.req_as(
            Some(t),
            "PATCH",
            &format!("/spaces/{}", v.space),
            Some(json!({"name": "改名"})),
        )
        .await,
        "修改知识库",
    );
    assert_404(
        &env.req_as(Some(t), "DELETE", &format!("/spaces/{}", v.space), None)
            .await,
        "删除知识库",
    );
    assert_404(
        &get_as(env, t, &format!("/spaces/{}/tree", v.space)).await,
        "读取文档树",
    );
    assert_404(
        &post_as(
            env,
            t,
            &format!("/spaces/{}/reorder", v.space),
            json!({"parent_id": v.folder, "ids": [v.note]}),
        )
        .await,
        "调整别人知识库的顺序",
    );
    // 在自己的知识库里 reorder 别人的节点 / 用别人的目录当父节点
    let r = post_as(
        env,
        t,
        &format!("/spaces/{}/reorder", a.space),
        json!({"parent_id": null, "ids": [v.note]}),
    )
    .await;
    let f = post_as(
        env,
        t,
        &format!("/spaces/{}/reorder", a.space),
        json!({"parent_id": null, "ids": [FAKE]}),
    )
    .await;
    assert_same(&r, &f, "reorder 别人的节点");
    let r = post_as(
        env,
        t,
        &format!("/spaces/{}/reorder", a.space),
        json!({"parent_id": v.folder, "ids": []}),
    )
    .await;
    let f = post_as(
        env,
        t,
        &format!("/spaces/{}/reorder", a.space),
        json!({"parent_id": FAKE, "ids": []}),
    )
    .await;
    assert_same(&r, &f, "reorder 用别人的目录作父节点");

    // ---- 标签 ----
    let tags = get_as(env, t, "/tags").await.data;
    assert!(
        !tags
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x["name"] == json!(v.secret_tag)),
        "标签泄露：{tags}"
    );

    // ---- 分享：相同 client_id 新建自己的 ----
    let r = post_as(
        env,
        t,
        "/share",
        json!({"text": "攻击者分享", "client_id": v.share_client_id}),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.text);
    assert!(!r.data["body_md"].as_str().unwrap().contains(&v.secret_word));

    // ---- 站点收藏同步：用受害者的标题提交，只会进攻击者自己的知识库 ----
    let r = post_as(
        env,
        t,
        "/import/collection",
        json!({"app": "xhs", "items": [{
            "item_id": "aaaaaaaaaaaaaaaaaaaaaaaa", "title": v.secret_word,
            "url": "https://www.xiaohongshu.com/explore/aaaaaaaaaaaaaaaaaaaaaaaa", "albums": ["目录"]
        }]}),
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["matched_legacy"].as_u64()
        ),
        (Some(1), Some(0))
    );
    assert_ne!(r.data["space_id"], json!(v.space));

    // ---- 附件 ----
    let up = env
        .upload(&png(), "a.png", "image/png", Some(&v.note), Some(t))
        .await;
    assert_404(&up, "上传附件挂到别人的笔记");
    // 相同内容（磁盘去重）得到自己的新记录
    let up = env
        .upload(&png(), "a.png", "image/png", None, Some(t))
        .await;
    assert_eq!(up.status, 201);
    assert_ne!(
        up.data["id"],
        json!(v.attachment),
        "去重不能交出别人的附件记录"
    );
    // 用自己的令牌读别人的附件（无签名）
    assert_404(
        &get_as(env, t, &format!("/attachments/{}", v.attachment)).await,
        "下载别人的附件",
    );
    // 把别人附件的签名参数套到自己的附件 id 上 / 自己附件的签名套到别人的 id 上：签名无效 → 需要令牌 → 404
    let v_query = v.attachment_url.split('?').nth(1).unwrap().to_string();
    let a_query = up.data["url"]
        .as_str()
        .unwrap()
        .split('?')
        .nth(1)
        .unwrap()
        .to_string();
    let mine = up.data["id"].as_str().unwrap();
    assert_404(
        &get_as(env, t, &format!("/attachments/{}?{a_query}", v.attachment)).await,
        "用自己的签名读别人的附件",
    );
    let r = env
        .req_as(None, "GET", &format!("/attachments/{mine}?{v_query}"), None)
        .await;
    assert_eq!(r.status, 401, "别人的签名不能用于其他附件");

    // ---- 个人模板 ----
    let p = get_as(env, t, "/prefs").await.data;
    assert_ne!(
        p["theme"]["name"], before["prefs"]["name"],
        "读到了别人的个人模板：{p}"
    );
    let r = env
        .req_with(
            "PUT",
            "/prefs/theme",
            ReqOpts {
                token: Some(Some(t)),
                json: Some(json!({"schema": 1, "id": "a", "name": "攻击者", "base": "soft"})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 200);

    // ---- 当前用户与令牌 ----
    let me = get_as(env, t, "/me").await.data;
    assert_ne!(me["id"], before["me"]["id"]);
    let toks = get_as(env, t, "/me/tokens").await.data;
    assert!(
        !ids(toks.as_array().unwrap()).contains(&v.api_token_id),
        "令牌列表泄露"
    );
    assert_404(
        &env.req_as(
            Some(t),
            "DELETE",
            &format!("/me/tokens/{}", v.api_token_id),
            None,
        )
        .await,
        "吊销别人的令牌",
    );
    assert_eq!(
        get_as(env, &v.api_token, "/notes").await.status,
        200,
        "别人的令牌应仍然有效"
    );

    // ---- 管理接口：普通用户一律 403 ----
    for (m, p) in [
        ("GET", "/admin/users"),
        ("GET", "/admin/invites"),
        ("POST", "/admin/invites"),
        ("GET", "/admin/settings"),
        ("PUT", "/admin/settings"),
        ("GET", "/classifier/providers"),
        ("PUT", "/theme/site"),
        ("DELETE", "/theme/site"),
    ] {
        let r = env.req_as(Some(t), m, p, Some(json!({}))).await;
        assert_eq!(r.status, 403, "{m} {p}：{}", r.text);
    }
    let r = env
        .req_as(
            Some(t),
            "PATCH",
            &format!("/admin/users/{}", before["me"]["id"].as_str().unwrap()),
            Some(json!({"status": "disabled"})),
        )
        .await;
    assert_eq!(r.status, 403);
    let r = env
        .req_as(Some(t), "DELETE", &format!("/admin/invites/{FAKE}"), None)
        .await;
    assert_eq!(r.status, 403);

    // ---- 攻击者登出不影响别人 ----
    let extra = env.token_for(me["id"].as_str().unwrap(), &["read"]);
    assert_eq!(
        env.req_as(Some(&extra), "POST", "/auth/logout", None)
            .await
            .status,
        204
    );
    assert_eq!(get_as(env, &v.token, "/notes").await.status, 200);

    // ---- 受害者数据完全没变 ----
    let after = snapshot(env, v).await;
    assert_eq!(before, after, "受害者的数据被改动了");
}

#[tokio::test]
async fn cross_user_access_is_denied_both_directions() {
    let env = TestEnv::new(Opts::default()).await;
    let b_uid = env.create_user("bob@example.com", "member");
    let c_uid = env.create_user("carol@example.com", "member");

    // B 是受害者，C 攻击 B
    let vb = seed_victim(&env, &b_uid, "乙").await;
    let ac = seed_attacker(&env, &c_uid).await;
    attack(&env, &ac, &vb).await;

    // 反过来：C 是受害者，B 攻击 C
    let vc = seed_victim(&env, &c_uid, "丙").await;
    let ab = seed_attacker(&env, &b_uid).await;
    attack(&env, &ab, &vc).await;

    // 受害者自己仍能正常检索到自己的内容（证明上面的「空结果」不是检索本身坏了）
    let hits = get_as(
        &env,
        &vb.token,
        &format!("/notes?q={}", urlencode(&vb.secret_word)),
    )
    .await
    .data;
    assert!(ids(hits["items"].as_array().unwrap()).contains(&vb.note));
    let hits = get_as(
        &env,
        &vc.token,
        &format!("/notes?tag={}", urlencode(&vc.secret_tag)),
    )
    .await
    .data;
    assert!(ids(hits["items"].as_array().unwrap()).contains(&vc.note));
    // 签名 URL 本身对受害者有效（不带令牌）
    let r = env.req_as(None, "GET", &vb.attachment_url, None).await;
    assert_eq!(r.status, 200);
}

/// 管理员也只能看到自己的数据：admin scope 不等于能读别人的笔记。
#[tokio::test]
async fn admin_cannot_read_member_data() {
    let env = TestEnv::new(Opts::default()).await;
    let b_uid = env.create_user("bob@example.com", "member");
    let vb = seed_victim(&env, &b_uid, "乙").await;
    let admin = env.token(&["admin"]);
    let attacker = Attacker {
        token: admin.clone(),
        space: post_as(&env, &admin, "/spaces", json!({"name": "管理员的"}))
            .await
            .data["id"]
            .as_str()
            .unwrap()
            .to_string(),
        note: post_as(
            &env,
            &admin,
            "/notes",
            json!({"kind": "memo", "body_md": "管理员"}),
        )
        .await
        .data["id"]
            .as_str()
            .unwrap()
            .to_string(),
    };
    // 复用越权矩阵里的数据接口部分：管理员读写别人的笔记同样 404
    assert_404(
        &get_as(&env, &admin, &format!("/notes/{}", vb.note)).await,
        "管理员读别人的笔记",
    );
    assert_404(
        &get_as(&env, &admin, &format!("/spaces/{}/tree", vb.space)).await,
        "管理员读别人的文档树",
    );
    let r = get_as(
        &env,
        &admin,
        &format!("/notes?q={}", urlencode(&vb.secret_word)),
    )
    .await;
    assert!(r.data["items"].as_array().unwrap().is_empty());
    assert_404(
        &get_as(&env, &admin, &format!("/attachments/{}", vb.attachment)).await,
        "管理员下载别人的附件",
    );
    let _ = attacker;
}

/// 磁盘文件按内容哈希跨用户共用：一个用户彻底删除笔记时，别人仍引用的文件不能被删。
#[tokio::test]
async fn purge_keeps_file_shared_with_other_user() {
    let env = TestEnv::new(Opts::default()).await;
    let b = env.create_user("bob@example.com", "member");
    let tb = env.token_for(&b, &["read", "write"]);
    let ta = env.token(&["read", "write"]);
    let na = post_as(&env, &ta, "/notes", json!({"kind": "memo", "body_md": "a"}))
        .await
        .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let nb = post_as(&env, &tb, "/notes", json!({"kind": "memo", "body_md": "b"}))
        .await
        .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let ua = env
        .upload(&png(), "a.png", "image/png", Some(&na), Some(&ta))
        .await;
    let ub = env
        .upload(&png(), "b.png", "image/png", Some(&nb), Some(&tb))
        .await;
    assert_ne!(ua.data["id"], ub.data["id"]);
    let file = note_server::attachments::attachment_path(
        env.dir.path(),
        &note_server::attachments::sha256_hex(&png()),
    );
    assert!(file.exists());
    let r = env
        .req_as(Some(&ta), "DELETE", &format!("/notes/{na}?purge=1"), None)
        .await;
    assert_eq!(r.status, 204);
    assert!(file.exists(), "B 仍在引用，文件不能删");
    let r = get_as(
        &env,
        &tb,
        &format!("/attachments/{}", ub.data["id"].as_str().unwrap()),
    )
    .await;
    assert_eq!(r.status, 200);
    // B 也删除后，文件才被清理
    env.req_as(Some(&tb), "DELETE", &format!("/notes/{nb}?purge=1"), None)
        .await;
    assert!(!file.exists());
}
