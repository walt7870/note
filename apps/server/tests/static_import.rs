//! 静态文件（对应 static.test.ts）与小红书清单导入（对应 import.test.ts）。

mod common;
use common::*;
use note_server::import_xhs::{SPACE_NAME, import_xhs};
use note_server::store::Store;
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::sync::Arc;

/// 用原始 TCP 发请求，避免客户端先把 `%2e%2e` 之类的路径规范化掉。
fn raw_get(addr: std::net::SocketAddr, path: &str) -> (u16, String) {
    let mut s = std::net::TcpStream::connect(addr).unwrap();
    write!(
        s,
        "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut buf = String::new();
    s.read_to_string(&mut buf).unwrap();
    let status = buf.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, buf)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn static_files_redirect_cache_spa_traversal() {
    let outer = tempfile::tempdir().unwrap();
    let dist = outer.path().join("dist");
    std::fs::create_dir_all(dist.join("assets")).unwrap();
    std::fs::write(
        dist.join("index.html"),
        "<!doctype html><title>note</title>",
    )
    .unwrap();
    std::fs::write(dist.join("assets/app-abc123.js"), "console.log(1)").unwrap();
    std::fs::write(dist.join("manifest.webmanifest"), "{}").unwrap();
    std::fs::write(dist.join("icon.png"), png()).unwrap();
    std::fs::write(outer.path().join("secret.txt"), "secret").unwrap();
    let env = TestEnv::new(Opts {
        web_dist: Some(dist.clone()),
        ..Default::default()
    })
    .await;
    let get = |p: &'static str| {
        let env = &env;
        async move {
            env.req_with(
                "GET",
                p,
                ReqOpts {
                    token: Some(None),
                    ..Default::default()
                },
            )
            .await
        }
    };
    let r0 = get("/note").await;
    assert_eq!(r0.status, 301);
    assert_eq!(r0.header("location").as_deref(), Some("/note/"));
    assert_eq!(
        get("/note?x=1").await.header("location").as_deref(),
        Some("/note/?x=1")
    );
    let r1 = get("/note/").await;
    assert_eq!(r1.status, 200);
    assert_eq!(r1.header("cache-control").as_deref(), Some("no-cache"));
    assert_eq!(
        r1.header("content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );
    assert!(r1.text.contains("<title>note"));
    let r2 = get("/note/assets/app-abc123.js").await;
    assert_eq!(
        r2.header("cache-control").as_deref(),
        Some("public, max-age=31536000, immutable")
    );
    assert!(r2.header("content-type").unwrap().contains("javascript"));
    assert_eq!(
        r2.header("x-content-type-options").as_deref(),
        Some("nosniff")
    );
    assert_eq!(
        get("/note/manifest.webmanifest")
            .await
            .header("cache-control")
            .as_deref(),
        Some("no-cache")
    );
    assert_eq!(
        get("/note/icon.png")
            .await
            .header("cache-control")
            .as_deref(),
        Some("public, max-age=3600")
    );
    assert_eq!(
        get("/note/index.html")
            .await
            .header("cache-control")
            .as_deref(),
        Some("no-cache")
    );
    let spa = get("/note/inbox").await;
    assert_eq!(spa.status, 200);
    assert!(spa.text.contains("<title>note"));
    assert_eq!(get("/note/deep/route/x").await.status, 200);
    assert_eq!(get("/note/missing.png").await.status, 404);
    // 目录穿越：原始请求行
    for p in [
        "/note/..%2fsecret.txt",
        "/note/%2e%2e/secret.txt",
        "/note/%2e%2e%2fsecret.txt",
        "/note/../secret.txt",
        "/note/..%5csecret.txt",
    ] {
        let (status, body) = raw_get(env.addr, p);
        assert!(
            !body.contains("secret\r\n") && !body.ends_with("secret"),
            "{p}"
        );
        assert_eq!(status, 404, "{p}");
    }
    let api404 = get("/note/api/v1/nope").await;
    assert_eq!(api404.status, 404);
    assert_eq!(
        api404.data,
        json!({"error": {"code": "not_found", "message": "接口不存在"}})
    );
    assert_eq!(get("/note/api").await.data["error"]["code"], "not_found");
    assert_eq!(
        get("/note/api/v2/x").await.data["error"]["code"],
        "not_found"
    );
    let other_url = format!("http://{}/other", env.addr);
    let other = env
        .req_with(
            "GET",
            &other_url,
            ReqOpts {
                token: Some(None),
                ..Default::default()
            },
        )
        .await;
    assert_eq!((other.status, other.text.as_str()), (404, "Not Found"));
    let post_web = env
        .req_with(
            "POST",
            "/note/inbox",
            ReqOpts {
                token: Some(None),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(
        (post_web.status, post_web.text.as_str()),
        (404, "Not Found")
    );
    let head = env
        .client
        .head(format!("http://{}/note/", env.addr))
        .send()
        .await
        .unwrap();
    assert_eq!(head.status(), 200);
    assert!(
        head.headers()["content-length"]
            .to_str()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > 0
    );

    // 没有 Web 构建产物时只提供接口
    let bare = TestEnv::new(Opts::default()).await;
    assert_eq!(
        bare.req_with(
            "GET",
            "/note/",
            ReqOpts {
                token: Some(None),
                ..Default::default()
            }
        )
        .await
        .status,
        404
    );
}

#[tokio::test]
async fn root_base_path() {
    let env = TestEnv::new(Opts {
        base_path: Some(String::new()),
        ..Default::default()
    })
    .await;
    assert_eq!(env.get("/health").await.data["ok"], true);
    let r = env
        .req_with(
            "GET",
            &format!("http://{}/api/v1/health", env.addr),
            ReqOpts {
                token: Some(None),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 200);
    let n = env
        .req_with(
            "GET",
            &format!("http://{}/whatever", env.addr),
            ReqOpts {
                token: Some(None),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(n.status, 404);
}

const SAMPLE: &str = "# 小红书收藏分类清单\n\n说明文字，- 不是列表 <!--999-->\n\n## 大模型\n\n- 手推 KV Cache｜大模型的省钱神器 <!--16-->\n- 最生动直观的大模型KV Cache介绍 <!--81-->\n\n## 旅游\n\n- 云南七日游 <!--200-->\n";

fn store() -> Store {
    Store::new(Arc::new(|_uid: &str, id: &str| id.to_string()))
}

#[tokio::test]
async fn import_idempotent_searchable_in_tree() {
    let env = TestEnv::new(Opts::default()).await;
    let r1 = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, SAMPLE).unwrap();
    assert!(r1.space_created);
    assert_eq!((r1.folders_created, r1.notes_created), (2, 3));
    let r2 = import_xhs(
        &store(),
        &mut env.st.db.get().unwrap(),
        &env.uid,
        &format!("{SAMPLE}\n- 新增一条 <!--201-->\n"),
    )
    .unwrap();
    assert!(!r2.space_created);
    assert_eq!(r2.space_id, r1.space_id);
    assert_eq!(
        (r2.folders_created, r2.notes_created, r2.notes_skipped),
        (0, 1, 3)
    );

    let spaces = env.get("/spaces").await.data;
    assert_eq!(
        spaces
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["name"] == SPACE_NAME)
            .count(),
        1
    );
    let tree = env.get(&format!("/spaces/{}/tree", r1.space_id)).await.data;
    let shape: Vec<(String, String, usize)> = tree
        .as_array()
        .unwrap()
        .iter()
        .map(|n| {
            (
                n["title"].as_str().unwrap().into(),
                n["kind"].as_str().unwrap().into(),
                n["children"].as_array().unwrap().len(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        vec![
            ("大模型".into(), "folder".into(), 2),
            ("旅游".into(), "folder".into(), 2)
        ]
    );
    let hits = env.search("KV Cache").await;
    assert_eq!(hits.len(), 2);
    let n = env
        .get(&format!("/notes/{}", hits[0]["id"].as_str().unwrap()))
        .await
        .data;
    assert_eq!(n["kind"], "clip");
    assert_eq!(n["status"], "filed");
    assert_eq!(n["source"]["app"], "xhs");
    assert_eq!(n["tags"], json!(["xhs:大模型"]));
    assert!(
        n["body_md"]
            .as_str()
            .unwrap()
            .contains("来自小红书收藏清单，原链接待补")
    );
}

/// 真实收藏清单不进仓库：用环境变量 NOTE_XHS_LIST 指向本机文件，未设置时跳过。
fn real_list() -> Option<String> {
    std::fs::read_to_string(std::env::var("NOTE_XHS_LIST").ok()?).ok()
}

#[tokio::test]
async fn real_list_14_albums_300_notes_second_run_zero() {
    let Some(md) = real_list() else {
        eprintln!("跳过：未设置 NOTE_XHS_LIST 或文件不存在");
        return;
    };
    let env = TestEnv::new(Opts::default()).await;
    let r1 = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, &md).unwrap();
    assert_eq!((r1.folders_created, r1.notes_created), (14, 300));
    let r2 = import_xhs(&store(), &mut env.st.db.get().unwrap(), &env.uid, &md).unwrap();
    assert_eq!(
        (r2.folders_created, r2.notes_created, r2.notes_skipped),
        (0, 0, 300)
    );
    let hits = env.search("KV Cache").await;
    assert!(hits.len() >= 2);
    assert!(hits.iter().all(|h| {
        h["tags"]
            .as_array()
            .unwrap()
            .contains(&Value::from("xhs:大模型"))
    }));
    let spaces = env.get("/spaces").await.data;
    assert_eq!(spaces[0]["note_count"], 300);
}
