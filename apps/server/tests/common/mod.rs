//! 集成测试辅助：临时数据目录 + 真实 HTTP 服务（随机端口）+ reqwest 客户端。
#![allow(dead_code)]

use futures_util::future::BoxFuture;
use note_server::app::{AppDeps, St};
use note_server::auth::{RateLimiter, create_token, hash_password};
use note_server::config::{Config, DEFAULT_CORS_ORIGINS, EnvSource};
use note_server::db::Db;
use note_server::mail::Mailer;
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

/// 测试账号的统一密码（哈希只算一次）。
pub const PASSWORD: &str = "correct-horse-battery";

pub fn password_hash() -> &'static str {
    static H: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    H.get_or_init(|| hash_password(PASSWORD).unwrap())
}

/// 打开数据库前对数据目录做准备的回调。
pub type Prepare = Box<dyn FnOnce(&std::path::Path) + Send>;

#[derive(Default)]
pub struct Opts {
    pub fetcher: Option<Arc<dyn PageFetcher>>,
    pub env: Option<HashMap<String, String>>,
    pub limiter: Option<Arc<RateLimiter>>,
    pub account_limiter: Option<Arc<RateLimiter>>,
    pub public_limiter: Option<Arc<RateLimiter>>,
    /// 不给时用收集邮件的测试邮件器
    pub mailer: Option<Mailer>,
    pub public_url: Option<String>,
    /// 不创建默认管理员（测试迁移、首个管理员等场景）
    pub no_owner: bool,
    /// 打开数据库之前对数据目录做准备（例如造一个旧版本的数据库）
    pub prepare: Option<Prepare>,
    pub web_dist: Option<std::path::PathBuf>,
    pub base_path: Option<String>,
    /// HEIC/AVIF 转换器（默认没有：这两种格式只保存原图）
    pub heif_convert: Option<std::path::PathBuf>,
    /// 每个用户的默认图片空间（字节）
    pub storage_quota: Option<i64>,
    /// 文件管理配置（默认：本地存储，单个 1 GB，每人 5 GB，不检查磁盘剩余）
    pub files: Option<note_server::objstore::FilesConfig>,
    /// 文件转存的抓取器（默认放行本机地址，便于用本地 HTTP 服务测试）
    pub import_fetcher: Option<Arc<note_server::netguard::SafeFetcher>>,
}

pub fn test_files_config() -> note_server::objstore::FilesConfig {
    let mut c =
        note_server::objstore::FilesConfig::from_env(&EnvSource::Map(HashMap::new())).unwrap();
    c.min_free_bytes = 0;
    c
}

/// 放行本机地址的抓取器（只给测试用；正式运行只允许公网地址）。
pub fn loopback_fetcher() -> Arc<note_server::netguard::SafeFetcher> {
    let o = note_server::netguard::SafeFetchOptions {
        allow: Arc::new(|_| true),
        ..Default::default()
    };
    Arc::new(note_server::netguard::SafeFetcher::new(o).unwrap())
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
    /// 默认用户（管理员 owner@example.com）的 id
    pub uid: String,
    pub mailer: Mailer,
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
            legacy_password_hash: false,
            share_url: o.public_url.clone(),
            public_url: o.public_url,
            mail: Default::default(),
            cors_origins: DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect(),
            web_dist: o.web_dist.unwrap_or_else(|| data_dir.join("no-web")),
            signing_secret: "test-secret".into(),
            vault_key_file: data_dir.join("vault-key"),
            version: "0.0.0-test".into(),
            media: note_server::media::MediaConfig {
                exe: env!("CARGO_BIN_EXE_note-server").into(),
                heif_convert: o.heif_convert,
                default_quota: o.storage_quota.unwrap_or(2048 * 1024 * 1024),
                gc_delete: false,
            },
            files: o.files.unwrap_or_else(test_files_config),
        };
        if let Some(f) = o.prepare {
            f(&data_dir);
        }
        let db = Db::open(&data_dir.join("note.db"), 4).unwrap();
        let uid = if o.no_owner {
            String::new()
        } else {
            let c = db.get().unwrap();
            note_server::users::insert_user(
                &c,
                "owner@example.com",
                password_hash(),
                "站长",
                "admin",
                true,
            )
            .unwrap()
            .id
        };
        let mailer = o.mailer.unwrap_or_else(Mailer::capture);
        let mut deps = AppDeps::new(db, config);
        deps.fetcher = Some(o.fetcher.unwrap_or_else(|| Arc::new(NoNetwork)));
        deps.env = Some(EnvSource::Map(o.env.unwrap_or_default()));
        deps.limiter = o.limiter;
        deps.account_limiter = o.account_limiter;
        deps.public_limiter = o.public_limiter;
        deps.mailer = Some(mailer.clone());
        deps.import_fetcher = Some(o.import_fetcher.unwrap_or_else(loopback_fetcher));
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
            uid,
            mailer,
            tokens: Mutex::new(HashMap::new()),
            _stop: stop,
        };
        if !env.uid.is_empty() {
            env.full = env.token(&["read", "usage", "write"]);
        }
        env
    }

    /// 默认用户的令牌（按 scope 组合缓存）。
    pub fn token(&self, scopes: &[&str]) -> String {
        let key = scopes.join(",");
        let mut map = self.tokens.lock().unwrap();
        if let Some(t) = map.get(&key) {
            return t.clone();
        }
        let t = self.token_for(&self.uid, scopes);
        map.insert(key, t.clone());
        t
    }

    /// 为任意用户签发 API 令牌。
    pub fn token_for(&self, uid: &str, scopes: &[&str]) -> String {
        let c = self.st.db.get().unwrap();
        let s: Vec<String> = scopes.iter().map(|s| s.to_string()).collect();
        create_token(
            &c,
            uid,
            &format!("test-{}", scopes.join(",")),
            &s,
            "api",
            None,
        )
        .unwrap()
        .token
    }

    /// 直接在数据库里建一个已验证的用户（密码为 PASSWORD），返回 id。
    pub fn create_user(&self, email: &str, role: &str) -> String {
        let c = self.st.db.get().unwrap();
        note_server::users::insert_user(&c, email, password_hash(), "", role, true)
            .unwrap()
            .id
    }

    /// 以指定令牌发请求（None 表示不带令牌）。
    pub async fn req_as(
        &self,
        token: Option<&str>,
        method: &str,
        p: &str,
        json: Option<Value>,
    ) -> Res {
        self.req_with(
            method,
            p,
            ReqOpts {
                token: Some(token),
                json,
                ..Default::default()
            },
        )
        .await
    }

    /// 不带令牌的 POST（公开接口）。
    pub async fn public_post(&self, p: &str, json: Value) -> Res {
        self.req_as(None, "POST", p, Some(json)).await
    }

    /// 用邮箱密码登录，返回响应。
    pub async fn login(&self, email: &str, password: &str) -> Res {
        self.public_post(
            "/auth/login",
            serde_json::json!({"email": email, "password": password}),
        )
        .await
    }

    /// 从已收集的邮件里取最后一封发给 `to` 的链接令牌（`#/<kind>?token=...`）。
    pub fn mail_token(&self, to: &str, kind: &str) -> Option<String> {
        let mails = self.mailer.captured();
        let m = mails.iter().rev().find(|m| m.to == to)?;
        let marker = format!("#/{kind}?token=");
        let i = m.text.find(&marker)? + marker.len();
        Some(
            m.text[i..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect(),
        )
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

/// 运行管理命令（与 `note-server <args>` 相同的逻辑），`input` 作为标准输入。返回（退出码，标准输出，标准错误）。
pub fn cli(data_dir: &std::path::Path, args: &[&str], input: &str) -> (i32, String, String) {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let mut inp = std::io::Cursor::new(input.as_bytes().to_vec());
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = {
        let mut io = note_server::admin::Io {
            input: &mut inp,
            interactive: false,
            out: &mut out,
            err: &mut err,
        };
        note_server::admin::run_with(&args, data_dir, &mut io)
    };
    (
        code,
        String::from_utf8_lossy(&out).into_owned(),
        String::from_utf8_lossy(&err).into_owned(),
    )
}
