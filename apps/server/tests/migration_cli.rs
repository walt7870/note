//! 单人版数据库升级与管理命令：旧数据迁移后无主、令牌失效；第一个管理员认领全部数据与令牌；
//! 之后的管理员不再认领；其余 user / invite / settings / token / import-xhs 命令。

mod common;
use common::*;
use note_server::auth::sha256_hex;
use serde_json::json;

const AGENT: &str = "note_legacy_agent_token_value";
const SESSION: &str = "note_legacy_session_token_value";
const BOSS_PW: &str = "boss-password-123";

/// 造一个单人版（schema v2）数据库：1 个知识库、1 个目录、3 条笔记、标签、来源、用途、附件、两个令牌、个人模板。
fn legacy_db(dir: &std::path::Path) {
    let mut c = rusqlite::Connection::open(dir.join("note.db")).unwrap();
    note_server::db::migrate_to(&mut c, 2).unwrap();
    c.execute_batch(&format!(
        r#"
        INSERT INTO spaces (id, name, created_at, updated_at) VALUES ('S1', '小红书收藏', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
        INSERT INTO notes (id, kind, title, body_md, status, space_id, parent_id, sort_order, client_id, created_at, updated_at, version) VALUES
          ('F1', 'folder', '大模型', '', 'filed', 'S1', NULL, 1, 'xhs-album:大模型', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 1),
          ('N1', 'clip', '量子纠缠入门', '量子纠缠的通俗解释', 'filed', 'S1', 'F1', 1, 'xhs:16', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 2),
          ('N2', 'memo', '速记', '想到一个选题', 'inbox', NULL, NULL, 1, 'cid-1', '2026-12-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z', 1),
          ('N3', 'memo', '回收站里的', '旧内容', 'trash', NULL, NULL, 2, NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 4);
        INSERT INTO note_tags (note_id, tag) VALUES ('N1', 'xhs:大模型'), ('N2', 'topic:idea');
        INSERT INTO sources (note_id, app, raw_payload, enrich_status) VALUES ('N1', 'xhs', '- 量子纠缠入门 <!--16-->', 'none');
        INSERT INTO usages (id, note_id, project, ref, by_name, at) VALUES ('U1', 'N1', 'blog', 'docs/q.md', 'agent', '2026-12-02T00:00:00.000Z');
        INSERT INTO attachments (id, note_id, sha256, mime, name, size, created_at) VALUES ('A1', 'N1', '{sha}', 'image/png', 'a.png', {size}, '2026-12-02T00:00:00.000Z');
        INSERT INTO tokens (id, name, token_hash, scopes, kind, created_at) VALUES
          ('T1', 'agent-read', '{agent}', 'read,usage', 'api', '2026-12-01T00:00:00.000Z'),
          ('T2', 'web 登录 1.2.3.4', '{session}', 'read,usage,write,admin', 'session', '2026-12-01T00:00:00.000Z');
        INSERT INTO settings (key, value, updated_at) VALUES ('prefs.theme', '{{"schema":1,"id":"mine","name":"我的","base":"paper"}}', '2026-12-01T00:00:00.000Z');
        "#,
        sha = note_server::attachments::sha256_hex(&png()),
        size = png().len(),
        agent = sha256_hex(AGENT),
        session = sha256_hex(SESSION),
    ))
    .unwrap();
    note_server::attachments::store_file(
        dir,
        &note_server::attachments::sha256_hex(&png()),
        &png(),
    )
    .unwrap();
}

#[tokio::test]
async fn first_admin_claims_legacy_data() {
    let env = TestEnv::new(Opts {
        no_owner: true,
        prepare: Some(Box::new(legacy_db)),
        ..Default::default()
    })
    .await;
    let dir = env.dir.path().to_path_buf();
    // 迁移后：数据无主，旧令牌全部无效
    assert_eq!(
        env.req_as(Some(AGENT), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.req_as(Some(SESSION), "GET", "/notes", None)
            .await
            .status,
        401
    );
    // 旧数据的全文索引用 reindex 重建（无主数据也能处理）
    let (code, out, err) = cli(&dir, &["reindex"], "");
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("已重建 4 条"), "{out}");

    // 密码不合规、缺参数
    let (code, _, err) = cli(
        &dir,
        &["user", "create", "--email", "boss@example.com", "--admin"],
        "short\n",
    );
    assert_eq!(code, 2);
    assert!(err.contains("至少 6 个字符"), "{err}");
    let (code, _, _) = cli(&dir, &["user", "create", "--admin"], "");
    assert_eq!(code, 2);
    let (code, _, err) = cli(&dir, &["user", "create", "--email", "bad", "--admin"], "");
    assert_eq!(code, 2, "{err}");
    let (code, _, err) = cli(&dir, &["user", "create", "--email=a@b.co", "--bogus"], "");
    assert_eq!(code, 1);
    assert!(err.contains("未知选项"), "{err}");

    // 第一个管理员：认领全部无主数据，打印数量
    let (code, out, err) = cli(
        &dir,
        &[
            "user",
            "create",
            "--email",
            " Boss@Example.com ",
            "--admin",
            "--name",
            "老板",
        ],
        &format!("{BOSS_PW}\n"),
    );
    assert_eq!(code, 0, "{err}");
    assert!(
        out.contains("知识库 1 个，笔记与目录 4 条，标签关联 2 条，使用登记 1 条，附件 1 个，令牌 2 个，个人模板 1 份"),
        "{out}"
    );
    assert!(
        out.trim_end()
            .lines()
            .last()
            .unwrap()
            .starts_with("已创建管理员 boss@example.com"),
        "{out}"
    );

    // 旧令牌恢复，代表管理员
    let me = env.req_as(Some(AGENT), "GET", "/me", None).await;
    assert_eq!(me.data["email"], "boss@example.com");
    assert_eq!(me.data["role"], "admin");
    let list = env.req_as(Some(AGENT), "GET", "/notes", None).await.data;
    assert_eq!(
        ids(list["items"].as_array().unwrap()),
        vec!["N2", "N1", "F1"]
    );
    let hits = env
        .req_as(
            Some(AGENT),
            "GET",
            &format!("/notes?q={}", urlencode("量子")),
            None,
        )
        .await
        .data;
    assert_eq!(ids(hits["items"].as_array().unwrap()), vec!["N1"]);
    let n1 = env.req_as(Some(AGENT), "GET", "/notes/N1", None).await.data;
    assert_eq!(n1["tags"], json!(["xhs:大模型"]));
    assert_eq!(n1["usages"][0]["ref"], "docs/q.md");
    assert_eq!(n1["version"], 2);
    let att = n1["attachments"][0]["url"].as_str().unwrap().to_string();
    // 旧附件要先经后台补处理（去定位、缩略图），签名地址才给看；正式运行时启动后自动进行
    assert_eq!(env.req_as(None, "GET", &att, None).await.status, 404);
    assert_eq!(note_server::app::backfill_media(env.st.clone()).await, 1);
    assert_eq!(env.req_as(None, "GET", &att, None).await.status, 200);
    assert_eq!(
        env.req_as(Some(AGENT), "GET", "/attachments/A1", None)
            .await
            .status,
        200
    );
    let tree = env
        .req_as(Some(AGENT), "GET", "/spaces/S1/tree", None)
        .await
        .data;
    assert_eq!(tree[0]["children"][0]["id"], "N1");
    let tags = env.req_as(Some(AGENT), "GET", "/tags", None).await.data;
    assert_eq!(tags.as_array().unwrap().len(), 2);
    let prefs = env.req_as(Some(AGENT), "GET", "/prefs", None).await.data;
    assert_eq!(prefs["theme"]["id"], "mine");
    // read,usage 令牌不能写，旧会话（含 admin）可以管理
    assert_eq!(
        env.req_as(Some(AGENT), "POST", "/notes", Some(json!({"kind": "memo"})))
            .await
            .status,
        403
    );
    assert_eq!(
        env.req_as(Some(SESSION), "GET", "/admin/users", None)
            .await
            .status,
        200
    );
    // 旧笔记的 client_id 幂等仍然有效
    let r = env
        .req_as(
            Some(SESSION),
            "POST",
            "/notes",
            Some(json!({"kind": "memo", "body_md": "重复", "client_id": "cid-1"})),
        )
        .await;
    assert_eq!((r.status, r.data["id"].as_str()), (200, Some("N2")));
    // 管理员可以用邮箱密码登录
    assert_eq!(env.login("boss@example.com", BOSS_PW).await.status, 200);

    // 第二个管理员不再认领（也没有东西可认领）
    let (code, out, _) = cli(
        &dir,
        &["user", "create", "--email", "ops@example.com", "--admin"],
        "ops-password-123",
    );
    assert_eq!(code, 0);
    assert!(!out.contains("单人版遗留"), "{out}");
    let ops = env.login("ops@example.com", "ops-password-123").await.data["token"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        env.req_as(Some(&ops), "GET", "/notes", None).await.data["items"],
        json!([])
    );
    assert_eq!(
        env.req_as(Some(&ops), "GET", "/notes/N1", None)
            .await
            .status,
        404
    );
    // 重复邮箱
    let (code, _, err) = cli(
        &dir,
        &["user", "create", "--email", "BOSS@example.com"],
        "whatever-long-pw",
    );
    assert_eq!(code, 1);
    assert!(err.contains("已有账号"), "{err}");
}

#[tokio::test]
async fn user_invite_settings_token_commands() {
    let env = TestEnv::new(Opts::default()).await;
    let dir = env.dir.path().to_path_buf();
    let (code, _, _) = cli(
        &dir,
        &["user", "create", "--email", "kim@example.com"],
        "kim-password-123\n",
    );
    assert_eq!(code, 0);
    let (_, out, _) = cli(&dir, &["user", "list"], "");
    assert!(
        out.contains("owner@example.com\tadmin\tactive\t已验证"),
        "{out}"
    );
    assert!(
        out.contains("kim@example.com\tmember\tactive\t已验证"),
        "{out}"
    );

    // set-password：未知用户退出码 3；成功后吊销会话
    let (code, _, _) = cli(
        &dir,
        &["user", "set-password", "nobody@example.com"],
        "x-long-password",
    );
    assert_eq!(code, 3);
    let s = env.login("kim@example.com", "kim-password-123").await.data["token"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, out, _) = cli(
        &dir,
        &["user", "set-password", "KIM@example.com"],
        "kim-new-password-1\n",
    );
    assert_eq!(code, 0);
    assert!(out.contains("吊销了 1 个"), "{out}");
    assert_eq!(
        env.req_as(Some(&s), "GET", "/notes", None).await.status,
        401
    );
    assert_eq!(
        env.login("kim@example.com", "kim-new-password-1")
            .await
            .status,
        200
    );
    let (code, _, _) = cli(&dir, &["user", "set-password", "kim@example.com"], "12345");
    assert_eq!(code, 2, "密码少于 6 个字符");

    // 角色与状态
    let (code, out, _) = cli(&dir, &["user", "set-role", "kim@example.com", "admin"], "");
    assert_eq!(code, 0, "{out}");
    assert!(out.contains("kim@example.com\tadmin"), "{out}");
    let (code, _, _) = cli(&dir, &["user", "set-role", "kim@example.com", "root"], "");
    assert_eq!(code, 2);
    let (code, _, _) = cli(&dir, &["user", "set-role", "kim@example.com", "member"], "");
    assert_eq!(code, 0);
    let (code, _, err) = cli(
        &dir,
        &["user", "set-role", "owner@example.com", "member"],
        "",
    );
    assert_eq!(code, 1);
    assert!(err.contains("最后一个管理员"), "{err}");
    let kim_tok = {
        let (_, out, _) = cli(
            &dir,
            &[
                "token",
                "create",
                "--user",
                "kim@example.com",
                "--name",
                "agent",
                "--scopes",
                "read,usage",
            ],
            "",
        );
        out.trim_end().lines().last().unwrap().to_string()
    };
    assert_eq!(
        env.req_as(Some(&kim_tok), "GET", "/notes", None)
            .await
            .status,
        200
    );
    let (code, _, _) = cli(&dir, &["user", "disable", "kim@example.com"], "");
    assert_eq!(code, 0);
    assert_eq!(
        env.req_as(Some(&kim_tok), "GET", "/notes", None)
            .await
            .status,
        401
    );
    let (code, _, _) = cli(&dir, &["user", "enable", "kim@example.com"], "");
    assert_eq!(code, 0);
    assert_eq!(
        env.req_as(Some(&kim_tok), "GET", "/notes", None)
            .await
            .status,
        200
    );
    let (code, _, _) = cli(&dir, &["user", "disable", "ghost@example.com"], "");
    assert_eq!(code, 3);

    // token：member 不能拿 admin；list 显示邮箱
    let (code, _, err) = cli(
        &dir,
        &[
            "token",
            "create",
            "--user",
            "kim@example.com",
            "--name",
            "x",
            "--scopes",
            "read,admin",
        ],
        "",
    );
    assert_eq!(code, 2, "{err}");
    let (code, _, _) = cli(
        &dir,
        &["token", "create", "--name", "x", "--scopes", "read"],
        "",
    );
    assert_eq!(code, 2, "缺 --user");
    let (_, out, _) = cli(&dir, &["token", "list"], "");
    assert!(
        out.contains("\tkim@example.com\tapi\tread,usage\t有效"),
        "{out}"
    );

    // 注册未验证用户，手动标记验证
    let (code, out, _) = cli(
        &dir,
        &[
            "invite",
            "create",
            "--max-uses",
            "2",
            "--days",
            "3",
            "--note",
            "测试",
        ],
        "",
    );
    assert_eq!(code, 0);
    let code_line = out.trim_end().lines().last().unwrap().to_string();
    assert_eq!(code_line.len(), 12, "{out}");
    let r = env
        .public_post("/auth/register", json!({"email": "lee@example.com", "password": "lee-password-123", "invite_code": code_line}))
        .await;
    assert_eq!(r.status, 201, "{}", r.text);
    assert_eq!(
        env.login("lee@example.com", "lee-password-123")
            .await
            .status,
        403
    );
    let (code, _, _) = cli(&dir, &["user", "verify", "lee@example.com"], "");
    assert_eq!(code, 0);
    assert_eq!(
        env.login("lee@example.com", "lee-password-123")
            .await
            .status,
        200
    );
    let (_, out, _) = cli(&dir, &["invite", "list"], "");
    assert!(out.contains("active\t已用 1/2"), "{out}");
    let inv_id = out
        .lines()
        .next()
        .unwrap()
        .split('\t')
        .next()
        .unwrap()
        .to_string();
    let (code, _, _) = cli(&dir, &["invite", "revoke", &inv_id], "");
    assert_eq!(code, 0);
    let r = env
        .public_post("/auth/register", json!({"email": "mo@example.com", "password": "mo-password-123", "invite_code": code_line}))
        .await;
    assert_eq!(r.data["error"]["code"], "invalid_invite");
    let (code, _, _) = cli(&dir, &["invite", "create", "--max-uses", "0"], "");
    assert_eq!(code, 1);

    // 站点设置
    let (code, _, _) = cli(&dir, &["settings", "set", "registration", "closed"], "");
    assert_eq!(code, 0);
    let (code, _, _) = cli(&dir, &["settings", "set", "registration", "maybe"], "");
    assert_eq!(code, 2);
    let (code, _, _) = cli(&dir, &["settings", "set", "site-name", "团队笔记"], "");
    assert_eq!(code, 0);
    let (_, out, _) = cli(&dir, &["settings", "get"], "");
    let v: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(
        v,
        json!({"registration": "closed", "site_name": "团队笔记"})
    );
    let cfg = env.req_as(None, "GET", "/auth/config", None).await;
    assert_eq!(cfg.data["registration"], "closed");

    // import-xhs 必须指定用户，导入到该用户名下
    let md = dir.join("xhs.md");
    std::fs::write(&md, "## 专辑\n\n- 一条 <!--1-->\n").unwrap();
    let (code, _, _) = cli(&dir, &["import-xhs", md.to_str().unwrap()], "");
    assert_eq!(code, 2);
    let (code, out, err) = cli(
        &dir,
        &[
            "import-xhs",
            md.to_str().unwrap(),
            "--user",
            "kim@example.com",
        ],
        "",
    );
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("属于 kim@example.com"), "{out}");
    let kim_items = env.req_as(Some(&kim_tok), "GET", "/notes", None).await.data;
    assert_eq!(kim_items["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        env.get("/notes").await.data["items"],
        json!([]),
        "不在 owner 名下"
    );
    // 另一个用户导入同一份清单：client_id 按用户唯一，各自一份
    let (code, out, _) = cli(
        &dir,
        &[
            "import-xhs",
            md.to_str().unwrap(),
            "--user",
            "owner@example.com",
        ],
        "",
    );
    assert_eq!(code, 0);
    assert!(out.contains("新建笔记 1 条"), "{out}");

    // 旧命令
    let (code, _, err) = cli(&dir, &["password", "hash"], "x");
    assert_eq!(code, 2);
    assert!(err.contains("user create"), "{err}");
}
