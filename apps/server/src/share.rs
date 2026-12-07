//! 分享接收：从分享文本中提取链接、按域名识别来源 app、推导标题。逐项对应 Node 版 `share.ts`。

use crate::jsutil::{JS_WS, truncate};
use crate::text::collapse_spaces;
use regex::Regex;
use std::sync::LazyLock;
use url::Url;

// 链接在空白、引号、尖括号和常见中文标点处结束
static URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)https?://[^{JS_WS}<>\x22'`，。！？、；：（）【】「」『』《》“”‘’　]+"
    ))
    .unwrap()
});
static TRAILING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[.,;:!?)\]}>'"]+$"#).unwrap());

/// WHATWG URL 解析并序列化（等价于 `new URL(s).toString()`）。
pub fn normalize_url(s: &str) -> Option<String> {
    Url::parse(s).ok().map(|u| u.to_string())
}

pub fn is_http_url(s: &str) -> bool {
    Url::parse(s)
        .map(|u| u.scheme() == "http" || u.scheme() == "https")
        .unwrap_or(false)
}

pub fn extract_first_url(text: &str) -> Option<String> {
    let m = URL_RE.find(text)?;
    let raw = m.as_str();
    let mut url = TRAILING.replace(raw, "").into_owned();
    // 括号成对出现时保留结尾的右括号（例如维基百科链接）
    if raw.len() > url.len() && raw.as_bytes()[url.len()] == b')' && url.contains('(') {
        url.push(')');
    }
    normalize_url(&url)
}

const DOMAIN_APPS: [(&str, &str); 9] = [
    ("mp.weixin.qq.com", "wechat"),
    ("xhslink.com", "xhs"),
    ("xiaohongshu.com", "xhs"),
    ("b23.tv", "bilibili"),
    ("bilibili.com", "bilibili"),
    ("zhihu.com", "zhihu"),
    ("douyin.com", "douyin"),
    ("weibo.com", "weibo"),
    ("weibo.cn", "weibo"),
];

fn host_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// 按域名识别来源 app；无链接为 manual，未知域名为 web。
pub fn detect_app(url: Option<&str>) -> &'static str {
    let Some(url) = url else { return "manual" };
    let Some(host) = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
    else {
        return "web";
    };
    for (domain, app) in DOMAIN_APPS {
        if host_matches(&host, domain) {
            return app;
        }
    }
    "web"
}

/// 各 app 分享文案里常见的套话，推导标题时去掉。第二项为 true 表示全局替换（JS 的 g 标志）。
static BOILERPLATE: LazyLock<Vec<(Regex, bool)>> = LazyLock::new(|| {
    vec![
        (Regex::new(r"(?s)复制本条信息.*$").unwrap(), false),
        (Regex::new(r"(?s)复制后打开.*$").unwrap(), false),
        (
            Regex::new(&format!(
                r"(?is)打开【?[^】{JS_WS}]*】?[{JS_WS}]*App[{JS_WS}]*查看.*$"
            ))
            .unwrap(),
            false,
        ),
        (
            Regex::new(r"发布了一篇小红书笔记，快来看吧！?").unwrap(),
            true,
        ),
        (
            Regex::new(&format!(r"😆[{JS_WS}]*[A-Za-z0-9_]{{6,}}[{JS_WS}]*😆")).unwrap(),
            true,
        ),
        (
            Regex::new(r"【哔哩哔哩】|【小红书】|【知乎】|【微博】").unwrap(),
            true,
        ),
    ]
});
static EDGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"^[{JS_WS},，:：\-—|]+|[{JS_WS},，:：\-—|]+$")).unwrap());
static WRAPPED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^【([^【】]+)】$").unwrap());

/// 从分享文本推导标题：优先 subject，否则去掉链接和套话后的文本，最多 60 字。
pub fn derive_share_title(subject: &str, text: &str, url: Option<&str>) -> String {
    let sub = collapse_spaces(subject);
    if !sub.is_empty() && Some(sub.as_str()) != url {
        return truncate(&sub, 60);
    }
    let mut t = URL_RE.replace_all(text, " ").into_owned();
    for (re, global) in BOILERPLATE.iter() {
        t = if *global {
            re.replace_all(&t, " ").into_owned()
        } else {
            re.replace(&t, " ").into_owned()
        };
    }
    let mut t = EDGE.replace_all(&collapse_spaces(&t), "").into_owned();
    if let Some(c) = WRAPPED.captures(&t) {
        t = crate::jsutil::js_trim(&c[1]).to_string();
    }
    if !t.is_empty() {
        return truncate(&t, 60);
    }
    if let Some(url) = url {
        return match Url::parse(url) {
            Ok(u) => {
                let host = u.host_str().unwrap_or("");
                let path = if u.path() == "/" { "" } else { u.path() };
                truncate(&format!("{host}{path}"), 60)
            }
            Err(_) => truncate(url, 60),
        };
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_url() {
        assert_eq!(
            extract_first_url(
                "【手推 KV Cache-哔哩哔哩】 https://b23.tv/AbCdEf1 还有 https://example.com"
            )
            .as_deref(),
            Some("https://b23.tv/AbCdEf1")
        );
        assert_eq!(
            extract_first_url(
                "51 标题 http://xhslink.com/a/Xyz123，复制本条信息，打开【小红书】App查看精彩内容！"
            )
            .as_deref(),
            Some("http://xhslink.com/a/Xyz123")
        );
        assert_eq!(
            extract_first_url("看这个：https://example.com/a?b=1.").as_deref(),
            Some("https://example.com/a?b=1")
        );
        assert_eq!(
            extract_first_url("（https://zhuanlan.zhihu.com/p/123）").as_deref(),
            Some("https://zhuanlan.zhihu.com/p/123")
        );
        assert_eq!(
            extract_first_url("见 https://en.wikipedia.org/wiki/Rust_(programming_language)).")
                .as_deref(),
            Some("https://en.wikipedia.org/wiki/Rust_(programming_language)")
        );
        assert_eq!(extract_first_url("没有链接"), None);
    }

    #[test]
    fn apps() {
        let cases: [(Option<&str>, &str); 14] = [
            (Some("https://mp.weixin.qq.com/s/abc"), "wechat"),
            (Some("http://xhslink.com/a/x"), "xhs"),
            (Some("https://www.xiaohongshu.com/explore/1"), "xhs"),
            (Some("https://b23.tv/x"), "bilibili"),
            (Some("https://www.bilibili.com/video/BV1"), "bilibili"),
            (Some("https://m.bilibili.com/video/BV1"), "bilibili"),
            (Some("https://www.zhihu.com/question/1"), "zhihu"),
            (Some("https://zhuanlan.zhihu.com/p/1"), "zhihu"),
            (Some("https://v.douyin.com/x"), "douyin"),
            (Some("https://weibo.com/1/2"), "weibo"),
            (Some("https://m.weibo.cn/1"), "weibo"),
            (Some("https://notbilibili.com/x"), "web"),
            (Some("https://example.com"), "web"),
            (None, "manual"),
        ];
        for (url, app) in cases {
            assert_eq!(detect_app(url), app, "{url:?}");
        }
    }

    #[test]
    fn share_title() {
        assert_eq!(
            derive_share_title(
                "",
                "51 一小时手搓现代 GPT 😆 abcdEFGH12 😆 http://xhslink.com/a/x，复制本条信息，打开【小红书】App查看精彩内容！",
                Some("http://xhslink.com/a/x")
            ),
            "51 一小时手搓现代 GPT"
        );
        assert_eq!(
            derive_share_title("主题", "https://a.com", Some("https://a.com/")),
            "主题"
        );
        assert_eq!(
            derive_share_title("", "https://a.com/p/1", Some("https://a.com/p/1")),
            "a.com/p/1"
        );
        assert_eq!(
            derive_share_title("", "【手推KV Cache-哔哩哔哩】 https://b23.tv/x", None),
            "手推KV Cache-哔哩哔哩"
        );
    }
}
