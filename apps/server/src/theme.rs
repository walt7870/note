//! 主题模板（docs/API.md「主题模板（v1）」）：格式校验、规范化、settings 表读写。
//!
//! 校验规则严格按白名单：任何未知字段、类型不符、越界值都返回 400，错误信息带字段路径；
//! 原始请求体超过 16 KB 返回 413。校验通过后按固定键顺序重新构造 JSON 再存储，
//! 不保存用户提交的原始字节（多余空白、键顺序、颜色大小写都会被统一）。

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Number, Value};

use crate::errors::{ApiError, ApiResult};
use crate::jsutil::now_iso;

/// 模板 JSON 的大小上限（字节）。
pub const MAX_THEME_BYTES: usize = 16 * 1024;

/// settings 表中的键。
pub const SITE_KEY: &str = "theme.site";
pub const PREFS_THEME_KEY: &str = "prefs.theme";

pub const BASES: [&str; 3] = ["crisp", "paper", "soft"];
pub const COLOR_MODES: [&str; 2] = ["light", "dark"];
pub const COLOR_KEYS: [&str; 12] = [
    "accent",
    "accent_ink",
    "on_accent",
    "bg",
    "panel",
    "surface",
    "line",
    "text",
    "text_2",
    "text_3",
    "selected",
    "mark",
];
pub const UI_FONTS: [&str; 3] = ["system-sans", "system-serif", "rounded"];
pub const READING_FONTS: [&str; 2] = ["sans", "serif"];
pub const RADII: [&str; 3] = ["sharp", "default", "round"];
pub const DENSITIES: [&str; 2] = ["compact", "comfortable"];

const TOP_KEYS: [&str; 8] = [
    "schema",
    "id",
    "name",
    "base",
    "colors",
    "typography",
    "shape",
    "density",
];
const TYPOGRAPHY_KEYS: [&str; 5] = [
    "ui_font",
    "reading_font",
    "reading_size",
    "reading_line_height",
    "reading_width",
];
const SHAPE_KEYS: [&str; 1] = ["radius"];

fn invalid(msg: impl Into<String>) -> ApiError {
    ApiError::new(400, "invalid_theme", msg)
}

pub fn too_large() -> ApiError {
    ApiError::new(
        413,
        "payload_too_large",
        format!("主题模板不能超过 {} KB", MAX_THEME_BYTES / 1024),
    )
}

/// 解析请求体：先查大小（413），再解析 JSON（400）。允许开头的 UTF-8 BOM。
pub fn parse_json_bytes(bytes: &[u8]) -> ApiResult<Value> {
    if bytes.len() > MAX_THEME_BYTES {
        return Err(too_large());
    }
    let bytes = bytes
        .strip_prefix(b"\xEF\xBB\xBF".as_slice())
        .unwrap_or(bytes);
    serde_json::from_slice::<Value>(bytes).map_err(|_| invalid("请求体不是合法的 JSON"))
}

/// 从原始字节校验并规范化一个模板（HTTP 接口与 `note-server theme set` 共用）。
pub fn parse_theme(bytes: &[u8]) -> ApiResult<Value> {
    validate_theme(&parse_json_bytes(bytes)?)
}

fn type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "布尔值",
        Value::Number(_) => "数字",
        Value::String(_) => "字符串",
        Value::Array(_) => "数组",
        Value::Object(_) => "对象",
    }
}

/// 取对象并检查未知字段。
fn as_object<'a>(v: &'a Value, path: &str, allowed: &[&str]) -> ApiResult<&'a Map<String, Value>> {
    let Value::Object(o) = v else {
        return Err(invalid(format!(
            "{path} 必须是对象（实际为{}）",
            type_name(v)
        )));
    };
    if let Some(k) = o.keys().find(|k| !allowed.contains(&k.as_str())) {
        let full = if path == "模板" {
            k.clone()
        } else {
            format!("{path}.{k}")
        };
        return Err(invalid(format!(
            "未知字段 {full}（允许的字段：{}）",
            allowed.join(", ")
        )));
    }
    Ok(o)
}

fn as_enum(v: &Value, path: &str, list: &[&str]) -> ApiResult<String> {
    match v {
        Value::String(s) if list.contains(&s.as_str()) => Ok(s.clone()),
        _ => Err(invalid(format!("{path} 必须是 {} 之一", list.join(" / ")))),
    }
}

/// 整数且在范围内；`16.0` 视为 16。
fn as_int_range(v: &Value, path: &str, min: i64, max: i64) -> ApiResult<i64> {
    let n = v.as_f64().filter(|_| v.is_number());
    match n {
        Some(f) if f.fract() == 0.0 && f >= min as f64 && f <= max as f64 => Ok(f as i64),
        _ => Err(invalid(format!("{path} 必须是 {min}–{max} 之间的整数"))),
    }
}

/// 数字且在范围内；整数值存为整数（`2.0` → `2`），其余原样保留。
fn as_num_range(v: &Value, path: &str, min: f64, max: f64) -> ApiResult<Value> {
    let n = v.as_f64().filter(|_| v.is_number());
    match n {
        Some(f) if f.is_finite() && f >= min && f <= max => Ok(if f.fract() == 0.0 {
            Value::from(f as i64)
        } else {
            Number::from_f64(f)
                .map(Value::Number)
                .unwrap_or(Value::Null)
        }),
        _ => Err(invalid(format!("{path} 必须是 {min}–{max} 之间的数字"))),
    }
}

fn is_valid_id(s: &str) -> bool {
    // ^[a-z0-9][a-z0-9-]{0,39}$
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `#rrggbb`，六位十六进制；大写字母统一转成小写存储。
fn as_color(v: &Value, path: &str) -> ApiResult<String> {
    match v {
        Value::String(s)
            if s.len() == 7
                && s.starts_with('#')
                && s[1..].bytes().all(|c| c.is_ascii_hexdigit()) =>
        {
            Ok(s.to_ascii_lowercase())
        }
        _ => Err(invalid(format!("{path} 必须是 #rrggbb 格式的颜色"))),
    }
}

/// 校验模板并返回规范化后的新对象（键顺序固定，空的可选对象省略）。
pub fn validate_theme(v: &Value) -> ApiResult<Value> {
    let o = as_object(v, "模板", &TOP_KEYS)?;
    let mut out = Map::new();

    match o.get("schema") {
        None => return Err(invalid("缺少字段 schema")),
        Some(s) if s.as_f64().filter(|_| s.is_number()) == Some(1.0) => {
            out.insert("schema".into(), Value::from(1));
        }
        Some(_) => return Err(invalid("schema 必须为 1")),
    }

    match o.get("id") {
        None => return Err(invalid("缺少字段 id")),
        Some(Value::String(s)) if is_valid_id(s) => {
            out.insert("id".into(), Value::String(s.clone()));
        }
        Some(_) => {
            return Err(invalid(
                "id 只能由小写字母、数字、连字符组成，以字母或数字开头，1–40 字符",
            ));
        }
    }

    match o.get("name") {
        None => return Err(invalid("缺少字段 name")),
        Some(Value::String(s)) => {
            let name = s.trim();
            let n = name.chars().count();
            if n == 0 || n > 40 {
                return Err(invalid("name 必须为 1–40 个字符（不含首尾空白）"));
            }
            if name.chars().any(char::is_control) {
                return Err(invalid("name 不能包含控制字符"));
            }
            out.insert("name".into(), Value::String(name.to_string()));
        }
        Some(_) => return Err(invalid("name 必须是字符串")),
    }

    match o.get("base") {
        None => return Err(invalid("缺少字段 base")),
        Some(b) => {
            out.insert("base".into(), Value::String(as_enum(b, "base", &BASES)?));
        }
    }

    if let Some(c) = o.get("colors") {
        let co = as_object(c, "colors", &COLOR_MODES)?;
        let mut colors = Map::new();
        for mode in COLOR_MODES {
            let Some(m) = co.get(mode) else { continue };
            let path = format!("colors.{mode}");
            let mo = as_object(m, &path, &COLOR_KEYS)?;
            let mut mode_out = Map::new();
            for key in COLOR_KEYS {
                if let Some(val) = mo.get(key) {
                    mode_out.insert(
                        key.into(),
                        Value::String(as_color(val, &format!("{path}.{key}"))?),
                    );
                }
            }
            if !mode_out.is_empty() {
                colors.insert(mode.into(), Value::Object(mode_out));
            }
        }
        if !colors.is_empty() {
            out.insert("colors".into(), Value::Object(colors));
        }
    }

    if let Some(t) = o.get("typography") {
        let to = as_object(t, "typography", &TYPOGRAPHY_KEYS)?;
        let mut ty = Map::new();
        if let Some(x) = to.get("ui_font") {
            ty.insert(
                "ui_font".into(),
                Value::String(as_enum(x, "typography.ui_font", &UI_FONTS)?),
            );
        }
        if let Some(x) = to.get("reading_font") {
            ty.insert(
                "reading_font".into(),
                Value::String(as_enum(x, "typography.reading_font", &READING_FONTS)?),
            );
        }
        if let Some(x) = to.get("reading_size") {
            ty.insert(
                "reading_size".into(),
                Value::from(as_int_range(x, "typography.reading_size", 14, 20)?),
            );
        }
        if let Some(x) = to.get("reading_line_height") {
            ty.insert(
                "reading_line_height".into(),
                as_num_range(x, "typography.reading_line_height", 1.5, 2.0)?,
            );
        }
        if let Some(x) = to.get("reading_width") {
            ty.insert(
                "reading_width".into(),
                Value::from(as_int_range(x, "typography.reading_width", 560, 860)?),
            );
        }
        if !ty.is_empty() {
            out.insert("typography".into(), Value::Object(ty));
        }
    }

    if let Some(s) = o.get("shape") {
        let so = as_object(s, "shape", &SHAPE_KEYS)?;
        if let Some(r) = so.get("radius") {
            let mut shape = Map::new();
            shape.insert(
                "radius".into(),
                Value::String(as_enum(r, "shape.radius", &RADII)?),
            );
            out.insert("shape".into(), Value::Object(shape));
        }
    }

    if let Some(d) = o.get("density") {
        out.insert(
            "density".into(),
            Value::String(as_enum(d, "density", &DENSITIES)?),
        );
    }

    Ok(Value::Object(out))
}

// ---------- settings 表 ----------

/// 读取一项设置：`(值, updated_at)`；从未设置过返回 None。值可能是 JSON `null`（已清除）。
pub fn get_setting(c: &Connection, key: &str) -> ApiResult<Option<(Value, String)>> {
    let row: Option<(String, String)> = c
        .query_row(
            "SELECT value, updated_at FROM settings WHERE key = ?",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(row.map(|(v, t)| (serde_json::from_str(&v).unwrap_or(Value::Null), t)))
}

/// 写入一项设置（`null` 表示清除，但保留 updated_at，便于客户端判断是否变化），返回 updated_at。
pub fn put_setting(c: &Connection, key: &str, value: &Value) -> ApiResult<String> {
    let now = now_iso();
    let text = serde_json::to_string(value).map_err(ApiError::internal)?;
    c.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, text, now],
    )?;
    Ok(now)
}

/// 读取一个主题设置，返回 `{<field>: Theme|null, updated_at: string|null}`。
pub fn theme_view(c: &Connection, key: &str, field: &str) -> ApiResult<Value> {
    let (theme, updated_at) = match get_setting(c, key)? {
        Some((v, t)) => (v, Value::String(t)),
        None => (Value::Null, Value::Null),
    };
    let mut m = Map::new();
    m.insert(field.into(), theme);
    m.insert("updated_at".into(), updated_at);
    Ok(Value::Object(m))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ok(v: Value) -> Value {
        validate_theme(&v).unwrap_or_else(|e| panic!("应通过：{e}"))
    }

    fn err(v: Value) -> String {
        let e = validate_theme(&v).expect_err("应拒绝");
        assert_eq!(e.status, 400);
        assert_eq!(e.code, "invalid_theme");
        e.message
    }

    fn minimal() -> Value {
        json!({"schema": 1, "id": "my-brand", "name": "我的品牌", "base": "crisp"})
    }

    fn with(key: &str, v: Value) -> Value {
        let mut m = minimal();
        m[key] = v;
        m
    }

    #[test]
    fn full_example_roundtrip() {
        let v = json!({
            "schema": 1,
            "id": "my-brand",
            "name": "我的品牌",
            "base": "crisp",
            "colors": {
                "light": { "accent": "#0b7363", "bg": "#ffffff", "panel": "#f7f8f9", "text": "#17191c" },
                "dark":  { "accent": "#3cc0a5" }
            },
            "typography": {
                "ui_font": "system-sans",
                "reading_font": "sans",
                "reading_size": 16,
                "reading_line_height": 1.8,
                "reading_width": 680
            },
            "shape": { "radius": "default" },
            "density": "comfortable"
        });
        assert_eq!(ok(v.clone()), v);
        assert_eq!(ok(minimal()), minimal());
    }

    #[test]
    fn normalizes_order_case_and_empties() {
        let v = json!({
            "density": "compact",
            "colors": {"dark": {"mark": "#ABCDEF", "accent": "#00FF00"}, "light": {}},
            "base": "paper",
            "name": "  品牌  ",
            "typography": {},
            "id": "a",
            "schema": 1.0,
            "shape": {}
        });
        let out = ok(v);
        assert_eq!(
            serde_json::to_string(&out).unwrap(),
            r##"{"schema":1,"id":"a","name":"品牌","base":"paper","colors":{"dark":{"accent":"#00ff00","mark":"#abcdef"}},"density":"compact"}"##
        );
    }

    #[test]
    fn schema() {
        let mut v = minimal();
        v.as_object_mut().unwrap().remove("schema");
        assert!(err(v).contains("schema"));
        assert!(err(with("schema", json!(2))).contains("schema"));
        assert!(err(with("schema", json!("1"))).contains("schema"));
        assert!(err(with("schema", json!(1.5))).contains("schema"));
    }

    #[test]
    fn id_rules() {
        for good in ["a", "0", "my-brand", "a-", &"a".repeat(40), "9-x-y"] {
            ok(with("id", json!(good)));
        }
        for bad in [
            "",
            "-a",
            "A",
            "my_brand",
            "my brand",
            "é",
            &"a".repeat(41),
            "a\n",
        ] {
            assert!(err(with("id", json!(bad))).contains("id"), "{bad:?}");
        }
        assert!(err(with("id", json!(1))).contains("id"));
        let mut v = minimal();
        v.as_object_mut().unwrap().remove("id");
        assert!(err(v).contains("id"));
    }

    #[test]
    fn name_counts_unicode_chars() {
        ok(with("name", json!("字".repeat(40))));
        // 补充平面字符：40 个按 40 计（UTF-16 下是 80）
        ok(with("name", json!("😀".repeat(40))));
        assert!(err(with("name", json!("😀".repeat(41)))).contains("name"));
        assert!(err(with("name", json!(""))).contains("name"));
        assert!(err(with("name", json!("   "))).contains("name"));
        assert!(err(with("name", json!("a\u{0007}b"))).contains("name"));
        assert!(err(with("name", json!(null))).contains("name"));
    }

    #[test]
    fn base_enum() {
        for b in BASES {
            ok(with("base", json!(b)));
        }
        assert!(err(with("base", json!("dark"))).contains("base"));
        assert!(err(with("base", json!("Crisp"))).contains("base"));
    }

    #[test]
    fn unknown_fields_report_path() {
        assert!(err(with("extra", json!(1))).contains("未知字段 extra"));
        assert!(err(with("colors", json!({"sepia": {}}))).contains("colors.sepia"));
        assert!(
            err(with("colors", json!({"light": {"accent2": "#000000"}})))
                .contains("colors.light.accent2")
        );
        assert!(err(with("typography", json!({"font": "x"}))).contains("typography.font"));
        assert!(err(with("shape", json!({"radius": "round", "x": 1}))).contains("shape.x"));
        // __proto__ 之类的键同样拒绝
        assert!(err(with("__proto__", json!({}))).contains("__proto__"));
    }

    #[test]
    fn colors() {
        for key in COLOR_KEYS {
            ok(with("colors", json!({"light": {key: "#a0b1c2"}})));
        }
        for bad in [
            json!("#fff"),
            json!("#ffffffff"),
            json!("ffffff"),
            json!("#gggggg"),
            json!("red"),
            json!("rgb(0,0,0)"),
            json!(" #ffffff"),
            json!("#ffffff;"),
            json!(0xffffff),
            json!(null),
        ] {
            let m = err(with("colors", json!({"dark": {"accent": bad.clone()}})));
            assert!(m.contains("colors.dark.accent"), "{bad}: {m}");
        }
        assert!(err(with("colors", json!([]))).contains("colors 必须是对象"));
        assert!(err(with("colors", json!({"light": "x"}))).contains("colors.light 必须是对象"));
    }

    #[test]
    fn typography() {
        let t = |k: &str, v: Value| with("typography", json!({ k: v }));
        ok(t("ui_font", json!("rounded")));
        ok(t("reading_font", json!("serif")));
        assert!(err(t("ui_font", json!("comic"))).contains("typography.ui_font"));
        assert!(err(t("reading_font", json!("mono"))).contains("typography.reading_font"));
        for good in [14, 20] {
            ok(t("reading_size", json!(good)));
        }
        assert_eq!(
            ok(t("reading_size", json!(16.0)))["typography"]["reading_size"],
            json!(16)
        );
        for bad in [json!(13), json!(21), json!(16.5), json!("16"), json!(null)] {
            assert!(err(t("reading_size", bad)).contains("typography.reading_size"));
        }
        for good in [1.5, 2.0, 1.75] {
            ok(t("reading_line_height", json!(good)));
        }
        assert_eq!(
            ok(t("reading_line_height", json!(2.0)))["typography"]["reading_line_height"],
            json!(2)
        );
        for bad in [json!(1.49), json!(2.01), json!("1.8")] {
            assert!(err(t("reading_line_height", bad)).contains("typography.reading_line_height"));
        }
        for good in [560, 860] {
            ok(t("reading_width", json!(good)));
        }
        for bad in [json!(559), json!(861), json!(600.5)] {
            assert!(err(t("reading_width", bad)).contains("typography.reading_width"));
        }
    }

    #[test]
    fn shape_and_density() {
        for r in RADII {
            ok(with("shape", json!({"radius": r})));
        }
        assert!(err(with("shape", json!({"radius": "pill"}))).contains("shape.radius"));
        assert!(err(with("shape", json!("round"))).contains("shape"));
        for d in DENSITIES {
            ok(with("density", json!(d)));
        }
        assert!(err(with("density", json!("cozy"))).contains("density"));
    }

    #[test]
    fn top_level_must_be_object() {
        for v in [json!(null), json!([]), json!("x"), json!(1)] {
            assert!(err(v).contains("模板 必须是对象"));
        }
    }

    #[test]
    fn size_limit_and_bom() {
        let base = serde_json::to_vec(&minimal()).unwrap();
        let pad = |total: usize| {
            let mut b = base.clone();
            b.resize(total, b' ');
            b
        };
        assert!(parse_theme(&pad(MAX_THEME_BYTES)).is_ok());
        let e = parse_theme(&pad(MAX_THEME_BYTES + 1)).unwrap_err();
        assert_eq!(e.status, 413);
        // 超大且不是 JSON 也先报 413
        assert_eq!(parse_theme(&vec![b'x'; 20_000]).unwrap_err().status, 413);
        let mut bom = b"\xEF\xBB\xBF".to_vec();
        bom.extend_from_slice(&base);
        assert!(parse_theme(&bom).is_ok());
        assert_eq!(parse_theme(b"{bad").unwrap_err().status, 400);
        assert_eq!(parse_theme(b"").unwrap_err().status, 400);
    }

    #[test]
    fn settings_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Db::open(&dir.path().join("note.db"), 1).unwrap();
        let c = db.get().unwrap();
        assert!(get_setting(&c, SITE_KEY).unwrap().is_none());
        assert_eq!(
            theme_view(&c, SITE_KEY, "site").unwrap(),
            json!({"site": null, "updated_at": null})
        );
        put_setting(&c, SITE_KEY, &minimal()).unwrap();
        let v = theme_view(&c, SITE_KEY, "site").unwrap();
        assert_eq!(v["site"], minimal());
        assert!(v["updated_at"].as_str().unwrap().ends_with('Z'));
        put_setting(&c, SITE_KEY, &Value::Null).unwrap();
        let v = theme_view(&c, SITE_KEY, "site").unwrap();
        assert_eq!(v["site"], Value::Null);
        assert!(v["updated_at"].is_string());
        // 两个键互不影响
        assert!(get_setting(&c, PREFS_THEME_KEY).unwrap().is_none());
    }
}
