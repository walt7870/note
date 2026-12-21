//! 图片处理：去定位、原图只给作者、缩略图与预览图、HEIC 转换与降级、配额、每条笔记的数量上限、旧附件补处理。
//! 测试图片都是合成的（纯色像素 + 伪造坐标），不含真实照片。

mod common;
use common::*;
use note_server::attachments::attachment_path;
use note_server::media::{fixtures, has_gps};
use serde_json::{Value, json};

async fn fetch(env: &TestEnv, path: &str, token: Option<&str>) -> (u16, String, Vec<u8>) {
    let full = if path.starts_with("/note/") {
        format!("http://{}{path}", env.addr)
    } else {
        env.url(path)
    };
    let mut rb = env.client.get(full);
    if let Some(t) = token {
        rb = rb.bearer_auth(t);
    }
    let r = rb.send().await.unwrap();
    let status = r.status().as_u16();
    let ct = r
        .headers()
        .get("content-type")
        .map(|v| v.to_str().unwrap().to_string())
        .unwrap_or_default();
    (status, ct, r.bytes().await.unwrap().to_vec())
}

fn dims(jpeg: &[u8]) -> (u32, u32) {
    let img = note_server::media::decode("image/jpeg", jpeg).unwrap();
    (img.width(), img.height())
}

async fn memo(env: &TestEnv) -> String {
    env.post("/notes", json!({"kind": "memo", "body_md": "图"}))
        .await
        .data["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn gps_removed_for_viewers_original_kept_for_owner() {
    let env = TestEnv::new(Opts::default()).await;
    let nid = memo(&env).await;
    // 像素 2400×1800，方向 6：显示为 1800×2400
    let src = fixtures::jpeg_with_gps_sized(2400, 1800);
    assert!(has_gps("image/jpeg", &src));
    let a = env
        .upload(&src, "IMG_0001.jpg", "image/jpeg", Some(&nid), None)
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    let d = &a.data;
    assert_eq!(d["state"], "ready");
    assert_eq!(d["mime"], "image/jpeg");
    assert_eq!(d["size"], src.len());
    assert_eq!(
        (d["width"].as_i64(), d["height"].as_i64()),
        (Some(1800), Some(2400))
    );
    let url = d["url"].as_str().unwrap();

    // 签名地址：去掉了定位，像素数据不变
    let (s, ct, served) = fetch(&env, url, None).await;
    assert_eq!((s, ct.as_str()), (200, "image/jpeg"));
    assert!(!has_gps("image/jpeg", &served));
    assert!(!served.windows(11).any(|w| w == b"GPSLatitude"));
    assert!(served.ends_with(&src[src.len() - 500..]));

    // 缩略图与预览图：已按方向转正
    let (s, ct, thumb) = fetch(&env, d["thumb_url"].as_str().unwrap(), None).await;
    assert_eq!((s, ct.as_str()), (200, "image/jpeg"));
    assert_eq!(dims(&thumb), (360, 480));
    let (s, _, preview) = fetch(&env, d["preview_url"].as_str().unwrap(), None).await;
    assert_eq!(s, 200);
    assert_eq!(dims(&preview), (1200, 1600));
    assert!(!has_gps("image/jpeg", &thumb) && !has_gps("image/jpeg", &preview));

    // 原图：签名不能拿，只有作者本人用令牌能下载
    let (s, _, _) = fetch(&env, &format!("{url}&v=orig"), None).await;
    assert_eq!(s, 401);
    let aid = d["id"].as_str().unwrap();
    let read = env.token(&["read"]);
    let r = env
        .client
        .get(env.url(&format!("/attachments/{aid}?v=orig")))
        .bearer_auth(&read)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(
        r.headers()["content-disposition"],
        "attachment; filename*=UTF-8''IMG_0001.jpg"
    );
    assert_eq!(r.bytes().await.unwrap().to_vec(), src);
    // 别的用户拿不到
    let other = env.create_user("other@example.com", "member");
    let other_tok = env.token_for(&other, &["read"]);
    let (s, _, _) = fetch(
        &env,
        &format!("/attachments/{aid}?v=orig"),
        Some(&other_tok),
    )
    .await;
    assert_eq!(s, 404);

    // 笔记里的附件描述与上传响应一致
    let note = env.get(&format!("/notes/{nid}")).await.data;
    let att = &note["attachments"][0];
    assert_eq!(att["id"], d["id"]);
    assert_eq!(att["width"], 1800);
    assert!(att["thumb_url"].as_str().unwrap().ends_with("&v=thumb"));

    // 同一张图再传到另一条笔记：复用处理结果，不再生成新文件
    let files_before = std::fs::read_dir(env.dir.path().join("attachments"))
        .unwrap()
        .count();
    let nid2 = memo(&env).await;
    let b = env
        .upload(&src, "again.jpg", "image/jpeg", Some(&nid2), None)
        .await;
    assert_eq!(b.status, 201);
    assert_ne!(b.data["id"], d["id"]);
    assert!(b.data["thumb_url"].as_str().unwrap().contains("&v=thumb"));
    assert_eq!(
        std::fs::read_dir(env.dir.path().join("attachments"))
            .unwrap()
            .count(),
        files_before
    );

    // 彻底删除两条笔记后，原图、显示图、缩略图、预览图全部删除
    let all: Vec<String> = {
        let c = env.st.db.get().unwrap();
        let r: (String, String, String, String) = c
            .query_row(
                "SELECT sha256, orig_sha256, thumb_sha256, preview_sha256 FROM attachments LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        vec![r.0, r.1, r.2, r.3]
    };
    for n in [&nid, &nid2] {
        env.req("DELETE", &format!("/notes/{n}?purge=1"), None)
            .await;
    }
    for sha in all {
        assert!(!attachment_path(env.dir.path(), &sha).exists(), "{sha}");
    }
}

/// 假的 heif-convert：把一张预先放好的 JPEG 拷到输出位置（参数为 -q 92 <输入> <输出>）。
fn fake_converter(dir: &std::path::Path, jpeg: &[u8]) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let src = dir.join("converted-source.jpg");
    std::fs::write(&src, jpeg).unwrap();
    let script = dir.join("fake-heif-convert");
    std::fs::write(
        &script,
        format!("#!/bin/sh\nexec /bin/cp '{}' \"$4\"\n", src.display()),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    script
}

const HEIC: &[u8] = b"\0\0\0\x18ftypheic\0\0\0\0mif1heicfake-heic-payload";

#[tokio::test]
async fn heic_without_converter_keeps_original_only() {
    let env = TestEnv::new(Opts::default()).await;
    let nid = memo(&env).await;
    let a = env
        .upload(HEIC, "IMG_0002.HEIC", "image/heic", Some(&nid), None)
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    assert_eq!(a.data["state"], "original_only");
    assert_eq!(a.data["mime"], "image/heic");
    assert_eq!(a.data["thumb_url"], Value::Null);
    assert_eq!(a.data["preview_url"], Value::Null);
    // 签名地址看不到；作者本人用令牌可以
    let (s, _, _) = fetch(&env, a.data["url"].as_str().unwrap(), None).await;
    assert_eq!(s, 404);
    let aid = a.data["id"].as_str().unwrap();
    let read = env.token(&["read"]);
    let (s, ct, body) = fetch(&env, &format!("/attachments/{aid}"), Some(&read)).await;
    assert_eq!((s, ct.as_str(), body.as_slice()), (200, "image/heic", HEIC));
}

#[tokio::test]
async fn heic_converted_to_jpeg() {
    let tmp = tempfile::tempdir().unwrap();
    // 转换器输出带定位、方向 6 的 JPEG：显示文件应去掉定位、方向改为 1（像素已由转换器转正）
    let conv = fake_converter(tmp.path(), &fixtures::jpeg_with_gps_sized(400, 300));
    let env = TestEnv::new(Opts {
        heif_convert: Some(conv),
        ..Default::default()
    })
    .await;
    let nid = memo(&env).await;
    let a = env
        .upload(HEIC, "IMG_0003.HEIC", "image/heic", Some(&nid), None)
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    let d = &a.data;
    assert_eq!(d["state"], "ready");
    assert_eq!(d["mime"], "image/jpeg");
    assert_eq!(d["original_mime"], "image/heic");
    assert_eq!(d["name"], "IMG_0003.jpg");
    assert_eq!(d["size"], HEIC.len());
    assert_eq!(
        (d["width"].as_i64(), d["height"].as_i64()),
        (Some(400), Some(300))
    );
    let (s, ct, served) = fetch(&env, d["url"].as_str().unwrap(), None).await;
    assert_eq!((s, ct.as_str()), (200, "image/jpeg"));
    assert!(!has_gps("image/jpeg", &served));
    assert_eq!(dims(&served), (400, 300));
    // 原图仍是 HEIC
    let aid = d["id"].as_str().unwrap();
    let read = env.token(&["read"]);
    let (_, ct, body) = fetch(&env, &format!("/attachments/{aid}?v=orig"), Some(&read)).await;
    assert_eq!((ct.as_str(), body.as_slice()), ("image/heic", HEIC));
}

#[tokio::test]
async fn quota_and_per_note_limit() {
    let jpg = fixtures::plain_jpeg(64, 64);
    let jpg_b = fixtures::plain_jpeg(64, 65);
    let quota = (jpg.len() + jpg_b.len() + 10) as i64;
    let env = TestEnv::new(Opts {
        storage_quota: Some(quota),
        ..Default::default()
    })
    .await;
    let nid = memo(&env).await;
    let s = env.get("/me/storage").await.data;
    assert_eq!(s["used_bytes"], 0);
    assert_eq!(s["quota_bytes"], quota);
    assert_eq!(s["custom"], false);

    let a = env
        .upload(&jpg, "a.jpg", "image/jpeg", Some(&nid), None)
        .await;
    assert_eq!(a.status, 201);
    // 同一张图挂到另一条笔记：不重复计入
    let nid2 = memo(&env).await;
    assert_eq!(
        env.upload(&jpg, "a.jpg", "image/jpeg", Some(&nid2), None)
            .await
            .status,
        201
    );
    assert_eq!(env.get("/me/storage").await.data["used_bytes"], jpg.len());
    let b = env
        .upload(&jpg_b, "b.jpg", "image/jpeg", Some(&nid), None)
        .await;
    assert_eq!(b.status, 201);
    let c = env
        .upload(
            &fixtures::plain_jpeg(64, 66),
            "c.jpg",
            "image/jpeg",
            Some(&nid),
            None,
        )
        .await;
    assert_eq!(c.status, 413);
    assert_eq!(c.data["error"]["code"], "quota_exceeded");
    assert!(
        c.data["error"]["message"]
            .as_str()
            .unwrap()
            .contains("图片空间已用完")
    );

    // 管理员单独调大（MB），用户列表里能看到；null 恢复默认
    let me = env.get("/me").await.data["id"]
        .as_str()
        .unwrap()
        .to_string();
    let admin = env.token(&["read", "write", "admin"]);
    let as_admin = |method: &'static str, path: String, body: Option<Value>| {
        let (env, admin) = (&env, admin.clone());
        async move {
            env.req_with(
                method,
                &path,
                ReqOpts {
                    token: Some(Some(&admin)),
                    json: body,
                    ..Default::default()
                },
            )
            .await
        }
    };
    let p = as_admin(
        "PATCH",
        format!("/admin/users/{me}"),
        Some(json!({"storage_quota_mb": 5})),
    )
    .await;
    assert_eq!(p.status, 200, "{}", p.text);
    assert_eq!(p.data["storage"]["quota_bytes"], 5 * 1024 * 1024);
    assert_eq!(p.data["storage"]["custom"], true);
    assert_eq!(
        env.upload(
            &fixtures::plain_jpeg(64, 66),
            "c.jpg",
            "image/jpeg",
            Some(&nid),
            None
        )
        .await
        .status,
        201
    );
    let list = as_admin("GET", "/admin/users".into(), None).await.data;
    assert_eq!(list[0]["storage"]["count"], 3);
    assert_eq!(
        as_admin(
            "PATCH",
            format!("/admin/users/{me}"),
            Some(json!({"storage_quota_mb": 0}))
        )
        .await
        .status,
        400
    );
    let p = as_admin(
        "PATCH",
        format!("/admin/users/{me}"),
        Some(json!({"storage_quota_mb": null})),
    )
    .await;
    assert_eq!(p.data["storage"]["custom"], false);
    // 普通成员不能改
    let member = env.create_user("m@example.com", "member");
    let mt = env.token_for(&member, &["read", "write"]);
    let r = env
        .req_with(
            "PATCH",
            &format!("/admin/users/{me}"),
            ReqOpts {
                token: Some(Some(&mt)),
                json: Some(json!({"storage_quota_mb": 9})),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 403);

    // 每条笔记最多 50 张
    {
        let c = env.st.db.get().unwrap();
        for i in 0..50 {
            c.execute(
                "INSERT INTO attachments (id, note_id, sha256, mime, name, size, created_at, user_id, media_state)
                 VALUES (?, ?, ?, 'image/png', 'x.png', 1, 't', ?, 'ready')",
                rusqlite::params![format!("FILL{i:04}"), nid2, format!("{i:064}"), me],
            )
            .unwrap();
        }
    }
    let over = env
        .upload(
            &fixtures::plain_jpeg(9, 9),
            "z.jpg",
            "image/jpeg",
            Some(&nid2),
            None,
        )
        .await;
    assert_eq!(over.status, 409);
    assert_eq!(over.data["error"]["code"], "too_many_attachments");
}

#[tokio::test]
async fn old_attachments_are_backfilled() {
    let env = TestEnv::new(Opts::default()).await;
    let nid = memo(&env).await;
    let src = fixtures::jpeg_with_gps();
    let sha = note_server::attachments::sha256_hex(&src);
    note_server::attachments::store_file(env.dir.path(), &sha, &src).unwrap();
    {
        let c = env.st.db.get().unwrap();
        c.execute(
            "INSERT INTO attachments (id, note_id, sha256, mime, name, size, created_at, user_id)
             VALUES ('OLD1', ?, ?, 'image/jpeg', 'old.jpg', ?, 't', ?)",
            rusqlite::params![nid, sha, src.len() as i64, env.uid],
        )
        .unwrap();
    }
    // 处理前：签名地址不给看（可能带定位）
    let note = env.get(&format!("/notes/{nid}")).await.data;
    assert_eq!(note["attachments"][0]["state"], "pending");
    let url = note["attachments"][0]["url"].as_str().unwrap().to_string();
    assert_eq!(fetch(&env, &url, None).await.0, 404);

    assert_eq!(note_server::app::backfill_media(env.st.clone()).await, 1);
    let (s, _, served) = fetch(&env, &url, None).await;
    assert_eq!(s, 200);
    assert!(!has_gps("image/jpeg", &served));
    let note = env.get(&format!("/notes/{nid}")).await.data;
    let a = &note["attachments"][0];
    assert_eq!(a["state"], "ready");
    assert_eq!(
        (a["width"].as_i64(), a["height"].as_i64()),
        (Some(20), Some(40))
    );
    // 原文件保留为原图
    let orig: String = env
        .st
        .db
        .get()
        .unwrap()
        .query_row(
            "SELECT orig_sha256 FROM attachments WHERE id = 'OLD1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(orig, sha);
    // 再跑一次没有可处理的
    assert_eq!(note_server::app::backfill_media(env.st.clone()).await, 0);
}

#[tokio::test]
async fn undecodable_image_still_stored_safely() {
    let env = TestEnv::new(Opts::default()).await;
    let nid = memo(&env).await;
    // 文件头是 JPEG，结构是坏的：无法去定位，只保存原图
    let bad = b"\xff\xd8\xff\xe1\x00\x08Exif\xff\xff\xff\xff garbage".to_vec();
    let a = env
        .upload(&bad, "bad.jpg", "image/jpeg", Some(&nid), None)
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    assert_eq!(a.data["state"], "original_only");
    assert_eq!(
        fetch(&env, a.data["url"].as_str().unwrap(), None).await.0,
        404
    );
    // 结构完整但像素数据坏了：能去定位，只是没有缩略图
    let mut half = fixtures::jpeg_with_gps();
    let n = half.len();
    half.truncate(n - 40);
    half.extend_from_slice(&[0xff, 0xd9]);
    let b = env
        .upload(&half, "half.jpg", "image/jpeg", Some(&nid), None)
        .await;
    assert_eq!(b.status, 201);
    assert!(b.data["state"] == "ready" || b.data["state"] == "original_only");
}

#[tokio::test]
async fn list_thumbnails_and_space_gallery() {
    let env = TestEnv::new(Opts::default()).await;
    let space = env.post("/spaces", json!({"name": "相册"})).await.data;
    let sid = space["id"].as_str().unwrap().to_string();
    let n = env
        .post(
            "/notes",
            json!({"kind": "doc", "title": "旅行", "body_md": "", "space_id": sid}),
        )
        .await
        .data;
    let nid = n["id"].as_str().unwrap().to_string();
    for i in 0..4u32 {
        let r = env
            .upload(
                &fixtures::plain_jpeg(30 + i, 20),
                &format!("{i}.jpg"),
                "image/jpeg",
                Some(&nid),
                None,
            )
            .await;
        assert_eq!(r.status, 201);
    }
    // 一张无法预览的：计数，但不出现在缩略图里
    env.upload(HEIC, "x.heic", "image/heic", Some(&nid), None)
        .await;
    let plain = memo(&env).await;

    let list = env.get("/notes?limit=10").await.data;
    let items = list["items"].as_array().unwrap();
    let it = items.iter().find(|x| x["id"] == nid.as_str()).unwrap();
    assert_eq!(it["image_count"], 5);
    let imgs = it["images"].as_array().unwrap();
    assert_eq!(imgs.len(), 3);
    assert_eq!(imgs[0]["width"], 30);
    assert!(imgs[0]["thumb_url"].as_str().unwrap().ends_with("&v=thumb"));
    let none = items.iter().find(|x| x["id"] == plain.as_str()).unwrap();
    assert_eq!(none["image_count"], 0);
    assert_eq!(none["images"], json!([]));
    // 搜索结果同样带配图字段
    let hits = env.search("旅行").await;
    assert_eq!(hits[0]["image_count"], 5);

    // 图库：倒序、分页、只含可显示的图
    let g1 = env.get(&format!("/spaces/{sid}/images?limit=3")).await;
    assert_eq!(g1.status, 200, "{}", g1.text);
    let a = g1.data["items"].as_array().unwrap();
    assert_eq!(a.len(), 3);
    assert_eq!(a[0]["width"], 33);
    assert_eq!(a[0]["note_id"], nid.as_str());
    assert_eq!(a[0]["note_title"], "旅行");
    let cur = g1.data["next_cursor"].as_str().unwrap();
    let g2 = env
        .get(&format!(
            "/spaces/{sid}/images?limit=3&cursor={}",
            urlencode(cur)
        ))
        .await
        .data;
    assert_eq!(g2["items"].as_array().unwrap().len(), 1);
    assert_eq!(g2["next_cursor"], Value::Null);
    // 移到回收站后图库里不再显示
    env.req("DELETE", &format!("/notes/{nid}"), None).await;
    let g3 = env.get(&format!("/spaces/{sid}/images")).await.data;
    assert_eq!(g3["items"], json!([]));
    // 别人的知识库
    let other = env.create_user("o@example.com", "member");
    let ot = env.token_for(&other, &["read"]);
    let r = env
        .req_with(
            "GET",
            &format!("/spaces/{sid}/images"),
            ReqOpts {
                token: Some(Some(&ot)),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(r.status, 404);
}
