//! 公开下载目录 `{BASE_PATH}/download/*`：无需认证、index、缓存、MIME、Content-Disposition、Range、防穿越。

mod common;
use common::*;
use serde_json::json;
use std::io::{Read, Write};

fn raw_get(addr: std::net::SocketAddr, path: &str) -> (u16, String) {
    let mut s = std::net::TcpStream::connect(addr).unwrap();
    write!(
        s,
        "GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).unwrap();
    let text = String::from_utf8_lossy(&buf).into_owned();
    (
        text.split_whitespace().nth(1).unwrap().parse().unwrap(),
        text,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn public_downloads() {
    let env = TestEnv::new(Opts::default()).await;
    let dl = env.dir.path().join("downloads");
    std::fs::create_dir_all(dl.join("beta")).unwrap();
    std::fs::create_dir_all(dl.join("empty")).unwrap();
    std::fs::write(dl.join("index.html"), "<!doctype html><title>下载</title>").unwrap();
    let apk: Vec<u8> = (0..=255u8).cycle().take(5000).collect();
    std::fs::write(dl.join("note-1.2.0.apk"), &apk).unwrap();
    std::fs::write(dl.join("note-1.2.0-setup.exe"), b"MZ").unwrap();
    std::fs::write(dl.join("note-1.2.0.msi"), b"msi").unwrap();
    std::fs::write(dl.join("note-latest.apk"), b"latest").unwrap();
    std::fs::write(
        dl.join("manifest.json"),
        json!({"version": "1.2.0", "files": [{"file": "note-1.2.0.apk", "display_name": "笔记 1.2.0.apk"}]}).to_string(),
    )
    .unwrap();
    std::fs::write(dl.join("beta/index.html"), "beta").unwrap();
    std::fs::write(dl.join(".secret"), "hidden").unwrap();
    std::fs::write(env.dir.path().join("signing-secret-copy"), "TOPSECRET").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        env.dir.path().join("signing-secret-copy"),
        dl.join("escape.txt"),
    )
    .unwrap();

    let get = |p: String, headers: Vec<(&'static str, String)>| {
        let env = &env;
        async move {
            env.req_with(
                "GET",
                &p,
                ReqOpts {
                    token: Some(None),
                    headers,
                    ..Default::default()
                },
            )
            .await
        }
    };
    let base = "/note/download";

    let r = get(base.to_string(), vec![]).await;
    assert_eq!(
        (r.status, r.header("location").as_deref()),
        (301, Some("/note/download/"))
    );
    let idx = get(format!("{base}/"), vec![]).await;
    assert_eq!(idx.status, 200);
    assert!(idx.text.contains("下载"));
    assert_eq!(idx.header("cache-control").as_deref(), Some("no-cache"));
    assert_eq!(
        idx.header("content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );
    assert_eq!(
        idx.header("x-content-type-options").as_deref(),
        Some("nosniff")
    );
    assert_eq!(get(format!("{base}/index.html"), vec![]).await.status, 200);
    assert_eq!(get(format!("{base}/beta/"), vec![]).await.text, "beta");
    // 页面目录不带结尾斜杠：301 补上（如英文下载页 /download/en → /download/en/），查询串保留
    let r = get(format!("{base}/beta"), vec![]).await;
    assert_eq!(
        (r.status, r.header("location").as_deref()),
        (301, Some("/note/download/beta/"))
    );
    let r = get(format!("{base}/beta?x=1"), vec![]).await;
    assert_eq!(
        r.header("location").as_deref(),
        Some("/note/download/beta/?x=1")
    );
    assert_eq!(get(format!("{base}/nosuchdir"), vec![]).await.status, 404);
    // 不列目录
    assert_eq!(get(format!("{base}/empty/"), vec![]).await.status, 404);
    let m = get(format!("{base}/manifest.json"), vec![]).await;
    assert_eq!(m.header("cache-control").as_deref(), Some("no-cache"));
    assert_eq!(m.data["version"], "1.2.0");
    assert_eq!(
        m.header("access-control-allow-origin").as_deref(),
        Some("*")
    );

    let a = get(format!("{base}/note-1.2.0.apk"), vec![]).await;
    assert_eq!(a.status, 200);
    // 安装包本身不需要跨域读取，不带 CORS 头
    assert_eq!(a.header("access-control-allow-origin"), None);
    assert_eq!(
        a.header("content-type").as_deref(),
        Some("application/vnd.android.package-archive")
    );
    assert_eq!(
        a.header("cache-control").as_deref(),
        Some("public, max-age=31536000, immutable")
    );
    assert_eq!(a.header("accept-ranges").as_deref(), Some("bytes"));
    assert_eq!(a.header("content-length").as_deref(), Some("5000"));
    assert_eq!(
        a.header("content-disposition").as_deref(),
        Some(
            "attachment; filename=\"note-1.2.0.apk\"; filename*=UTF-8''%E7%AC%94%E8%AE%B0%201.2.0.apk"
        )
    );
    let exe = get(format!("{base}/note-1.2.0-setup.exe"), vec![]).await;
    assert_eq!(
        exe.header("content-type").as_deref(),
        Some("application/vnd.microsoft.portable-executable")
    );
    assert_eq!(
        exe.header("content-disposition").as_deref(),
        Some("attachment; filename=\"note-1.2.0-setup.exe\"")
    );
    assert_eq!(
        get(format!("{base}/note-1.2.0.msi"), vec![])
            .await
            .header("content-type")
            .as_deref(),
        Some("application/x-msi")
    );
    assert_eq!(
        get(format!("{base}/note-latest.apk"), vec![])
            .await
            .header("cache-control")
            .as_deref(),
        Some("public, max-age=300")
    );

    // Range 断点续传
    let bytes = |r: &Res| r.text.len();
    let part = env
        .client
        .get(env.url(&format!("{base}/note-1.2.0.apk")))
        .header("range", "bytes=1000-1999")
        .send()
        .await
        .unwrap();
    assert_eq!(part.status(), 206);
    assert_eq!(part.headers()["content-range"], "bytes 1000-1999/5000");
    assert_eq!(part.headers()["content-length"], "1000");
    assert_eq!(
        part.bytes().await.unwrap().to_vec(),
        apk[1000..2000].to_vec()
    );
    let tail = env
        .client
        .get(env.url(&format!("{base}/note-1.2.0.apk")))
        .header("range", "bytes=4990-")
        .send()
        .await
        .unwrap();
    assert_eq!(tail.status(), 206);
    assert_eq!(tail.bytes().await.unwrap().to_vec(), apk[4990..].to_vec());
    let r416 = get(
        format!("{base}/note-1.2.0.apk"),
        vec![("range", "bytes=6000-".into())],
    )
    .await;
    assert_eq!(r416.status, 416);
    assert_eq!(
        r416.header("content-range").as_deref(),
        Some("bytes */5000")
    );
    // If-Range 不匹配时返回整个文件
    let stale = get(
        format!("{base}/note-1.2.0.apk"),
        vec![
            ("range", "bytes=0-9".into()),
            ("if-range", "\"old\"".into()),
        ],
    )
    .await;
    assert_eq!(stale.status, 200);
    let etag = a.header("etag").unwrap();
    let fresh = get(
        format!("{base}/note-1.2.0.apk"),
        vec![("range", "bytes=0-9".into()), ("if-range", etag)],
    )
    .await;
    assert_eq!(fresh.status, 206);
    assert_eq!(bytes(&fresh), 10);
    let head = env
        .client
        .head(env.url(&format!("{base}/note-1.2.0.apk")))
        .send()
        .await
        .unwrap();
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], "5000");

    // 防穿越、隐藏文件、符号链接逃逸、不存在
    for p in [
        "/note/download/../signing-secret-copy",
        "/note/download/..%2fsigning-secret-copy",
        "/note/download/%2e%2e/signing-secret-copy",
        "/note/download/%2e%2e%2fnote.db",
        "/note/download/..%5cnote.db",
        "/note/download/.secret",
        "/note/download/beta/../../note.db",
        "/note/download/escape.txt",
        "/note/download/missing.apk",
        "/note/download/%00",
    ] {
        let (status, body) = raw_get(env.addr, p);
        assert_eq!(status, 404, "{p}");
        assert!(
            !body.contains("TOPSECRET") && !body.contains("hidden") && !body.contains("SQLite"),
            "{p}"
        );
    }

    // 下载目录不存在时 404
    let bare = TestEnv::new(Opts::default()).await;
    assert_eq!(
        bare.req_with(
            "GET",
            "/note/download/",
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
async fn tauri_origins_allowed() {
    let env = TestEnv::new(Opts::default()).await;
    for o in [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ] {
        let r = env
            .req_with(
                "GET",
                "/health",
                ReqOpts {
                    headers: vec![("origin", o.into())],
                    ..Default::default()
                },
            )
            .await;
        assert_eq!(r.header("access-control-allow-origin").as_deref(), Some(o));
    }
}

/// 官网 `{BASE_PATH}/site/*`：来自下载目录的 site/ 子目录；页面目录补结尾斜杠；不能借此读到下载目录本身或穿越。
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn public_site() {
    let env = TestEnv::new(Opts::default()).await;
    let dl = env.dir.path().join("downloads");
    std::fs::create_dir_all(dl.join("site/guide")).unwrap();
    std::fs::write(dl.join("index.html"), "download-page").unwrap();
    std::fs::write(
        dl.join("site/index.html"),
        "<!doctype html><title>笔记</title>",
    )
    .unwrap();
    std::fs::write(dl.join("site/guide/index.html"), "guide").unwrap();
    std::fs::write(dl.join("site/shot.webp"), b"RIFF").unwrap();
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
    let r = get("/note/site").await;
    assert_eq!(
        (r.status, r.header("location").as_deref()),
        (301, Some("/note/site/"))
    );
    let r = get("/note/site/guide").await;
    assert_eq!(
        (r.status, r.header("location").as_deref()),
        (301, Some("/note/site/guide/"))
    );
    let r = get("/note/site/").await;
    assert_eq!(r.status, 200);
    assert!(r.text.contains("笔记"));
    assert_eq!(r.header("cache-control").as_deref(), Some("no-cache"));
    assert_eq!(get("/note/site/guide/").await.text, "guide");
    let img = get("/note/site/shot.webp").await;
    assert_eq!(
        (img.status, img.header("content-type").as_deref()),
        (200, Some("image/webp"))
    );
    assert_eq!(get("/note/site/missing.html").await.status, 404);
    assert_eq!(get("/note/site/..%2findex.html").await.status, 404);
    assert_eq!(get("/note/site/../index.html").await.status, 404);
}
