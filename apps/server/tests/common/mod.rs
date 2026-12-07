//! 集成测试辅助：临时数据目录 + 真实 HTTP 服务（随机端口）+ reqwest 客户端。
#![allow(dead_code)]

use futures_util::future::BoxFuture;
use note_server::app::{AppDeps, St};
use note_server::auth::{RateLimiter, create_token};
use note_server::config::{Config, DEFAULT_CORS_ORIGINS, EnvSource};
use note_server::db::Db;
use note_server::netguard::{FetchError, PageFetcher, SafeResponse};
use serde_json::Value;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

pub const PNG_HEX: &str = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a3d1b3b30000000049454e44ae426082";

pub fn png() -> Vec<u8> {
    (0..PNG_HEX.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&PNG_HEX[i..i + 2], 16).unwrap())
        .collect()
}

/// 默认的抓取函数：直接失败，保证测试不联网。
pub struct NoNetwork;
impl PageFetcher for NoNetwork {
    fn fetch<'a>(
        &'a self,
        _url: &'a str,
        _h: &'a [(&'static str, &'static str)],
    ) -> BoxFuture<'a, Result<SafeResponse, FetchError>> {
        Box::pin(async { Err(FetchError::Other("测试中禁止联网".into())) })
    }
}

/// 固定页面表。
pub struct MapFetcher(pub HashMap<String, SafeResponse>);
impl PageFetcher for MapFetcher {
    fn fetch<'a>(
        &'a self,
        url: &'a str,
        _h: &'a [(&'static str, &'static str)],
    ) -> BoxFuture<'a, Result<SafeResponse, FetchError>> {
        let r = self
            .0
            .get(url)
            .cloned()
            .ok_or_else(|| FetchError::Other(format!("无此页面 {url}")));
        Box::pin(async move { r })
    }
}

#[derive(Default)]
pub struct Opts {
    pub password_hash: Option<String>,
    pub fetcher: Option<Arc<dyn PageFetcher>>,
    pub env: Option<HashMap<String, String>>,
    pub limiter: Option<Arc<RateLimiter>>,
    pub web_dist: Option<std::path::PathBuf>,
    pub base_path: Option<String>,
}

pub struct Res {
    pub status: u16,
    pub data: Value,
    pub text: String,
    pub headers: reqwest::header::HeaderMap,
}

impl Res {
    pub fn header(&self, k: &str) -> Option<String> {
        self.headers
            .get(k)
            .and_then(|v| v.to_str().ok())
            .map(String::from)
    }
}

pub struct TestEnv {
    pub dir: tempfile::TempDir,
    pub addr: SocketAddr,
    pub st: St,
    pub client: reqwest::Client,
    pub full: String,
    tokens: Mutex<HashMap<String, String>>,
    _stop: tokio::sync::oneshot::Sender<()>,
}

#[derive(Default)]
pub struct ReqOpts<'a> {
    pub token: Option<Option<&'a str>>,
    pub json: Option<Value>,
    pub body: Option<Vec<u8>>,
    pub headers: Vec<(&'a str, String)>,
}

impl TestEnv {
    pub async fn new(o: Opts) -> TestEnv {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().to_path_buf();
        let config = Config {
            port: 0,
            host: "127.0.0.1".into(),
            base_path: o.base_path.unwrap_or_else(|| "/note".into()),
            data_dir: data_dir.clone(),
            password_hash: o.password_hash,
            cors_origins: DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect(),
            web_dist: o.web_dist.unwrap_or_else(|| data_dir.join("no-web")),
            signing_secret: "test-secret".into(),
            version: "0.0.0-test".into(),
        };
        let db = Db::open(&data_dir.join("note.db"), 4).unwrap();
        let deps = AppDeps {
            db,
            config,
            fetcher: Some(o.fetcher.unwrap_or_else(|| Arc::new(NoNetwork))),
            env: Some(EnvSource::Map(o.env.unwrap_or_default())),
            limiter: o.limiter,
        };
        let (addr, st, stop) = note_server::server::spawn_test_server(deps).await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let mut env = TestEnv {
            dir,
            addr,
            st,
            client,
            full: String::new(),
            tokens: Mutex::new(HashMap::new()),
            _stop: stop,
        };
        env.full = env.token(&["read", "usage", "write"]);
        env
    }

    pub fn token(&self, scopes: &[&str]) -> String {
        let key = scopes.join(",");
        let mut map = self.tokens.lock().unwrap();
        if let Some(t) = map.get(&key) {
            return t.clone();
        }
        let c = self.st.db.get().unwrap();
        let s: Vec<String> = scopes.iter().map(|s| s.to_string()).collect();
        let t = create_token(&c, &format!("test-{key}"), &s, "api", None)
            .unwrap()
            .token;
        map.insert(key, t.clone());
        t
    }

    pub fn url(&self, p: &str) -> String {
        if p.starts_with("http") {
            return p.to_string();
        }
        let base = &self.st.config.base_path;
        if !base.is_empty()
            && (p.starts_with(&format!("{base}/"))
                || p == base
                || p.starts_with(&format!("{base}?")))
        {
            format!("http://{}{p}", self.addr)
        } else {
            format!("http://{}{base}/api/v1{p}", self.addr)
        }
    }

    pub async fn req_with(&self, method: &str, p: &str, o: ReqOpts<'_>) -> Res {
        let m = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let mut rb = self.client.request(m, self.url(p));
        let token = match o.token {
            None => Some(self.full.as_str()),
            Some(t) => t,
        };
        if let Some(t) = token {
            rb = rb.header("authorization", format!("Bearer {t}"));
        }
        for (k, v) in &o.headers {
            rb = rb.header(*k, v);
        }
        if let Some(j) = o.json {
            rb = rb
                .header("content-type", "application/json")
                .body(j.to_string());
        } else if let Some(b) = o.body {
            rb = rb.body(b);
        }
        let res = rb.send().await.unwrap();
        let status = res.status().as_u16();
        let headers = res.headers().clone();
        let text = res.text().await.unwrap();
        let data = serde_json::from_str(&text).unwrap_or(Value::Null);
        Res {
            status,
            data,
            text,
            headers,
        }
    }

    pub async fn req(&self, method: &str, p: &str, json: Option<Value>) -> Res {
        self.req_with(
            method,
            p,
            ReqOpts {
                json,
                ..Default::default()
            },
        )
        .await
    }

    pub async fn get(&self, p: &str) -> Res {
        self.req("GET", p, None).await
    }

    pub async fn post(&self, p: &str, json: Value) -> Res {
        self.req("POST", p, Some(json)).await
    }

    pub async fn search(&self, q: &str) -> Vec<Value> {
        let r = self.get(&format!("/notes?q={}", urlencode(q))).await;
        r.data["items"].as_array().cloned().unwrap_or_default()
    }

    /// multipart 上传
    pub async fn upload(
        &self,
        data: &[u8],
        name: &str,
        mime: &str,
        note_id: Option<&str>,
        token: Option<&str>,
    ) -> Res {
        let boundary = "----notetestboundary7MA4YWxk";
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n").as_bytes());
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
        if let Some(n) = note_id {
            body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"note_id\"\r\n\r\n{n}\r\n").as_bytes());
        }
        body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
        self.req_with(
            "POST",
            "/attachments",
            ReqOpts {
                token: token.map(Some),
                body: Some(body),
                headers: vec![(
                    "content-type",
                    format!("multipart/form-data; boundary={boundary}"),
                )],
                ..Default::default()
            },
        )
        .await
    }

    pub async fn idle(&self) {
        self.st.enricher.idle().await;
    }
}

pub fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

pub fn ids(items: &[Value]) -> Vec<String> {
    items
        .iter()
        .map(|x| x["id"].as_str().unwrap().to_string())
        .collect()
}
