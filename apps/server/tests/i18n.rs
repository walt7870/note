//! 按请求语言返回中英文消息：Accept-Language 解析、默认中文逐字节不变、code/状态/额外字段不变；
//! 邮件、统一账号登录失败页、收藏同步逐条说明、文件转存失败原因。

mod common;
use common::*;
use serde_json::{Value, json};

async fn get_lang(env: &TestEnv, p: &str, al: Option<&str>) -> Res {
    let headers = al
        .map(|v| vec![("accept-language", v.to_string())])
        .unwrap_or_default();
    env.req_with(
        "GET",
        p,
        ReqOpts {
            headers,
            ..Default::default()
        },
    )
    .await
}

const MISSING: &str = "/notes/01HZZZZZZZZZZZZZZZZZZZZZZZ";

#[tokio::test]
async fn accept_language_picks_message_language() {
    let env = TestEnv::new(Default::default()).await;
    // 不带头：与原来逐字节相同
    let zh = get_lang(&env, MISSING, None).await;
    assert_eq!(zh.status, 404);
    assert_eq!(
        zh.text,
        r#"{"error":{"code":"not_found","message":"笔记不存在"}}"#
    );
    for al in ["en", "en-US,en;q=0.9", "fr, en;q=0.5", "EN-gb"] {
        let r = get_lang(&env, MISSING, Some(al)).await;
        assert_eq!(r.status, 404, "{al}");
        assert_eq!(
            r.data,
            json!({"error": {"code": "not_found", "message": "Note not found."}}),
            "{al}"
        );
    }
    for al in ["zh-CN,en;q=0.8", "zh-CN,zh;q=0.9", "fr, de", "en;q=0", "*"] {
        let r = get_lang(&env, MISSING, Some(al)).await;
        assert_eq!(r.status, 404, "{al}");
        assert_eq!(r.text, zh.text, "{al}");
    }
}

#[tokio::test]
async fn dynamic_messages_keep_values_and_extra_fields() {
    let env = TestEnv::new(Default::default()).await;
    let en = |json: Value| ReqOpts {
        json: Some(json),
        headers: vec![("accept-language", "en".into())],
        ..Default::default()
    };
    // 模板消息：变量值保留
    let r = env
        .req_with("POST", "/notes", en(json!({"kind": "memo", "tags": "x"})))
        .await;
    assert_eq!(r.status, 400);
    assert_eq!(r.data["error"]["code"], "bad_request");
    assert_eq!(
        r.data["error"]["message"],
        "tags must be an array of strings."
    );
    let r = env
        .req_with("POST", "/notes", en(json!({"kind": "nope"})))
        .await;
    assert_eq!(r.status, 400);
    let m = r.data["error"]["message"].as_str().unwrap();
    assert!(m.starts_with("kind must be one of: "), "{m}");

    // 409 版本冲突：额外字段 current 不变
    let a = env
        .post("/notes", json!({"kind": "memo", "body_md": "正文"}))
        .await;
    let id = a.data["id"].as_str().unwrap().to_string();
    let body = json!({"body_md": "改", "version": 99});
    let zh = env
        .req("PATCH", &format!("/notes/{id}"), Some(body.clone()))
        .await;
    let r = env
        .req_with("PATCH", &format!("/notes/{id}"), en(body))
        .await;
    assert_eq!((zh.status, r.status), (409, 409));
    assert_eq!(r.data["error"]["code"], "version_conflict");
    assert_eq!(
        r.data["error"]["message"],
        "Version conflict: this note was changed on another device."
    );
    assert_eq!(zh.data["error"]["message"], "版本冲突：笔记已被其他端修改");
    assert_eq!(r.data["current"], zh.data["current"]);
    assert!(r.data["current"].is_object());
}

#[tokio::test]
async fn errors_outside_handlers_are_translated() {
    let env = TestEnv::new(Default::default()).await;
    // api 路由内的兜底、api 路由外的兜底（web_fallback）
    for p in ["/nope", "/note/api/nope"] {
        let zh = get_lang(&env, p, None).await;
        let r = get_lang(&env, p, Some("en")).await;
        assert_eq!((zh.status, r.status), (404, 404), "{p}");
        assert_eq!(zh.data["error"]["message"], "接口不存在");
        assert_eq!(r.data["error"]["message"], "API endpoint not found.", "{p}");
    }
    // 认证失败（在 handler 之前）
    let r = env
        .req_with(
            "GET",
            "/notes",
            ReqOpts {
                token: Some(None),
                headers: vec![("accept-language", "en".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 401);
    assert_eq!(
        r.data["error"]["message"],
        "Missing or invalid access token."
    );
    // 接口请求只看 Accept-Language，不看 cookie
    let r = env
        .req_with(
            "GET",
            MISSING,
            ReqOpts {
                headers: vec![("cookie", "nwc_lang=en".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.data["error"]["message"], "笔记不存在");
}

async fn sso_page(env: &TestEnv, headers: Vec<(&'static str, String)>) -> Res {
    env.req_with(
        "GET",
        "/auth/sso",
        ReqOpts {
            token: Some(None),
            headers,
            ..Default::default()
        },
    )
    .await
}

#[tokio::test]
async fn sso_error_page_language() {
    let env = TestEnv::new(Default::default()).await;
    let html = ("accept", "text/html,application/xhtml+xml".to_string());
    // 默认：与原来完全相同
    let r = sso_page(&env, vec![html.clone()]).await;
    assert_eq!(r.status, 401);
    assert_eq!(
        r.text,
        "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>统一账号登录</title><body style=\"font:16px/1.7 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem\"><h1 style=\"font-size:1.25rem\">无法使用统一账号登录</h1><p>需要先通过统一账号登录</p><p><a href=\"./\">返回笔记登录页</a></p></body></html>"
    );
    // cookie 优先于 Accept-Language
    let r = sso_page(
        &env,
        vec![
            html.clone(),
            ("cookie", "a=1; nwc_lang=en".into()),
            ("accept-language", "zh-CN".into()),
        ],
    )
    .await;
    assert_eq!(r.status, 401);
    assert!(r.text.contains("<html lang=\"en\">"), "{}", r.text);
    assert!(
        r.text
            .contains("<h1 style=\"font-size:1.25rem\">Can't sign in with SSO</h1>")
    );
    assert!(r.text.contains("<p>Sign in with SSO first.</p>"));
    assert!(!r.text.contains("统一账号"));
    let r = sso_page(
        &env,
        vec![
            html.clone(),
            ("cookie", "nwc_lang=zh".into()),
            ("accept-language", "en".into()),
        ],
    )
    .await;
    assert!(r.text.contains("<html lang=\"zh-CN\">"));
    // 没有 cookie 时看 Accept-Language
    let r = sso_page(
        &env,
        vec![html, ("accept-language", "en-US,en;q=0.9".into())],
    )
    .await;
    assert!(r.text.contains("<title>Sign in with SSO</title>"));
    // 非页面请求：JSON
    let r = sso_page(&env, vec![("accept-language", "en".into())]).await;
    assert_eq!(
        r.data,
        json!({"error": {"code": "sso_required", "message": "Sign in with SSO first."}})
    );
}

#[tokio::test]
async fn auth_config_site_name() {
    let env = TestEnv::new(Default::default()).await;
    let r = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(r.data["site_name"], "笔记");
    let r = env
        .req_with(
            "GET",
            "/auth/config",
            ReqOpts {
                token: Some(None),
                headers: vec![("accept-language", "en".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.data["site_name"], "Note");
}

async fn forgot(env: &TestEnv, al: Option<&str>) {
    let headers = al
        .map(|v| vec![("accept-language", v.to_string())])
        .unwrap_or_default();
    let r = env
        .req_with(
            "POST",
            "/auth/forgot-password",
            ReqOpts {
                token: Some(None),
                json: Some(json!({"email": "owner@example.com"})),
                headers,
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 200, "{}", r.text);
}

#[tokio::test]
async fn mail_follows_request_language() {
    let env = TestEnv::new(Default::default()).await;
    forgot(&env, None).await;
    let zh_token = env.mail_token("owner@example.com", "reset").unwrap();
    forgot(&env, Some("en-US,en;q=0.9")).await;
    let en_token = env.mail_token("owner@example.com", "reset").unwrap();
    let mails = env.mailer.captured();
    let (zh, en) = (&mails[mails.len() - 2], &mails[mails.len() - 1]);
    assert_eq!(zh.subject, "【笔记】重置密码");
    assert!(zh.text.starts_with("你好，"));
    assert_eq!(en.subject, "[Note] Reset your password");
    assert!(en.text.starts_with("Hi,"));
    assert!(
        !en.text
            .chars()
            .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
    );
    // 链接格式不变
    let link_of = |m: &note_server::mail::Mail, tok: &str| {
        m.text
            .lines()
            .find(|l| l.contains(tok))
            .unwrap()
            .to_string()
    };
    let zl = link_of(zh, &zh_token);
    let el = link_of(en, &en_token);
    assert_eq!(zl.replace(&zh_token, "T"), el.replace(&en_token, "T"));
    assert!(el.contains("#/reset?token="));
}

#[tokio::test]
async fn collection_item_messages_are_translated() {
    let env = TestEnv::new(Default::default()).await;
    let id = format!("{:024x}", 7);
    let item = json!({
        "item_id": id,
        "title": "标题",
        "url": format!("https://www.xiaohongshu.com/explore/{id}"),
    });
    let bad =
        json!({"item_id": "x", "title": "t", "url": "https://www.bilibili.com/video/BV1xx411c7mD"});
    let body = json!({"app": "xhs", "items": [item.clone(), item, bad, 5]});
    let zh = env.post("/import/collection", body.clone()).await;
    let en = env
        .req_with(
            "POST",
            "/import/collection",
            ReqOpts {
                json: Some(body),
                headers: vec![("accept-language", "en".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!((zh.status, en.status), (200, 200), "{}", en.text);
    let ze = zh.data["errors"].as_array().unwrap();
    let ee = en.data["errors"].as_array().unwrap();
    assert_eq!(ze.len(), ee.len());
    assert!(ee.len() >= 3);
    for (z, e) in ze.iter().zip(ee) {
        assert_eq!(z["code"], e["code"]);
        assert_eq!(z["index"], e["index"]);
        let m = e["message"].as_str().unwrap();
        assert!(
            !m.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
            "{m}"
        );
    }
    let dup = ee.iter().find(|e| e["code"] == "duplicate_item").unwrap();
    assert_eq!(
        dup["message"],
        "Duplicate in this batch. The later one was skipped."
    );
}

#[tokio::test]
async fn stored_file_error_is_translated_on_read() {
    let env = TestEnv::new(Default::default()).await;
    let r = env
        .req_with(
            "POST",
            "/files/upload?name=a.txt",
            ReqOpts {
                body: Some(b"hello".to_vec()),
                headers: vec![("content-type", "application/octet-stream".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    let id = r.data["id"].as_str().unwrap().to_string();
    // 失败原因以中文原文存库（与旧数据一致）
    env.st
        .db
        .get()
        .unwrap()
        .execute(
            "UPDATE files SET status = 'failed', error = '文件 12 MB 超过剩余空间（5 MB）' WHERE id = ?",
            [&id],
        )
        .unwrap();
    let zh = get_lang(&env, &format!("/files/{id}"), None).await;
    assert_eq!(zh.data["error"], "文件 12 MB 超过剩余空间（5 MB）");
    let en = get_lang(&env, &format!("/files/{id}"), Some("en")).await;
    assert_eq!(
        en.data["error"],
        "The file (12 MB) exceeds your remaining space (5 MB)."
    );
    let list = get_lang(&env, "/files", Some("en")).await;
    let item = list.data["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["id"] == id.as_str())
        .unwrap();
    assert_eq!(
        item["error"],
        "The file (12 MB) exceeds your remaining space (5 MB)."
    );
}
