//! 主题模板接口：公开读取、scope、校验、413、规范化、清除、子命令。

mod common;
use common::*;
use serde_json::{Value, json};

fn sample() -> Value {
    json!({
        "schema": 1,
        "id": "my-brand",
        "name": "我的品牌",
        "base": "crisp",
        "colors": {
            "light": { "accent": "#0b7363", "bg": "#ffffff" },
            "dark": { "accent": "#3cc0a5" }
        },
        "typography": { "reading_size": 16, "reading_line_height": 1.8, "reading_width": 680 },
        "shape": { "radius": "round" },
        "density": "compact"
    })
}

async fn send(
    env: &TestEnv,
    method: &str,
    p: &str,
    token: Option<&str>,
    body: Option<Vec<u8>>,
) -> Res {
    env.req_with(
        method,
        p,
        ReqOpts {
            token: Some(token),
            body,
            headers: vec![("content-type", "application/json".into())],
            ..Default::default()
        },
    )
    .await
}

/// 读取存储的原始 JSON：站点模板在 settings 表，个人模板（prefs.*）在默认用户的 user_settings 里。
fn stored(env: &TestEnv, key: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    let c = env.st.db.get().unwrap();
    if key.starts_with("prefs.") {
        return c
            .query_row(
                "SELECT value FROM user_settings WHERE user_id = ? AND key = ?",
                [env.uid.as_str(), key],
                |r| r.get(0),
            )
            .optional()
            .unwrap();
    }
    c.query_row("SELECT value FROM settings WHERE key = ?", [key], |r| {
        r.get(0)
    })
    .optional()
    .unwrap()
}

#[tokio::test]
async fn public_get_theme() {
    let env = TestEnv::new(Opts::default()).await;
    // 未设置：无需令牌，带错误令牌也照常返回
    for t in [None, Some("note_garbage")] {
        let r = env
            .req_with(
                "GET",
                "/theme",
                ReqOpts {
                    token: Some(t),
                    headers: vec![("origin", "capacitor://localhost".into())],
                    ..Default::default()
                },
            )
            .await;
        assert_eq!(r.status, 200);
        assert_eq!(r.data, json!({"site": null, "updated_at": null}));
        assert_eq!(r.header("cache-control").as_deref(), Some("no-cache"));
        assert_eq!(
            r.header("access-control-allow-origin").as_deref(),
            Some("capacitor://localhost")
        );
    }
    let admin = env.token(&["admin"]);
    let put = send(
        &env,
        "PUT",
        "/theme/site",
        Some(&admin),
        Some(sample().to_string().into_bytes()),
    )
    .await;
    assert_eq!(put.status, 200, "{}", put.text);
    assert_eq!(put.data, sample());
    let r = send(&env, "GET", "/theme", None, None).await;
    assert_eq!(r.data["site"], sample());
    assert!(r.data["updated_at"].as_str().unwrap().ends_with('Z'));
    // 不含个人模板
    assert_eq!(r.data.as_object().unwrap().len(), 2);
}

#[tokio::test]
async fn scopes() {
    let env = TestEnv::new(Opts::default()).await;
    let read = env.token(&["read"]);
    let read_usage = env.token(&["read", "usage"]);
    let write = env.token(&["write"]);
    let rw = env.full.clone(); // read,usage,write
    let admin = env.token(&["admin"]);
    let body = || Some(sample().to_string().into_bytes());

    // 站点模板：只有 admin
    for t in [&read, &read_usage, &write, &rw] {
        let r = send(&env, "PUT", "/theme/site", Some(t), body()).await;
        assert_eq!(r.status, 403);
        assert_eq!(r.data["error"]["code"], "forbidden");
        assert_eq!(
            send(&env, "DELETE", "/theme/site", Some(t), None)
                .await
                .status,
            403
        );
    }
    assert_eq!(
        send(&env, "PUT", "/theme/site", None, body()).await.status,
        401
    );
    assert_eq!(
        send(&env, "DELETE", "/theme/site", None, None).await.status,
        401
    );
    assert!(stored(&env, "theme.site").is_none(), "被拒绝的请求不能写入");
    assert_eq!(
        send(&env, "PUT", "/theme/site", Some(&admin), body())
            .await
            .status,
        200
    );

    // 个人偏好：GET 需要 read，PUT 需要 write
    assert_eq!(send(&env, "GET", "/prefs", None, None).await.status, 401);
    assert_eq!(
        send(&env, "GET", "/prefs", Some(&write), None).await.status,
        403
    );
    assert_eq!(
        send(&env, "GET", "/prefs", Some(&read), None).await.status,
        200
    );
    assert_eq!(
        send(&env, "GET", "/prefs", Some(&admin), None).await.status,
        200
    );
    assert_eq!(
        send(&env, "PUT", "/prefs/theme", Some(&read_usage), body())
            .await
            .status,
        403
    );
    assert_eq!(
        send(&env, "PUT", "/prefs/theme", None, body()).await.status,
        401
    );
    assert_eq!(
        send(&env, "PUT", "/prefs/theme", Some(&write), body())
            .await
            .status,
        200
    );
    // 未登记的方法
    assert_eq!(send(&env, "POST", "/theme", None, None).await.status, 404);
}

/// 管理员登录得到的会话带 admin，可改站点模板；普通用户的会话没有 admin。
#[tokio::test]
async fn admin_session_is_admin_member_is_not() {
    let env = TestEnv::new(Opts::default()).await;
    let login = env.login("owner@example.com", PASSWORD).await;
    assert_eq!(login.status, 200, "{}", login.text);
    assert_eq!(
        login.data["scopes"],
        json!(["read", "usage", "write", "admin"])
    );
    let session = login.data["token"].as_str().unwrap().to_string();
    let r = send(
        &env,
        "PUT",
        "/theme/site",
        Some(&session),
        Some(sample().to_string().into_bytes()),
    )
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(
        send(&env, "DELETE", "/theme/site", Some(&session), None)
            .await
            .status,
        204
    );
    let scopes: String = env
        .st
        .db
        .get()
        .unwrap()
        .query_row(
            "SELECT scopes FROM tokens WHERE kind = 'session'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(scopes, "read,usage,write,admin");

    env.create_user("member@example.com", "member");
    let m = env.login("member@example.com", PASSWORD).await;
    assert_eq!(m.data["scopes"], json!(["read", "usage", "write"]));
    let ms = m.data["token"].as_str().unwrap().to_string();
    let r = send(
        &env,
        "PUT",
        "/theme/site",
        Some(&ms),
        Some(sample().to_string().into_bytes()),
    )
    .await;
    assert_eq!(r.status, 403);
}

#[tokio::test]
async fn validation_errors() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    let with = |k: &str, v: Value| {
        let mut t = sample();
        t[k] = v;
        t
    };
    let cases: Vec<(Value, &str)> = vec![
        (with("schema", json!(2)), "schema"),
        (with("id", json!("My_Brand")), "id"),
        (with("id", json!("a".repeat(41))), "id"),
        (with("name", json!("")), "name"),
        (with("name", json!("字".repeat(41))), "name"),
        (with("base", json!("dark")), "base"),
        (with("colors", json!({"sepia": {}})), "colors.sepia"),
        (
            with("colors", json!({"light": {"accent": "#fff"}})),
            "colors.light.accent",
        ),
        (
            with("colors", json!({"dark": {"hover": "#ffffff"}})),
            "colors.dark.hover",
        ),
        (
            with("typography", json!({"reading_size": 22})),
            "typography.reading_size",
        ),
        (
            with("typography", json!({"reading_line_height": 2.5})),
            "typography.reading_line_height",
        ),
        (
            with("typography", json!({"reading_width": 400})),
            "typography.reading_width",
        ),
        (
            with("typography", json!({"ui_font": "comic"})),
            "typography.ui_font",
        ),
        (with("shape", json!({"radius": "pill"})), "shape.radius"),
        (with("density", json!("cozy")), "density"),
        (with("css", json!("body{}")), "css"),
        (json!([]), "模板"),
        (json!(null), "模板"),
    ];
    for (body, path) in cases {
        for p in ["/theme/site", "/prefs/theme"] {
            if p == "/prefs/theme" && body.is_null() {
                continue; // null 对个人模板表示清除
            }
            let r = send(
                &env,
                "PUT",
                p,
                Some(&admin),
                Some(body.to_string().into_bytes()),
            )
            .await;
            assert_eq!(r.status, 400, "{p} {body}");
            assert_eq!(r.data["error"]["code"], "invalid_theme");
            let msg = r.data["error"]["message"].as_str().unwrap();
            assert!(msg.contains(path), "{p} {body}：{msg}");
        }
    }
    // 不是 JSON、空请求体
    for raw in [b"{oops".to_vec(), Vec::new()] {
        for p in ["/theme/site", "/prefs/theme"] {
            let r = send(&env, "PUT", p, Some(&admin), Some(raw.clone())).await;
            assert_eq!(r.status, 400, "{p}");
        }
    }
    assert!(stored(&env, "theme.site").is_none());
    assert!(stored(&env, "prefs.theme").is_none());
}

#[tokio::test]
async fn payload_too_large() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    let pad = |total: usize| {
        let mut b = sample().to_string().into_bytes();
        b.resize(total, b' ');
        b
    };
    for p in ["/theme/site", "/prefs/theme"] {
        let ok = send(&env, "PUT", p, Some(&admin), Some(pad(16 * 1024))).await;
        assert_eq!(ok.status, 200, "{p} 正好 16 KB 应通过");
        let big = send(&env, "PUT", p, Some(&admin), Some(pad(16 * 1024 + 1))).await;
        assert_eq!(big.status, 413, "{p}");
        assert_eq!(big.data["error"]["code"], "payload_too_large");
        // 超大且不是 JSON：仍然先报 413
        let junk = send(&env, "PUT", p, Some(&admin), Some(vec![b'x'; 100_000])).await;
        assert_eq!(junk.status, 413, "{p}");
    }
    // 认证先于读取请求体：无令牌时 401
    assert_eq!(
        send(&env, "PUT", "/theme/site", None, Some(pad(20_000)))
            .await
            .status,
        401
    );
}

#[tokio::test]
async fn normalized_storage() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    // 键顺序打乱、多余空白、大写颜色、16.0、空对象、name 首尾空白
    let raw = r##"
      {  "density" : "compact",
         "colors": { "dark": {"mark": "#ABCDEF", "accent":"#3CC0A5"}, "light": {} },
         "typography": { "reading_size": 16.0 },
         "shape": {},
         "name": "  品牌 ", "base": "soft", "id": "x1", "schema": 1 }
    "##;
    let expect = r##"{"schema":1,"id":"x1","name":"品牌","base":"soft","colors":{"dark":{"accent":"#3cc0a5","mark":"#abcdef"}},"typography":{"reading_size":16},"density":"compact"}"##;
    let r = send(&env, "PUT", "/theme/site", Some(&admin), Some(raw.into())).await;
    assert_eq!(r.status, 200, "{}", r.text);
    assert_eq!(r.text, expect);
    assert_eq!(stored(&env, "theme.site").as_deref(), Some(expect));
    let r = send(&env, "PUT", "/prefs/theme", Some(&admin), Some(raw.into())).await;
    assert_eq!(r.text, expect);
    assert_eq!(stored(&env, "prefs.theme").as_deref(), Some(expect));
    let g = send(&env, "GET", "/prefs", Some(&admin), None).await;
    assert_eq!(g.data["theme"]["name"], "品牌");
}

#[tokio::test]
async fn clear_and_reset() {
    let env = TestEnv::new(Opts::default()).await;
    let admin = env.token(&["admin"]);
    let w = env.token(&["read", "write"]);
    // 个人模板
    let r = send(&env, "GET", "/prefs", Some(&w), None).await;
    assert_eq!(r.data, json!({"theme": null, "updated_at": null}));
    let r = send(
        &env,
        "PUT",
        "/prefs/theme",
        Some(&w),
        Some(sample().to_string().into_bytes()),
    )
    .await;
    assert_eq!(r.data, sample());
    let g = send(&env, "GET", "/prefs", Some(&w), None).await;
    assert_eq!(g.data["theme"], sample());
    let r = send(
        &env,
        "PUT",
        "/prefs/theme",
        Some(&w),
        Some(b"null".to_vec()),
    )
    .await;
    assert_eq!(r.status, 200);
    assert_eq!(r.data, Value::Null);
    let g = send(&env, "GET", "/prefs", Some(&w), None).await;
    assert_eq!(g.data["theme"], Value::Null);
    assert!(g.data["updated_at"].is_string(), "清除后保留更新时间");
    // 个人模板不影响站点模板
    let site = send(&env, "GET", "/theme", None, None).await;
    assert_eq!(site.data["site"], Value::Null);

    // 站点模板
    send(
        &env,
        "PUT",
        "/theme/site",
        Some(&admin),
        Some(sample().to_string().into_bytes()),
    )
    .await;
    let d = send(&env, "DELETE", "/theme/site", Some(&admin), None).await;
    assert_eq!(d.status, 204);
    assert!(d.text.is_empty());
    let site = send(&env, "GET", "/theme", None, None).await;
    assert_eq!(site.data["site"], Value::Null);
    assert!(site.data["updated_at"].is_string());
    // 重复删除也是 204
    assert_eq!(
        send(&env, "DELETE", "/theme/site", Some(&admin), None)
            .await
            .status,
        204
    );
}

#[tokio::test]
async fn cors_preflight_allows_put() {
    let env = TestEnv::new(Opts::default()).await;
    let pre = env
        .req_with(
            "OPTIONS",
            "/theme/site",
            ReqOpts {
                token: Some(None),
                headers: vec![
                    ("origin", "http://localhost:5173".into()),
                    ("access-control-request-method", "PUT".into()),
                ],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(pre.status, 204);
    assert!(
        pre.header("access-control-allow-methods")
            .unwrap()
            .split(", ")
            .any(|m| m == "PUT")
    );
    // 错误响应同样带 CORS 头
    let r = env
        .req_with(
            "PUT",
            "/theme/site",
            ReqOpts {
                token: Some(None),
                body: Some(b"{}".to_vec()),
                headers: vec![("origin", "http://localhost:5173".into())],
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 401);
    assert_eq!(
        r.header("access-control-allow-origin").as_deref(),
        Some("http://localhost:5173")
    );
}

// ---------- 子命令 ----------

fn cli(data_dir: &std::path::Path, args: &[&str], stdin: Option<&[u8]>) -> (i32, String, String) {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = Command::new(env!("CARGO_BIN_EXE_note-server"))
        .args(args)
        .env("NOTE_DATA_DIR", data_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut si = child.stdin.take().unwrap();
        if let Some(b) = stdin {
            si.write_all(b).unwrap();
        }
    }
    let out = child.wait_with_output().unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

#[test]
fn cli_theme_get_set_reset() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let (code, out, _) = cli(&data, &["theme", "get"], None);
    assert_eq!(code, 0);
    assert_eq!(out.trim(), "null");

    let file = dir.path().join("t.json");
    let mut t = sample();
    t["colors"]["light"]["accent"] = json!("#0B7363");
    std::fs::write(&file, t.to_string()).unwrap();
    let (code, out, err) = cli(&data, &["theme", "set", file.to_str().unwrap()], None);
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("my-brand"), "{out}");
    let (_, out, _) = cli(&data, &["theme", "get"], None);
    let got: Value = serde_json::from_str(&out).unwrap();
    assert_eq!(got, sample(), "set 也会规范化");

    // get 的输出可以直接再 set 回去
    std::fs::write(&file, &out).unwrap();
    assert_eq!(
        cli(&data, &["theme", "set", file.to_str().unwrap()], None).0,
        0
    );

    // 从标准输入读取
    let mut t2 = sample();
    t2["id"] = json!("from-stdin");
    let (code, _, err) = cli(
        &data,
        &["theme", "set", "-"],
        Some(t2.to_string().as_bytes()),
    );
    assert_eq!(code, 0, "{err}");
    let (_, out, _) = cli(&data, &["theme", "get"], None);
    assert_eq!(
        serde_json::from_str::<Value>(&out).unwrap()["id"],
        "from-stdin"
    );

    // 非法模板：走同一个校验，报出字段路径，不改动已有值
    let mut bad = sample();
    bad["colors"]["dark"]["glow"] = json!("#000000");
    std::fs::write(&file, bad.to_string()).unwrap();
    let (code, _, err) = cli(&data, &["theme", "set", file.to_str().unwrap()], None);
    assert_eq!(code, 1);
    assert!(err.contains("colors.dark.glow"), "{err}");
    let mut big = sample().to_string().into_bytes();
    big.resize(16 * 1024 + 1, b' ');
    std::fs::write(&file, big).unwrap();
    let (code, _, err) = cli(&data, &["theme", "set", file.to_str().unwrap()], None);
    assert_eq!(code, 1);
    assert!(err.contains("16 KB"), "{err}");
    let (_, out, _) = cli(&data, &["theme", "get"], None);
    assert_eq!(
        serde_json::from_str::<Value>(&out).unwrap()["id"],
        "from-stdin"
    );

    // 缺参数、未知子命令
    assert_eq!(cli(&data, &["theme", "set"], None).0, 2);
    assert_eq!(cli(&data, &["theme", "nope"], None).0, 2);
    assert_eq!(
        cli(&data, &["theme", "set", "/nonexistent/x.json"], None).0,
        1
    );

    let (code, _, _) = cli(&data, &["theme", "reset"], None);
    assert_eq!(code, 0);
    let (_, out, _) = cli(&data, &["theme", "get"], None);
    assert_eq!(out.trim(), "null");

    // 与 HTTP 接口读写同一份数据：重新打开数据库能看到 reset 结果
    let db = note_server::db::Db::open(&data.join("note.db"), 1).unwrap();
    let c = db.get().unwrap();
    let v = note_server::theme::theme_view(&c, "theme.site", "site").unwrap();
    assert_eq!(v["site"], Value::Null);
    assert!(v["updated_at"].is_string());
}
