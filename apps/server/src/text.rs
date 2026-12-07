//! 文本工具：Markdown 转纯文本、摘要、标题推导、标签规范化。
//! 正则逐条对应 Node 版 `text.ts`；JS 的 `\s`、`\w`、`\d` 已换成等价的显式字符类。

use crate::jsutil::{JS_WS, js_trim, truncate};
use regex::Regex;
use std::sync::LazyLock;

struct MdRules {
    fence: Regex,
    image: Regex,
    link: Regex,
    tag: Regex,
    heading: Regex,
    quote: Regex,
    list: Regex,
    marks: Regex,
    emphasis: Regex,
}

static MD: LazyLock<MdRules> = LazyLock::new(|| MdRules {
    fence: Regex::new(r"```[^\n]*\n?").unwrap(),
    image: Regex::new(r"!\[([^\]]*)\]\([^)]*\)").unwrap(),
    link: Regex::new(r"\[([^\]]*)\]\([^)]*\)").unwrap(),
    tag: Regex::new(r"<[^>]+>").unwrap(),
    heading: Regex::new(&format!(r"(?mR)^[{JS_WS}]{{0,3}}#{{1,6}}[{JS_WS}]+")).unwrap(),
    quote: Regex::new(&format!(r"(?mR)^[{JS_WS}]{{0,3}}>[{JS_WS}]?")).unwrap(),
    list: Regex::new(&format!(
        r"(?mR)^[{JS_WS}]*(?:[-*+]|[0-9]+[.)])[{JS_WS}]+(?:\[[ xX]\][{JS_WS}]+)?"
    ))
    .unwrap(),
    marks: Regex::new(r"(\*\*|__|~~|`)").unwrap(),
    emphasis: Regex::new(r"(^|[^A-Za-z0-9_*])[*_]([^*_\n]+)[*_]").unwrap(),
});

static WS_RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("[{JS_WS}]+")).unwrap());

/// 粗略把 Markdown 转成纯文本，用于摘要、检索片段与标题推导。
pub fn markdown_to_plain(md: &str) -> String {
    let r = &*MD;
    let s = r.fence.replace_all(md, "");
    let s = r.image.replace_all(&s, "$1");
    let s = r.link.replace_all(&s, "$1");
    let s = r.tag.replace_all(&s, "");
    let s = r.heading.replace_all(&s, "");
    let s = r.quote.replace_all(&s, "");
    let s = r.list.replace_all(&s, "");
    let s = r.marks.replace_all(&s, "");
    let s = r.emphasis.replace_all(&s, "${1}${2}");
    s.into_owned()
}

pub fn collapse_spaces(s: &str) -> String {
    js_trim(&WS_RUN.replace_all(s, " ")).to_string()
}

/// 正文前 160 字纯文本。
pub fn make_excerpt(md: &str) -> String {
    truncate(&collapse_spaces(&markdown_to_plain(md)), 160)
}

/// 取正文首个非空行作为标题，最多 60 字。
pub fn derive_title(md: &str) -> String {
    for line in md.split('\n') {
        let plain = collapse_spaces(&markdown_to_plain(line));
        if !plain.is_empty() {
            return truncate(&plain, 60);
        }
    }
    String::new()
}

/// 标签：去首尾空白、去重、去空，单个最长 64 字，最多 50 个。
pub fn normalize_tags<S: AsRef<str>>(input: &[S]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in input {
        let v = truncate(js_trim(t.as_ref()), 64);
        if !v.is_empty() && !out.contains(&v) {
            out.push(v);
        }
        if out.len() >= 50 {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_and_title() {
        assert_eq!(derive_title("# 第一行标题\n正文内容"), "第一行标题");
        assert_eq!(
            make_excerpt("# 第一行标题\n正文内容"),
            "第一行标题 正文内容"
        );
        assert_eq!(
            markdown_to_plain("看 [链接](http://a) 和 ![图](x.png) **粗** _斜_"),
            "看 链接 和 图 粗 斜"
        );
        assert_eq!(markdown_to_plain("- [x] 完成\n2) 第二"), "完成\n第二");
        assert_eq!(
            markdown_to_plain("> 引用\n```js\ncode\n```"),
            "引用\ncode\n"
        );
        assert_eq!(derive_title("\n\n  \n第二段"), "第二段");
        assert_eq!(normalize_tags(&["a", " b ", "a", ""]), vec!["a", "b"]);
    }
}
