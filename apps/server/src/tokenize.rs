//! 中文友好的分词：中日韩连续字符切成重叠二元组，拉丁词转小写。
//! 索引与查询使用同一个 tokenize 函数，写入 FTS5 的是空格分隔的词元文本，
//! FTS5 本身用 unicode61 分词器按空格切开即可。逐行对应 Node 版 `tokenize.ts`。

use crate::jsutil::utf16_len;
use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}\p{M}]+").unwrap());
static CJK_RUN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}ー]+").unwrap()
});

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub text: String,
    pub cjk: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Index,
    Query,
}

/// 把文本切成「片段」：每个片段要么是一段连续的中日韩字符，要么是一个拉丁/数字词。
/// 已做 NFKC 规范化（全角转半角）和小写化。
pub fn segments(input: &str) -> Vec<Token> {
    let text: String = input.nfkc().collect::<String>().to_lowercase();
    let mut out = Vec::new();
    for m in WORD.find_iter(&text) {
        let word = m.as_str();
        let mut last = 0;
        for r in CJK_RUN.find_iter(word) {
            if r.start() > last {
                out.push(Token {
                    text: word[last..r.start()].to_string(),
                    cjk: false,
                });
            }
            out.push(Token {
                text: r.as_str().to_string(),
                cjk: true,
            });
            last = r.end();
        }
        if last < word.len() {
            out.push(Token {
                text: word[last..].to_string(),
                cjk: false,
            });
        }
    }
    out.retain(|t| !t.text.is_empty());
    out
}

/// 分词。
/// - Index：中日韩连续字符输出全部重叠二元组，并额外输出每个单字（便于单字查询命中）；
/// - Query：长度 ≥2 的中日韩片段只输出二元组（精确），单字片段输出单字。
///
/// 拉丁词在两种模式下都原样输出（已小写）。
pub fn tokenize(input: &str, mode: Mode) -> Vec<Token> {
    let mut out = Vec::new();
    for seg in segments(input) {
        if !seg.cjk {
            out.push(seg);
            continue;
        }
        let chars: Vec<char> = seg.text.chars().collect();
        if chars.len() == 1 {
            out.push(Token {
                text: chars[0].to_string(),
                cjk: true,
            });
            continue;
        }
        for w in chars.windows(2) {
            out.push(Token {
                text: w.iter().collect(),
                cjk: true,
            });
        }
        if mode == Mode::Index {
            for c in &chars {
                out.push(Token {
                    text: c.to_string(),
                    cjk: true,
                });
            }
        }
    }
    out
}

/// 生成写入 FTS 的空格分隔文本。
pub fn to_index_text(input: &str) -> String {
    tokenize(input, Mode::Index)
        .into_iter()
        .map(|t| t.text)
        .collect::<Vec<_>>()
        .join(" ")
}

/// 把用户查询转成 FTS5 MATCH 表达式：每个词元加引号，用 AND 连接；
/// 拉丁词做前缀匹配（"cach" 能命中 cache）。查询无有效词元时返回 None。
pub fn to_fts_query(q: &str) -> Option<String> {
    let mut seen = std::collections::HashSet::new();
    let mut parts = Vec::new();
    for t in tokenize(q, Mode::Query) {
        let key = format!("{}{}", if t.cjk { "c:" } else { "l:" }, t.text);
        if !seen.insert(key) {
            continue;
        }
        let quoted = format!("\"{}\"", t.text.replace('"', "\"\""));
        parts.push(if t.cjk { quoted } else { quoted + "*" });
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

/// 高亮用的词：查询里的原始片段，以及中日韩片段的二元组。长词优先。
pub fn highlight_terms(q: &str) -> Vec<String> {
    let mut terms: Vec<String> = Vec::new();
    let mut add = |t: String| {
        if !terms.contains(&t) {
            terms.push(t);
        }
    };
    for seg in segments(q) {
        let cjk = seg.cjk;
        let chars: Vec<char> = seg.text.chars().collect();
        add(seg.text);
        if cjk {
            for w in chars.windows(2) {
                add(w.iter().collect());
            }
        }
    }
    // 稳定排序，与 JS Array.prototype.sort 一致（按 UTF-16 长度降序）
    terms.sort_by_key(|t| std::cmp::Reverse(utf16_len(t)));
    terms
}

pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn find_all(hay: &[char], needle: &[char]) -> Vec<usize> {
    let mut out = Vec::new();
    if needle.is_empty() || needle.len() > hay.len() {
        return out;
    }
    let mut from = 0;
    while from + needle.len() <= hay.len() {
        match hay[from..].windows(needle.len()).position(|w| w == needle) {
            Some(p) => {
                let idx = from + p;
                out.push(idx);
                from = idx + needle.len();
            }
            None => break,
        }
    }
    out
}

/// 在原文中找出各词出现的区间（码点下标），合并重叠区间。
fn find_ranges(text: &[char], lower: &[char], terms: &[Vec<char>]) -> Vec<(usize, usize)> {
    // 小写化改变长度时（极少见）退回原文匹配，避免偏移错位
    let hay = if lower.len() == text.len() {
        lower
    } else {
        text
    };
    let mut ranges = Vec::new();
    for term in terms {
        for idx in find_all(hay, term) {
            ranges.push((idx, idx + term.len()));
        }
    }
    ranges.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for r in ranges {
        if let Some(last) = merged.last_mut() {
            if r.0 <= last.1 {
                last.1 = last.1.max(r.1);
                continue;
            }
        }
        merged.push(r);
    }
    merged
}

fn slice(chars: &[char], a: usize, b: usize) -> String {
    chars[a..b].iter().collect()
}

/// 在原文中定位查询词并生成带 `<mark>` 的片段（其余文本已做 HTML 转义）。
/// 从 candidates 中选命中词最全的一段；都没命中时返回第一个非空文本的开头。
/// 宽度按 Unicode 码点计（Node 版按 UTF-16 码元计，只在含 emoji 等补充平面字符时有差别）。
pub fn make_snippet<S: AsRef<str>>(q: &str, candidates: &[S], width: usize) -> String {
    let terms = highlight_terms(q);
    let term_chars: Vec<Vec<char>> = terms.iter().map(|t| t.chars().collect()).collect();
    // (原文字符, 命中区间, 得分)
    type Best = (Vec<char>, Vec<(usize, usize)>, usize);
    let mut best: Option<Best> = None;
    for text in candidates {
        let text = text.as_ref();
        if text.is_empty() {
            continue;
        }
        let chars: Vec<char> = text.chars().collect();
        let lower_s = text.to_lowercase();
        let lower: Vec<char> = lower_s.chars().collect();
        let ranges = find_ranges(&chars, &lower, &term_chars);
        if ranges.is_empty() {
            continue;
        }
        let mut score = 0;
        for t in &terms {
            if lower_s.contains(t.as_str()) {
                score += utf16_len(t);
            }
        }
        if best.as_ref().is_none_or(|b| score > b.2) {
            best = Some((chars, ranges, score));
        }
    }
    if let Some((text, ranges, _)) = best {
        let lead = 30;
        let mut start = ranges[0].0.saturating_sub(lead);
        let end = text.len().min(start + width);
        if end - start < width {
            start = end.saturating_sub(width);
        }
        let mut out = String::new();
        if start > 0 {
            out.push('…');
        }
        let mut pos = start;
        for &(a, b) in &ranges {
            if b <= start {
                continue;
            }
            if a >= end {
                break;
            }
            let s = a.max(start);
            let e = b.min(end);
            out.push_str(&escape_html(&slice(&text, pos, s)));
            out.push_str("<mark>");
            out.push_str(&escape_html(&slice(&text, s, e)));
            out.push_str("</mark>");
            pos = e;
        }
        out.push_str(&escape_html(&slice(&text, pos, end)));
        if end < text.len() {
            out.push('…');
        }
        return out;
    }
    let Some(first) = candidates
        .iter()
        .map(|c| c.as_ref())
        .find(|t| !t.is_empty())
    else {
        return String::new();
    };
    let chars: Vec<char> = first.chars().collect();
    let mut out = escape_html(&slice(&chars, 0, chars.len().min(width)));
    if chars.len() > width {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(v: Vec<Token>) -> Vec<String> {
        v.into_iter().map(|t| t.text).collect()
    }

    #[test]
    fn cjk_bigrams_and_latin_lowercase() {
        assert_eq!(
            texts(tokenize("大模型 KV Cache", Mode::Query)),
            ["大模", "模型", "kv", "cache"]
        );
        assert_eq!(to_index_text("缓存"), "缓存 缓 存");
        assert_eq!(texts(tokenize("我", Mode::Query)), ["我"]);
        assert_eq!(texts(tokenize("ＫＶ缓存", Mode::Query)), ["kv", "缓存"]);
    }

    #[test]
    fn fts_query() {
        assert_eq!(
            to_fts_query("KV 缓存").as_deref(),
            Some("\"kv\"* AND \"缓存\"")
        );
        assert_eq!(
            to_fts_query("\"OR NOT").as_deref(),
            Some("\"or\"* AND \"not\"*")
        );
        assert_eq!(to_fts_query("!!! ？？"), None);
    }

    #[test]
    fn snippet_highlight() {
        let s = make_snippet("kv cache", &["介绍 <b>KV Cache</b> 的原理"], 100);
        assert_eq!(
            s,
            "介绍 &lt;b&gt;<mark>KV</mark> <mark>Cache</mark>&lt;/b&gt; 的原理"
        );
        let s2 = make_snippet("模型缓存", &["大模型的缓存机制"], 100);
        assert!(s2.contains("<mark>模型</mark>"));
        assert!(s2.contains("<mark>缓存</mark>"));
        let long = format!("{}命中{}", "前".repeat(50), "后".repeat(100));
        let s3 = make_snippet("命中", &[long.as_str()], 100);
        assert!(s3.starts_with('…') && s3.ends_with('…'));
        assert_eq!(make_snippet("无", &["", "abc"], 100), "abc");
    }
}
