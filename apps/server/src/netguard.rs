//! 防 SSRF 的抓取：解析 DNS 后只允许公网地址，并且实际连接的就是校验过的那个地址（防 DNS 重绑定），
//! 手动跟随重定向，每一跳都重新检查。限时 8 秒（所有跳转与读取共用），响应最多读取 1 MB（按解压后计）。
//!
//! 实现要点：
//! - reqwest 使用自定义 DNS 解析器 `GuardedResolver`：解析出的地址只要有一个不是公网地址就整体拒绝，
//!   通过校验的地址原样交给 reqwest 连接，不会再做第二次解析；
//! - IP 字面量不经过解析器，由 `check_url` 直接拦截；
//! - `.no_proxy()`：不读取 HTTP_PROXY 等环境变量，避免代理绕过上述检查；
//! - 重定向策略为 none，由 `fetch` 循环处理并对每一跳重新执行 `check_url`。

use futures_util::future::BoxFuture;
use regex::Regex;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use url::{Host, Url};

pub const USER_AGENT: &str = "Mozilla/5.0 (compatible; note-enrich/0.1; personal bookmark preview)";
const DEFAULT_ACCEPT: &str = "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5";

const V4_BLOCKED: [([u8; 4], u8); 15] = [
    ([0, 0, 0, 0], 8),
    ([10, 0, 0, 0], 8),
    ([100, 64, 0, 0], 10), // 运营商级 NAT
    ([127, 0, 0, 0], 8),
    ([169, 254, 0, 0], 16), // 链路本地（含云元数据地址）
    ([172, 16, 0, 0], 12),
    ([192, 0, 0, 0], 24),
    ([192, 0, 2, 0], 24),
    ([192, 88, 99, 0], 24),
    ([192, 168, 0, 0], 16),
    ([198, 18, 0, 0], 15),
    ([198, 51, 100, 0], 24),
    ([203, 0, 113, 0], 24),
    ([224, 0, 0, 0], 4), // 组播
    ([240, 0, 0, 0], 4), // 保留与广播
];

// IPv6：只放行全球单播 2000::/3，并排除其中的特殊段
const V6_BLOCKED: [(u128, u8); 5] = [
    (0x2001_0000_0000_0000_0000_0000_0000_0000, 32), // Teredo
    (0x2001_0db8_0000_0000_0000_0000_0000_0000, 32), // 文档示例
    (0x2002_0000_0000_0000_0000_0000_0000_0000, 16), // 6to4（内嵌 IPv4，无法可靠判断）
    (0x2001_0010_0000_0000_0000_0000_0000_0000, 28),
    (0x2001_0020_0000_0000_0000_0000_0000_0000, 28),
];

fn in_v4(ip: Ipv4Addr, net: [u8; 4], prefix: u8) -> bool {
    let mask = if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - prefix)
    };
    (u32::from(ip) & mask) == (u32::from(Ipv4Addr::from(net)) & mask)
}

fn in_v6(ip: Ipv6Addr, net: u128, prefix: u8) -> bool {
    let mask = if prefix == 0 {
        0
    } else {
        u128::MAX << (128 - prefix)
    };
    (u128::from(ip) & mask) == (net & mask)
}

/// 判断地址是否为可访问的公网地址。IPv4 映射的 IPv6（::ffff:a.b.c.d）按 IPv4 判断。
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !V4_BLOCKED.iter().any(|(net, p)| in_v4(v4, *net, *p)),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(v4));
            }
            in_v6(v6, 0x2000 << 112, 3) && !V6_BLOCKED.iter().any(|(net, p)| in_v6(v6, *net, *p))
        }
    }
}

/// 字符串形式的判断；带作用域（`%eth0`）或无法解析的一律视为非公网。
pub fn is_public_address(s: &str) -> bool {
    let mut addr = s.trim();
    if addr.starts_with('[') && addr.ends_with(']') && addr.len() >= 2 {
        addr = &addr[1..addr.len() - 1];
    }
    if addr.contains('%') {
        return false;
    }
    addr.parse::<IpAddr>().map(is_public_ip).unwrap_or(false)
}

#[derive(Debug, Clone)]
pub enum FetchError {
    /// 地址被安全策略拒绝
    Blocked(String),
    Timeout,
    TooManyRedirects(usize),
    Other(String),
}

impl FetchError {
    pub fn is_blocked(&self) -> bool {
        matches!(self, FetchError::Blocked(_))
    }
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::Blocked(m) | FetchError::Other(m) => f.write_str(m),
            FetchError::Timeout => f.write_str("请求超时"),
            FetchError::TooManyRedirects(n) => write!(f, "重定向超过 {n} 次"),
        }
    }
}

impl std::error::Error for FetchError {}

pub type ResolveFn =
    Arc<dyn Fn(String) -> BoxFuture<'static, std::io::Result<Vec<IpAddr>>> + Send + Sync>;
pub type AllowFn = Arc<dyn Fn(IpAddr) -> bool + Send + Sync>;

/// 系统解析器（getaddrinfo）。
pub fn system_resolver() -> ResolveFn {
    Arc::new(|host: String| {
        Box::pin(async move {
            let addrs = tokio::net::lookup_host((host.as_str(), 0)).await?;
            Ok(addrs.map(|a| a.ip()).collect())
        })
    })
}

static INTERNAL_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(localhost|.*\.localhost|.*\.local|.*\.internal)$").unwrap()
});

/// 校验地址：协议、凭据、主机名、IP 字面量。返回解析后的 URL。
pub fn check_url(raw: &str, allow: &dyn Fn(IpAddr) -> bool) -> Result<Url, FetchError> {
    let u = Url::parse(raw).map_err(|_| FetchError::Blocked("链接格式无效".into()))?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err(FetchError::Blocked(format!("不支持的协议 {}:", u.scheme())));
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(FetchError::Blocked("链接不能包含用户名或密码".into()));
    }
    match u.host() {
        None => Err(FetchError::Blocked("缺少主机名".into())),
        Some(Host::Ipv4(ip)) if !allow(IpAddr::V4(ip)) => {
            Err(FetchError::Blocked(format!("禁止访问内网或保留地址 {ip}")))
        }
        Some(Host::Ipv6(ip)) if !allow(IpAddr::V6(ip)) => {
            Err(FetchError::Blocked(format!("禁止访问内网或保留地址 {ip}")))
        }
        Some(Host::Domain("")) => Err(FetchError::Blocked("缺少主机名".into())),
        Some(Host::Domain(d)) if INTERNAL_NAME.is_match(d) => {
            Err(FetchError::Blocked(format!("禁止访问内部主机名 {d}")))
        }
        _ => Ok(u),
    }
}

/// reqwest 使用的解析器：解析结果全部通过校验才返回，reqwest 只会连接这些地址。
struct GuardedResolver {
    resolve: ResolveFn,
    allow: AllowFn,
}

impl reqwest::dns::Resolve for GuardedResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let resolve = self.resolve.clone();
        let allow = self.allow.clone();
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs = resolve(host.clone()).await?;
            if addrs.is_empty() {
                return Err(Box::new(FetchError::Blocked(format!("无法解析 {host}"))) as _);
            }
            if let Some(bad) = addrs.iter().find(|a| !allow(**a)) {
                return Err(Box::new(FetchError::Blocked(format!(
                    "{host} 解析到内网或保留地址 {bad}"
                ))) as _);
            }
            let list: Vec<SocketAddr> =
                addrs.into_iter().map(|ip| SocketAddr::new(ip, 0)).collect();
            Ok(Box::new(list.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

#[derive(Debug, Clone)]
pub struct SafeResponse {
    /// 跟随重定向后的最终地址
    pub url: String,
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
    pub truncated: bool,
}

#[derive(Clone)]
pub struct SafeFetchOptions {
    pub resolve: ResolveFn,
    /// 地址放行判断，默认 `is_public_ip`；仅测试中替换。
    pub allow: AllowFn,
    pub timeout: Duration,
    pub max_bytes: usize,
    pub max_redirects: usize,
}

impl Default for SafeFetchOptions {
    fn default() -> Self {
        SafeFetchOptions {
            resolve: system_resolver(),
            allow: Arc::new(is_public_ip),
            timeout: Duration::from_secs(8),
            max_bytes: 1024 * 1024,
            max_redirects: 5,
        }
    }
}

/// 页面抓取接口：正式运行用 `SafeFetcher`，测试中可替换为固定响应。
pub trait PageFetcher: Send + Sync {
    fn fetch<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(&'static str, &'static str)],
    ) -> BoxFuture<'a, Result<SafeResponse, FetchError>>;
}

pub struct SafeFetcher {
    opts: SafeFetchOptions,
    client: reqwest::Client,
}

fn error_chain(e: &reqwest::Error) -> FetchError {
    let mut src: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(s) = src {
        if let Some(fe) = s.downcast_ref::<FetchError>() {
            return fe.clone();
        }
        src = s.source();
    }
    let mut msg = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(s) = src {
        msg.push('：');
        msg.push_str(&s.to_string());
        src = s.source();
    }
    FetchError::Other(msg)
}

impl SafeFetcher {
    pub fn new(opts: SafeFetchOptions) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(Arc::new(GuardedResolver {
                resolve: opts.resolve.clone(),
                allow: opts.allow.clone(),
            }))
            .user_agent(USER_AGENT)
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(2)
            .build()
            .map_err(|e| format!("无法创建 HTTP 客户端：{e}"))?;
        Ok(SafeFetcher { opts, client })
    }

    /// 跟随重定向（每一跳重新检查地址）直到拿到非重定向响应，正文留给调用方按需读取。
    /// 不受 `timeout` 和 `max_bytes` 限制：调用方自己限时、限量（文件转存用它流式写盘）。
    pub async fn open(
        &self,
        raw_url: &str,
        headers: &[(&'static str, &'static str)],
    ) -> Result<(Url, reqwest::Response), FetchError> {
        let allow = self.opts.allow.clone();
        let mut current = check_url(raw_url, &*allow)?;
        let mut hop = 0usize;
        loop {
            let mut req = self.client.get(current.clone());
            if !headers
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("accept"))
            {
                req = req.header(reqwest::header::ACCEPT, DEFAULT_ACCEPT);
            }
            for (k, v) in headers {
                req = req.header(*k, *v);
            }
            let res = req.send().await.map_err(|e| error_chain(&e))?;
            let status = res.status().as_u16();
            let location = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(String::from);
            if (300..400).contains(&status) {
                if let Some(loc) = location {
                    if hop >= self.opts.max_redirects {
                        return Err(FetchError::TooManyRedirects(self.opts.max_redirects));
                    }
                    let next = current
                        .join(&loc)
                        .map_err(|_| FetchError::Other(format!("重定向地址无效：{loc}")))?;
                    current = check_url(next.as_str(), &*allow)?;
                    hop += 1;
                    continue;
                }
            }
            return Ok((current, res));
        }
    }

    /// 按本抓取器的地址策略检查链接（不发请求）。
    pub fn check(&self, raw_url: &str) -> Result<Url, FetchError> {
        check_url(raw_url, &*self.opts.allow)
    }

    /// 把读取正文时的错误转成 FetchError（供 `open` 的调用方使用）。
    pub fn body_error(e: &reqwest::Error) -> FetchError {
        error_chain(e)
    }

    async fn run(
        &self,
        raw_url: &str,
        headers: &[(&'static str, &'static str)],
    ) -> Result<SafeResponse, FetchError> {
        let (current, mut res) = self.open(raw_url, headers).await?;
        let status = res.status().as_u16();
        let content_type = res
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let max = self.opts.max_bytes;
        let mut body: Vec<u8> = Vec::new();
        let mut truncated = false;
        while let Some(chunk) = res.chunk().await.map_err(|e| error_chain(&e))? {
            body.extend_from_slice(&chunk);
            if body.len() >= max {
                body.truncate(max);
                truncated = true;
                break;
            }
        }
        Ok(SafeResponse {
            url: current.to_string(),
            status,
            content_type,
            body,
            truncated,
        })
    }
}

impl PageFetcher for SafeFetcher {
    fn fetch<'a>(
        &'a self,
        url: &'a str,
        headers: &'a [(&'static str, &'static str)],
    ) -> BoxFuture<'a, Result<SafeResponse, FetchError>> {
        Box::pin(async move {
            match tokio::time::timeout(self.opts.timeout, self.run(url, headers)).await {
                Ok(r) => r,
                Err(_) => Err(FetchError::Timeout),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_addresses() {
        let blocked = [
            "127.0.0.1",
            "127.1.2.3",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "198.18.0.1",
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:7f00:1",
            "2001:db8::1",
            "64:ff9b::7f00:1",
            "fe80::1%eth0",
            "not-an-ip",
        ];
        for ip in blocked {
            assert!(!is_public_address(ip), "{ip}");
        }
        for ip in [
            "8.8.8.8",
            "1.1.1.1",
            "172.32.0.1",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
            "[2606:4700::1]",
        ] {
            assert!(is_public_address(ip), "{ip}");
        }
    }

    #[test]
    fn url_precheck() {
        let allow = |ip: IpAddr| is_public_ip(ip);
        for u in [
            "file:///etc/passwd",
            "ftp://example.com/",
            "gopher://example.com/",
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://169.254.169.254/latest/meta-data",
            "http://0.0.0.0:8080/",
            "http://localhost/",
            "http://foo.localhost/",
            "http://printer.local/",
            "http://metadata.google.internal/",
            "http://user:pw@example.com/",
            "http://2130706433/",
            "http://0x7f.0.0.1/",
            "http://[::ffff:127.0.0.1]/",
            "not a url",
        ] {
            assert!(
                matches!(check_url(u, &allow), Err(FetchError::Blocked(_))),
                "{u}"
            );
        }
        assert_eq!(
            check_url("https://example.com/a", &allow)
                .unwrap()
                .host_str(),
            Some("example.com")
        );
    }
}
