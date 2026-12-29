//! 文件存储后端：服务器本地目录或 S3 兼容对象存储（AWS S3、MinIO、阿里云 OSS、腾讯云 COS、Cloudflare R2 等）。
//!
//! 每个文件记录自己所在的后端和对象键（`files.backend` / `files.object_key`），切换默认后端后旧文件仍从原处读取。
//! 对象键由服务端生成（`u/<用户 id>/<文件 id>`），不含用户给的文件名。
//!
//! S3 用 AWS Signature V4 手工签名，直接走现有的 reqwest（不引入 SDK）：
//! - 上传：先落到本地临时文件，≤ 16 MB 单次 PUT，更大的分片上传（每片 16 MB，读一片签一片，内存只占一片）；
//! - 下载：默认 302 到预签名地址（10 分钟），签名里固定 `response-content-type` 与 `response-content-disposition`，
//!   存储桶即使返回别的类型也不会被浏览器当成网页执行；也可以设 `NOTE_S3_DOWNLOAD=proxy` 由服务端转发
//!   （存储服务只在内网可达时用）；
//! - 端点由管理员配置，可以是内网地址（如本机 MinIO），所以不经过 netguard 的公网限制；
//!   用户提交的转存链接才走 netguard。
//!
//! 密钥只从环境变量或单独的密钥文件读取，不写进数据库和日志。

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use url::Url;

use crate::config::EnvSource;

pub const PART_SIZE: usize = 16 * 1024 * 1024;
pub const PRESIGN_TTL_SECONDS: u64 = 600;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq)]
pub enum BackendKind {
    Local,
    S3,
    Node(String),
}

impl BackendKind {
    pub fn as_str(&self) -> &str {
        match self {
            BackendKind::Local => "local",
            BackendKind::S3 => "s3",
            BackendKind::Node(id) => id,
        }
    }
}

#[derive(Clone)]
pub struct S3Config {
    pub endpoint: Url,
    pub region: String,
    pub bucket: String,
    /// 对象键前缀，空或以 `/` 结尾
    pub prefix: String,
    pub path_style: bool,
    pub access_key: String,
    pub secret_key: String,
    /// 下载时由服务端转发，而不是 302 到预签名地址
    pub proxy_download: bool,
}

impl std::fmt::Debug for S3Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("S3Config")
            .field("endpoint", &self.endpoint.as_str())
            .field("region", &self.region)
            .field("bucket", &self.bucket)
            .field("prefix", &self.prefix)
            .field("path_style", &self.path_style)
            .field("proxy_download", &self.proxy_download)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone)]
pub struct StorageNode {
    pub name: String,
    pub users: Vec<String>,
    pub config: S3Config,
}

impl StorageNode {
    pub fn allows(&self, uid: &str) -> bool {
        self.users.iter().any(|user| user == uid || user == "*")
    }
}

/// 文件功能的配置（环境变量，见 deploy/note.env.example「文件」一节）。
#[derive(Debug, Clone)]
pub struct FilesConfig {
    /// 新上传的文件存到哪里
    pub default_backend: BackendKind,
    pub s3: Option<S3Config>,
    pub nodes: BTreeMap<String, StorageNode>,
    /// 单个文件上限（字节）
    pub max_file_bytes: i64,
    /// 每个用户默认的文件空间（字节）
    pub default_quota: i64,
    /// 本地存储时数据盘至少保留的剩余空间（字节）
    pub min_free_bytes: u64,
    /// 转存链接：整体超时
    pub import_timeout: Duration,
}

fn env_mb(env: &EnvSource, key: &str, default: i64) -> i64 {
    env.non_empty(key)
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(default)
        * 1024
        * 1024
}

impl FilesConfig {
    pub fn from_env(env: &EnvSource) -> Result<FilesConfig, String> {
        let s3 = s3_config_from(env)?;
        let mut nodes = BTreeMap::new();
        if let Some(ids) = env.non_empty("NOTE_FILES_NODES") {
            for id in ids.split(',').map(str::trim) {
                if id.is_empty()
                    || id.len() > 32
                    || matches!(id, "local" | "s3")
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
                    || nodes.contains_key(id)
                {
                    return Err("NOTE_FILES_NODES 需要互不重复的小写英文、数字或下划线标识（保留 local 和 s3）".into());
                }
                let prefix = format!("NOTE_NODE_{}_", id.to_ascii_uppercase());
                let vars = [
                    "ENDPOINT",
                    "BUCKET",
                    "REGION",
                    "PREFIX",
                    "PATH_STYLE",
                    "ACCESS_KEY_ID",
                    "SECRET_FILE",
                    "SECRET_ACCESS_KEY",
                ]
                .into_iter()
                .filter_map(|key| {
                    env.non_empty(&format!("{prefix}{key}"))
                        .map(|value| (format!("NOTE_S3_{key}"), value))
                })
                .collect();
                let mut node = s3_config_from(&EnvSource::Map(vars))
                    .map_err(|e| e.replace("NOTE_S3_", &prefix))?
                    .ok_or_else(|| format!("缺少 {prefix}ENDPOINT"))?;
                // 私有访问端只对服务端可见，浏览器始终走有权限检查的下载接口。
                node.proxy_download = true;
                let name = env
                    .non_empty(&format!("{prefix}NAME"))
                    .unwrap_or_else(|| id.to_owned());
                let users = env
                    .non_empty(&format!("{prefix}USERS"))
                    .ok_or_else(|| format!("缺少 {prefix}USERS，请指定用户 ID 或 *"))?
                    .split(',')
                    .map(str::trim)
                    .filter(|u| !u.is_empty())
                    .map(str::to_owned)
                    .collect();
                nodes.insert(
                    id.to_owned(),
                    StorageNode {
                        name,
                        users,
                        config: node,
                    },
                );
            }
        }
        let default_backend = match env.non_empty("NOTE_FILES_BACKEND").as_deref() {
            None | Some("local") => BackendKind::Local,
            Some("s3") => {
                if s3.is_none() {
                    return Err("NOTE_FILES_BACKEND=s3 需要同时配置 NOTE_S3_ENDPOINT、NOTE_S3_BUCKET、NOTE_S3_ACCESS_KEY_ID 和密钥".into());
                }
                BackendKind::S3
            }
            Some(other) => return Err(format!("NOTE_FILES_BACKEND 只能是 local 或 s3：{other}")),
        };
        let timeout_min = env
            .non_empty("NOTE_FILES_IMPORT_TIMEOUT_MIN")
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&n| n > 0)
            .unwrap_or(30);
        Ok(FilesConfig {
            default_backend,
            s3,
            nodes,
            max_file_bytes: env_mb(env, "NOTE_FILES_MAX_MB", 1024),
            default_quota: env_mb(env, "NOTE_FILES_QUOTA_MB", 5120),
            min_free_bytes: env_mb(env, "NOTE_FILES_MIN_FREE_MB", 2048) as u64,
            import_timeout: Duration::from_secs(timeout_min * 60),
        })
    }
}

fn s3_config_from(env: &EnvSource) -> Result<Option<S3Config>, String> {
    let Some(endpoint) = env.non_empty("NOTE_S3_ENDPOINT") else {
        return Ok(None);
    };
    let endpoint = Url::parse(endpoint.trim()).map_err(|_| "NOTE_S3_ENDPOINT 无效".to_owned())?;
    if !matches!(endpoint.scheme(), "http" | "https")
        || endpoint.host_str().is_none()
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.fragment().is_some()
        || endpoint.query().is_some()
        || !matches!(endpoint.path(), "" | "/")
    {
        return Err(
            "NOTE_S3_ENDPOINT 必须是不带路径的 http(s) 地址，如 https://s3.us-east-1.amazonaws.com"
                .into(),
        );
    }
    let bucket = env
        .non_empty("NOTE_S3_BUCKET")
        .ok_or("配置了 NOTE_S3_ENDPOINT 但缺少 NOTE_S3_BUCKET")?;
    let access_key = env
        .non_empty("NOTE_S3_ACCESS_KEY_ID")
        .ok_or("配置了 NOTE_S3_ENDPOINT 但缺少 NOTE_S3_ACCESS_KEY_ID")?;
    let secret_key = match (
        env.non_empty("NOTE_S3_SECRET_ACCESS_KEY"),
        env.non_empty("NOTE_S3_SECRET_FILE"),
    ) {
        (Some(k), _) => k,
        (None, Some(file)) => std::fs::read_to_string(&file)
            .map_err(|e| format!("读不到 NOTE_S3_SECRET_FILE（{file}）：{e}"))?
            .trim()
            .to_string(),
        (None, None) => {
            return Err(
                "缺少 S3 密钥：设置 NOTE_S3_SECRET_FILE（推荐）或 NOTE_S3_SECRET_ACCESS_KEY".into(),
            );
        }
    };
    if secret_key.is_empty() {
        return Err("S3 密钥为空".into());
    }
    let mut prefix = env
        .non_empty("NOTE_S3_PREFIX")
        .unwrap_or_default()
        .trim_matches('/')
        .to_string();
    if !prefix.is_empty() {
        prefix.push('/');
    }
    let path_style = match env.non_empty("NOTE_S3_PATH_STYLE").as_deref() {
        Some("1" | "true") => true,
        Some("0" | "false") => false,
        // IP 或 localhost 端点只能用路径风格
        _ => !matches!(endpoint.host(), Some(url::Host::Domain(d)) if d != "localhost"),
    };
    let proxy_download = match env.non_empty("NOTE_S3_DOWNLOAD").as_deref() {
        None | Some("redirect") => false,
        Some("proxy") => true,
        Some(other) => {
            return Err(format!(
                "NOTE_S3_DOWNLOAD 只能是 redirect 或 proxy：{other}"
            ));
        }
    };
    Ok(Some(S3Config {
        endpoint,
        region: env
            .non_empty("NOTE_S3_REGION")
            .unwrap_or_else(|| "us-east-1".into()),
        bucket,
        prefix,
        path_style,
        access_key,
        secret_key,
        proxy_download,
    }))
}

// ───────────────────────────── SigV4 ─────────────────────────────

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut m = <HmacSha256 as KeyInit>::new_from_slice(key).expect("HMAC 接受任意长度密钥");
    m.update(data);
    m.finalize().into_bytes().to_vec()
}

/// S3 规范的 URI 编码：只保留 A-Z a-z 0-9 - _ . ~，`keep_slash` 时保留 `/`（用于路径）。
pub fn uri_encode(s: &str, keep_slash: bool) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let c = b as char;
        if c.is_ascii_alphanumeric()
            || matches!(c, '-' | '_' | '.' | '~')
            || (keep_slash && c == '/')
        {
            out.push(c);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn signing_key(secret: &str, date: &str, region: &str) -> Vec<u8> {
    let k = hmac(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    let k = hmac(&k, region.as_bytes());
    let k = hmac(&k, b"s3");
    hmac(&k, b"aws4_request")
}

/// 一次待签名的请求。`query` 为未编码的键值对；`headers` 为小写名称 → 值（必须含 host）。
pub struct SignInput<'a> {
    pub method: &'a str,
    /// 已按 S3 规则编码的路径，例如 `/bucket/u/abc`
    pub path: &'a str,
    pub query: Vec<(String, String)>,
    pub headers: Vec<(String, String)>,
    pub payload_hash: &'a str,
    /// `YYYYMMDDTHHMMSSZ`
    pub amz_date: &'a str,
}

fn canonical_query(q: &[(String, String)]) -> String {
    let mut pairs: Vec<(String, String)> = q
        .iter()
        .map(|(k, v)| (uri_encode(k, false), uri_encode(v, false)))
        .collect();
    pairs.sort();
    pairs
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

/// 返回 (签名, 已签名的头部列表)。
pub fn sign(cfg: &S3Config, input: &SignInput) -> (String, String) {
    let mut headers: Vec<(String, String)> = input
        .headers
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    headers.sort();
    let canonical_headers: String = headers.iter().map(|(k, v)| format!("{k}:{v}\n")).collect();
    let signed_headers = headers
        .iter()
        .map(|(k, _)| k.as_str())
        .collect::<Vec<_>>()
        .join(";");
    let canonical = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        input.method,
        input.path,
        canonical_query(&input.query),
        canonical_headers,
        signed_headers,
        input.payload_hash
    );
    let date = &input.amz_date[..8];
    let scope = format!("{date}/{}/s3/aws4_request", cfg.region);
    let to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{scope}\n{}",
        input.amz_date,
        sha256_hex(canonical.as_bytes())
    );
    let sig = hex(&hmac(
        &signing_key(&cfg.secret_key, date, &cfg.region),
        to_sign.as_bytes(),
    ));
    (sig, signed_headers)
}

pub fn amz_now() -> String {
    chrono::Utc::now().format("%Y%m%dT%H%M%SZ").to_string()
}

// ───────────────────────────── S3 客户端 ─────────────────────────────

#[derive(Clone)]
pub struct S3Store {
    pub cfg: S3Config,
    http: reqwest::Client,
}

/// 对象地址：(完整 URL, 已编码路径, host 头)
fn object_location(cfg: &S3Config, key: &str) -> (Url, String, String) {
    let ep = &cfg.endpoint;
    let host = ep.host_str().unwrap_or("");
    let port = ep.port().map(|p| format!(":{p}")).unwrap_or_default();
    let full_key = format!("{}{key}", cfg.prefix);
    let (host_header, path) = if cfg.path_style {
        (
            format!("{host}{port}"),
            format!(
                "/{}/{}",
                uri_encode(&cfg.bucket, false),
                uri_encode(&full_key, true)
            ),
        )
    } else {
        (
            format!("{}.{host}{port}", cfg.bucket),
            format!("/{}", uri_encode(&full_key, true)),
        )
    };
    let url = Url::parse(&format!("{}://{host_header}{path}", ep.scheme())).expect("对象地址");
    (url, path, host_header)
}

fn s3_error(status: u16, body: &str) -> String {
    let code = body
        .split("<Code>")
        .nth(1)
        .and_then(|s| s.split("</Code>").next())
        .unwrap_or("");
    let msg = body
        .split("<Message>")
        .nth(1)
        .and_then(|s| s.split("</Message>").next())
        .unwrap_or("");
    format!("对象存储返回 {status} {code} {msg}")
        .trim()
        .to_string()
}

impl S3Store {
    pub fn new(cfg: S3Config) -> Result<S3Store, String> {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(120))
            .user_agent(concat!("note-server/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("无法创建 S3 客户端：{e}"))?;
        Ok(S3Store { cfg, http })
    }

    async fn send(
        &self,
        method: reqwest::Method,
        key: &str,
        query: Vec<(String, String)>,
        extra_headers: Vec<(String, String)>,
        body: Option<Vec<u8>>,
    ) -> Result<reqwest::Response, String> {
        let (mut url, path, host) = object_location(&self.cfg, key);
        let payload_hash = sha256_hex(body.as_deref().unwrap_or(&[]));
        let amz_date = amz_now();
        let mut headers = vec![
            ("host".to_string(), host),
            ("x-amz-content-sha256".to_string(), payload_hash.clone()),
            ("x-amz-date".to_string(), amz_date.clone()),
        ];
        headers.extend(extra_headers);
        let (sig, signed) = sign(
            &self.cfg,
            &SignInput {
                method: method.as_str(),
                path: &path,
                query: query.clone(),
                headers: headers.clone(),
                payload_hash: &payload_hash,
                amz_date: &amz_date,
            },
        );
        if !query.is_empty() {
            url.set_query(Some(&canonical_query(&query)));
        }
        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{}/{}/s3/aws4_request, SignedHeaders={signed}, Signature={sig}",
            self.cfg.access_key,
            &amz_date[..8],
            self.cfg.region
        );
        // 只有幂等请求能在隧道重连后原样重放，创建和合并分片不能重放。
        let retryable = method == reqwest::Method::PUT || method == reqwest::Method::GET;
        let mut req = self.http.request(method, url).header("authorization", auth);
        for (k, v) in &headers {
            if k != "host" {
                req = req.header(k.as_str(), v.as_str());
            }
        }
        if let Some(b) = body {
            req = req.body(b);
        }
        if retryable {
            for delay in [350, 1000] {
                let Some(copy) = req.try_clone() else { break };
                if let Ok(response) = copy.send().await {
                    return Ok(response);
                }
                tokio::time::sleep(Duration::from_millis(delay)).await;
            }
        }
        req.send()
            .await
            .map_err(|e| format!("连接对象存储失败：{}", e.without_url()))
    }

    async fn expect_ok(res: reqwest::Response) -> Result<reqwest::Response, String> {
        let status = res.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(res);
        }
        let body = res.text().await.unwrap_or_default();
        Err(s3_error(status, &body))
    }

    /// 把本地文件上传为对象。
    pub async fn put_file(
        &self,
        key: &str,
        file: &Path,
        size: u64,
        mime: &str,
    ) -> Result<(), String> {
        let mut f = tokio::fs::File::open(file)
            .await
            .map_err(|e| format!("读取临时文件失败：{e}"))?;
        if size as usize <= PART_SIZE {
            let mut buf = Vec::with_capacity(size as usize);
            f.read_to_end(&mut buf)
                .await
                .map_err(|e| format!("读取临时文件失败：{e}"))?;
            let res = self
                .send(
                    reqwest::Method::PUT,
                    key,
                    vec![],
                    vec![("content-type".into(), mime.into())],
                    Some(buf),
                )
                .await?;
            Self::expect_ok(res).await?;
            return Ok(());
        }
        // 分片上传
        let res = self
            .send(
                reqwest::Method::POST,
                key,
                vec![("uploads".into(), String::new())],
                vec![("content-type".into(), mime.into())],
                Some(vec![]),
            )
            .await?;
        let body = Self::expect_ok(res).await?.text().await.unwrap_or_default();
        let upload_id = body
            .split("<UploadId>")
            .nth(1)
            .and_then(|s| s.split("</UploadId>").next())
            .ok_or("对象存储没有返回 UploadId")?
            .to_string();
        let result = self.upload_parts(key, &upload_id, &mut f).await;
        match result {
            Ok(etags) => {
                let xml: String = etags
                    .iter()
                    .enumerate()
                    .map(|(i, e)| {
                        format!(
                            "<Part><PartNumber>{}</PartNumber><ETag>{e}</ETag></Part>",
                            i + 1
                        )
                    })
                    .collect();
                let xml = format!("<CompleteMultipartUpload>{xml}</CompleteMultipartUpload>");
                let res = self
                    .send(
                        reqwest::Method::POST,
                        key,
                        vec![("uploadId".into(), upload_id.clone())],
                        vec![("content-type".into(), "application/xml".into())],
                        Some(xml.into_bytes()),
                    )
                    .await?;
                let res = Self::expect_ok(res).await?;
                // 合并失败时 S3 可能返回 200 加错误正文
                let text = res.text().await.unwrap_or_default();
                if text.contains("<Error>") {
                    self.abort(key, &upload_id).await;
                    return Err(s3_error(200, &text));
                }
                Ok(())
            }
            Err(e) => {
                self.abort(key, &upload_id).await;
                Err(e)
            }
        }
    }

    async fn upload_parts(
        &self,
        key: &str,
        upload_id: &str,
        f: &mut tokio::fs::File,
    ) -> Result<Vec<String>, String> {
        let mut etags = Vec::new();
        let mut part = 1u32;
        loop {
            let mut buf = vec![0u8; PART_SIZE];
            let mut filled = 0;
            while filled < PART_SIZE {
                let n = f
                    .read(&mut buf[filled..])
                    .await
                    .map_err(|e| format!("读取临时文件失败：{e}"))?;
                if n == 0 {
                    break;
                }
                filled += n;
            }
            if filled == 0 {
                break;
            }
            buf.truncate(filled);
            let res = self
                .send(
                    reqwest::Method::PUT,
                    key,
                    vec![
                        ("partNumber".into(), part.to_string()),
                        ("uploadId".into(), upload_id.to_string()),
                    ],
                    vec![],
                    Some(buf),
                )
                .await?;
            let res = Self::expect_ok(res).await?;
            let etag = res
                .headers()
                .get("etag")
                .and_then(|v| v.to_str().ok())
                .ok_or("对象存储没有返回分片 ETag")?
                .to_string();
            etags.push(etag);
            part += 1;
            if filled < PART_SIZE {
                break;
            }
        }
        Ok(etags)
    }

    async fn abort(&self, key: &str, upload_id: &str) {
        if let Err(e) = self
            .send(
                reqwest::Method::DELETE,
                key,
                vec![("uploadId".into(), upload_id.to_string())],
                vec![],
                None,
            )
            .await
        {
            tracing::warn!("取消分片上传失败（{key}）：{e}");
        }
    }

    /// 只探测桶，避免写入探测文件或列出用户对象。
    pub async fn probe(&self) -> Result<reqwest::StatusCode, String> {
        let mut bucket = self.clone();
        bucket.cfg.prefix.clear();
        let response = bucket
            .send(reqwest::Method::HEAD, "", vec![], vec![], None)
            .await?;
        Ok(response.status())
    }

    pub async fn get(&self, key: &str) -> Result<reqwest::Response, String> {
        self.get_range(key, None).await
    }

    pub async fn get_range(
        &self,
        key: &str,
        range: Option<(u64, u64)>,
    ) -> Result<reqwest::Response, String> {
        let mut headers = Vec::new();
        if let Some((start, end)) = range {
            headers.push(("range".into(), format!("bytes={start}-{end}")));
        }
        let res = self
            .send(reqwest::Method::GET, key, vec![], headers, None)
            .await?;
        Self::expect_ok(res).await
    }

    /// 文件对象不可覆写。仅在服务返回确切的剩余区间时拼接，避免重连后重复发送开头。
    pub fn download_stream(
        self,
        key: String,
        response: reqwest::Response,
        start: u64,
        end_exclusive: u64,
        total: u64,
    ) -> impl futures_util::Stream<Item = std::io::Result<bytes::Bytes>> {
        let state = (self, key, response, start, 0);
        futures_util::stream::try_unfold(
            state,
            move |(store, key, mut response, offset, mut retries)| async move {
                if offset >= end_exclusive {
                    return Ok(None);
                }
                loop {
                    if let Ok(Some(chunk)) = response.chunk().await {
                        let next = offset + chunk.len() as u64;
                        if next > end_exclusive {
                            return Err(std::io::Error::other("文件长度与记录不一致"));
                        }
                        return Ok(Some((chunk, (store, key, response, next, retries))));
                    }
                    if retries >= 3 {
                        return Err(std::io::Error::other("文件传输中断"));
                    }
                    retries += 1;
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    let end = end_exclusive - 1;
                    response = store
                        .get_range(&key, Some((offset, end)))
                        .await
                        .map_err(std::io::Error::other)?;
                    let expected = format!("bytes {offset}-{end}/{total}");
                    if response.status() != reqwest::StatusCode::PARTIAL_CONTENT
                        || !response
                            .headers()
                            .get("content-range")
                            .is_some_and(|value| value == expected.as_str())
                    {
                        return Err(std::io::Error::other("存储返回的文件范围无效"));
                    }
                }
            },
        )
    }

    pub async fn delete(&self, key: &str) -> Result<(), String> {
        let res = self
            .send(reqwest::Method::DELETE, key, vec![], vec![], None)
            .await?;
        let status = res.status().as_u16();
        if (200..300).contains(&status) || status == 404 {
            return Ok(());
        }
        let body = res.text().await.unwrap_or_default();
        Err(s3_error(status, &body))
    }

    /// 预签名 GET 地址；固定响应的类型与 Content-Disposition。
    pub fn presign_get(
        &self,
        key: &str,
        content_type: &str,
        disposition: &str,
        amz_date: &str,
    ) -> String {
        let (mut url, path, host) = object_location(&self.cfg, key);
        let query = vec![
            (
                "X-Amz-Algorithm".to_string(),
                "AWS4-HMAC-SHA256".to_string(),
            ),
            (
                "X-Amz-Credential".to_string(),
                format!(
                    "{}/{}/{}/s3/aws4_request",
                    self.cfg.access_key,
                    &amz_date[..8],
                    self.cfg.region
                ),
            ),
            ("X-Amz-Date".to_string(), amz_date.to_string()),
            ("X-Amz-Expires".to_string(), PRESIGN_TTL_SECONDS.to_string()),
            ("X-Amz-SignedHeaders".to_string(), "host".to_string()),
            (
                "response-content-disposition".to_string(),
                disposition.to_string(),
            ),
            (
                "response-content-type".to_string(),
                content_type.to_string(),
            ),
        ];
        let (sig, _) = sign(
            &self.cfg,
            &SignInput {
                method: "GET",
                path: &path,
                query: query.clone(),
                headers: vec![("host".into(), host)],
                payload_hash: "UNSIGNED-PAYLOAD",
                amz_date,
            },
        );
        let mut q = query;
        q.push(("X-Amz-Signature".into(), sig));
        url.set_query(Some(&canonical_query(&q)));
        url.to_string()
    }

    /// 写入、读取、删除一个探测对象，确认配置可用（管理命令 `files check-s3`）。
    pub async fn check(&self) -> Result<(), String> {
        let key = format!(".note-check-{}", crate::ulid::ulid());
        let tmp = std::env::temp_dir().join(&key);
        tokio::fs::write(&tmp, b"note")
            .await
            .map_err(|e| e.to_string())?;
        let r = async {
            self.put_file(&key, &tmp, 4, "text/plain").await?;
            let body = self
                .get(&key)
                .await?
                .bytes()
                .await
                .map_err(|e| e.to_string())?;
            if body.as_ref() != b"note" {
                return Err("读回的内容与写入的不一致".to_string());
            }
            self.delete(&key).await
        }
        .await;
        let _ = tokio::fs::remove_file(&tmp).await;
        r
    }
}

// ───────────────────────────── 统一入口 ─────────────────────────────

pub struct ObjStore {
    pub local_root: PathBuf,
    pub s3: Option<S3Store>,
    pub nodes: BTreeMap<String, S3Store>,
}

impl ObjStore {
    pub fn new(data_dir: &Path, cfg: &FilesConfig) -> Result<ObjStore, String> {
        Ok(ObjStore {
            local_root: data_dir.join("files"),
            nodes: cfg
                .nodes
                .iter()
                .map(|(id, node)| {
                    S3Store::new(node.config.clone()).map(|store| (id.clone(), store))
                })
                .collect::<Result<_, _>>()?,
            s3: match &cfg.s3 {
                Some(c) => Some(S3Store::new(c.clone())?),
                None => None,
            },
        })
    }

    pub fn local_path(&self, key: &str) -> PathBuf {
        // 键只由服务端生成（u/<ulid>/<ulid>），这里仍然拒绝任何上跳
        let safe: PathBuf = key
            .split('/')
            .filter(|s| !s.is_empty() && *s != "." && *s != "..")
            .collect();
        self.local_root.join(safe)
    }

    pub fn remote(&self, id: &str) -> Result<&S3Store, String> {
        match id {
            "s3" => self.s3.as_ref(),
            _ => self.nodes.get(id),
        }
        .ok_or_else(|| "文件所在的存储节点未配置".to_owned())
    }

    /// 把临时文件存进后端（本地为改名，S3 为上传；成功后临时文件被移走或删除）。
    pub async fn store(
        &self,
        backend: &BackendKind,
        key: &str,
        tmp: &Path,
        size: u64,
        mime: &str,
    ) -> Result<(), String> {
        match backend {
            BackendKind::Local => {
                let dest = self.local_path(key);
                if let Some(dir) = dest.parent() {
                    tokio::fs::create_dir_all(dir)
                        .await
                        .map_err(|e| format!("创建目录失败：{e}"))?;
                }
                tokio::fs::rename(tmp, &dest)
                    .await
                    .map_err(|e| format!("保存文件失败：{e}"))
            }
            BackendKind::S3 | BackendKind::Node(_) => {
                let r = self
                    .remote(backend.as_str())?
                    .put_file(key, tmp, size, mime)
                    .await;
                let _ = tokio::fs::remove_file(tmp).await;
                r
            }
        }
    }

    pub async fn delete(&self, backend: &str, key: &str) -> Result<(), String> {
        match backend {
            "local" => match tokio::fs::remove_file(self.local_path(key)).await {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.to_string()),
            },
            _ => self.remote(backend)?.delete(key).await,
        }
    }
}

/// 数据盘剩余空间（字节）；取不到时返回 None。
pub fn free_bytes(dir: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
        let mut s: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: c 是以 NUL 结尾的路径，s 由 statvfs 填写
        let r = unsafe { libc::statvfs(c.as_ptr(), &mut s) };
        if r != 0 {
            return None;
        }
        Some(s.f_bavail as u64 * s.f_frsize as u64)
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn aws_example() -> S3Config {
        S3Config {
            endpoint: Url::parse("https://s3.amazonaws.com").unwrap(),
            region: "us-east-1".into(),
            bucket: "examplebucket".into(),
            prefix: String::new(),
            path_style: false,
            access_key: "AKIAIOSFODNN7EXAMPLE".into(),
            secret_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".into(),
            proxy_download: false,
        }
    }

    /// AWS 文档「Signature Calculations for the Authorization Header」中的 GET Object 示例。
    #[test]
    fn sigv4_header_example() {
        let cfg = aws_example();
        let empty = sha256_hex(b"");
        let (sig, signed) = sign(
            &cfg,
            &SignInput {
                method: "GET",
                path: "/test.txt",
                query: vec![],
                headers: vec![
                    ("host".into(), "examplebucket.s3.amazonaws.com".into()),
                    ("range".into(), "bytes=0-9".into()),
                    ("x-amz-content-sha256".into(), empty.clone()),
                    ("x-amz-date".into(), "20130524T000000Z".into()),
                ],
                payload_hash: &empty,
                amz_date: "20130524T000000Z",
            },
        );
        assert_eq!(signed, "host;range;x-amz-content-sha256;x-amz-date");
        assert_eq!(
            sig,
            "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
    }

    /// AWS 文档「Authenticating Requests: Using Query Parameters」中的预签名示例。
    #[test]
    fn sigv4_presign_example() {
        let cfg = aws_example();
        let (sig, _) = sign(
            &cfg,
            &SignInput {
                method: "GET",
                path: "/test.txt",
                query: vec![
                    ("X-Amz-Algorithm".into(), "AWS4-HMAC-SHA256".into()),
                    (
                        "X-Amz-Credential".into(),
                        "AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request".into(),
                    ),
                    ("X-Amz-Date".into(), "20130524T000000Z".into()),
                    ("X-Amz-Expires".into(), "86400".into()),
                    ("X-Amz-SignedHeaders".into(), "host".into()),
                ],
                headers: vec![("host".into(), "examplebucket.s3.amazonaws.com".into())],
                payload_hash: "UNSIGNED-PAYLOAD",
                amz_date: "20130524T000000Z",
            },
        );
        assert_eq!(
            sig,
            "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
        );
    }

    #[test]
    fn locations() {
        let mut cfg = aws_example();
        cfg.prefix = "note/".into();
        let (url, path, host) = object_location(&cfg, "u/A/B");
        assert_eq!(host, "examplebucket.s3.amazonaws.com");
        assert_eq!(path, "/note/u/A/B");
        assert_eq!(
            url.as_str(),
            "https://examplebucket.s3.amazonaws.com/note/u/A/B"
        );
        cfg.path_style = true;
        cfg.endpoint = Url::parse("http://127.0.0.1:9000").unwrap();
        let (url, path, host) = object_location(&cfg, "u/A/B");
        assert_eq!(host, "127.0.0.1:9000");
        assert_eq!(path, "/examplebucket/note/u/A/B");
        assert_eq!(
            url.as_str(),
            "http://127.0.0.1:9000/examplebucket/note/u/A/B"
        );
    }

    #[test]
    fn encode() {
        assert_eq!(uri_encode("a b/c~", true), "a%20b/c~");
        assert_eq!(uri_encode("a b/c", false), "a%20b%2Fc");
        assert_eq!(uri_encode("中", false), "%E4%B8%AD");
    }

    #[test]
    fn local_path_never_escapes() {
        let s = ObjStore {
            nodes: BTreeMap::new(),
            local_root: PathBuf::from("/data/files"),
            s3: None,
        };
        assert_eq!(s.local_path("u/A/B"), PathBuf::from("/data/files/u/A/B"));
        assert_eq!(
            s.local_path("../../etc/passwd"),
            PathBuf::from("/data/files/etc/passwd")
        );
    }

    #[test]
    fn config() {
        let env = |pairs: &[(&str, &str)]| {
            EnvSource::Map(
                pairs
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.to_string()))
                    .collect(),
            )
        };
        let c = FilesConfig::from_env(&env(&[])).unwrap();
        assert_eq!(c.default_backend, BackendKind::Local);
        assert!(c.s3.is_none());
        assert_eq!(c.max_file_bytes, 1024 * 1024 * 1024);
        assert!(FilesConfig::from_env(&env(&[("NOTE_FILES_BACKEND", "s3")])).is_err());
        let c = FilesConfig::from_env(&env(&[
            ("NOTE_FILES_BACKEND", "s3"),
            ("NOTE_S3_ENDPOINT", "http://127.0.0.1:9000"),
            ("NOTE_S3_BUCKET", "b"),
            ("NOTE_S3_ACCESS_KEY_ID", "k"),
            ("NOTE_S3_SECRET_ACCESS_KEY", "s"),
            ("NOTE_S3_PREFIX", "/x/y/"),
        ]))
        .unwrap();
        let s3 = c.s3.unwrap();
        assert!(s3.path_style);
        assert_eq!(s3.prefix, "x/y/");
        assert!(!format!("{s3:?}").contains("\"s\""), "Debug 不能带出密钥");
        assert!(
            FilesConfig::from_env(&env(&[
                ("NOTE_S3_ENDPOINT", "https://s3.example.com/path"),
                ("NOTE_S3_BUCKET", "b"),
                ("NOTE_S3_ACCESS_KEY_ID", "k"),
                ("NOTE_S3_SECRET_ACCESS_KEY", "s"),
            ]))
            .is_err()
        );
    }
}
