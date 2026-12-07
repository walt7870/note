//! 分类建议服务（默认不启用）。配置文件 $NOTE_DATA_DIR/classifier.json，密钥只从环境变量读取。
//! 支持 openai、openai-compatible、anthropic、gemini。分类结果只作为建议返回，不修改笔记。

use regex::Regex;
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use crate::config::EnvSource;
use crate::jsutil::{js_trim, truncate};

pub const PROVIDER_TYPES: [&str; 4] = ["openai", "openai-compatible", "anthropic", "gemini"];

#[derive(Debug, Clone)]
pub struct ProviderConfig {
    pub id: String,
    pub kind: String,
    pub base_url: Option<String>,
    pub api_key_env: String,
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct ClassifierConfig {
    pub default: Option<String>,
    pub providers: Vec<ProviderConfig>,
}

#[derive(Debug, Clone)]
pub struct ClassifierError(pub String);

impl std::fmt::Display for ClassifierError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

fn str_field(o: &Map<String, Value>, k: &str) -> Option<String> {
    o.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// 读取配置文件；不存在时返回 Ok(None)（视为未配置）。格式错误返回 Err（说明文字）。
pub fn load_classifier_config(data_dir: &Path) -> Result<Option<ClassifierConfig>, String> {
    let raw = match std::fs::read_to_string(data_dir.join("classifier.json")) {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    let v: Value = serde_json::from_str(&raw).map_err(|e| format!("JSON 解析失败：{e}"))?;
    let Some(list) = v.get("providers").and_then(Value::as_array) else {
        return Err("classifier.json 缺少 providers 数组".into());
    };
    let mut providers = Vec::new();
    for p in list {
        let empty = Map::new();
        let o = p.as_object().unwrap_or(&empty);
        let id = str_field(o, "id");
        let (Some(pid), Some(model), Some(key_env)) = (
            id.clone(),
            str_field(o, "model"),
            str_field(o, "api_key_env"),
        ) else {
            return Err(format!(
                "分类服务 {} 缺少 id、model 或 api_key_env",
                id.unwrap_or_else(|| "?".into())
            ));
        };
        let kind = o.get("type").and_then(Value::as_str).unwrap_or("");
        if !PROVIDER_TYPES.contains(&kind) {
            return Err(format!("分类服务 {pid} 的 type 无效：{kind}"));
        }
        let base_url = str_field(o, "base_url");
        if kind == "openai-compatible" && base_url.is_none() {
            return Err(format!("分类服务 {pid} 需要 base_url"));
        }
        providers.push(ProviderConfig {
            id: pid,
            kind: kind.to_string(),
            base_url,
            api_key_env: key_env,
            model,
        });
    }
    Ok(Some(ClassifierConfig {
        default: str_field(v.as_object().unwrap_or(&Map::new()), "default"),
        providers,
    }))
}

/// 对外展示的配置（不含密钥）。
pub fn describe_providers(cfg: Option<&ClassifierConfig>, env: &EnvSource) -> Value {
    let Some(cfg) = cfg else {
        return json!({ "default": null, "providers": [] });
    };
    let default = cfg
        .default
        .clone()
        .or_else(|| cfg.providers.first().map(|p| p.id.clone()));
    let providers: Vec<Value> = cfg
        .providers
        .iter()
        .map(|p| {
            json!({
                "id": p.id, "type": p.kind, "model": p.model, "base_url": p.base_url,
                "api_key_env": p.api_key_env, "key_present": env.non_empty(&p.api_key_env).is_some(),
            })
        })
        .collect();
    json!({ "default": default, "providers": providers })
}

/// 按配置选取 provider：优先请求指定的 id，其次 default，再次第一个。未配置返回 None。
pub fn pick_provider<'a>(
    cfg: Option<&'a ClassifierConfig>,
    wanted: Option<&str>,
) -> Option<&'a ProviderConfig> {
    let cfg = cfg?;
    if cfg.providers.is_empty() {
        return None;
    }
    if let Some(w) = wanted.filter(|w| !w.is_empty()) {
        return cfg.providers.iter().find(|p| p.id == w);
    }
    cfg.providers
        .iter()
        .find(|p| Some(&p.id) == cfg.default.as_ref())
        .or(cfg.providers.first())
}

pub const SYSTEM_PROMPT: &str = "你是个人笔记的整理助手。根据笔记内容，从已有知识库中挑选最合适的归类位置，并建议标签和更清楚的标题。
要求：
1. 只输出一个 JSON 对象，不要输出任何其他文字或 Markdown 代码块。
2. 格式：{\"suggestions\":[{\"space_id\":\"已有知识库的 id，没有合适的就省略\",\"tags\":[\"标签\"],\"title\":\"建议标题，可省略\",\"reason\":\"一句话说明理由\"}]}
3. 给出 1 到 3 条建议，按把握从高到低排列。
4. 优先复用已有标签；新标签简短，可用命名空间写法，例如 topic:kv-cache。
5. space_id 只能取给出的知识库 id。";

pub struct SpaceBrief {
    pub id: String,
    pub name: String,
    pub description: String,
}

pub struct ClassifyInput {
    pub note: Value,
    pub spaces: Vec<SpaceBrief>,
    pub tags: Vec<String>,
}

pub fn build_user_prompt(input: &ClassifyInput) -> String {
    let n = &input.note;
    let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let tags: Vec<String> = n
        .get("tags")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|t| t.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let spaces = if input.spaces.is_empty() {
        "（无）".to_string()
    } else {
        input
            .spaces
            .iter()
            .map(|sp| {
                let desc = if sp.description.is_empty() {
                    String::new()
                } else {
                    format!(" 说明={}", sp.description)
                };
                format!("- id={} 名称={}{desc}", sp.id, sp.name)
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let all_tags = if input.tags.is_empty() {
        "（无）".to_string()
    } else {
        input
            .tags
            .iter()
            .take(200)
            .cloned()
            .collect::<Vec<_>>()
            .join("、")
    };
    let cur_tags = if tags.is_empty() {
        "（无）".to_string()
    } else {
        tags.join("、")
    };
    let mut lines = vec![
        "## 已有知识库".to_string(),
        spaces,
        String::new(),
        "## 已有标签".into(),
        all_tags,
        String::new(),
        "## 待整理的笔记".into(),
        format!("类型：{}", s(n, "kind")),
        format!("标题：{}", s(n, "title")),
        format!("当前标签：{cur_tags}"),
    ];
    if let Some(src) = n.get("source").filter(|v| v.is_object()) {
        let url = src
            .get("url")
            .and_then(Value::as_str)
            .or_else(|| src.get("original_url").and_then(Value::as_str))
            .unwrap_or("");
        lines.push(format!("来源：{} {url}", s(src, "app")));
        let meta = src.get("meta").cloned().unwrap_or(Value::Null);
        let t = s(&meta, "title");
        if !t.is_empty() {
            lines.push(format!("来源标题：{t}"));
        }
        let d = s(&meta, "description");
        if !d.is_empty() {
            lines.push(format!("来源摘要：{d}"));
        }
    }
    let body = truncate(&s(n, "body_md"), 4000);
    lines.push("正文：".into());
    lines.push(if body.is_empty() {
        "（空）".into()
    } else {
        body
    });
    lines.join("\n")
}

static FENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)```(?:json)?\s*(.*?)```").unwrap());

/// 从模型输出中取出 JSON 并规范化建议。输出键顺序与 Node 版一致：tags、reason、space_id、title。
pub fn parse_suggestions(
    text: &str,
    valid_space_ids: &[String],
) -> Result<Vec<Value>, ClassifierError> {
    let mut s = js_trim(text).to_string();
    if let Some(c) = FENCE.captures(&s) {
        s = js_trim(&c[1]).to_string();
    }
    let (Some(start), Some(end)) = (s.find('{'), s.rfind('}')) else {
        return Err(ClassifierError("分类服务没有返回 JSON".into()));
    };
    if end < start {
        return Err(ClassifierError("分类服务没有返回 JSON".into()));
    }
    let data: Value = serde_json::from_str(&s[start..=end])
        .map_err(|_| ClassifierError("分类服务返回的 JSON 无法解析".into()))?;
    let Some(list) = data.get("suggestions").and_then(Value::as_array) else {
        return Err(ClassifierError("分类服务返回缺少 suggestions".into()));
    };
    let mut out = Vec::new();
    for item in list.iter().take(5) {
        // JS 中数组也是对象：数组元素得到空建议
        let empty = Map::new();
        let o = match item {
            Value::Object(o) => o,
            Value::Array(_) => &empty,
            _ => continue,
        };
        let tags: Vec<String> = o
            .get("tags")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|t| !js_trim(t).is_empty())
                    .map(|t| truncate(js_trim(t), 64))
                    .collect()
            })
            .unwrap_or_default();
        let mut sug = Map::new();
        sug.insert("tags".into(), json!(tags));
        sug.insert(
            "reason".into(),
            json!(
                o.get("reason")
                    .and_then(Value::as_str)
                    .map(|r| truncate(r, 500))
                    .unwrap_or_default()
            ),
        );
        if let Some(sp) = o
            .get("space_id")
            .and_then(Value::as_str)
            .filter(|sp| valid_space_ids.iter().any(|v| v == sp))
        {
            sug.insert("space_id".into(), json!(sp));
        }
        if let Some(t) = o
            .get("title")
            .and_then(Value::as_str)
            .map(js_trim)
            .filter(|t| !t.is_empty())
        {
            sug.insert("title".into(), json!(truncate(t, 200)));
        }
        out.push(Value::Object(sug));
    }
    Ok(out)
}

fn trim_slash(s: &str) -> &str {
    s.trim_end_matches('/')
}

/// 一次上游请求的描述（URL、请求头、请求体），便于测试核对格式。
pub struct UpstreamRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Value,
}

pub fn build_request(p: &ProviderConfig, key: &str, user: &str) -> UpstreamRequest {
    match p.kind.as_str() {
        "anthropic" => UpstreamRequest {
            url: format!(
                "{}/v1/messages",
                trim_slash(p.base_url.as_deref().unwrap_or("https://api.anthropic.com"))
            ),
            headers: vec![
                ("x-api-key".into(), key.into()),
                ("anthropic-version".into(), "2023-06-01".into()),
            ],
            body: json!({ "model": p.model, "max_tokens": 1024, "system": SYSTEM_PROMPT, "messages": [{ "role": "user", "content": user }] }),
        },
        "gemini" => {
            let model: String =
                percent_encoding::utf8_percent_encode(&p.model, crate::static_files::URI_COMPONENT)
                    .to_string();
            UpstreamRequest {
                url: format!(
                    "{}/models/{model}:generateContent",
                    trim_slash(
                        p.base_url
                            .as_deref()
                            .unwrap_or("https://generativelanguage.googleapis.com/v1beta")
                    )
                ),
                headers: vec![("x-goog-api-key".into(), key.into())],
                body: json!({
                    "systemInstruction": { "parts": [{ "text": SYSTEM_PROMPT }] },
                    "contents": [{ "role": "user", "parts": [{ "text": user }] }],
                    "generationConfig": { "responseMimeType": "application/json", "temperature": 0.2 },
                }),
            }
        }
        _ => {
            let mut body = json!({
                "model": p.model,
                "messages": [{ "role": "system", "content": SYSTEM_PROMPT }, { "role": "user", "content": user }],
                "temperature": 0.2,
            });
            // 官方接口支持 JSON 模式；兼容接口不一定支持，靠提示词约束
            if p.kind == "openai" {
                body["response_format"] = json!({ "type": "json_object" });
            }
            UpstreamRequest {
                url: format!(
                    "{}/chat/completions",
                    trim_slash(p.base_url.as_deref().unwrap_or("https://api.openai.com/v1"))
                ),
                headers: vec![("Authorization".into(), format!("Bearer {key}"))],
                body,
            }
        }
    }
}

/// 从各家响应中取出模型输出文本。
pub fn extract_text(kind: &str, data: &Value) -> String {
    match kind {
        "anthropic" => data
            .get("content")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter(|c| c.get("type").and_then(Value::as_str) == Some("text"))
                    .map(|c| c.get("text").and_then(Value::as_str).unwrap_or(""))
                    .collect::<String>()
            })
            .unwrap_or_default(),
        "gemini" => data
            .pointer("/candidates/0/content/parts")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|x| x.get("text").and_then(Value::as_str).unwrap_or(""))
                    .collect::<String>()
            })
            .unwrap_or_default(),
        _ => data
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    }
}

/// 调用分类服务。密钥缺失返回 Err(NotConfigured)，上游失败返回 Err(Upstream)。
pub enum ClassifyFailure {
    NotConfigured(String),
    Upstream(String),
}

pub async fn classify(
    client: &reqwest::Client,
    p: &ProviderConfig,
    env: &EnvSource,
    input: &ClassifyInput,
) -> Result<Vec<Value>, ClassifyFailure> {
    let Some(key) = env.non_empty(&p.api_key_env) else {
        return Err(ClassifyFailure::NotConfigured(format!(
            "环境变量 {} 未设置",
            p.api_key_env
        )));
    };
    let req = build_request(p, &key, &build_user_prompt(input));
    let mut rb = client
        .post(&req.url)
        .timeout(Duration::from_secs(30))
        .header("Content-Type", "application/json");
    for (k, v) in &req.headers {
        rb = rb.header(k.as_str(), v.as_str());
    }
    let res = rb.body(req.body.to_string()).send().await.map_err(|e| {
        ClassifyFailure::Upstream(if e.is_timeout() {
            "请求超时".to_string()
        } else {
            format!("分类服务请求失败：{e}")
        })
    })?;
    let status = res.status();
    let text = res
        .text()
        .await
        .map_err(|e| ClassifyFailure::Upstream(format!("读取分类服务响应失败：{e}")))?;
    if !status.is_success() {
        return Err(ClassifyFailure::Upstream(format!(
            "分类服务返回 HTTP {}：{}",
            status.as_u16(),
            truncate(&text, 200)
        )));
    }
    let data: Value = serde_json::from_str(&text)
        .map_err(|_| ClassifyFailure::Upstream("分类服务响应不是 JSON".into()))?;
    let ids: Vec<String> = input.spaces.iter().map(|s| s.id.clone()).collect();
    parse_suggestions(&extract_text(&p.kind, &data), &ids)
        .map_err(|e| ClassifyFailure::Upstream(e.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggestions_parsing() {
        let s = parse_suggestions(
            "前言 {\"suggestions\":[{\"space_id\":\"NOPE\",\"tags\":[\"a\",1],\"reason\":\"r\"}]} 结尾",
            &["S1".into()],
        )
        .unwrap();
        assert_eq!(Value::Array(s), json!([{ "tags": ["a"], "reason": "r" }]));
        assert!(parse_suggestions("不是 JSON", &[]).is_err());
        let fenced = parse_suggestions(
            "```json\n{\"suggestions\":[[1],{\"space_id\":\"S1\",\"title\":\" t \"}]}\n```",
            &["S1".into()],
        )
        .unwrap();
        assert_eq!(
            Value::Array(fenced),
            json!([{ "tags": [], "reason": "" }, { "tags": [], "reason": "", "space_id": "S1", "title": "t" }])
        );
    }

    #[test]
    fn default_urls() {
        let mk = |kind: &str| ProviderConfig {
            id: "x".into(),
            kind: kind.into(),
            base_url: None,
            api_key_env: "K".into(),
            model: "m/1".into(),
        };
        assert_eq!(
            build_request(&mk("openai"), "k", "u").url,
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            build_request(&mk("anthropic"), "k", "u").url,
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_request(&mk("gemini"), "k", "u").url,
            "https://generativelanguage.googleapis.com/v1beta/models/m%2F1:generateContent"
        );
    }
}
