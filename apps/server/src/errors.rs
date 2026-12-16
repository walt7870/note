//! 统一错误类型：路由层输出 `{error: {code, message}}`，可附带额外字段（如 409 的 `current`）。

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub extra: Option<Box<Map<String, Value>>>,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        ApiError {
            status,
            code,
            message: message.into(),
            extra: None,
        }
    }

    pub fn with_extra(mut self, key: &str, value: Value) -> Self {
        self.extra
            .get_or_insert_with(Default::default)
            .insert(key.to_string(), value);
        self
    }

    pub fn internal(err: impl std::fmt::Display) -> Self {
        tracing::error!("未处理的错误：{err}");
        ApiError::new(500, "internal", "服务器内部错误")
    }

    pub fn body(&self) -> Value {
        let mut obj = Map::new();
        obj.insert(
            "error".into(),
            json!({ "code": self.code, "message": self.message }),
        );
        if let Some(extra) = &self.extra {
            for (k, v) in extra.iter() {
                obj.insert(k.clone(), v.clone());
            }
        }
        Value::Object(obj)
    }
}

pub fn bad_request(message: impl Into<String>) -> ApiError {
    ApiError::new(400, "bad_request", message)
}

pub fn bad_request_code(message: impl Into<String>, code: &'static str) -> ApiError {
    ApiError::new(400, code, message)
}

pub fn not_found(message: impl Into<String>) -> ApiError {
    ApiError::new(404, "not_found", message)
}

pub fn conflict(message: impl Into<String>, code: &'static str) -> ApiError {
    ApiError::new(409, code, message)
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}: {}", self.status, self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        ApiError::internal(format!("数据库错误：{e}"))
    }
}

impl From<std::io::Error> for ApiError {
    fn from(e: std::io::Error) -> Self {
        ApiError::internal(format!("IO 错误：{e}"))
    }
}

impl From<tokio::task::JoinError> for ApiError {
    fn from(e: tokio::task::JoinError) -> Self {
        ApiError::internal(format!("后台任务失败：{e}"))
    }
}

/// 生成 JSON 响应（`application/json`）。
pub fn json_response(status: u16, value: &Value) -> Response {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"null".to_vec());
    let mut res = (StatusCode::from_u16(status).unwrap_or(StatusCode::OK), body).into_response();
    res.headers_mut().insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("application/json"),
    );
    res
}

impl ApiError {
    /// 按语言翻译 message 后的响应体（中文时与 [`ApiError::body`] 相同）。
    pub fn body_in(&self, lang: crate::i18n::Lang) -> Value {
        let mut v = self.body();
        if let std::borrow::Cow::Owned(m) = crate::i18n::tr(lang, &self.message) {
            v["error"]["message"] = Value::String(m);
        }
        v
    }
}

impl IntoResponse for ApiError {
    /// 语言取自当前请求（见 `i18n::lang_mw`）；数据库闭包里构造的错误也在这里统一翻译。
    fn into_response(self) -> Response {
        json_response(self.status, &self.body_in(crate::i18n::current()))
    }
}
