//! 笔记、检索、知识库、文档树（对应 Node 版 tokenize.test.ts 与 notes.test.ts），以及新增的批量排序接口。

mod common;
use common::*;
use serde_json::{Value, json};
use std::collections::HashSet;

#[tokio::test]
async fn search_hits_model_kvcache_cache_single_char_prefix() {
    let env = TestEnv::new(Opts::default()).await;
    let a = env.post("/notes", json!({"kind": "memo", "title": "手推 KV Cache", "body_md": "大模型推理时用缓存保存注意力的键值。"})).await;
    let b = env
        .post(
            "/notes",
            json!({"kind": "memo", "body_md": "今天学了扩散模型和 flow matching"}),
        )
        .await;
    env.post(
        "/notes",
        json!({"kind": "memo", "body_md": "买菜：西红柿、鸡蛋"}),
    )
    .await;
    assert_eq!(a.status, 201);
    let (aid, bid) = (
        a.data["id"].as_str().unwrap().to_string(),
        b.data["id"].as_str().unwrap().to_string(),
    );

    let r1 = env.search("模型").await;
    assert_eq!(
        ids(&r1).into_iter().collect::<HashSet<_>>(),
        HashSet::from([aid.clone(), bid.clone()])
    );
    assert!(
        r1.iter()
            .all(|x| x["snippet"].as_str().unwrap().contains("<mark>模型</mark>"))
    );

    assert_eq!(ids(&env.search("KV Cache").await), vec![aid.clone()]);
    let r3 = env.search("缓存").await;
    assert_eq!(ids(&r3), vec![aid.clone()]);
    assert!(
        r3[0]["snippet"]
            .as_str()
            .unwrap()
            .contains("<mark>缓存</mark>")
    );
    // 单字
    assert_eq!(env.search("菜").await.len(), 1);
    assert_eq!(env.search("缓").await.len(), 1);
    // 拉丁前缀
    assert_eq!(env.search("match").await.len(), 1);
    assert_eq!(env.search("flow matc").await.len(), 1);
    assert_eq!(env.search("不存在的词").await.len(), 0);
    assert_eq!(env.search("!!!").await.len(), 0);

    // 修改后索引同步
    env.req(
        "PATCH",
        &format!("/notes/{bid}"),
        Some(json!({"version": b.data["version"], "body_md": "改成别的内容"})),
    )
    .await;
    assert_eq!(ids(&env.search("模型").await), vec![aid.clone()]);

    // 标签也进入检索
    env.post(
        "/notes",
        json!({"kind": "memo", "body_md": "无关正文", "tags": ["topic:kv-cache"]}),
    )
    .await;
    assert_eq!(env.search("kv").await.len(), 2);
}

#[tokio::test]
async fn crud_conflict_trash_purge() {
    let env = TestEnv::new(Opts::default()).await;
    let c = env
        .post(
            "/notes",
            json!({"kind": "memo", "body_md": "# 第一行标题\n正文内容", "tags": ["a", "b", "a"]}),
        )
        .await;
    assert_eq!(c.status, 201);
    let n = &c.data;
    assert_eq!(n["title"], "第一行标题");
    assert_eq!(n["status"], "inbox");
    assert_eq!(n["visibility"], "private");
    assert_eq!(n["tags"], json!(["a", "b"]));
    assert_eq!(n["version"], 1);
    assert_eq!(n["excerpt"], "第一行标题 正文内容");
    assert_eq!(n["attachments"], json!([]));
    assert_eq!(n["usages"], json!([]));
    assert_eq!(
        n["sort_order"],
        json!(1),
        "整数 sort_order 输出为 1 而不是 1.0"
    );
    assert!(c.text.contains("\"sort_order\":1,"));
    let re = regex::Regex::new("^[0-9A-HJKMNP-TV-Z]{26}$").unwrap();
    let id = n["id"].as_str().unwrap();
    assert!(re.is_match(id));
    // 校验笔记详情的字段和顺序
    let keys: Vec<&String> = n.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "id",
            "kind",
            "title",
            "excerpt",
            "status",
            "visibility",
            "tags",
            "space_id",
            "parent_id",
            "sort_order",
            "source_app",
            "source_url",
            "created_at",
            "updated_at",
            "recent_at",
            "version",
            "body_md",
            "source",
            "attachments",
            "usages"
        ]
    );
    assert!(
        c.header("content-type")
            .unwrap()
            .starts_with("application/json")
    );

    let g = env.get(&format!("/notes/{id}")).await;
    assert_eq!(g.status, 200);
    assert_eq!(g.data["body_md"], "# 第一行标题\n正文内容");

    let p = env
        .req(
            "PATCH",
            &format!("/notes/{id}"),
            Some(json!({"version": 1, "title": "新标题", "status": "archived", "tags": ["c"]})),
        )
        .await;
    assert_eq!(p.status, 200);
    assert_eq!(p.data["version"], 2);
    assert_eq!(p.data["title"], "新标题");
    assert_eq!(p.data["tags"], json!(["c"]));

    let stale = env
        .req(
            "PATCH",
            &format!("/notes/{id}"),
            Some(json!({"version": 1, "title": "旧版本的修改"})),
        )
        .await;
    assert_eq!(stale.status, 409);
    assert_eq!(stale.data["error"]["code"], "version_conflict");
    assert_eq!(stale.data["current"]["version"], 2);
    assert_eq!(stale.data["current"]["title"], "新标题");

    let r = env
        .req(
            "PATCH",
            &format!("/notes/{id}"),
            Some(json!({"title": "x"})),
        )
        .await;
    assert_eq!(
        (r.status, r.data["error"]["code"].as_str()),
        (400, Some("version_required"))
    );
    assert_eq!(
        env.req(
            "PATCH",
            &format!("/notes/{id}"),
            Some(json!({"version": 2, "status": "bad"}))
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.req(
            "PATCH",
            &format!("/notes/{id}"),
            Some(json!({"version": 2.0, "title": "浮点版本号"}))
        )
        .await
        .status,
        200
    );
    let nf = env.get("/notes/NOPE").await;
    assert_eq!(nf.status, 404);
    assert_eq!(
        nf.data,
        json!({"error": {"code": "not_found", "message": "笔记不存在"}})
    );
    assert_eq!(
        env.post("/notes", json!({"kind": "nope"})).await.status,
        400
    );
    let bad = env
        .req_with(
            "POST",
            "/notes",
            ReqOpts {
                body: Some(b"not json".to_vec()),
                headers: vec![("content-type", "application/json".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(bad.status, 400);
    assert_eq!(bad.data["error"]["message"], "请求体必须是 JSON 对象");
    // 不带 content-type 的 JSON 也能解析（与 Hono 的 req.json() 一致）
    let no_ct = env
        .req_with(
            "POST",
            "/notes",
            ReqOpts {
                body: Some(br#"{"kind":"memo","body_md":"x"}"#.to_vec()),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(no_ct.status, 201);
    env.req(
        "DELETE",
        &format!("/notes/{}?purge=1", no_ct.data["id"].as_str().unwrap()),
        None,
    )
    .await;

    let d = env.req("DELETE", &format!("/notes/{id}"), None).await;
    assert_eq!(d.status, 200);
    assert_eq!(d.data["status"], "trash");
    assert_eq!(
        env.get("/notes").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        0,
        "默认列表排除回收站"
    );
    assert_eq!(
        env.get("/notes?status=trash").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let purge = env
        .req("DELETE", &format!("/notes/{id}?purge=1"), None)
        .await;
    assert_eq!(purge.status, 204);
    assert_eq!(purge.text, "");
    assert_eq!(env.get(&format!("/notes/{id}")).await.status, 404);

    // 未知接口与错误方法都是 JSON 404
    let unknown = env.get("/nope").await;
    assert_eq!(unknown.status, 404);
    assert_eq!(
        unknown.data,
        json!({"error": {"code": "not_found", "message": "接口不存在"}})
    );
    assert_eq!(env.req("PUT", "/notes", None).await.status, 404);
}

#[tokio::test]
async fn client_id_idempotent() {
    let env = TestEnv::new(Opts::default()).await;
    let body = json!({"kind": "memo", "body_md": "离线速记", "client_id": "device-1:abc"});
    let a = env.post("/notes", body.clone()).await;
    let mut b2 = body.clone();
    b2["body_md"] = json!("内容不同也返回原笔记");
    let b = env.post("/notes", b2).await;
    assert_eq!(a.status, 201);
    assert_eq!(b.status, 200);
    assert_eq!(a.data["id"], b.data["id"]);
    assert_eq!(b.data["body_md"], "离线速记");
    assert_eq!(
        env.get("/notes").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn list_filters_and_pagination() {
    let env = TestEnv::new(Opts::default()).await;
    let sp = env.post("/spaces", json!({"name": "技术"})).await.data;
    let mut created = Vec::new();
    for i in 0..5 {
        let mut body = json!({
            "kind": if i % 2 == 1 { "clip" } else { "memo" },
            "body_md": format!("第 {i} 条"),
            "tags": if i < 3 { if i < 2 { json!(["x", "y"]) } else { json!(["x"]) } } else { json!([]) },
        });
        if i == 4 {
            body["space_id"] = sp["id"].clone();
        }
        if i == 1 {
            body["source"] =
                json!({"app": "bilibili", "url": "https://www.bilibili.com/video/BV1xx411c7mD"});
        }
        created.push(
            env.post("/notes", body).await.data["id"]
                .as_str()
                .unwrap()
                .to_string(),
        );
    }
    let n = |r: &Res| r.data["items"].as_array().unwrap().len();
    assert_eq!(n(&env.get("/notes?tag=x").await), 3);
    assert_eq!(n(&env.get("/notes?tag=x&tag=y").await), 2);
    assert_eq!(n(&env.get("/notes?space_id=none").await), 4);
    let in_space = env
        .get(&format!("/notes?space_id={}", sp["id"].as_str().unwrap()))
        .await;
    assert_eq!(n(&in_space), 1);
    assert_eq!(
        in_space.data["items"][0]["status"], "inbox",
        "新建时 status 默认 inbox"
    );
    assert_eq!(n(&env.get("/notes?kind=clip").await), 2);
    assert_eq!(n(&env.get("/notes?kind=memo,clip").await), 5);
    assert_eq!(
        env.get("/notes?app=bilibili").await.data["items"][0]["source_app"],
        "bilibili"
    );
    assert_eq!(n(&env.get("/notes?since=2000-01-01T00:00:00Z").await), 5);
    assert_eq!(n(&env.get("/notes?since=2999-01-01T00:00:00Z").await), 0);
    assert_eq!(env.get("/notes?since=bad").await.status, 400);
    assert_eq!(env.get("/notes?limit=abc").await.status, 400);
    assert_eq!(env.get("/notes?kind=bad").await.status, 400);
    assert_eq!(env.get("/notes?app=bad").await.status, 400);
    assert_eq!(env.get("/notes?cursor=%%%").await.status, 400);

    // 按 updated_at 倒序分页
    let p1 = env.get("/notes?limit=2").await;
    assert_eq!(n(&p1), 2);
    let c1 = p1.data["next_cursor"].as_str().unwrap().to_string();
    let p2 = env.get(&format!("/notes?limit=2&cursor={c1}")).await;
    let c2 = p2.data["next_cursor"].as_str().unwrap().to_string();
    let p3 = env.get(&format!("/notes?limit=2&cursor={c2}")).await;
    assert_eq!(p3.data["next_cursor"], Value::Null);
    let mut all: Vec<String> = Vec::new();
    for p in [&p1, &p2, &p3] {
        all.extend(ids(p.data["items"].as_array().unwrap()));
    }
    created.reverse();
    assert_eq!(all, created);
    // 有 q 时分页
    let s1 = env
        .get(&format!("/notes?q={}&limit=3", urlencode("第")))
        .await;
    assert_eq!(n(&s1), 3);
    let s2 = env
        .get(&format!(
            "/notes?q={}&limit=3&cursor={}",
            urlencode("第"),
            s1.data["next_cursor"].as_str().unwrap()
        ))
        .await;
    assert_eq!(n(&s2), 2);
    assert_eq!(s2.data["next_cursor"], Value::Null);
    // limit 上限 100
    assert_eq!(n(&env.get("/notes?limit=1000").await), 5);
}

#[tokio::test]
async fn spaces_tree_move_cycle_delete_usage_tags() {
    let env = TestEnv::new(Opts::default()).await;
    let sp = env
        .post(
            "/spaces",
            json!({"name": "读书", "description": "读书笔记", "icon": "📚"}),
        )
        .await;
    assert_eq!(sp.status, 201);
    let space_id = sp.data["id"].as_str().unwrap().to_string();
    let folder_a = env
        .post(
            "/notes",
            json!({"kind": "folder", "title": "A", "space_id": space_id}),
        )
        .await
        .data;
    let folder_b = env.post("/notes", json!({"kind": "folder", "title": "B", "space_id": space_id, "parent_id": folder_a["id"]})).await.data;
    let memo = env
        .post(
            "/notes",
            json!({"kind": "memo", "body_md": "收件箱里的一条", "tags": ["t1"]}),
        )
        .await
        .data;
    assert_eq!(memo["status"], "inbox");
    let (a_id, b_id, m_id) = (
        folder_a["id"].as_str().unwrap(),
        folder_b["id"].as_str().unwrap(),
        memo["id"].as_str().unwrap(),
    );

    // 移动到 B 下，状态自动变为 filed
    let m = env
        .post(
            &format!("/notes/{m_id}/move"),
            json!({"space_id": space_id, "parent_id": b_id}),
        )
        .await;
    assert_eq!(m.status, 200);
    assert_eq!(m.data["status"], "filed");
    assert_eq!(m.data["parent_id"], b_id);
    assert_eq!(m.data["version"], memo["version"].as_i64().unwrap() + 1);

    // 成环：A 移到自己或子孙下
    let cyc1 = env
        .post(
            &format!("/notes/{a_id}/move"),
            json!({"space_id": space_id, "parent_id": b_id}),
        )
        .await;
    assert_eq!(cyc1.status, 400);
    assert_eq!(cyc1.data["error"]["code"], "move_cycle");
    assert_eq!(
        env.post(
            &format!("/notes/{a_id}/move"),
            json!({"space_id": space_id, "parent_id": a_id})
        )
        .await
        .status,
        400
    );
    // 父节点不在该知识库
    let other = env.post("/spaces", json!({"name": "其他"})).await.data;
    let other_id = other["id"].as_str().unwrap();
    assert_eq!(
        env.post(
            &format!("/notes/{m_id}/move"),
            json!({"space_id": other_id, "parent_id": a_id})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(&format!("/notes/{m_id}/move"), json!({"parent_id": null}))
            .await
            .status,
        400
    );

    // 列表包含目录节点，可按 parent_id 列出子节点
    assert_eq!(
        ids(
            env.get(&format!("/notes?parent_id={a_id}")).await.data["items"]
                .as_array()
                .unwrap()
        ),
        vec![b_id.to_string()]
    );
    assert_eq!(folder_a["status"], "filed", "目录默认 filed");
    assert_eq!(
        env.get("/notes?status=inbox").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // 树（含 sort_order）
    let tree = env.get(&format!("/spaces/{space_id}/tree")).await.data;
    assert_eq!(
        tree,
        json!([{"id": a_id, "title": "A", "kind": "folder", "sort_order": 1, "children": [
            {"id": b_id, "title": "B", "kind": "folder", "sort_order": 1, "children": [
                {"id": m_id, "title": "收件箱里的一条", "kind": "memo", "sort_order": 1, "children": []}]}]}])
    );

    // 整棵子树移到另一个知识库，子孙跟随
    env.post(
        &format!("/notes/{a_id}/move"),
        json!({"space_id": other_id, "parent_id": null}),
    )
    .await;
    assert_eq!(
        env.get(&format!("/notes/{m_id}")).await.data["space_id"],
        other_id
    );
    assert_eq!(
        env.get(&format!("/spaces/{space_id}/tree")).await.data,
        json!([])
    );

    // 知识库列表与计数（不计目录）
    let spaces = env.get("/spaces").await.data;
    let find = |id: &str| {
        spaces
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .unwrap()
            .clone()
    };
    assert_eq!(find(other_id)["note_count"], 1);
    assert_eq!(find(other_id)["document_count"], 0);
    assert_eq!(find(&space_id)["icon"], "📚");
    let keys: Vec<&String> = spaces[0].as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "id",
            "name",
            "description",
            "icon",
            "sort_order",
            "created_at",
            "updated_at",
            "note_count",
            "document_count"
        ]
    );

    // 删除非空知识库 409，空的可删
    let del = env
        .req("DELETE", &format!("/spaces/{other_id}"), None)
        .await;
    assert_eq!(del.status, 409);
    assert_eq!(del.data["error"]["code"], "space_not_empty");
    assert_eq!(
        env.req("DELETE", &format!("/spaces/{space_id}"), None)
            .await
            .status,
        204
    );
    assert_eq!(
        env.get(&format!("/spaces/{space_id}/tree")).await.status,
        404
    );
    let patched = env
        .req(
            "PATCH",
            &format!("/spaces/{other_id}"),
            Some(json!({"name": "改名", "sort_order": 5})),
        )
        .await;
    assert_eq!(patched.data["name"], "改名");
    assert_eq!(patched.data["sort_order"], 5);
    assert_eq!(
        env.req(
            "PATCH",
            &format!("/spaces/{other_id}"),
            Some(json!({"name": "  "}))
        )
        .await
        .status,
        400
    );
    let icon_cleared = env
        .req(
            "PATCH",
            &format!("/spaces/{other_id}"),
            Some(json!({"icon": null})),
        )
        .await;
    assert_eq!(icon_cleared.data["icon"], Value::Null);

    // 使用登记
    let u = env
        .post(
            &format!("/notes/{m_id}/usage"),
            json!({"project": "blog", "ref": "posts/kv.md", "by": "claude"}),
        )
        .await;
    assert_eq!(u.status, 201);
    assert_eq!(u.data["project"], "blog");
    let u2 = env
        .post(
            &format!("/notes/{m_id}/usage"),
            json!({"project": "creation"}),
        )
        .await;
    assert_eq!(u2.data["by"], "test-read,usage,write", "by 缺省为令牌名称");
    let got = env.get(&format!("/notes/{m_id}")).await.data;
    assert_eq!(got["usages"].as_array().unwrap().len(), 2);
    assert_eq!(got["usages"][0]["project"], "blog");

    // 标签统计
    assert_eq!(
        env.get("/tags").await.data,
        json!([{"name": "t1", "count": 1}])
    );
}

#[tokio::test]
async fn reorder_children() {
    let env = TestEnv::new(Opts::default()).await;
    let sp = env.post("/spaces", json!({"name": "排序"})).await.data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mk = |title: &str, parent: Option<&str>| {
        let mut b = json!({"kind": "doc", "title": title, "space_id": sp, "status": "filed"});
        if let Some(p) = parent {
            b["parent_id"] = json!(p);
        }
        b
    };
    let x = env.post("/notes", mk("X", None)).await.data;
    let y = env.post("/notes", mk("Y", None)).await.data;
    let z = env.post("/notes", mk("Z", None)).await.data;
    let child = env.post("/notes", mk("子", x["id"].as_str())).await.data;
    let (xi, yi, zi, ci) = (
        x["id"].as_str().unwrap(),
        y["id"].as_str().unwrap(),
        z["id"].as_str().unwrap(),
        child["id"].as_str().unwrap(),
    );

    let r = env
        .post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": null, "ids": [zi, xi, yi]}),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    let order: Vec<&str> = r
        .data
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["title"].as_str().unwrap())
        .collect();
    assert_eq!(order, ["Z", "X", "Y"]);
    assert_eq!(r.data[0]["sort_order"], 1);
    assert_eq!(r.data[2]["sort_order"], 3);
    // 不改 version、updated_at、status
    let x2 = env.get(&format!("/notes/{xi}")).await.data;
    assert_eq!(x2["version"], x["version"]);
    assert_eq!(x2["updated_at"], x["updated_at"]);
    assert_eq!(x2["status"], "filed");
    assert_eq!(x2["sort_order"], 2);

    // 不是直接子节点 → 400
    let bad = env
        .post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": null, "ids": [ci]}),
        )
        .await;
    assert_eq!(
        (bad.status, bad.data["error"]["code"].as_str()),
        (400, Some("invalid_reorder"))
    );
    assert_eq!(
        env.post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": xi, "ids": [yi]})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": null, "ids": [xi, xi]})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": null, "ids": "x"})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": "NOPE", "ids": []})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(
            &format!("/spaces/{sp}/reorder"),
            json!({"parent_id": xi, "ids": [ci]})
        )
        .await
        .status,
        200
    );
    assert_eq!(
        env.post(
            "/spaces/NOPE/reorder",
            json!({"parent_id": null, "ids": []})
        )
        .await
        .status,
        404
    );
    let read = env.token(&["read"]);
    let forbidden = env
        .req_with(
            "POST",
            &format!("/spaces/{sp}/reorder"),
            ReqOpts {
                token: Some(Some(&read)),
                json: Some(json!({"ids": []})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(forbidden.status, 403);
}

#[tokio::test]
async fn recent_orders_by_writing_and_saving_not_organization() {
    let env = TestEnv::new(Opts::default()).await;
    let doc = env
        .post(
            "/notes",
            json!({"kind":"doc","title":"文档","status":"filed"}),
        )
        .await
        .data;
    let memo = env
        .post("/notes", json!({"kind":"memo","body_md":"速记"}))
        .await
        .data;
    let clip = env
        .post("/notes", json!({"kind":"clip","title":"收藏"}))
        .await
        .data;
    assert_eq!(clip["recent_at"], clip["created_at"]);
    let patch = |note: &Value| format!("/notes/{}", note["id"].as_str().unwrap());
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let changed = env
        .req(
            "PATCH",
            &patch(&doc),
            Some(json!({"version":1,"body_md":"新正文"})),
        )
        .await
        .data;
    assert_eq!(changed["recent_at"], changed["updated_at"]);
    assert!(changed["recent_at"].as_str().unwrap() > clip["created_at"].as_str().unwrap());
    let organized = env
        .req(
            "PATCH",
            &patch(&memo),
            Some(json!({"version":1,"tags":["整理"],"status":"archived"})),
        )
        .await
        .data;
    assert_eq!(organized["recent_at"], memo["created_at"]);
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let renamed = env
        .req(
            "PATCH",
            &patch(&clip),
            Some(json!({"version":1,"title":"收藏改名"})),
        )
        .await
        .data;
    assert_eq!(renamed["recent_at"], clip["created_at"]);
    assert_eq!(env.get("/notes").await.data["items"][0]["id"], clip["id"]);
    let recent = env.get("/notes?sort=recent&kind=memo,doc,clip").await.data;
    assert_eq!(recent["items"][0]["id"], doc["id"]);
    let written = env.get("/notes?sort=recent&kind=memo,doc").await.data;
    assert_eq!(
        ids(written["items"].as_array().unwrap()),
        vec![doc["id"].as_str().unwrap(), memo["id"].as_str().unwrap()]
    );
    env.req("DELETE", &patch(&doc), None).await;
    assert_eq!(
        env.get("/notes?sort=recent&kind=memo,doc").await.data["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn document_count_excludes_clips_and_archived_documents() {
    let env = TestEnv::new(Opts::default()).await;
    let space = env.post("/spaces", json!({"name":"Documents"})).await.data;
    let id = space["id"].as_str().unwrap();
    for (kind, status) in [("doc", "filed"), ("doc", "archived"), ("memo", "filed")] {
        let response = env
            .post(
                "/notes",
                json!({"kind":kind,"space_id":id,"body_md":"Body","status":status}),
            )
            .await;
        assert_eq!(response.status, 201);
    }
    let spaces = env.get("/spaces").await.data;
    assert_eq!(spaces[0]["document_count"], 1);
    assert_eq!(spaces[0]["note_count"], 3);
    let tree = env.get(&format!("/spaces/{id}/tree")).await.data;
    assert_eq!(tree[0]["excerpt"], "Body");
    assert_eq!(tree[1]["status"], "archived");
    assert_eq!(tree[1]["excerpt"], "");
    assert!(tree[2].get("excerpt").is_none());
}
