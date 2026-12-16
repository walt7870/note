//! 界面语言：按请求选择中文或英文，翻译对用户可见的错误消息、邮件和服务端生成的页面。
//!
//! - 错误消息在代码里照旧用中文书写（中文原文就是键）；英文对照在 `en.rs` 的 `MESSAGES` 里，
//!   动态消息写成带 `{名字}` 占位的模板，翻译时保留变量值。没有对照的消息原样返回中文。
//! - 语言由最外层中间件 [`lang_mw`] 判定后放进 task_local，`ApiError` 转成响应时读取。
//!   数据库操作在 `spawn_blocking` 里执行、拿不到 task_local，所以只在出口处翻译；
//!   需要在闭包里组装文案的地方，先在 handler 里用 [`current`] 取出语言再传进去。
//! - 不带 Accept-Language（或选中中文）时不做任何改动，响应与原来逐字节相同。

pub mod en;
pub mod zh;

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

use axum::extract::Request;
use axum::http::{HeaderMap, header};
use axum::middleware::Next;
use axum::response::Response;
use regex::Regex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Lang {
    #[default]
    Zh,
    En,
}

impl Lang {
    /// 语言包里的固定文案（邮件、页面）。
    pub fn texts(self) -> &'static Texts {
        match self {
            Lang::Zh => &zh::TEXTS,
            Lang::En => &en::TEXTS,
        }
    }

    fn from_tag(tag: &str) -> Option<Lang> {
        let primary = tag.trim().split(['-', '_']).next().unwrap_or("");
        if primary.eq_ignore_ascii_case("zh") {
            Some(Lang::Zh)
        } else if primary.eq_ignore_ascii_case("en") {
            Some(Lang::En)
        } else {
            None
        }
    }
}

/// 每种语言一份的固定文案（`zh.rs` / `en.rs`）。
pub struct Texts {
    /// 邮件主题：`{site}` 站点名，`{subject}` 主题
    pub mail_subject: &'static str,
    /// 链接行（纯文本）：`{label}`、`{url}`
    pub mail_link_text: &'static str,
    /// 按钮无法点击时的提示（HTML，已转义的 `{url}`）
    pub mail_link_fallback: &'static str,
    /// 页脚：`{site}`
    pub mail_footer: &'static str,
    pub verify_subject: &'static str,
    pub verify_paras: &'static [&'static str],
    pub verify_button: &'static str,
    pub attempt_subject: &'static str,
    pub attempt_paras: &'static [&'static str],
    pub attempt_button: &'static str,
    pub reset_subject: &'static str,
    pub reset_paras: &'static [&'static str],
    pub reset_button: &'static str,
    /// 站点名未设置时的默认值
    pub default_site_name: &'static str,
    /// 统一账号登录失败页
    pub sso_html_lang: &'static str,
    pub sso_title: &'static str,
    pub sso_heading: &'static str,
    pub sso_back: &'static str,
}

tokio::task_local! {
    static LANG: Lang;
}

/// 当前请求的语言；不在请求上下文里（后台任务、`spawn_blocking`）时为中文。
pub fn current() -> Lang {
    LANG.try_with(|l| *l).unwrap_or_default()
}

/// 在指定语言下运行（测试和后台任务用）。
pub async fn scope<F: std::future::Future>(lang: Lang, f: F) -> F::Output {
    LANG.scope(lang, f).await
}

/// 解析 Accept-Language：按 q 值从高到低（同值保持原顺序）取第一个支持的语言。
pub fn from_accept_language(v: &str) -> Option<Lang> {
    let mut list: Vec<(f32, usize, &str)> = Vec::new();
    for (i, part) in v.split(',').enumerate() {
        let mut it = part.split(';');
        let tag = it.next().unwrap_or("").trim();
        if tag.is_empty() {
            continue;
        }
        let mut q = 1.0f32;
        for p in it {
            let p = p.trim();
            if let Some(x) = p.strip_prefix("q=").or_else(|| p.strip_prefix("Q=")) {
                q = x.trim().parse().unwrap_or(0.0);
            }
        }
        if q > 0.0 {
            list.push((q, i, tag));
        }
    }
    list.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
    list.into_iter().find_map(|(_, _, t)| Lang::from_tag(t))
}

/// cookie `nwc_lang`（zh / en）。
pub fn from_cookie(headers: &HeaderMap) -> Option<Lang> {
    for v in headers.get_all(header::COOKIE) {
        let Ok(s) = v.to_str() else { continue };
        for kv in s.split(';') {
            if let Some((k, val)) = kv.trim().split_once('=') {
                if k.trim() == "nwc_lang" {
                    match val.trim().trim_matches('"') {
                        "zh" => return Some(Lang::Zh),
                        "en" => return Some(Lang::En),
                        _ => {}
                    }
                }
            }
        }
    }
    None
}

/// 判定请求语言。浏览器直接打开的页面（Accept 含 text/html）先看 cookie `nwc_lang`；
/// 之后看 Accept-Language；都没有时为中文。
pub fn detect(headers: &HeaderMap) -> Lang {
    let navigation = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.contains("text/html"));
    if navigation {
        if let Some(l) = from_cookie(headers) {
            return l;
        }
    }
    headers
        .get_all(header::ACCEPT_LANGUAGE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find_map(from_accept_language)
        .unwrap_or_default()
}

/// 最外层中间件：判定语言，并在该语言下处理请求。
pub async fn lang_mw(req: Request, next: Next) -> Response {
    let lang = detect(req.headers());
    LANG.scope(lang, next.run(req)).await
}

// ---------- 翻译 ----------

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(c, '\u{3000}'..='\u{303f}' | '\u{4e00}'..='\u{9fff}' | '\u{ff00}'..='\u{ffef}')
    })
}

struct Pattern {
    re: Regex,
    en: &'static str,
    /// 模板里固定文字的长度（越长越具体，越先匹配）
    weight: usize,
}

struct Table {
    exact: HashMap<&'static str, &'static str>,
    patterns: Vec<Pattern>,
}

static PLACEHOLDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{@?([A-Za-z_][A-Za-z0-9_]*)\}").unwrap());

static TABLE: LazyLock<Table> = LazyLock::new(|| {
    let mut exact = HashMap::new();
    let mut patterns = Vec::new();
    for &(zh, en) in en::MESSAGES {
        if !PLACEHOLDER.is_match(zh) {
            exact.insert(zh, en);
            continue;
        }
        let mut re = String::from("(?s)^");
        let mut last = 0;
        let mut weight = 0;
        for m in PLACEHOLDER.captures_iter(zh) {
            let whole = m.get(0).unwrap();
            let lit = &zh[last..whole.start()];
            weight += lit.chars().count();
            re.push_str(&regex::escape(lit));
            re.push_str(&format!("(?P<{}>.*?)", &m[1]));
            last = whole.end();
        }
        let lit = &zh[last..];
        weight += lit.chars().count();
        re.push_str(&regex::escape(lit));
        re.push('$');
        patterns.push(Pattern {
            re: Regex::new(&re).unwrap_or_else(|e| panic!("翻译模板无效 {zh}：{e}")),
            en,
            weight,
        });
    }
    patterns.sort_by_key(|p| std::cmp::Reverse(p.weight));
    Table { exact, patterns }
});

/// 把中文消息翻成指定语言；没有对照时原样返回（回退中文）。
pub fn tr(lang: Lang, msg: &str) -> Cow<'_, str> {
    if lang == Lang::Zh || !has_cjk(msg) {
        return Cow::Borrowed(msg);
    }
    match translate_en(msg) {
        Some(s) => Cow::Owned(s),
        None => Cow::Borrowed(msg),
    }
}

/// 按当前请求的语言翻译。
pub fn tr_current(msg: &str) -> Cow<'_, str> {
    tr(current(), msg)
}

fn translate_en(msg: &str) -> Option<String> {
    let t = &*TABLE;
    if let Some(en) = t.exact.get(msg) {
        return Some((*en).to_string());
    }
    for p in &t.patterns {
        let Some(caps) = p.re.captures(msg) else {
            continue;
        };
        let out = PLACEHOLDER.replace_all(p.en, |m: &regex::Captures| {
            let whole = m.get(0).unwrap().as_str();
            let v = caps.name(&m[1]).map(|x| x.as_str()).unwrap_or("");
            if whole.starts_with("{@") {
                // 嵌套的中文消息（下层错误、类型名等）也翻译
                tr(Lang::En, v).into_owned()
            } else {
                v.to_string()
            }
        });
        return Some(out.into_owned());
    }
    None
}

/// 把 `{name}` 换成给定值（语言包里的固定文案用）。
pub fn fill(tpl: &str, vars: &[(&str, &str)]) -> String {
    // 一次替换，值里出现的 `{x}` 不会被再次替换
    PLACEHOLDER
        .replace_all(tpl, |m: &regex::Captures| {
            vars.iter()
                .find(|(k, _)| *k == &m[1])
                .map(|(_, v)| v.to_string())
                .unwrap_or_else(|| m[0].to_string())
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accept_language() {
        assert_eq!(from_accept_language("en"), Some(Lang::En));
        assert_eq!(from_accept_language("en-US,en;q=0.9"), Some(Lang::En));
        assert_eq!(from_accept_language("fr, en;q=0.5"), Some(Lang::En));
        assert_eq!(from_accept_language("zh-CN,en;q=0.8"), Some(Lang::Zh));
        assert_eq!(from_accept_language("zh-CN,zh;q=0.9"), Some(Lang::Zh));
        assert_eq!(from_accept_language("en;q=0.4, zh;q=0.6"), Some(Lang::Zh));
        assert_eq!(from_accept_language("zh;q=0, en"), Some(Lang::En));
        assert_eq!(from_accept_language("fr, de"), None);
        assert_eq!(from_accept_language("*"), None);
        assert_eq!(from_accept_language(""), None);
    }

    #[test]
    fn templates_keep_placeholders() {
        // 中英模板的占位符集合必须一致
        for &(zh, en) in en::MESSAGES {
            let names = |s: &str| {
                let mut v: Vec<String> = PLACEHOLDER
                    .captures_iter(s)
                    .map(|c| c[1].to_string())
                    .collect();
                v.sort();
                v
            };
            assert_eq!(names(zh), names(en), "占位符不一致：{zh} → {en}");
            assert!(!has_cjk(en), "英文里有中文：{en}");
            assert!(!zh.contains("{@"), "中文模板不用 {{@}}：{zh}");
        }
    }

    #[test]
    fn translate() {
        assert_eq!(tr(Lang::Zh, "笔记不存在"), "笔记不存在");
        assert_eq!(tr(Lang::En, "笔记不存在"), "Note not found.");
        assert_eq!(
            tr(Lang::En, "title 过长（最多 200 字符）"),
            "title is too long (max 200 characters)."
        );
        assert_eq!(
            tr(
                Lang::En,
                "不能转存这个地址：禁止访问内网或保留地址 10.0.0.1"
            ),
            "Can't import from this address: Access to private or reserved address 10.0.0.1 is blocked."
        );
        assert_eq!(
            tr(Lang::En, "模板 必须是对象（实际为数组）"),
            "Theme must be an object (got array)."
        );
        // 没有对照的回退中文
        assert_eq!(tr(Lang::En, "完全没见过的消息"), "完全没见过的消息");
    }
}
