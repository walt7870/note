//! 文件管理：上传、文件夹、下载头、空间、隔离、转存、文本读取；设置 NOTE_TEST_S3_* 时另测 S3（MinIO）。

mod common;
use common::*;
use serde_json::{Value, json};
use std::time::Duration;

async fn upload(env: &TestEnv, query: &str, data: Vec<u8>) -> Res {
    env.req_with(
        "POST",
        &format!("/files/upload?{query}"),
        ReqOpts {
            body: Some(data),
            headers: vec![("content-type", "application/octet-stream".into())],
            ..Default::default()
        },
    )
    .await
}

async fn raw_get(
    env: &TestEnv,
    url: &str,
    token: Option<&str>,
    headers: &[(&str, &str)],
) -> reqwest::Response {
    let mut rb = env.client.get(env.url(url));
    if let Some(t) = token {
        rb = rb.header("authorization", format!("Bearer {t}"));
    }
    for (k, v) in headers {
        rb = rb.header(*k, *v);
    }
    rb.send().await.unwrap()
}

#[tokio::test]
async fn storage_views_respect_ownership_and_attachment_boundaries() {
    let env = TestEnv::new(Opts::default()).await;
    let folder = env.post("/files/folders", json!({"name":"docs"})).await;
    let parent = folder.data["id"].as_str().unwrap();
    let item = upload(
        &env,
        &format!("name=note.md&parent_id={parent}"),
        b"note".to_vec(),
    )
    .await;
    assert_eq!(item.status, 201);
    let req = env.post("/requirements", json!({"title":"internal"})).await;
    let id = req.data["id"].as_str().unwrap();
    let private = upload(
        &env,
        &format!("name=private.md&req_id={id}"),
        b"private".to_vec(),
    )
    .await;
    assert_eq!(private.status, 201);
    let hidden = format!("/files?file={}", private.data["id"].as_str().unwrap());
    assert_eq!(env.get(&hidden).await.status, 404);
    for view in ["recent", "document", "largest"] {
        let data = env.get(&format!("/files?view={view}")).await.data;
        assert_eq!(data["items"].as_array().unwrap().len(), 1);
        assert_eq!(data["items"][0]["id"], item.data["id"]);
    }
    let usage = env.get("/files/usage").await.data;
    assert_eq!(usage["categories"][0]["category"], "attachments");
    assert_eq!(usage["categories"][1]["bytes"], 4);
    let user = env.create_user("other@example.test", "member");
    let reader = env.token_for(&user, &["read"]);
    let other = env
        .req_as(Some(&reader), "GET", "/files?view=recent", None)
        .await;
    assert_eq!(other.data["items"], json!([]));
    assert_eq!(
        env.req_as(Some(&reader), "GET", "/admin/storage", None)
            .await
            .status,
        403
    );
    let admin = env.token(&["read", "admin"]);
    let stats = env
        .req_as(Some(&admin), "GET", "/admin/storage", None)
        .await;
    assert_eq!(stats.data["stores"][0]["bytes"], 11);
    assert!(!stats.text.contains("private.md"));

    let file = item.data["id"].as_str().unwrap();
    let locate = format!("/files?file={file}");
    assert_eq!(
        env.req_as(Some(&reader), "GET", &locate, None).await.status,
        404
    );
    upload(&env, "name=note.md", b"other".to_vec()).await;
    assert_eq!(env.get(&locate).await.data["folder"], parent);
    env.req(
        "PATCH",
        &format!("/files/{file}"),
        Some(json!({"name":"new.md","parent_id":null})),
    )
    .await;
    let moved = env.get(&locate).await.data;
    assert_eq!(moved["folder"], Value::Null);
    assert!(
        moved["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["id"] == file && f["name"] == "new.md")
    );
}

#[tokio::test]
async fn upload_list_download() {
    let env = TestEnv::new(Opts::default()).await;
    let r = upload(
        &env,
        "name=%E7%AC%94%E8%AE%B0.txt",
        "你好，文件".as_bytes().to_vec(),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let f = r.data.clone();
    assert_eq!(f["name"], "笔记.txt");
    assert_eq!(f["mime"], "text/plain");
    assert_eq!(f["size"], 15);
    assert_eq!(f["backend"], "local");
    assert_eq!(f["preview"], "text");
    assert_eq!(f["text"], true);

    let list = env.get("/files").await;
    assert_eq!(list.status, 200);
    assert_eq!(list.data["items"].as_array().unwrap().len(), 1);
    assert_eq!(list.data["usage"]["used_bytes"], 15);
    assert_eq!(list.data["usage"]["count"], 1);

    // 签名地址不需要令牌；默认是下载
    let dl = f["download_url"].as_str().unwrap();
    let res = raw_get(&env, dl, None, &[]).await;
    assert_eq!(res.status(), 200);
    let disp = res.headers()["content-disposition"]
        .to_str()
        .unwrap()
        .to_string();
    assert!(disp.starts_with("attachment;"), "{disp}");
    assert!(
        disp.contains("filename*=UTF-8''%E7%AC%94%E8%AE%B0.txt"),
        "{disp}"
    );
    assert_eq!(res.headers()["x-content-type-options"], "nosniff");
    assert!(
        res.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("sandbox")
    );
    assert_eq!(res.text().await.unwrap(), "你好，文件");

    // 内联预览：文本一律按 text/plain 返回
    let res = raw_get(&env, f["inline_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.headers()["content-type"], "text/plain; charset=utf-8");
    assert!(
        res.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("inline;")
    );

    // 改坏签名：没有令牌就 401
    let bad = dl.replace("sig=", "sig=x");
    assert_eq!(raw_get(&env, &bad, None, &[]).await.status(), 401);

    // Range
    let res = raw_get(&env, dl, None, &[("range", "bytes=0-2")]).await;
    assert_eq!(res.status(), 206);
    assert_eq!(res.headers()["content-range"], "bytes 0-2/15");
    assert_eq!(res.text().await.unwrap(), "你");

    // 文本读取
    let id = f["id"].as_str().unwrap();
    let t = env.get(&format!("/files/{id}/text")).await;
    assert_eq!(t.data["text"], "你好，文件");
    assert_eq!(t.data["truncated"], false);
    let t = env.get(&format!("/files/{id}/text?max=4")).await;
    assert_eq!(t.data["text"], "你");
    assert_eq!(t.data["truncated"], true);
}

#[tokio::test]
async fn dangerous_types_are_never_inline() {
    let env = TestEnv::new(Opts::default()).await;
    let html = b"<html><script>alert(document.cookie)</script></html>".to_vec();
    let r = upload(&env, "name=x.html", html).await;
    assert_eq!(r.status, 201);
    assert_eq!(r.data["mime"], "text/html");
    // HTML 只能当文本预览，下载时类型换成 octet-stream
    let res = raw_get(&env, r.data["download_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.headers()["content-type"], "application/octet-stream");
    assert!(
        res.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("attachment;")
    );
    let res = raw_get(&env, r.data["inline_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.headers()["content-type"], "text/plain; charset=utf-8");

    let svg =
        br#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#.to_vec();
    let r = upload(&env, "name=a.svg", svg).await;
    let res = raw_get(&env, r.data["download_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.headers()["content-type"], "application/octet-stream");

    // 扩展名是 .pdf、内容其实是 HTML：按内容判断为文本，只能以 text/plain 预览
    let r = upload(
        &env,
        "name=fake.pdf",
        b"<html><script>x()</script></html>".to_vec(),
    )
    .await;
    assert_eq!(r.data["mime"], "text/plain");
    let res = raw_get(&env, r.data["inline_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.headers()["content-type"], "text/plain; charset=utf-8");

    // 无法识别的二进制没有内联地址
    let r = upload(&env, "name=blob.dat", vec![0u8, 1, 2, 3, 0, 5]).await;
    assert_eq!(r.data["mime"], "application/octet-stream");
    assert!(r.data["inline_url"].is_null());
}

#[tokio::test]
async fn folders_move_rename_delete() {
    let env = TestEnv::new(Opts::default()).await;
    // 按路径上传，自动创建文件夹
    let r = upload(
        &env,
        "name=a.txt&folder=%E8%B5%84%E6%96%99/%E5%90%88%E5%90%8C",
        b"a".to_vec(),
    )
    .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let file_a = r.data["id"].as_str().unwrap().to_string();
    let list = env
        .get("/files?path=%E8%B5%84%E6%96%99/%E5%90%88%E5%90%8C")
        .await;
    assert_eq!(list.status, 200);
    assert_eq!(list.data["path"].as_array().unwrap().len(), 2);
    assert_eq!(list.data["path"][0]["name"], "资料");
    let contract = list.data["folder"].as_str().unwrap().to_string();
    let docs = list.data["path"][0]["id"].as_str().unwrap().to_string();

    // 同名自动改名
    let r = upload(
        &env,
        &format!("name=a.txt&parent_id={contract}"),
        b"b".to_vec(),
    )
    .await;
    assert_eq!(r.data["name"], "a (2).txt");

    // 改名冲突也自动改名
    let r = env
        .req(
            "PATCH",
            &format!("/files/{}", r.data["id"].as_str().unwrap()),
            Some(json!({"name": "a.txt"})),
        )
        .await;
    assert_eq!(r.data["name"], "a (2).txt");

    // 不能把文件夹移到自己的子文件夹
    let r = env
        .req(
            "PATCH",
            &format!("/files/{docs}"),
            Some(json!({"parent_id": contract})),
        )
        .await;
    assert_eq!(r.status, 400);
    // 移到根目录
    let r = env
        .req(
            "PATCH",
            &format!("/files/{contract}"),
            Some(json!({"parent_id": null})),
        )
        .await;
    assert_eq!(r.status, 200);
    assert!(r.data["parent_id"].is_null());
    // 文件移进别的文件夹
    let r = env
        .req(
            "PATCH",
            &format!("/files/{file_a}"),
            Some(json!({"parent_id": docs})),
        )
        .await;
    assert_eq!(r.data["parent_id"], json!(docs));
    // 不能移到文件下面
    let r = env
        .req(
            "PATCH",
            &format!("/files/{contract}"),
            Some(json!({"parent_id": file_a})),
        )
        .await;
    assert_eq!(r.status, 400);

    // 搜索
    let r = env.get("/files?q=a%20(2").await;
    assert_eq!(r.data["items"].as_array().unwrap().len(), 1);

    // 删除文件夹：连同内容，磁盘文件随后删除
    let files_dir = env.dir.path().join("files");
    let count_files = || walk(&files_dir);
    assert_eq!(count_files(), 2);
    let r = env.req("DELETE", &format!("/files/{contract}"), None).await;
    assert_eq!(r.status, 204);
    for _ in 0..50 {
        if count_files() == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(count_files(), 1);
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 1);
}

fn walk(dir: &std::path::Path) -> usize {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    rd.flatten()
        .map(|e| {
            if e.path().is_dir() {
                walk(&e.path())
            } else {
                1
            }
        })
        .sum()
}

#[tokio::test]
async fn limits_quota_and_scopes() {
    let mut cfg = test_files_config();
    cfg.max_file_bytes = 100;
    cfg.default_quota = 150;
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let r = upload(&env, "name=big", vec![b'x'; 101]).await;
    assert_eq!(r.status, 413);
    assert_eq!(r.data["error"]["code"], "file_too_large");
    assert_eq!(upload(&env, "name=a", vec![b'x'; 100]).await.status, 201);
    let r = upload(&env, "name=b", vec![b'x'; 60]).await;
    assert_eq!(r.status, 413);
    assert_eq!(r.data["error"]["code"], "quota_exceeded");
    // 缺文件名
    assert_eq!(upload(&env, "", vec![1]).await.status, 400);
    // 只读令牌不能上传
    let ro = env.token(&["read"]);
    let r = env
        .req_with(
            "POST",
            "/files/upload?name=x",
            ReqOpts {
                token: Some(Some(&ro)),
                body: Some(vec![1]),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 403);
    // 管理员调整文件空间
    let admin = env.token(&["read", "admin"]);
    let r = env
        .req_as(
            Some(&admin),
            "PATCH",
            &format!("/admin/users/{}", env.uid),
            Some(json!({"files_quota_mb": 1})),
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.data["files_storage"]["quota_bytes"], 1024 * 1024);
    assert_eq!(r.data["files_storage"]["custom"], true);
    assert_eq!(upload(&env, "name=b", vec![b'x'; 60]).await.status, 201);
}

#[tokio::test]
async fn uploads_bigger_than_the_json_body_limit() {
    let env = TestEnv::new(Opts::default()).await;
    let data: Vec<u8> = (0..25 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    let r = upload(&env, "name=big.bin", data.clone()).await;
    assert_eq!(r.status, 201, "{}", r.text);
    let res = raw_get(&env, r.data["download_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.bytes().await.unwrap().as_ref(), data.as_slice());
    // 临时目录已清空
    assert_eq!(walk(&env.dir.path().join("files-tmp")), 0);
}

#[tokio::test]
async fn users_are_isolated() {
    let env = TestEnv::new(Opts::default()).await;
    let r = upload(&env, "name=secret.txt", b"mine".to_vec()).await;
    let id = r.data["id"].as_str().unwrap().to_string();
    let other = env.create_user("other@example.com", "member");
    let tok = {
        let c = env.st.db.get().unwrap();
        note_server::auth::create_token(
            &c,
            &other,
            "t",
            &["read".into(), "write".into()],
            "api",
            None,
        )
        .unwrap()
        .token
    };
    for (m, p) in [
        ("GET", format!("/files/{id}")),
        ("GET", format!("/files/{id}/download")),
        ("GET", format!("/files/{id}/text")),
        ("DELETE", format!("/files/{id}")),
    ] {
        let r = env.req_as(Some(&tok), m, &p, None).await;
        assert_eq!(r.status, 404, "{m} {p}");
    }
    let r = env
        .req_as(
            Some(&tok),
            "PATCH",
            &format!("/files/{id}"),
            Some(json!({"name": "x"})),
        )
        .await;
    assert_eq!(r.status, 404);
    let r = env.req_as(Some(&tok), "GET", "/files", None).await;
    assert_eq!(r.data["items"].as_array().unwrap().len(), 0);
    // 不能上传到别人的文件夹
    let f = env.post("/files/folders", json!({"name": "私人"})).await;
    let fid = f.data["id"].as_str().unwrap();
    let r = env
        .req_with(
            "POST",
            &format!("/files/upload?name=x&parent_id={fid}"),
            ReqOpts {
                token: Some(Some(&tok)),
                body: Some(vec![1]),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 404);
}

// ───────────────── 转存 ─────────────────

async fn origin_server() -> std::net::SocketAddr {
    use axum::{Router, http::header, response::IntoResponse, routing::get};
    let app = Router::new()
        .route(
            "/report",
            get(|| async {
                (
                    [
                        (header::CONTENT_TYPE, "application/pdf"),
                        (
                            header::CONTENT_DISPOSITION,
                            "attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",
                        ),
                    ],
                    b"%PDF-1.4 test".to_vec(),
                )
                    .into_response()
            }),
        )
        .route("/big", get(|| async { vec![b'z'; 5000] }))
        .route(
            "/redirect",
            get(|| async { axum::response::Redirect::temporary("/report") }),
        )
        .route(
            "/gone",
            get(|| async { (axum::http::StatusCode::NOT_FOUND, "no") }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

async fn wait_ready(env: &TestEnv, id: &str) -> Value {
    for _ in 0..200 {
        let r = env.get(&format!("/files/{id}")).await;
        if r.data["status"] != "importing" {
            return r.data;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("转存没有结束");
}

#[tokio::test]
async fn import_from_url() {
    let mut cfg = test_files_config();
    cfg.max_file_bytes = 1000;
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let origin = origin_server().await;

    let r = env
        .post(
            "/files/import",
            json!({"url": format!("http://{origin}/redirect"), "folder": "下载"}),
        )
        .await;
    assert_eq!(r.status, 202, "{}", r.text);
    assert_eq!(r.data["status"], "importing");
    let f = wait_ready(&env, r.data["id"].as_str().unwrap()).await;
    assert_eq!(f["status"], "ready", "{f}");
    assert_eq!(f["name"], "报告.pdf");
    assert_eq!(f["mime"], "application/pdf");
    assert_eq!(f["source_url"], format!("http://{origin}/redirect"));
    assert_eq!(f["path"][0]["name"], "下载");
    let res = raw_get(&env, f["download_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.text().await.unwrap(), "%PDF-1.4 test");

    // 指定名称时不用对方给的文件名
    let r = env
        .post(
            "/files/import",
            json!({"url": format!("http://{origin}/report"), "name": "我的.pdf"}),
        )
        .await;
    let f = wait_ready(&env, r.data["id"].as_str().unwrap()).await;
    assert_eq!(f["name"], "我的.pdf");

    // 超过单个文件上限
    let r = env
        .post(
            "/files/import",
            json!({"url": format!("http://{origin}/big")}),
        )
        .await;
    let f = wait_ready(&env, r.data["id"].as_str().unwrap()).await;
    assert_eq!(f["status"], "failed");
    assert!(f["error"].as_str().unwrap().contains("上限"), "{f}");

    // 对方 404
    let r = env
        .post(
            "/files/import",
            json!({"url": format!("http://{origin}/gone")}),
        )
        .await;
    let f = wait_ready(&env, r.data["id"].as_str().unwrap()).await;
    assert_eq!(f["status"], "failed");
    assert!(f["error"].as_str().unwrap().contains("404"));
    // 失败的记录不占空间
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 26);

    assert_eq!(
        env.post("/files/import", json!({"url": "ftp://x/y"}))
            .await
            .status,
        400
    );
    assert_eq!(env.post("/files/import", json!({})).await.status, 400);
}

#[tokio::test]
async fn import_blocks_private_addresses() {
    // 正式的抓取器：只允许公网地址
    let env = TestEnv::new(Opts {
        import_fetcher: Some(std::sync::Arc::new(
            note_server::netguard::SafeFetcher::new(Default::default()).unwrap(),
        )),
        ..Default::default()
    })
    .await;
    for u in [
        "http://127.0.0.1:9/x",
        "http://169.254.169.254/latest/meta-data",
        "http://[::1]/x",
        "http://10.0.0.1/a",
    ] {
        let r = env.post("/files/import", json!({"url": u})).await;
        assert_eq!(r.status, 400, "{u}: {}", r.text);
        assert_eq!(r.data["error"]["code"], "blocked_url");
    }
}

#[tokio::test]
async fn interrupted_imports_are_marked_failed_on_start() {
    let env = TestEnv::new(Opts::default()).await;
    {
        let c = env.st.db.get().unwrap();
        c.execute(
            "INSERT INTO files (id, user_id, kind, name, status, created_at, updated_at) VALUES ('F1', ?, 'file', 'x', 'importing', 'a', 'a')",
            [&env.uid],
        )
        .unwrap();
    }
    note_server::files::recover(&env.st);
    let r = env.get("/files/F1").await;
    assert_eq!(r.data["status"], "failed");
}

// ───────────────── S3（需要本机 MinIO 等，未设置环境变量时跳过） ─────────────────

fn s3_config(proxy: bool) -> Option<note_server::objstore::FilesConfig> {
    let endpoint = std::env::var("NOTE_TEST_S3_ENDPOINT").ok()?;
    let mut m = std::collections::HashMap::new();
    m.insert("NOTE_FILES_BACKEND".into(), "s3".into());
    m.insert("NOTE_S3_ENDPOINT".into(), endpoint);
    m.insert(
        "NOTE_S3_BUCKET".into(),
        std::env::var("NOTE_TEST_S3_BUCKET").unwrap_or("note-test".into()),
    );
    m.insert(
        "NOTE_S3_ACCESS_KEY_ID".into(),
        std::env::var("NOTE_TEST_S3_ACCESS_KEY_ID").ok()?,
    );
    m.insert(
        "NOTE_S3_SECRET_ACCESS_KEY".into(),
        std::env::var("NOTE_TEST_S3_SECRET_ACCESS_KEY").ok()?,
    );
    m.insert(
        "NOTE_S3_PREFIX".into(),
        format!("test-{}", note_server::ulid::ulid()),
    );
    if proxy {
        m.insert("NOTE_S3_DOWNLOAD".into(), "proxy".into());
    }
    let mut c =
        note_server::objstore::FilesConfig::from_env(&note_server::config::EnvSource::Map(m))
            .unwrap();
    c.min_free_bytes = 0;
    Some(c)
}

#[tokio::test]
async fn s3_roundtrip() {
    let Some(cfg) = s3_config(false) else {
        eprintln!("跳过：未设置 NOTE_TEST_S3_ENDPOINT");
        return;
    };
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let s3 = env.st.files.0.store.s3.as_ref().unwrap();
    s3.check().await.expect("S3 探测");

    // 小文件单次 PUT；大文件（> 16 MB）走分片
    let small = "S3 里的文本".as_bytes().to_vec();
    let big: Vec<u8> = (0..(40 * 1024 * 1024 + 123))
        .map(|i| (i * 7 % 256) as u8)
        .collect();
    for (name, data) in [("small.txt", small), ("big.bin", big)] {
        let r = upload(&env, &format!("name={name}"), data.clone()).await;
        assert_eq!(r.status, 201, "{}", r.text);
        assert_eq!(r.data["backend"], "s3");
        // 302 到预签名地址，签名里固定了下载头
        let res = raw_get(&env, r.data["download_url"].as_str().unwrap(), None, &[]).await;
        assert_eq!(res.status(), 302);
        let loc = res.headers()["location"].to_str().unwrap().to_string();
        assert!(loc.contains("X-Amz-Signature="), "{loc}");
        let res = reqwest::get(&loc).await.unwrap();
        assert_eq!(res.status(), 200, "{}", loc);
        assert!(
            res.headers()["content-disposition"]
                .to_str()
                .unwrap()
                .starts_with("attachment;")
        );
        assert_eq!(
            res.bytes().await.unwrap().as_ref(),
            data.as_slice(),
            "{name}"
        );
        // 篡改预签名地址被拒
        let res = reqwest::get(loc.replace("attachment", "inline"))
            .await
            .unwrap();
        assert_eq!(res.status(), 403);
    }
    let list = env.get("/files").await;
    let text_id = list.data["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["name"] == "small.txt")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        env.get(&format!("/files/{text_id}/text")).await.data["text"],
        "S3 里的文本"
    );

    // 删除后对象也被删掉
    let key = {
        let c = env.st.db.get().unwrap();
        c.query_row(
            "SELECT object_key FROM files WHERE id = ?",
            [&text_id],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    assert_eq!(
        env.req("DELETE", &format!("/files/{text_id}"), None)
            .await
            .status,
        204
    );
    let mut gone = false;
    for _ in 0..100 {
        if s3.get(&key).await.is_err() {
            gone = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(gone, "对象没有被删除");
    // 清理剩余对象
    let r = env.get("/files").await;
    for f in r.data["items"].as_array().unwrap() {
        env.req(
            "DELETE",
            &format!("/files/{}", f["id"].as_str().unwrap()),
            None,
        )
        .await;
    }
}

#[tokio::test]
async fn s3_proxy_download() {
    let Some(cfg) = s3_config(true) else {
        return;
    };
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let r = upload(&env, "name=p.txt", b"proxied".to_vec()).await;
    assert_eq!(r.status, 201, "{}", r.text);
    let res = raw_get(&env, r.data["download_url"].as_str().unwrap(), None, &[]).await;
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["x-content-type-options"], "nosniff");
    assert_eq!(res.text().await.unwrap(), "proxied");
    env.req(
        "DELETE",
        &format!("/files/{}", r.data["id"].as_str().unwrap()),
        None,
    )
    .await;
}

#[tokio::test]
async fn deleting_an_import_stops_the_transfer() {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    let env = TestEnv::new(Opts {
        files: Some(test_files_config()),
        ..Default::default()
    })
    .await;
    // 慢速源：每 50 ms 发 64 KB，共 20 MB；记录已发出的块数
    let sent = Arc::new(AtomicUsize::new(0));
    let counter = sent.clone();
    let app = axum::Router::new().route(
        "/slow",
        axum::routing::get(move || {
            let counter = counter.clone();
            async move {
                let stream = futures_util::stream::unfold(0usize, move |i| {
                    let counter = counter.clone();
                    async move {
                        if i >= 320 {
                            return None;
                        }
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        counter.fetch_add(1, Ordering::SeqCst);
                        Some((
                            Ok::<_, std::io::Error>(bytes::Bytes::from(vec![b'x'; 64 * 1024])),
                            i + 1,
                        ))
                    }
                });
                axum::body::Body::from_stream(stream)
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let r = env
        .post(
            "/files/import",
            json!({"url": format!("http://{origin}/slow")}),
        )
        .await;
    assert_eq!(r.status, 202, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    // 等到确实在接收（进度每 256 KB 更新一次）
    for _ in 0..100 {
        let f = env.get(&format!("/files/{id}")).await.data;
        if f["progress"]["received"].as_i64().unwrap_or(0) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(sent.load(Ordering::SeqCst) > 0);
    assert_eq!(
        env.req("DELETE", &format!("/files/{id}"), None)
            .await
            .status,
        204
    );
    // 停止后源不再发送
    tokio::time::sleep(Duration::from_millis(400)).await;
    let after = sent.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(sent.load(Ordering::SeqCst), after, "删除后转存仍在继续");
    assert!(after < 320);
    assert_eq!(env.get(&format!("/files/{id}")).await.status, 404);
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 0);
    // 临时文件已清理
    let tmp = env.dir.path().join("files-tmp");
    let left = std::fs::read_dir(&tmp).map(|d| d.count()).unwrap_or(0);
    assert_eq!(left, 0);
}

#[tokio::test]
async fn named_storage_is_explicit_and_never_falls_back() {
    let vars = [
        ("NOTE_FILES_NODES", "home,private"),
        ("NOTE_NODE_HOME_USERS", "*"),
        ("NOTE_NODE_HOME_NAME", "Home"),
        ("NOTE_NODE_PRIVATE_USERS", "different-user"),
    ];
    let mut values: std::collections::HashMap<String, String> = vars
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect();
    for node in ["HOME", "PRIVATE"] {
        for (k, v) in [
            ("ENDPOINT", "http://127.0.0.1:1"),
            ("BUCKET", "test"),
            ("ACCESS_KEY_ID", "test"),
            ("SECRET_ACCESS_KEY", "dummy"),
        ] {
            values.insert(format!("NOTE_NODE_{node}_{k}"), v.into());
        }
    }
    let mut cfg =
        note_server::objstore::FilesConfig::from_env(&note_server::config::EnvSource::Map(values))
            .unwrap();
    cfg.min_free_bytes = 0;
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let usage = env.get("/files/usage").await;
    assert_eq!(
        usage.data["destinations"],
        json!([{"id":"local"},{"id":"home","name":"Home"}])
    );
    for id in ["unknown", "private", "s3"] {
        assert_eq!(
            upload(&env, &format!("name=a&node={id}"), vec![1])
                .await
                .status,
            400
        );
        assert_eq!(
            env.post(
                "/files/import",
                json!({"url":"https://example.com","node":id})
            )
            .await
            .status,
            400
        );
    }
    assert_eq!(upload(&env, "name=a&node=home", vec![1]).await.status, 502);
    assert_eq!(env.get("/files/usage").await.data["count"], 0);
    let local = upload(&env, "name=a&node=local", vec![1]).await;
    assert_eq!(local.data["node"], "local");
    let id = local.data["id"].as_str().unwrap();
    env.st
        .db
        .get()
        .unwrap()
        .execute("UPDATE files SET backend='retired' WHERE id=?", [id])
        .unwrap();
    assert_eq!(env.get(&format!("/files/{id}/download")).await.status, 503);
    assert_eq!(
        env.req("DELETE", &format!("/files/{id}"), None)
            .await
            .status,
        204
    );
    let queued: i64 = env
        .st
        .db
        .get()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM file_deletions WHERE backend='retired'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(queued, 1);
}

#[tokio::test]
async fn relocate_keeps_links_and_counts_one_copy_per_request() {
    let Some(mut cfg) = s3_config(true) else {
        return;
    };
    let mut archive = cfg.s3.clone().unwrap();
    archive.prefix.push_str("archive/");
    cfg.nodes.insert(
        "archive".into(),
        note_server::objstore::StorageNode {
            name: "Archive".into(),
            users: vec!["*".into()],
            config: archive,
        },
    );
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let original = upload(&env, "name=file.bin", b"original".to_vec())
        .await
        .data;
    let id = original["id"].as_str().unwrap();
    let link = original["download_url"].as_str().unwrap();
    let endpoint = format!("/files/{id}/relocate");
    let share = env
        .post(
            &format!("/shares/file/{id}/links"),
            json!({"expires_in_hours":2}),
        )
        .await;
    assert_eq!(share.status, 201);
    let session = env.login("owner@example.com", PASSWORD).await;
    let login = session.data["token"].as_str();
    let task = env
        .req_as(
            login,
            "POST",
            &format!("/files/{id}/work"),
            Some(json!({"task":"read"})),
        )
        .await;
    assert_eq!(task.status, 200);
    let move_request = json!({"node":"archive","copy":false,"request_id":"first"});
    let other = env.create_user("other@example.test", "member");
    let token = env.token_for(&other, &["read", "write"]);
    assert_eq!(
        env.req_as(Some(&token), "POST", &endpoint, Some(move_request.clone()))
            .await
            .status,
        404
    );
    let moved = env.post(&endpoint, move_request.clone()).await;
    assert_eq!(moved.status, 200, "{}", moved.text);
    assert_eq!(moved.data["id"], id);
    assert_eq!(moved.data["node"], "archive");
    assert_eq!(env.post(&endpoint, move_request).await.data["id"], id);
    assert_eq!(
        raw_get(&env, link, None, &[]).await.text().await.unwrap(),
        "original"
    );
    let opened = env
        .public_post("/public/share/open", json!({"token":share.data["token"]}))
        .await;
    assert_eq!(opened.status, 200);
    for url in [
        &opened.data["content"]["download_url"],
        &task.data["download"],
    ] {
        assert_eq!(
            raw_get(&env, url.as_str().unwrap(), None, &[])
                .await
                .text()
                .await
                .unwrap(),
            "original"
        );
    }
    let nodes = env.get("/files/nodes").await.data;
    assert_eq!(nodes["items"][0]["used_bytes"], 0);
    assert_eq!(nodes["items"][1]["used_bytes"], 8);
    assert_eq!(nodes["items"][1]["status"], "online");
    assert!(nodes["items"][1]["free_bytes"].is_null());
    let copy = json!({"node":"s3","copy":true,"request_id":"second"});
    let (one, two) = tokio::join!(env.post(&endpoint, copy.clone()), env.post(&endpoint, copy));
    assert_eq!(one.status, 200);
    assert_eq!(one.data["id"], two.data["id"]);
    assert_ne!(one.data["id"], id);
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 16);
    assert_eq!(
        env.post(
            &endpoint,
            json!({"node":"s3","copy":false,"request_id":"third"})
        )
        .await
        .data["id"],
        id
    );
    assert_eq!(
        raw_get(&env, link, None, &[]).await.text().await.unwrap(),
        "original"
    );
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 16);
}

#[tokio::test]
async fn relocation_rejects_corrupt_target_and_can_retry_after_outage() {
    use axum::{Router, routing::put};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let mode = Arc::new(AtomicUsize::new(0));
    let fault = mode.clone();
    let service = Router::new().route(
        "/{*path}",
        put(|| async {})
            .delete(|| async {})
            .get(move || async move {
                match fault.load(Ordering::SeqCst) {
                    0 => "wrong",
                    1 => "sh",
                    _ => "right",
                }
            }),
    );
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap();
    let mut vars = std::collections::HashMap::new();
    vars.insert("NOTE_FILES_NODES".into(), "test".into());
    for (key, value) in [
        ("ENDPOINT", format!("http://{address}")),
        ("BUCKET", "test".into()),
        ("USERS", "*".into()),
        ("ACCESS_KEY_ID", note_server::ulid::ulid()),
        ("SECRET_ACCESS_KEY", note_server::ulid::ulid()),
    ] {
        vars.insert(format!("NOTE_NODE_TEST_{key}"), value);
    }
    let mut cfg =
        note_server::objstore::FilesConfig::from_env(&note_server::config::EnvSource::Map(vars))
            .unwrap();
    cfg.min_free_bytes = 0;
    cfg.default_quota = 5;
    let env = TestEnv::new(Opts {
        files: Some(cfg),
        ..Default::default()
    })
    .await;
    let file = upload(&env, "name=test.txt", b"right".to_vec()).await.data;
    let id = file["id"].as_str().unwrap();
    let path = format!("/files/{id}/relocate");
    let body = json!({"node":"test","copy":false,"request_id":"retry"});
    let task = tokio::spawn(async move { axum::serve(socket, service).await.unwrap() });
    assert_eq!(
        env.post(
            &path,
            json!({"node":"test","copy":true,"request_id":"copy"})
        )
        .await
        .status,
        413
    );
    for m in [0, 1] {
        mode.store(m, Ordering::SeqCst);
        let rejected = env.post(&path, body.clone()).await;
        assert_eq!(rejected.data["error"]["code"], "verification_failed");
        assert_eq!(env.get(&format!("/files/{id}")).await.data["node"], "local");
        assert_eq!(
            raw_get(&env, file["download_url"].as_str().unwrap(), None, &[])
                .await
                .text()
                .await
                .unwrap(),
            "right"
        );
        assert_eq!(env.get("/files/usage").await.data["used_bytes"], 5);
    }
    mode.store(2, Ordering::SeqCst);
    assert_eq!(env.post(&path, body).await.data["node"], "test");
    task.abort();
    let back = json!({"node":"local","copy":false,"request_id":"back"});
    assert_eq!(env.post(&path, back).await.status, 502);
    assert_eq!(env.get(&format!("/files/{id}")).await.data["node"], "test");
    assert_eq!(env.get("/files/usage").await.data["used_bytes"], 5);
}
