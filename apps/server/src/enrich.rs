//! 来源补全：展开短链、读取 Open Graph / title / description；B 站用公开接口取标题和 UP 主。
//! 异步执行，失败只把 enrich_status 标为 failed，不影响笔记本身。不做任何绕过登录或风控的抓取。

use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, LazyLock, Mutex};
use tokio::sync::Notify;
use url::Url;

use crate::db::DbRef;
use crate::jsutil::truncate;
use crate::netguard::{FetchError, PageFetcher, SafeResponse};
use crate::store::Store;
use crate::text::collapse_spaces;

static ENTITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)&(#x[0-9a-f]+|#[0-9]+|[a-z]+[0-9]*);").unwrap());

pub fn decode_entities(s: &str) -> String {
    ENTITY
        .replace_all(s, |caps: &regex::Captures| {
            let m = caps[0].to_string();
            let e = &caps[1];
            if let Some(num) = e.strip_prefix('#') {
                let code =
                    if let Some(hex) = num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        num.parse::<u32>().ok()
                    };
                return code
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or(m);
            }
            match e.to_ascii_lowercase().as_str() {
                "amp" => "&".into(),
                "lt" => "<".into(),
                "gt" => ">".into(),
                "quot" => "\"".into(),
                "apos" => "'".into(),
                "nbsp" => " ".into(),
                _ => m,
            }
        })
        .into_owned()
}

static ATTR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([A-Za-z0-9_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#).unwrap()
});
static META_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<meta\b[^>]*>").unwrap());
static TITLE_TAG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap());

fn parse_attrs(tag: &str) -> std::collections::HashMap<String, String> {
    let mut attrs = std::collections::HashMap::new();
    for c in ATTR.captures_iter(tag) {
        let v = c
            .get(2)
            .or(c.get(3))
            .or(c.get(4))
            .map(|m| m.as_str())
            .unwrap_or("");
        attrs.insert(c[1].to_lowercase(), decode_entities(v));
    }
    attrs
}

fn clean(v: Option<&str>, max: usize) -> Option<String> {
    let s = collapse_spaces(v?);
    if s.is_empty() {
        None
    } else {
        Some(truncate(&s, max))
    }
}

/// 从 HTML 中读取标题、描述、封面、作者、站点名（键顺序与 Node 版一致，缺失的键省略）。
pub fn parse_html_meta(html: &str, page_url: &str) -> Map<String, Value> {
    let mut meta: Map<String, Value> = Map::new();
    for m in META_TAG.find_iter(html) {
        let a = parse_attrs(m.as_str());
        let key = a
            .get("property")
            .or(a.get("name"))
            .or(a.get("itemprop"))
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        if let Some(content) = a.get("content") {
            if !key.is_empty() && !meta.contains_key(&key) {
                meta.insert(key, Value::String(content.clone()));
            }
        }
    }
    let get = |k: &str| meta.get(k).and_then(Value::as_str).map(String::from);
    let title_tag = TITLE_TAG.captures(html).map(|c| decode_entities(&c[1]));
    let mut image = get("og:image")
        .or_else(|| get("twitter:image"))
        .or_else(|| get("image"));
    if let Some(img) = &image {
        image = Url::parse(page_url)
            .ok()
            .and_then(|base| base.join(img).ok())
            .map(|u| u.to_string());
    }
    let site = get("og:site_name").or_else(|| {
        Url::parse(page_url)
            .ok()
            .and_then(|u| u.host_str().map(String::from))
    });
    let mut out = Map::new();
    let title = get("og:title")
        .or_else(|| get("twitter:title"))
        .or(title_tag);
    if let Some(v) = clean(title.as_deref(), 200) {
        out.insert("title".into(), json!(v));
    }
    let desc = get("og:description")
        .or_else(|| get("description"))
        .or_else(|| get("twitter:description"));
    if let Some(v) = clean(desc.as_deref(), 500) {
        out.insert("description".into(), json!(v));
    }
    if let Some(img) = image.filter(|i| starts_with_http(i)) {
        out.insert("image".into(), json!(img));
    }
    let author = get("author")
        .or_else(|| get("article:author"))
        .or_else(|| get("og:article:author"));
    if let Some(v) = clean(author.as_deref(), 100) {
        out.insert("author".into(), json!(v));
    }
    if let Some(v) = clean(site.as_deref(), 100) {
        out.insert("site".into(), json!(v));
    }
    out
}

/// 等价于 `/^https?:/i`。
fn starts_with_http(s: &str) -> bool {
    let lower = s.get(..6).unwrap_or(s).to_ascii_lowercase();
    lower.starts_with("http:") || lower.starts_with("https:")
}

static CT_CHARSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)charset=["']?([A-Za-z0-9_-]+)"#).unwrap());
static META_CHARSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)<meta[^>]+charset=["']?([A-Za-z0-9_-]+)"#).unwrap());

fn charset_of(content_type: &str, body: &[u8]) -> String {
    if let Some(c) = CT_CHARSET.captures(content_type) {
        return c[1].to_string();
    }
    // 按 latin1 读前 2048 字节
    let head: String = body.iter().take(2048).map(|&b| b as char).collect();
    META_CHARSET
        .captures(&head)
        .map(|c| c[1].to_string())
        .unwrap_or_else(|| "utf-8".into())
}

/// 按响应头或 `<meta charset>` 解码正文，未知编码按 UTF-8。
pub fn decode_body(r: &SafeResponse) -> String {
    let label = charset_of(&r.content_type, &r.body);
    let enc = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::UTF_8);
    enc.decode_with_bom_removal(&r.body).0.into_owned()
}

static BV: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/video/(BV[0-9A-Za-z]{10})").unwrap());
static AV: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)/video/av([0-9]+)").unwrap());
static BILI_HOST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(^|\.)bilibili\.com$").unwrap());

#[derive(Debug, PartialEq, Eq)]
pub enum BiliId {
    Bvid(String),
    Aid(String),
}

/// 从 B 站视频地址里取 BV 号或 av 号。
pub fn bilibili_video_id(url: &str) -> Option<BiliId> {
    let u = Url::parse(url).ok()?;
    if !BILI_HOST.is_match(u.host_str()?) {
        return None;
    }
    if let Some(c) = BV.captures(u.path()) {
        return Some(BiliId::Bvid(c[1].to_string()));
    }
    AV.captures(u.path()).map(|c| BiliId::Aid(c[1].to_string()))
}

async fn bilibili_meta(id: &BiliId, fetcher: &dyn PageFetcher) -> Option<Map<String, Value>> {
    let q = match id {
        BiliId::Bvid(b) => format!("bvid={b}"),
        BiliId::Aid(a) => format!("aid={a}"),
    };
    let url = format!("https://api.bilibili.com/x/web-interface/view?{q}");
    let r = fetcher
        .fetch(&url, &[("accept", "application/json")])
        .await
        .ok()?;
    let data: Value = serde_json::from_str(&decode_body(&r)).ok()?;
    if data.get("code").and_then(Value::as_f64) != Some(0.0) {
        return None;
    }
    let d = data.get("data")?;
    let title = d
        .get("title")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())?;
    let mut out = Map::new();
    if let Some(t) = clean(Some(title), 200) {
        out.insert("title".into(), json!(t));
    }
    out.insert("site".into(), json!("哔哩哔哩"));
    if let Some(desc) = clean(d.get("desc").and_then(Value::as_str), 500) {
        if desc != "-" {
            out.insert("description".into(), json!(desc));
        }
    }
    if let Some(name) = d
        .get("owner")
        .and_then(|o| o.get("name"))
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty())
    {
        if let Some(a) = clean(Some(name), 100) {
            out.insert("author".into(), json!(a));
        }
    }
    if let Some(pic) = d
        .get("pic")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
    {
        let pic = match pic.strip_prefix("http:") {
            Some(rest) => format!("https:{rest}"),
            None => pic.to_string(),
        };
        out.insert("image".into(), json!(pic));
    }
    Some(out)
}

/// 抓取并解析一条链接。返回最终地址与元数据。
pub async fn fetch_meta(
    url: &str,
    fetcher: &dyn PageFetcher,
) -> Result<(String, Map<String, Value>), FetchError> {
    let page = fetcher.fetch(url, &[]).await?;
    if page.status >= 400 {
        return Err(FetchError::Other(format!("HTTP {}", page.status)));
    }
    let final_url = page.url.clone();
    if let Some(vid) = bilibili_video_id(&final_url) {
        if let Some(bm) = bilibili_meta(&vid, fetcher).await {
            return Ok((final_url, bm));
        }
    }
    let ct = page.content_type.to_ascii_lowercase();
    let is_html =
        ct.contains("html") || ct.contains("xml") || page.body.iter().take(512).any(|&b| b == b'<');
    let meta = if is_html {
        parse_html_meta(&decode_body(&page), &final_url)
    } else {
        Map::new()
    };
    Ok((final_url, meta))
}

struct QueueState {
    queue: VecDeque<String>,
    queued: HashSet<String>,
    running: usize,
}

struct Inner {
    db: DbRef,
    store: Store,
    fetcher: Arc<dyn PageFetcher>,
    concurrency: usize,
    state: Mutex<QueueState>,
    idle: Notify,
}

/// 进程内补全队列：并发 2，同一笔记不重复排队。
#[derive(Clone)]
pub struct Enricher(Arc<Inner>);

impl Enricher {
    pub fn new(db: DbRef, store: Store, fetcher: Arc<dyn PageFetcher>, concurrency: usize) -> Self {
        Enricher(Arc::new(Inner {
            db,
            store,
            fetcher,
            concurrency,
            state: Mutex::new(QueueState {
                queue: VecDeque::new(),
                queued: HashSet::new(),
                running: 0,
            }),
            idle: Notify::new(),
        }))
    }

    pub fn schedule(&self, id: &str) {
        {
            let mut st = self.0.state.lock().unwrap_or_else(|e| e.into_inner());
            if !st.queued.insert(id.to_string()) {
                return;
            }
            st.queue.push_back(id.to_string());
        }
        self.pump();
    }

    /// 启动时把上次未完成的补全重新排队。
    pub async fn resume_pending(&self) -> crate::errors::ApiResult<usize> {
        let store = self.0.store.clone();
        let ids = self.0.db.run(move |c| store.pending_enrich_ids(c)).await?;
        for id in &ids {
            self.schedule(id);
        }
        Ok(ids.len())
    }

    fn is_idle(&self) -> bool {
        let st = self.0.state.lock().unwrap_or_else(|e| e.into_inner());
        st.running == 0 && st.queue.is_empty()
    }

    /// 等待队列清空（测试与优雅退出用）。
    pub async fn idle(&self) {
        loop {
            let notified = self.0.idle.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_idle() {
                return;
            }
            notified.await;
        }
    }

    fn pump(&self) {
        loop {
            let id = {
                let mut st = self.0.state.lock().unwrap_or_else(|e| e.into_inner());
                if st.running >= self.0.concurrency {
                    return;
                }
                let Some(id) = st.queue.pop_front() else {
                    return;
                };
                st.running += 1;
                id
            };
            let me = self.clone();
            tokio::spawn(async move {
                me.run(&id).await;
                {
                    let mut st = me.0.state.lock().unwrap_or_else(|e| e.into_inner());
                    st.running -= 1;
                    st.queued.remove(&id);
                }
                me.pump();
                if me.is_idle() {
                    me.0.idle.notify_waiters();
                }
            });
        }
    }

    async fn run(&self, id: &str) {
        if let Err(e) = self.run_inner(id).await {
            tracing::warn!("补全 {id} 时出错：{e}");
        }
    }

    async fn run_inner(&self, id: &str) -> crate::errors::ApiResult<()> {
        let (store, db) = (self.0.store.clone(), self.0.db.clone());
        let nid = id.to_string();
        let target = db
            .run(move |c| {
                let Some(s) = store.get_source_row(c, &nid)? else {
                    return Ok(None);
                };
                let target = s
                    .original_url
                    .filter(|u| !u.is_empty())
                    .or(s.url)
                    .filter(|u| !u.is_empty());
                match &target {
                    None => store.set_enrich_status(c, &nid, "none", None)?,
                    Some(_) => store.set_enrich_status(c, &nid, "pending", None)?,
                }
                Ok(target)
            })
            .await?;
        let Some(target) = target else { return Ok(()) };
        let result = fetch_meta(&target, &*self.0.fetcher).await;
        let (store, nid) = (self.0.store.clone(), id.to_string());
        db.run(move |c| match result {
            Ok((url, meta)) => store.apply_enrich_result(c, &nid, Some(&url), &meta),
            Err(e) => {
                store.set_enrich_status(c, &nid, "failed", Some(&truncate(&e.to_string(), 300)))
            }
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn og_title_description() {
        let html = r#"<html><head><meta charset="utf-8"><title>页面 &amp; 标题</title>
    <meta name="description" content="描述文字">
    <meta content="/cover.png" property="og:image">
    <meta property="og:site_name" content='站点'>
    <meta name="author" content="作者">
  </head></html>"#;
        let m = parse_html_meta(html, "https://example.com/a/b");
        assert_eq!(
            Value::Object(m),
            json!({"title": "页面 & 标题", "description": "描述文字", "image": "https://example.com/cover.png", "author": "作者", "site": "站点"})
        );
        assert_eq!(
            bilibili_video_id("https://www.bilibili.com/video/BV1GJ411x7h7/?p=1"),
            Some(BiliId::Bvid("BV1GJ411x7h7".into()))
        );
        assert_eq!(
            bilibili_video_id("https://example.com/video/BV1GJ411x7h7"),
            None
        );
        assert_eq!(
            decode_entities("&#x4e2d;&#25991;&bogus;&#xFFFFFFFFF;"),
            "中文&bogus;&#xFFFFFFFFF;"
        );
    }

    #[test]
    fn charset_decoding() {
        let (gbk, _, _) = encoding_rs::GBK.encode("中文标题");
        let r = SafeResponse {
            url: "https://e.com/".into(),
            status: 200,
            content_type: "text/html; charset=gbk".into(),
            body: gbk.into_owned(),
            truncated: false,
        };
        assert_eq!(decode_body(&r), "中文标题");
        let r2 = SafeResponse {
            content_type: "text/html".into(),
            body: b"<meta charset=\"nope\">abc".to_vec(),
            ..r
        };
        assert!(decode_body(&r2).ends_with("abc"));
    }
}
