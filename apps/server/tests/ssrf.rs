//! SSRF 防护（对应 Node 版 ssrf.test.ts）：DNS 解析校验、重定向逐跳检查、次数上限、超时、1 MB 上限，
//! 以及「连接的就是校验过的地址」。另含经由真实抓取器的端到端补全。

mod common;
use axum::Router;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::IntoResponse;
use axum::routing::get;
use common::*;
use note_server::netguard::{
    AllowFn, FetchError, PageFetcher, ResolveFn, SafeFetchOptions, SafeFetcher, is_public_ip,
};
use serde_json::json;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

fn fake_resolver(map: &[(&str, &[&str])], calls: Arc<AtomicUsize>) -> ResolveFn {
    let map: HashMap<String, Vec<IpAddr>> = map
        .iter()
        .map(|(h, ips)| {
            (
                h.to_string(),
                ips.iter().map(|i| i.parse().unwrap()).collect(),
            )
        })
        .collect();
    let map = Arc::new(map);
    Arc::new(move |host: String| {
        let map = map.clone();
        calls.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            map.get(&host).cloned().ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, format!("ENOTFOUND {host}"))
            })
        })
    })
}

fn allow_loopback_too() -> AllowFn {
    Arc::new(|ip: IpAddr| ip == IpAddr::from([127, 0, 0, 1]) || is_public_ip(ip))
}

fn redirect(to: &str) -> impl IntoResponse + use<> {
    let mut h = HeaderMap::new();
    h.insert(header::LOCATION, to.parse().unwrap());
    (StatusCode::FOUND, h)
}

async fn mock_server() -> SocketAddr {
    let gz = {
        use std::io::Write;
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(&vec![b'b'; 3 * 1024 * 1024]).unwrap();
        e.finish().unwrap()
    };
    let app = Router::new()
        .route("/to-metadata", get(|| async { redirect("http://169.254.169.254/latest/meta-data") }))
        .route("/to-internal-name", get(|| async { redirect("http://internal.example/admin") }))
        .route("/to-localhost", get(|| async { redirect("http://localhost/") }))
        .route("/to-ok", get(|| async { redirect("/ok") }))
        .route("/ok", get(|| async { ([(header::CONTENT_TYPE, "text/html")], "<title>ok</title>") }))
        .route("/page", get(|| async {
            ([(header::CONTENT_TYPE, "text/html; charset=utf-8")],
             r#"<html><head><title>本地页面</title><meta name="description" content="页面描述"><meta property="og:image" content="/c.png"></head></html>"#)
        }))
        .route("/loop/{n}", get(|axum::extract::Path(n): axum::extract::Path<u32>| async move { redirect(&format!("/loop/{}", n + 1)) }))
        .route("/big", get(|| async { ([(header::CONTENT_TYPE, "text/plain")], vec![b'a'; 3 * 1024 * 1024]) }))
        .route("/gzip", get(move || {
            let gz = gz.clone();
            async move { ([(header::CONTENT_TYPE, "text/plain"), (header::CONTENT_ENCODING, "gzip")], gz) }
        }))
        .route("/slow", get(|| async {
            tokio::time::sleep(Duration::from_secs(30)).await;
            "late"
        }))
        .route("/not-found", get(|| async { (StatusCode::NOT_FOUND, "nope") }));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    addr
}

fn fetcher(calls: Arc<AtomicUsize>, timeout: Duration) -> SafeFetcher {
    SafeFetcher::new(SafeFetchOptions {
        resolve: fake_resolver(
            &[
                ("public.example", &["127.0.0.1"]),
                ("internal.example", &["192.168.0.10"]),
                ("mixed.example", &["127.0.0.1", "10.0.0.1"]),
            ],
            calls,
        ),
        allow: allow_loopback_too(),
        timeout,
        ..Default::default()
    })
    .unwrap()
}

#[tokio::test]
async fn dns_resolving_to_private_is_rejected() {
    let calls = Arc::new(AtomicUsize::new(0));
    let f = SafeFetcher::new(SafeFetchOptions {
        resolve: fake_resolver(
            &[
                ("evil.example", &["10.1.2.3"]),
                ("rebind.example", &["::ffff:127.0.0.1"]),
            ],
            calls,
        ),
        ..Default::default()
    })
    .unwrap();
    let e = f.fetch("http://evil.example/", &[]).await.unwrap_err();
    assert!(e.is_blocked() && e.to_string().contains("10.1.2.3"), "{e}");
    assert!(
        f.fetch("http://rebind.example/", &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
}

#[tokio::test]
async fn redirects_rechecked_limits_timeout_and_pinned_connection() {
    let addr = mock_server().await;
    let port = addr.port();
    let calls = Arc::new(AtomicUsize::new(0));
    let f = fetcher(calls.clone(), Duration::from_secs(8));
    let base = format!("http://public.example:{port}");

    // public.example 在真实 DNS 中不存在：能连上说明实际连接的就是校验过的 127.0.0.1
    let ok = f.fetch(&format!("{base}/to-ok"), &[]).await.unwrap();
    assert_eq!(ok.status, 200);
    assert_eq!(ok.url, format!("{base}/ok"));
    assert_eq!(ok.body, b"<title>ok</title>");
    assert!(calls.load(Ordering::SeqCst) >= 1);

    // 公网地址重定向到内网 / 元数据地址 / 内部主机名
    assert!(
        f.fetch(&format!("{base}/to-metadata"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    assert!(
        f.fetch(&format!("{base}/to-internal-name"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    assert!(
        f.fetch(&format!("{base}/to-localhost"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    // 解析结果中只要有一个内网地址就拒绝
    assert!(
        f.fetch(&format!("http://mixed.example:{port}/ok"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    // 重定向次数
    let e = f.fetch(&format!("{base}/loop/0"), &[]).await.unwrap_err();
    assert!(matches!(e, FetchError::TooManyRedirects(5)), "{e}");
    assert_eq!(e.to_string(), "重定向超过 5 次");
    // 1 MB 上限（含解压后计算）
    let big = f.fetch(&format!("{base}/big"), &[]).await.unwrap();
    assert_eq!(big.body.len(), 1024 * 1024);
    assert!(big.truncated);
    let gz = f.fetch(&format!("{base}/gzip"), &[]).await.unwrap();
    assert_eq!(gz.body.len(), 1024 * 1024);
    assert!(gz.truncated && gz.body.iter().all(|&b| b == b'b'));
    // 超时
    let slow = fetcher(Arc::new(AtomicUsize::new(0)), Duration::from_millis(300));
    let started = std::time::Instant::now();
    let e = slow.fetch(&format!("{base}/slow"), &[]).await.unwrap_err();
    assert!(matches!(e, FetchError::Timeout) && e.to_string().contains("超时"));
    assert!(started.elapsed() < Duration::from_secs(3));

    // 默认放行规则下，本机测试服务器本身也会被拒绝
    let strict = SafeFetcher::new(SafeFetchOptions::default()).unwrap();
    assert!(
        strict
            .fetch(&format!("http://127.0.0.1:{port}/ok"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    assert!(
        strict
            .fetch(&format!("http://[::1]:{port}/ok"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    assert!(
        strict
            .fetch(&format!("http://localhost:{port}/ok"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
    let strict_dns = SafeFetcher::new(SafeFetchOptions {
        resolve: fake_resolver(
            &[("public.example", &["127.0.0.1"])],
            Arc::new(AtomicUsize::new(0)),
        ),
        ..Default::default()
    })
    .unwrap();
    assert!(
        strict_dns
            .fetch(&format!("{base}/ok"), &[])
            .await
            .unwrap_err()
            .is_blocked()
    );
}

#[tokio::test]
async fn enrich_end_to_end_through_safe_fetcher() {
    let addr = mock_server().await;
    let port = addr.port();
    let f: Arc<dyn PageFetcher> = Arc::new(fetcher(
        Arc::new(AtomicUsize::new(0)),
        Duration::from_secs(8),
    ));
    let env = TestEnv::new(Opts {
        fetcher: Some(f),
        ..Default::default()
    })
    .await;
    let ok = env
        .post(
            "/share",
            json!({"text": format!("看这个 http://public.example:{port}/page")}),
        )
        .await;
    let blocked = env
        .post(
            "/share",
            json!({"text": format!("内网 http://public.example:{port}/to-metadata")}),
        )
        .await;
    let missing = env
        .post(
            "/share",
            json!({"text": format!("404 http://public.example:{port}/not-found")}),
        )
        .await;
    env.idle().await;
    let n = env
        .get(&format!("/notes/{}", ok.data["id"].as_str().unwrap()))
        .await
        .data;
    assert_eq!(n["source"]["enrich_status"], "done");
    assert_eq!(n["title"], "本地页面");
    assert_eq!(
        n["source"]["meta"],
        json!({"title": "本地页面", "description": "页面描述", "image": format!("http://public.example:{port}/c.png"), "site": "public.example"})
    );
    for r in [blocked, missing] {
        let n = env
            .get(&format!("/notes/{}", r.data["id"].as_str().unwrap()))
            .await
            .data;
        assert_eq!(n["source"]["enrich_status"], "failed");
    }
}
