//! 与 JavaScript 语义对齐的小工具：空白字符、trim、UTF-16 长度、Number() 解析、
//! 数字输出、时间格式。Node 版的很多行为依赖这些细节，这里集中实现。

use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use serde_json::Value;

/// JS 正则 `\s` 对应的字符集合（WhiteSpace + LineTerminator），用于拼进正则字符类。
/// 与 Rust 的 Unicode White_Space 不同：含 U+FEFF，不含 U+0085。
pub const JS_WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

pub fn is_js_ws(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// 等价于 `String.prototype.trim()`。
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// JS 字符串长度（UTF-16 码元数）。
pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// 近似 `Number(str)`：空串为 0，支持十进制、科学计数法、0x/0o/0b 前缀、Infinity；无法解析返回 NaN。
pub fn js_number(raw: &str) -> f64 {
    let s = js_trim(raw);
    if s.is_empty() {
        return 0.0;
    }
    let lower = s.to_ascii_lowercase();
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if rest.is_empty() {
                return f64::NAN;
            }
            return u128::from_str_radix(rest, radix)
                .map(|v| v as f64)
                .unwrap_or(f64::NAN);
        }
    }
    match s {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust 的 f64 解析接受 "inf"、"nan" 等，JS 不接受
    if !s
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
    {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

/// 按 JS 的方式把数字放进 JSON：整数值输出为整数（`1` 而不是 `1.0`）。
pub fn num_value(v: f64) -> Value {
    if v.is_finite() && v.fract() == 0.0 && v.abs() < 9.007_199_254_740_992e15 {
        Value::from(v as i64)
    } else {
        serde_json::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

/// 整数按 JS 模板字符串的方式输出（用于签名中的 exp）。
pub fn js_num_to_string(v: f64) -> String {
    if v.fract() == 0.0 && v.abs() < 1e21 {
        format!("{}", v as i128)
    } else {
        format!("{v}")
    }
}

/// `new Date().toISOString()` 格式：毫秒精度、Z 结尾。
pub fn iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn now_iso() -> String {
    iso(Utc::now())
}

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

/// 解析存储的 ISO 时间（`Date.parse` 的子集），失败返回 None。
pub fn parse_iso_ms(s: &str) -> Option<i64> {
    parse_js_date(s).map(|d| d.timestamp_millis())
}

/// 近似 `new Date(str)`，支持：
/// - ISO 8601：`YYYY`、`YYYY-MM`、`YYYY-MM-DD`（按 UTC），
///   `YYYY-MM-DDTHH:mm[:ss[.sss]]`（无时区按本地时间，带 `Z` 或 `±HH:mm` 按所给时区），日期与时间之间也可用空格；
/// - RFC 2822（如 `Sat, 06 Dec 2026 00:00:00 GMT`）。
///
/// 其他 V8 能解析的非标准写法（如 `Dec 6 2026`）不支持。
pub fn parse_js_date(raw: &str) -> Option<DateTime<Utc>> {
    let s = js_trim(raw);
    if s.is_empty() {
        return None;
    }
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.with_timezone(&Utc));
    }
    let bytes = s.as_bytes();
    // 仅日期：UTC
    if bytes.len() == 4 && bytes.iter().all(u8::is_ascii_digit) {
        let y: i32 = s.parse().ok()?;
        return NaiveDate::from_ymd_opt(y, 1, 1).map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc());
    }
    if bytes.len() == 7 && bytes[4] == b'-' {
        let d = NaiveDate::parse_from_str(&format!("{s}-01"), "%Y-%m-%d").ok()?;
        return Some(d.and_hms_opt(0, 0, 0).unwrap().and_utc());
    }
    if bytes.len() == 10 && bytes[4] == b'-' && bytes[7] == b'-' {
        let d = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
        return Some(d.and_hms_opt(0, 0, 0).unwrap().and_utc());
    }
    // 带时间：先尝试带时区，再按本地时间
    let normalized = if bytes.len() > 10 && bytes[10] == b' ' {
        format!("{}T{}", &s[..10], &s[11..])
    } else {
        s.to_string()
    };
    for fmt in [
        "%Y-%m-%dT%H:%M%#z",
        "%Y-%m-%dT%H:%M:%S%.f%#z",
        "%Y-%m-%dT%H:%M:%S%#z",
    ] {
        if let Ok(d) =
            DateTime::parse_from_str(&normalized.replace('z', "Z").replace('Z', "+00:00"), fmt)
        {
            return Some(d.with_timezone(&Utc));
        }
    }
    for fmt in [
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M:%S%.f",
    ] {
        if let Ok(n) = NaiveDateTime::parse_from_str(&normalized, fmt) {
            return Local
                .from_local_datetime(&n)
                .earliest()
                .map(|d| d.with_timezone(&Utc));
        }
    }
    DateTime::parse_from_rfc2822(s)
        .ok()
        .map(|d| d.with_timezone(&Utc))
}

/// 按 Unicode 码点截断（等价于 `Array.from(s).slice(0, max).join('')`）。
pub fn truncate(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((idx, _)) => s[..idx].to_string(),
        None => s.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_parse() {
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number(" 5 "), 5.0);
        assert_eq!(js_number("1e2"), 100.0);
        assert_eq!(js_number("0x10"), 16.0);
        assert!(js_number("abc").is_nan());
        assert!(js_number("inf").is_nan());
        assert!(js_number("Infinity").is_infinite());
    }

    #[test]
    fn numbers_to_json() {
        assert_eq!(serde_json::to_string(&num_value(1.0)).unwrap(), "1");
        assert_eq!(serde_json::to_string(&num_value(1.5)).unwrap(), "1.5");
        assert_eq!(js_num_to_string(1_800_000_000.0), "1800000000");
    }

    #[test]
    fn dates() {
        let d = parse_js_date("2000-01-01T00:00:00Z").unwrap();
        assert_eq!(iso(d), "2000-01-01T00:00:00.000Z");
        assert_eq!(
            iso(parse_js_date("2026-12-06").unwrap()),
            "2026-12-06T00:00:00.000Z"
        );
        assert_eq!(
            iso(parse_js_date("2026-12-06T08:00:00+08:00").unwrap()),
            "2026-12-06T00:00:00.000Z"
        );
        assert_eq!(
            iso(parse_js_date("2026-12-06T00:00:00.123Z").unwrap()),
            "2026-12-06T00:00:00.123Z"
        );
        assert!(parse_js_date("bad").is_none());
        assert!(parse_js_date("2026-13-01").is_none());
    }

    #[test]
    fn trim_like_js() {
        assert_eq!(js_trim("\u{3000} a \u{FEFF}"), "a");
        assert_eq!(js_trim("\u{85}a"), "\u{85}a");
        assert_eq!(truncate("一二三", 2), "一二");
    }
}
