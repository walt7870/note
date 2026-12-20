//! 站点收藏同步 `POST /import/collection`、`note-server xhs-links`、微信文章链接去重、扩展提交的来源元数据。

mod common;
use common::*;
use note_server::import_xhs::{SPACE_NAME, import_xhs};
use note_server::netguard::SafeResponse;
use note_server::store::Store;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

fn store() -> Store {
    Store::new(Arc::new(|_uid: &str, id: &str| id.to_string()))
}

/// 24 位十六进制的小红书笔记 id。
fn nid(n: u32) -> String {
    format!("{n:024x}")
}

fn xhs(n: u32, title: &str, albums: Option<Vec<&str>>) -> Value {
    let id = nid(n);
    let mut v = json!({
        "item_id": id,
        "title": title,
        "url": format!("https://www.xiaohongshu.com/explore/{id}?xsec_token=TOKEN{n}&xsec_source=pc_collect"),
        "cover_url": format!("https://sns-webpic-qc.xhscdn.com/202612/{id}.jpg"),
        "author": format!("作者{n}"),
        "author_id": format!("u{n}"),
    });
    if let Some(a) = albums {
        v["albums"] = json!(a);
    }
    v
}

async fn sync(env: &TestEnv, token: Option<&str>, app: &str, items: Vec<Value>) -> Res {
    env.req_as(
        Some(token.unwrap_or(&env.full)),
        "POST",
        "/import/collection",
        Some(json!({"app": app, "items": items})),
    )
    .await
}

async fn note_by_client(env: &TestEnv, title: &str) -> Value {
    let hits = env.search(title).await;
    let h = hits
        .iter()
        .find(|h| h["title"] == title)
        .unwrap_or_else(|| panic!("找不到 {title}: {hits:?}"));
    env.get(&format!("/notes/{}", h["id"].as_str().unwrap()))
        .await
        .data
}

fn tree_titles(tree: &Value) -> Vec<(String, Vec<String>)> {
    tree.as_array()
        .unwrap()
        .iter()
        .map(|n| {
            (
                n["title"].as_str().unwrap().to_string(),
                n["children"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|c| c["title"].as_str().unwrap().to_string())
                    .collect(),
            )
        })
        .collect()
}

#[tokio::test]
async fn create_albums_unfiled_multi_album_and_idempotent() {
    let env = TestEnv::new(Opts::default()).await;
    let r = sync(
        &env,
        None,
        "xhs",
        vec![
            xhs(1, "手推 KV Cache", Some(vec!["大模型", "学习"])),
            xhs(2, "云南七日游", Some(vec!["旅游"])),
            xhs(3, "没有专辑的一条", Some(vec![])),
        ],
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["updated"].as_u64(),
            r.data["unchanged"].as_u64()
        ),
        (Some(3), Some(0), Some(0))
    );
    assert_eq!(r.data["conflicts"], json!([]));
    let space = r.data["space_id"].as_str().unwrap().to_string();
    let spaces = env.get("/spaces").await.data;
    assert_eq!(spaces[0]["name"], SPACE_NAME);

    let tree = env.get(&format!("/spaces/{space}/tree")).await.data;
    assert_eq!(
        tree_titles(&tree),
        vec![
            ("大模型".into(), vec!["手推 KV Cache".into()]),
            ("旅游".into(), vec!["云南七日游".into()]),
            ("未分组".into(), vec!["没有专辑的一条".into()]),
        ]
    );

    let n = note_by_client(&env, "手推 KV Cache").await;
    assert_eq!(n["kind"], "clip");
    assert_eq!(n["status"], "filed");
    // 第一个专辑是目录，其余专辑写成标签
    assert_eq!(n["tags"], json!(["xhs:学习"]));
    let s = &n["source"];
    assert_eq!(s["app"], "xhs");
    assert_eq!(s["enrich_status"], "done");
    assert!(
        s["url"]
            .as_str()
            .unwrap()
            .contains("xsec_token=TOKEN1&xsec_source=pc_collect")
    );
    assert_eq!(s["meta"]["title"], "手推 KV Cache");
    assert_eq!(s["meta"]["author"], "作者1");
    assert_eq!(s["meta"]["site"], "小红书");
    assert!(
        s["meta"]["image"]
            .as_str()
            .unwrap()
            .starts_with("https://sns-webpic-qc.xhscdn.com/")
    );
    assert_eq!(s["raw_payload"], Value::Null);
    let body = n["body_md"].as_str().unwrap();
    assert!(body.starts_with("[在小红书查看原文](https://www.xiaohongshu.com/explore/"));
    assert!(body.contains("- 作者：作者1"));
    assert!(body.contains("- 专辑：大模型、学习"));
    // 服务端不排队补全（不去小红书抓取）
    env.idle().await;
    let v1 = n["version"].as_i64().unwrap();

    // 原样重复提交：全部 unchanged，版本不变；换了 xsec_token 也不算更新
    let mut again = vec![
        xhs(1, "手推 KV Cache", Some(vec!["大模型", "学习"])),
        xhs(2, "云南七日游", Some(vec!["旅游"])),
        xhs(3, "没有专辑的一条", Some(vec![])),
    ];
    again[0]["url"] = json!(format!(
        "https://www.xiaohongshu.com/explore/{}?xsec_token=NEW",
        nid(1)
    ));
    let r = sync(&env, None, "xhs", again).await;
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["updated"].as_u64(),
            r.data["unchanged"].as_u64()
        ),
        (Some(0), Some(0), Some(3)),
        "{}",
        r.text
    );
    let n2 = note_by_client(&env, "手推 KV Cache").await;
    assert_eq!(n2["version"].as_i64().unwrap(), v1);
    assert_eq!(n2["updated_at"], n["updated_at"]);
    let tree2 = env.get(&format!("/spaces/{space}/tree")).await.data;
    assert_eq!(tree, tree2);
}

#[tokio::test]
async fn albums_absent_keeps_place_present_moves_out_of_unfiled() {
    let env = TestEnv::new(Opts::default()).await;
    // 增量同步没读专辑：放进「未分组」
    let r = sync(&env, None, "xhs", vec![xhs(7, "增量新收藏", None)]).await;
    assert_eq!(r.data["created"], 1);
    let space = r.data["space_id"].as_str().unwrap().to_string();
    // 再次提交仍无专辑信息：不动
    let r = sync(&env, None, "xhs", vec![xhs(7, "增量新收藏", None)]).await;
    assert_eq!(r.data["unchanged"], 1, "{}", r.text);
    // 读到专辑后：从「未分组」挪到第一个专辑目录，其余专辑成为标签
    let r = sync(
        &env,
        None,
        "xhs",
        vec![xhs(7, "增量新收藏", Some(vec!["美食", "周末"]))],
    )
    .await;
    assert_eq!(r.data["updated"], 1, "{}", r.text);
    let tree = env.get(&format!("/spaces/{space}/tree")).await.data;
    assert_eq!(
        tree_titles(&tree),
        vec![
            ("未分组".into(), vec![]),
            ("美食".into(), vec!["增量新收藏".into()]),
        ]
    );
    let n = note_by_client(&env, "增量新收藏").await;
    assert_eq!(n["tags"], json!(["xhs:周末"]));
    // 用户把它挪到别处后，专辑变化不再移动它
    let other = env
        .post(
            "/notes",
            json!({"kind": "folder", "title": "我的目录", "space_id": space, "status": "filed"}),
        )
        .await
        .data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = env
        .post(
            &format!("/notes/{}/move", n["id"].as_str().unwrap()),
            json!({"space_id": space, "parent_id": other}),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    sync(
        &env,
        None,
        "xhs",
        vec![xhs(7, "增量新收藏", Some(vec!["旅游"]))],
    )
    .await;
    let n = note_by_client(&env, "增量新收藏").await;
    assert_eq!(n["parent_id"], json!(other));
    // 标签只增不删
    assert_eq!(n["tags"], json!(["xhs:周末"]));
}

const LEGACY_MD: &str = "# 小红书收藏分类清单\n\n## 大模型\n\n- 手推 KV Cache｜大模型的省钱神器 <!--16-->\n- 最生动直观的大模型KV Cache介绍 <!--81-->\n- 重名的一条 <!--82-->\n\n## 旅游\n\n- 云南七日游 <!--200-->\n- 重名的一条 <!--201-->\n- 改过正文的一条 <!--202-->\n- 网页版看不到的一条 <!--203-->\n";

#[tokio::test]
async fn legacy_match_by_title_rewrites_template_and_reimport_is_noop() {
    let env = TestEnv::new(Opts::default()).await;
    let r0 = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    assert_eq!(r0.notes_created, 7);
    // 用户改过其中一条的正文和另一条的标签
    let edited = note_by_client(&env, "改过正文的一条").await;
    let r = env
        .req(
            "PATCH",
            &format!("/notes/{}", edited["id"].as_str().unwrap()),
            Some(json!({"version": edited["version"], "body_md": "我自己的笔记"})),
        )
        .await;
    assert_eq!(r.status, 200);
    let legacy = note_by_client(&env, "手推 KV Cache｜大模型的省钱神器").await;
    assert_eq!(legacy["source"]["enrich_status"], "none");
    assert!(
        legacy["source"]["raw_payload"]
            .as_str()
            .unwrap()
            .contains("<!--16-->")
    );

    let r = sync(
        &env,
        None,
        "xhs",
        vec![
            // 标题前后空白不影响匹配
            xhs(
                16,
                "  手推 KV Cache｜大模型的省钱神器 ",
                Some(vec!["大模型", "AI"]),
            ),
            xhs(202, "改过正文的一条", Some(vec![])),
            xhs(82, "重名的一条", Some(vec!["大模型"])),
            xhs(999, "全新的一条", Some(vec!["大模型"])),
        ],
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["matched_legacy"].as_u64(),
            r.data["updated"].as_u64()
        ),
        (Some(2), Some(2), Some(0)),
        "{}",
        r.text
    );
    let conflicts = r.data["conflicts"].as_array().unwrap();
    let amb = conflicts
        .iter()
        .find(|c| c["reason"] == "ambiguous_title")
        .expect("重名应报告冲突");
    assert_eq!(amb["title"], "重名的一条");
    assert_eq!(amb["candidates"].as_array().unwrap().len(), 2);
    assert!(amb["note_id"].is_string());
    assert!(
        conflicts
            .iter()
            .any(|c| c["reason"] == "no_legacy_match" && c["title"] == "全新的一条")
    );
    // 7 条旧数据对上 2 条，剩 5 条（重名的两条仍是旧数据）
    assert_eq!(r.data["legacy_remaining"], 5);

    // 对上的旧条目：同一条笔记（id 不变），链接卡片，正文换成新模板
    let n = env
        .get(&format!("/notes/{}", legacy["id"].as_str().unwrap()))
        .await
        .data;
    assert_eq!(n["title"], "手推 KV Cache｜大模型的省钱神器");
    let s = &n["source"];
    assert!(s["url"].as_str().unwrap().contains(&nid(16)));
    assert_eq!(s["raw_payload"], Value::Null);
    assert_eq!(s["enrich_status"], "done");
    assert_eq!(s["meta"]["author"], "作者1".replace('1', "16"));
    assert_eq!(s["meta"]["legacy_id"], "16");
    let body = n["body_md"].as_str().unwrap();
    assert!(!body.contains("待补"), "{body}");
    assert!(body.contains("[在小红书查看原文](https://www.xiaohongshu.com/explore/"));
    assert!(body.contains("- 专辑：大模型、AI"));
    // 原来的专辑标签保留，多出的专辑加标签；仍在原目录
    assert_eq!(n["tags"], json!(["xhs:大模型", "xhs:AI"]));
    assert_eq!(n["parent_id"], legacy["parent_id"]);

    // 用户改过正文的：正文不动，来源照样补上
    let e = env
        .get(&format!("/notes/{}", edited["id"].as_str().unwrap()))
        .await
        .data;
    assert_eq!(e["body_md"], "我自己的笔记");
    assert!(e["source"]["url"].is_string());

    // 再提交一次：已是新幂等键，全部 unchanged
    let r = sync(
        &env,
        None,
        "xhs",
        vec![
            xhs(
                16,
                "手推 KV Cache｜大模型的省钱神器",
                Some(vec!["大模型", "AI"]),
            ),
            xhs(202, "改过正文的一条", Some(vec![])),
        ],
    )
    .await;
    assert_eq!(r.data["unchanged"], 2, "{}", r.text);

    // 重跑 import-xhs 不会把对上的条目再建一份
    let r1 = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    assert_eq!((r1.notes_created, r1.notes_skipped), (0, 7));
}

#[tokio::test]
async fn same_title_twice_in_one_batch_is_a_conflict() {
    let env = TestEnv::new(Opts::default()).await;
    import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    let r = sync(
        &env,
        None,
        "xhs",
        vec![xhs(1, "云南七日游", None), xhs(2, "云南七日游", None)],
    )
    .await;
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["matched_legacy"].as_u64()
        ),
        (Some(2), Some(0)),
        "{}",
        r.text
    );
    assert_eq!(
        r.data["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["reason"] == "ambiguous_title")
            .count(),
        2
    );
}

#[tokio::test]
async fn validation_rejects_bad_links_covers_and_batches() {
    let env = TestEnv::new(Opts::default()).await;
    let mut bad_host = xhs(1, "a", None);
    bad_host["url"] = json!(format!(
        "https://xiaohongshu.com.evil.com/explore/{}",
        nid(1)
    ));
    let mut http = xhs(2, "b", None);
    http["url"] = json!(format!("http://www.xiaohongshu.com/explore/{}", nid(2)));
    let mut wrong_id = xhs(3, "c", None);
    wrong_id["url"] = json!(format!("https://www.xiaohongshu.com/explore/{}", nid(33)));
    let mut profile = xhs(4, "d", None);
    profile["url"] = json!(format!(
        "https://www.xiaohongshu.com/user/profile/{}",
        nid(4)
    ));
    let mut cover = xhs(5, "e", None);
    cover["cover_url"] = json!("https://evilxhscdn.com/x.jpg");
    let mut cover_http = xhs(6, "f", None);
    cover_http["cover_url"] = json!("http://sns.xhscdn.com/x.jpg");
    let mut long_title = xhs(7, "g", None);
    long_title["title"] = json!("长".repeat(501));
    let ok = xhs(8, "合法的一条", None);
    let mut discovery = xhs(9, "discovery 链接", None);
    discovery["url"] = json!(format!(
        "https://www.xiaohongshu.com/discovery/item/{}",
        nid(9)
    ));
    let r = sync(
        &env,
        None,
        "xhs",
        vec![
            bad_host,
            http,
            wrong_id,
            profile,
            cover,
            cover_http,
            long_title,
            ok,
            discovery,
            json!({"title": "缺 id"}),
        ],
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["created"], 2, "{}", r.text);
    let codes: Vec<String> = r.data["errors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["code"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        codes,
        vec![
            "invalid_url",
            "invalid_url",
            "invalid_url",
            "invalid_url",
            "invalid_cover",
            "invalid_cover",
            "invalid_field",
            "invalid_item_id"
        ]
    );

    // 结构错误整体 400
    let many: Vec<Value> = (0..201).map(|i| xhs(1000 + i, "x", None)).collect();
    assert_eq!(sync(&env, None, "xhs", many).await.status, 400);
    assert_eq!(sync(&env, None, "weixin", vec![]).await.status, 400);
    let r = env.post("/import/collection", json!({"app": "xhs"})).await;
    assert_eq!(r.status, 400);
    // B 站链接拿到小红书来不行
    let r = sync(
        &env,
        None,
        "xhs",
        vec![json!({"item_id": "BV1xx411c7mD", "title": "x", "url": "https://www.bilibili.com/video/BV1xx411c7mD"})],
    )
    .await;
    assert_eq!(r.data["errors"][0]["code"], "invalid_url");
}

#[tokio::test]
async fn scopes_and_isolation() {
    let env = TestEnv::new(Opts::default()).await;
    import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    let before = env
        .get("/notes?limit=100&status=inbox,filed,archived,trash")
        .await
        .data;

    // 只有 read 的令牌不能写
    let ro = env.token(&["read"]);
    let r = sync(&env, Some(&ro), "xhs", vec![xhs(16, "云南七日游", None)]).await;
    assert_eq!(r.status, 403);
    let r = env
        .req_as(
            None,
            "POST",
            "/import/collection",
            Some(json!({"app": "xhs", "items": []})),
        )
        .await;
    assert_eq!(r.status, 401);

    // 另一个用户用相同的标题和 id 同步：建在自己名下，对不上别人的旧数据
    let bob = env.create_user("bob@example.com", "member");
    let bt = env.token_for(&bob, &["read", "write"]);
    let r = sync(
        &env,
        Some(&bt),
        "xhs",
        vec![
            xhs(16, "手推 KV Cache｜大模型的省钱神器", Some(vec!["大模型"])),
            xhs(200, "云南七日游", None),
        ],
    )
    .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(
        (
            r.data["created"].as_u64(),
            r.data["matched_legacy"].as_u64()
        ),
        (Some(2), Some(0))
    );
    let bob_space = r.data["space_id"].as_str().unwrap();
    let owner_spaces = env.get("/spaces").await.data;
    assert!(
        owner_spaces
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["id"] != bob_space)
    );
    let after = env
        .get("/notes?limit=100&status=inbox,filed,archived,trash")
        .await
        .data;
    assert_eq!(before, after, "别人的同步改动了本用户的数据");
    // 本用户随后同步，仍能对上自己的旧数据（未被别人认领）
    let r = sync(
        &env,
        None,
        "xhs",
        vec![xhs(16, "手推 KV Cache｜大模型的省钱神器", None)],
    )
    .await;
    assert_eq!(r.data["matched_legacy"], 1, "{}", r.text);
    // bob 的数据不受影响
    let bob_notes = env
        .req_as(Some(&bt), "GET", "/notes?limit=100", None)
        .await
        .data;
    let mine = bob_notes["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|n| n["kind"] == "clip")
        .count();
    assert_eq!(mine, 2);
}

#[tokio::test]
async fn bilibili_zhihu_douyin_spaces_and_fields() {
    let env = TestEnv::new(Opts::default()).await;
    let r = sync(
        &env,
        None,
        "bilibili",
        vec![json!({
            "item_id": "BV1xx411c7mD", "title": "字幕组的视频",
            "url": "https://www.bilibili.com/video/BV1xx411c7mD",
            "cover_url": "https://i0.hdslb.com/bfs/archive/a.jpg",
            "author": "某 UP", "author_id": "123", "duration": 125,
            "description": "简介一行", "albums": ["默认收藏夹"],
            "collected_at": "2026-12-01T08:00:00Z"
        })],
    )
    .await;
    assert_eq!(r.data["created"], 1, "{}", r.text);
    let n = note_by_client(&env, "字幕组的视频").await;
    assert_eq!(n["source"]["app"], "bilibili");
    assert_eq!(n["source"]["meta"]["duration"], 125);
    let body = n["body_md"].as_str().unwrap();
    assert!(body.contains("- UP 主：某 UP"), "{body}");
    assert!(body.contains("- 时长：2:05"));
    assert!(body.contains("> 简介一行"));
    let r = sync(
        &env,
        None,
        "zhihu",
        vec![json!({"item_id": "answer_42", "title": "如何评价", "url": "https://www.zhihu.com/question/1/answer/42", "albums": ["默认收藏"]})],
    )
    .await;
    assert_eq!(r.data["created"], 1, "{}", r.text);
    let r = sync(
        &env,
        None,
        "douyin",
        vec![json!({"item_id": "7300000000000000001", "title": "抖音视频", "url": "https://www.douyin.com/video/7300000000000000001", "cover_url": "https://p3-pc-sign.douyinpic.com/x.jpeg"})],
    )
    .await;
    assert_eq!(r.data["created"], 1, "{}", r.text);
    let names: Vec<String> = env
        .get("/spaces")
        .await
        .data
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, vec!["B站收藏", "知乎收藏", "抖音收藏"]);
    // 抖音幂等键
    let c = env.st.db.get().unwrap();
    let cid: String = c
        .query_row(
            "SELECT client_id FROM notes WHERE title = '抖音视频'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cid, "douyin:n:7300000000000000001");
}

#[tokio::test]
async fn xhs_links_cli_fills_links_without_creating() {
    let env = TestEnv::new(Opts::default()).await;
    import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    let dir = env.dir.path().to_path_buf();
    let csv = dir.join("links.csv");
    std::fs::write(
        &csv,
        format!(
            "title,url,author\n\"网页版看不到的一条\",https://www.xiaohongshu.com/explore/{},某人\n不存在的标题,https://www.xiaohongshu.com/explore/{}\n重名的一条,https://www.xiaohongshu.com/explore/{}\n坏链接,https://example.com/x\n",
            nid(203),
            nid(204),
            nid(205)
        ),
    )
    .unwrap();
    let (code, out, err) = cli(
        &dir,
        &[
            "xhs-links",
            csv.to_str().unwrap(),
            "--user",
            "owner@example.com",
        ],
        "",
    );
    assert_eq!(code, 0, "{out}{err}");
    assert!(
        out.contains("补上链接 1 条（其中对上旧数据 1 条）"),
        "{out}"
    );
    assert!(out.contains("未处理 2 条"), "{out}");
    assert!(out.contains("格式错误 1 行"), "{out}");
    let n = note_by_client(&env, "网页版看不到的一条").await;
    assert!(n["source"]["url"].as_str().unwrap().ends_with(&nid(203)));
    assert_eq!(n["source"]["meta"]["author"], "某人");
    assert!(!n["body_md"].as_str().unwrap().contains("待补"));
    assert_eq!(env.search("不存在的标题").await.len(), 0);
    // JSON 也可以；重复执行结果为已是最新
    let js = dir.join("links.json");
    std::fs::write(
        &js,
        json!([{"title": "网页版看不到的一条", "url": format!("https://www.xiaohongshu.com/explore/{}", nid(203)), "author": "某人"}]).to_string(),
    )
    .unwrap();
    let (code, out, _) = cli(
        &dir,
        &[
            "xhs-links",
            js.to_str().unwrap(),
            "--user",
            "owner@example.com",
        ],
        "",
    );
    assert_eq!(code, 0);
    assert!(out.contains("已是最新 1 条"), "{out}");
    let (code, _, _) = cli(
        &dir,
        &[
            "xhs-links",
            js.to_str().unwrap(),
            "--user",
            "nobody@example.com",
        ],
        "",
    );
    assert_eq!(code, 3);
}

const WX_LONG: &str = "https://mp.weixin.qq.com/s?__biz=MzA5MTc4ODA2Mg==&mid=2650000001&idx=1&sn=abcdef&chksm=8b11&scene=21#wechat_redirect";
const WX_OTHER_TRACKING: &str = "https://mp.weixin.qq.com/s?__biz=MzA5MTc4ODA2Mg%3D%3D&mid=2650000001&idx=1&sn=abcdef&scene=1&sessionid=9&clicktime=1&enterid=2&ascene=1&devicetype=android&pass_ticket=p";

#[tokio::test]
async fn wechat_article_dedup_across_share_and_clipper() {
    let env = TestEnv::new(Opts::default()).await;
    // 安卓分享进来（带跟踪参数）
    let r = env
        .post(
            "/share",
            json!({"text": format!("好文章 {WX_LONG}"), "client_id": "android-1"}),
        )
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    assert_eq!(
        r.data["source"]["url"],
        "https://mp.weixin.qq.com/s?__biz=MzA5MTc4ODA2Mg%3D%3D&mid=2650000001&idx=1&sn=abcdef"
    );
    assert!(
        r.data["source"]["original_url"]
            .as_str()
            .unwrap()
            .contains("chksm")
    );
    // 扩展收藏同一篇（不同的跟踪参数、不同的 client_id）：返回已有笔记
    let r = env
        .post(
            "/notes",
            json!({"kind": "clip", "title": "好文章", "client_id": "clip:xyz",
                   "source": {"app": "wechat", "url": WX_OTHER_TRACKING}}),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["id"], json!(id));
    // 再分享一次也一样
    let r = env.post("/share", json!({"text": WX_OTHER_TRACKING})).await;
    assert_eq!((r.status, r.data["id"].clone()), (200, json!(id)));
    // 短链形式单独去重
    let a = env
        .post(
            "/share",
            json!({"text": "https://mp.weixin.qq.com/s/AbC_123?scene=1#rd"}),
        )
        .await;
    let b = env
        .post(
            "/share",
            json!({"text": "https://mp.weixin.qq.com/s/AbC_123"}),
        )
        .await;
    assert_eq!((a.status, b.status), (201, 200));
    assert_eq!(a.data["id"], b.data["id"]);
    // 别人分享同一篇不受影响
    let bob = env.create_user("bob@example.com", "member");
    let bt = env.token_for(&bob, &["read", "write"]);
    let r = env
        .req_as(Some(&bt), "POST", "/share", Some(json!({"text": WX_LONG})))
        .await;
    assert_eq!(r.status, 201);
    assert_ne!(r.data["id"], json!(id));
    // 进了回收站的不算重复
    env.req("DELETE", &format!("/notes/{id}"), None).await;
    let r = env.post("/share", json!({"text": WX_LONG})).await;
    assert_eq!(r.status, 201);
    // 非微信链接行为不变：同一链接可以收藏多次
    let x = env
        .post(
            "/share",
            json!({"text": "https://example.com/a?utm_source=x"}),
        )
        .await;
    let y = env
        .post(
            "/share",
            json!({"text": "https://example.com/a?utm_source=x"}),
        )
        .await;
    assert_eq!((x.status, y.status), (201, 201));
    env.idle().await;
}

#[tokio::test]
async fn clipper_meta_kept_after_enrich() {
    let url = "https://example.com/post/1";
    let html = r#"<html><head><title>服务端抓到的标题</title><meta property="og:description" content="服务端描述"><meta property="og:image" content="https://example.com/og.png"></head></html>"#;
    let mut pages = HashMap::new();
    pages.insert(
        url.to_string(),
        SafeResponse {
            url: url.to_string(),
            status: 200,
            content_type: "text/html; charset=utf-8".into(),
            body: html.as_bytes().to_vec(),
            truncated: false,
        },
    );
    let env = TestEnv::new(Opts {
        fetcher: Some(Arc::new(MapFetcher(pages))),
        ..Default::default()
    })
    .await;
    let r = env
        .post(
            "/notes",
            json!({"kind": "clip", "title": "我改过的标题", "body_md": "正文 Markdown",
                   "tags": ["稍后读"], "client_id": "clip:abc",
                   "source": {"app": "web", "url": url, "meta": {
                       "title": "页面标题", "author": "作者甲", "published_at": "2026-11-30T10:00:00+08:00", "site": "例子博客"
                   }}}),
        )
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    env.idle().await;
    let n = env.get(&format!("/notes/{id}")).await.data;
    let m = &n["source"]["meta"];
    assert_eq!(n["source"]["enrich_status"], "done");
    assert_eq!(n["title"], "我改过的标题");
    assert_eq!(m["title"], "页面标题");
    assert_eq!(m["author"], "作者甲");
    assert_eq!(m["site"], "例子博客");
    assert_eq!(m["published_at"], "2026-11-30T02:00:00.000Z");
    // 缺的键由服务端补上
    assert_eq!(m["description"], "服务端描述");
    assert_eq!(m["image"], "https://example.com/og.png");
    // 同一 client_id 再收藏：返回已有
    let r = env
        .post(
            "/notes",
            json!({"kind": "clip", "client_id": "clip:abc", "source": {"app": "web", "url": url}}),
        )
        .await;
    assert_eq!((r.status, r.data["id"].clone()), (200, json!(id)));
    // meta 白名单
    let r = env
        .post(
            "/notes",
            json!({"kind": "clip", "source": {"app": "web", "url": url, "meta": {"cookie": "x"}}}),
        )
        .await;
    assert_eq!(r.status, 400);
    let r = env
        .post("/notes", json!({"kind": "clip", "source": {"app": "youtube", "url": "https://www.youtube.com/watch?v=1", "meta": {"image": "javascript:alert(1)"}}}))
        .await;
    assert_eq!(r.status, 400);
}

/// 真实清单：300 条旧数据全部按标题对上，再跑一遍 import-xhs 不新建。
#[tokio::test]
async fn real_list_all_300_match_by_title() {
    let Some(md) = std::env::var("NOTE_XHS_LIST")
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
    else {
        eprintln!("跳过：未设置 NOTE_XHS_LIST 或文件不存在");
        return;
    };
    let env = TestEnv::new(Opts::default()).await;
    import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, &md).unwrap();
    let albums = note_server::import_xhs::parse_xhs_markdown(&md);
    let items: Vec<Value> = albums
        .iter()
        .flat_map(|a| a.items.iter())
        .enumerate()
        .map(|(i, it)| xhs(5000 + i as u32, &it.title, None))
        .collect();
    assert_eq!(items.len(), 300);
    let (mut matched, mut created) = (0, 0);
    for chunk in items.chunks(200) {
        let r = sync(&env, None, "xhs", chunk.to_vec()).await;
        assert_eq!(r.status, 200, "{}", r.text);
        matched += r.data["matched_legacy"].as_u64().unwrap();
        created += r.data["created"].as_u64().unwrap();
    }
    assert_eq!((matched, created), (300, 0));
    let r = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, &md).unwrap();
    assert_eq!((r.notes_created, r.notes_skipped), (0, 300));
    let spaces = env.get("/spaces").await.data;
    assert_eq!(spaces[0]["note_count"], 300);
}

#[tokio::test]
async fn put_source_url_manual_link_wins_over_sync() {
    let env = TestEnv::new(Opts::default()).await;
    import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, LEGACY_MD).unwrap();
    let legacy = note_by_client(&env, "云南七日游").await;
    let id = legacy["id"].as_str().unwrap().to_string();
    let v0 = legacy["version"].as_i64().unwrap();

    // 校验：只收 http(s)，长度上限
    for bad in [
        json!({"url": "ftp://x.com/a"}),
        json!({"url": ""}),
        json!({}),
        json!({"url": format!("https://a.com/{}", "x".repeat(4100))}),
    ] {
        let r = env
            .req("PUT", &format!("/notes/{id}/source"), Some(bad))
            .await;
        assert_eq!(
            (r.status, r.data["error"]["code"].as_str()),
            (400, Some("invalid_url")),
            "{}",
            r.text
        );
    }
    // 越权：别人的笔记 404；只读令牌 403
    let bob = env.create_user("bob@example.com", "member");
    let bt = env.token_for(&bob, &["read", "write"]);
    let r = env
        .req_as(
            Some(&bt),
            "PUT",
            &format!("/notes/{id}/source"),
            Some(json!({"url": "https://example.com/x"})),
        )
        .await;
    assert_eq!(r.status, 404);
    let ro = env.token(&["read"]);
    let r = env
        .req_as(
            Some(&ro),
            "PUT",
            &format!("/notes/{id}/source"),
            Some(json!({"url": "https://example.com/x"})),
        )
        .await;
    assert_eq!(r.status, 403);

    // 手动补上小红书链接：app 重新识别、meta 清空并标记、补全排队、正文换成新模板、改用新幂等键
    let user_url = format!(
        "https://www.xiaohongshu.com/explore/{}?xsec_token=USER",
        nid(200)
    );
    let r = env
        .req(
            "PUT",
            &format!("/notes/{id}/source"),
            Some(json!({"url": format!("  {user_url} ")})),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    let n = &r.data;
    assert_eq!(n["version"].as_i64().unwrap(), v0 + 1);
    assert_eq!(n["source"]["app"], "xhs");
    assert_eq!(n["source"]["url"], json!(user_url));
    assert_eq!(n["source"]["original_url"], json!(user_url));
    assert_eq!(n["source"]["raw_payload"], Value::Null);
    assert_eq!(n["source"]["meta"]["url_by_user"], true);
    assert_eq!(n["source"]["enrich_status"], "pending");
    let body = n["body_md"].as_str().unwrap();
    assert!(
        !body.contains("待补") && body.contains(&user_url) && body.contains("- 专辑：旅游"),
        "{body}"
    );
    env.idle().await; // 测试里禁止联网，补全失败
    let after_enrich = env.get(&format!("/notes/{id}")).await.data;
    assert_eq!(after_enrich["source"]["enrich_status"], "failed");

    // 之后扩展同步同一条：链接保持用户填的，只补空字段
    let r = sync(
        &env,
        None,
        "xhs",
        vec![xhs(200, "云南七日游", Some(vec!["旅游"]))],
    )
    .await;
    assert_eq!(
        (r.data["updated"].as_u64(), r.data["created"].as_u64()),
        (Some(1), Some(0)),
        "{}",
        r.text
    );
    let n = env.get(&format!("/notes/{id}")).await.data;
    assert_eq!(n["source"]["url"], json!(user_url));
    assert_eq!(n["source"]["meta"]["author"], "作者200");
    assert_eq!(n["source"]["meta"]["url_by_user"], true);

    // 用户改过正文的笔记：手动改链接不动正文；非旧数据的普通笔记也能填
    let plain = env
        .post("/notes", json!({"kind": "memo", "body_md": "自己写的"}))
        .await
        .data;
    let r = env
        .req(
            "PUT",
            &format!("/notes/{}/source", plain["id"].as_str().unwrap()),
            Some(json!({"url": "https://www.bilibili.com/video/BV1xx411c7mD"})),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["body_md"], "自己写的");
    assert_eq!(r.data["source"]["app"], "bilibili");
    env.idle().await;
}

#[tokio::test]
async fn recent_uses_original_collection_time_and_stable_cursor() {
    let env = TestEnv::new(Opts::default()).await;
    let item = |id, at: &str| {
        let mut v = xhs(id, &format!("收藏{id}"), None);
        v["collected_at"] = json!(at);
        v
    };
    let newer = "2025-04-02T08:00:00+08:00";
    let older = "2024-04-02T00:00:00Z";
    sync(
        &env,
        None,
        "xhs",
        vec![item(1, newer), item(2, newer), item(3, older)],
    )
    .await;
    let path = "/notes?kind=clip&sort=recent&limit=1";
    let first = env.get(path).await.data;
    let next = |page: &Value| format!("{path}&cursor={}", page["next_cursor"].as_str().unwrap());
    assert_eq!(first["items"][0]["recent_at"], "2025-04-02T00:00:00.000Z");
    let second = env.get(&next(&first)).await.data;
    assert_eq!(
        second["items"][0]["recent_at"],
        first["items"][0]["recent_at"]
    );
    assert!(first["items"][0]["id"].as_str().unwrap() > second["items"][0]["id"].as_str().unwrap());
    let last = env.get(&next(&second)).await.data;
    assert_eq!(last["items"][0]["title"], "收藏3");
    assert!(last["next_cursor"].is_null());
    sync(&env, None, "xhs", vec![item(3, "2025-05-01T00:00:00Z")]).await;
    assert_eq!(env.get(path).await.data["items"][0]["title"], "收藏3");
}
