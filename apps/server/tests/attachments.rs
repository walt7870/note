//! 附件（对应 Node 版 attachments.test.ts）：魔数、去重、签名、413，以及不带签名但带令牌的访问。

mod common;
use common::*;
use note_server::attachments::attachment_path;
use serde_json::json;

#[tokio::test]
async fn upload_magic_dedupe_signed_access_size_limit() {
    let env = TestEnv::new(Opts::default()).await;
    let png = png();
    let note = env
        .post("/notes", json!({"kind": "memo", "body_md": "带图"}))
        .await
        .data;
    let nid = note["id"].as_str().unwrap();
    // 客户端声称是 jpeg，实际是 png：以魔数为准
    let a = env
        .upload(&png, "shot.jpg", "image/jpeg", Some(nid), None)
        .await;
    assert_eq!(a.status, 201, "{}", a.text);
    assert_eq!(a.data["mime"], "image/png");
    assert_eq!(a.data["size"], png.len());
    assert_eq!(a.data["name"], "shot.jpg");
    let url = a.data["url"].as_str().unwrap().to_string();
    assert!(
        regex::Regex::new(r"^/note/api/v1/attachments/\w+\?exp=\d+&sig=[\w-]+$")
            .unwrap()
            .is_match(&url),
        "{url}"
    );
    let keys: Vec<&String> = a.data.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "id",
            "url",
            "mime",
            "name",
            "size",
            "width",
            "height",
            "state",
            "thumb_url",
            "preview_url",
            "original_mime"
        ]
    );
    // 这张测试 PNG 的 IDAT 校验和是错的：能保存和显示，但解码不了，没有尺寸和缩略图，缩略图地址退回原地址
    assert_eq!(a.data["state"], "ready");
    assert_eq!(a.data["width"], serde_json::Value::Null);
    assert_eq!(a.data["thumb_url"], url);
    assert_eq!(a.data["preview_url"], url);

    // 同一笔记同一内容：返回已有记录
    let again = env
        .upload(&png, "other.png", "image/png", Some(nid), None)
        .await;
    assert_eq!(again.data["id"], a.data["id"]);
    // 不同笔记（未关联）：新记录，文件只存一份
    let loose = env.upload(&png, "x.png", "image/png", None, None).await;
    assert_ne!(loose.data["id"], a.data["id"]);
    let shas: Vec<String> = {
        let c = env.st.db.get().unwrap();
        let mut st = c
            .prepare("SELECT DISTINCT sha256 FROM attachments")
            .unwrap();
        st.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(shas.len(), 1);
    let file = attachment_path(env.dir.path(), &shas[0]);
    assert!(file.exists());

    // 伪装成图片的文本被拒绝
    let fake = env
        .upload(
            b"<script>alert(1)</script>",
            "evil.png",
            "image/png",
            None,
            None,
        )
        .await;
    assert_eq!(fake.status, 400);
    assert_eq!(fake.data["error"]["code"], "unsupported_type");
    assert_eq!(
        env.upload(&png, "x.png", "image/png", Some("NOPE"), None)
            .await
            .status,
        404
    );
    let read = env.token(&["read"]);
    assert_eq!(
        env.upload(&png, "x.png", "image/png", None, Some(&read))
            .await
            .status,
        403
    );
    assert_eq!(
        env.upload(b"", "empty.png", "image/png", None, None)
            .await
            .status,
        400
    );
    // 不是 multipart
    let not_form = env.post("/attachments", json!({"file": "x"})).await;
    assert_eq!(not_form.status, 400);
    assert_eq!(not_form.data["error"]["message"], "缺少文件字段 file");

    // 超过 20 MB
    let mut big = vec![0u8; 20 * 1024 * 1024 + 1];
    big[..png.len()].copy_from_slice(&png);
    let r413 = env.upload(&big, "big.png", "image/png", None, None).await;
    assert_eq!(r413.status, 413);
    assert_eq!(r413.data["error"]["message"], "单张图片最大 20 MB");

    // 笔记里带附件，地址带签名
    let got = env.get(&format!("/notes/{nid}")).await.data;
    assert_eq!(got["attachments"].as_array().unwrap().len(), 1);
    assert!(
        got["attachments"][0]["url"]
            .as_str()
            .unwrap()
            .contains("&sig=")
    );

    // 签名访问无需令牌
    let signed = env
        .client
        .get(format!("http://{}{url}", env.addr))
        .send()
        .await
        .unwrap();
    assert_eq!(signed.status(), 200);
    assert_eq!(signed.headers()["content-type"], "image/png");
    assert_eq!(
        signed.headers()["content-length"],
        png.len().to_string().as_str()
    );
    assert_eq!(signed.headers()["cache-control"], "private, max-age=86400");
    assert_eq!(
        signed.headers()["content-disposition"],
        "inline; filename*=UTF-8''shot.jpg"
    );
    assert_eq!(
        signed.headers()["content-security-policy"],
        "default-src 'none'"
    );
    assert_eq!(signed.bytes().await.unwrap().to_vec(), png);
    // 签名错误时需要令牌
    let tampered = regex::Regex::new(r"sig=[\w-]+")
        .unwrap()
        .replace(&url, "sig=AAAA")
        .into_owned();
    assert_eq!(
        env.client
            .get(format!("http://{}{tampered}", env.addr))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    // 不带签名、带 read 令牌（正文里保存的就是这种地址）
    let aid = a.data["id"].as_str().unwrap();
    let plain = env
        .req_with(
            "GET",
            &format!("/attachments/{aid}"),
            ReqOpts {
                token: Some(Some(&read)),
                ..Default::default()
            },
        )
        .await;
    assert_eq!(plain.status, 200);
    assert_eq!(plain.header("content-type").as_deref(), Some("image/png"));
    let usage_only = env.token(&["usage"]);
    assert_eq!(
        env.req_with(
            "GET",
            &format!("/attachments/{aid}"),
            ReqOpts {
                token: Some(Some(&usage_only)),
                ..Default::default()
            }
        )
        .await
        .status,
        403
    );
    assert_eq!(
        env.req_with(
            "GET",
            &format!("/attachments/{aid}"),
            ReqOpts {
                token: Some(None),
                ..Default::default()
            }
        )
        .await
        .status,
        401
    );
    assert_eq!(env.get("/attachments/NOPE").await.status, 404);
    // HEAD
    let head = env
        .client
        .head(format!("http://{}{url}", env.addr))
        .send()
        .await
        .unwrap();
    assert_eq!(head.status(), 200);

    // 彻底删除笔记：仍被引用的文件保留；最后一个引用删除后文件一并删除
    env.req("DELETE", &format!("/notes/{nid}?purge=1"), None)
        .await;
    assert!(file.exists());
    let n2 = env
        .post("/notes", json!({"kind": "memo", "body_md": "第二条"}))
        .await
        .data;
    let n2id = n2["id"].as_str().unwrap();
    {
        let c = env.st.db.get().unwrap();
        c.execute("UPDATE attachments SET note_id = ?", [n2id])
            .unwrap();
    }
    env.req("DELETE", &format!("/notes/{n2id}?purge=1"), None)
        .await;
    assert!(!file.exists());
}
