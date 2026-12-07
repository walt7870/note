//! 分享接收与来源补全（对应 Node 版 share.test.ts），补全全部走本地模拟，不访问外网。

mod common;
use common::*;
use note_server::enrich::fetch_meta;
use note_server::netguard::{FetchError, PageFetcher, SafeResponse};
use serde_json::json;
use std::collections::HashMap;
use std::sync::Arc;

fn page(url: &str, ct: &str, body: &str) -> SafeResponse {
    SafeResponse {
        url: url.into(),
        status: 200,
        content_type: ct.into(),
        body: body.as_bytes().to_vec(),
        truncated: false,
    }
}

#[tokio::test]
async fn share_link_app_inbox_payload_idempotent_enrich() {
    let mut pages = HashMap::new();
    pages.insert(
        "https://b23.tv/AbCdEf1".to_string(),
        page(
            "https://www.bilibili.com/video/BV1GJ411x7h7",
            "text/html",
            r#"<html><head><meta property="og:title" content="OG 标题"></head></html>"#,
        ),
    );
    pages.insert(
        "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7".to_string(),
        page(
            "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7",
            "application/json",
            &json!({"code": 0, "data": {"title": "手推 KV Cache", "desc": "简介", "pic": "http://i0.hdslb.com/a.jpg", "owner": {"name": "UP主甲"}}}).to_string(),
        ),
    );
    let env = TestEnv::new(Opts {
        fetcher: Some(Arc::new(MapFetcher(pages))),
        ..Default::default()
    })
    .await;
    let text = "【手推KV Cache-哔哩哔哩】 https://b23.tv/AbCdEf1";
    let r = env
        .post(
            "/share",
            json!({"text": text, "device": "pixel", "client_id": "share-1"}),
        )
        .await;
    assert_eq!(r.status, 201);
    assert_eq!(r.data["kind"], "clip");
    assert_eq!(r.data["status"], "inbox");
    assert_eq!(r.data["source"]["app"], "bilibili");
    assert_eq!(r.data["source"]["original_url"], "https://b23.tv/AbCdEf1");
    assert_eq!(r.data["source"]["raw_payload"], text);
    assert_eq!(r.data["source"]["device"], "pixel");
    assert_eq!(r.data["source"]["enrich_status"], "pending");
    assert_eq!(r.data["title"], "手推KV Cache-哔哩哔哩");
    let keys: Vec<&String> = r.data["source"].as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "app",
            "url",
            "original_url",
            "raw_payload",
            "meta",
            "enrich_status",
            "device"
        ]
    );

    let again = env
        .post("/share", json!({"text": text, "client_id": "share-1"}))
        .await;
    assert_eq!(again.status, 200);
    assert_eq!(again.data["id"], r.data["id"]);

    env.idle().await;
    let id = r.data["id"].as_str().unwrap();
    let n = env.get(&format!("/notes/{id}")).await.data;
    assert_eq!(n["source"]["enrich_status"], "done");
    assert_eq!(
        n["source"]["url"],
        "https://www.bilibili.com/video/BV1GJ411x7h7"
    );
    assert_eq!(n["source"]["meta"]["title"], "手推 KV Cache");
    assert_eq!(n["source"]["meta"]["author"], "UP主甲");
    assert_eq!(n["source"]["meta"]["image"], "https://i0.hdslb.com/a.jpg");
    assert_eq!(n["title"], "手推 KV Cache", "系统推导的标题被补全结果替换");
    assert_eq!(n["version"], 2, "补全使 version 加一");
    assert_eq!(env.search("UP主甲").await.len(), 1, "补全后的作者可检索");

    // 无链接：memo + manual
    let memo = env
        .post("/share", json!({"text": "记一下：周五交报告"}))
        .await;
    assert_eq!(memo.status, 201);
    assert_eq!(memo.data["kind"], "memo");
    assert_eq!(memo.data["source"]["app"], "manual");
    assert_eq!(memo.data["source"]["enrich_status"], "none");
    assert_eq!(memo.data["body_md"], "记一下：周五交报告");

    // 补全失败不影响笔记
    let bad = env
        .post("/share", json!({"text": "看看 https://unknown.example/x"}))
        .await;
    assert_eq!(bad.status, 201);
    assert_eq!(bad.data["source"]["app"], "web");
    env.idle().await;
    let bid = bad.data["id"].as_str().unwrap();
    let bad_note = env.get(&format!("/notes/{bid}")).await.data;
    assert_eq!(bad_note["source"]["enrich_status"], "failed");
    assert_eq!(bad_note["title"], "看看");
    // 补全失败的分享，编辑正文不应覆盖分享标题
    let edited = env
        .req(
            "PATCH",
            &format!("/notes/{bid}"),
            Some(json!({"version": bad_note["version"], "body_md": "我的批注"})),
        )
        .await;
    assert_eq!(edited.data["title"], "看看");

    // 重新补全返回 202
    let re = env.post(&format!("/notes/{bid}/enrich"), json!({})).await;
    assert_eq!(re.status, 202);
    assert_eq!(re.data, json!({"id": bid, "enrich_status": "pending"}));
    let no_url = env
        .post(
            &format!("/notes/{}/enrich", memo.data["id"].as_str().unwrap()),
            json!({}),
        )
        .await;
    assert_eq!(
        (no_url.status, no_url.data["error"]["code"].as_str()),
        (400, Some("no_source_url"))
    );
    assert_eq!(env.post("/share", json!({})).await.status, 400);
    assert_eq!(env.post("/notes/NOPE/enrich", json!({})).await.status, 404);

    // url 字段优先、app 字段覆盖识别结果、subject 作为标题
    let s = env.post("/share", json!({"url": "https://mp.weixin.qq.com/s/abc", "text": "无关 https://b23.tv/x", "subject": "文章标题", "app": "web"})).await;
    assert_eq!(s.data["source"]["url"], "https://mp.weixin.qq.com/s/abc");
    assert_eq!(s.data["source"]["app"], "web");
    assert_eq!(s.data["title"], "文章标题");
    let s2 = env
        .post(
            "/share",
            json!({"text": "https://www.zhihu.com/question/1"}),
        )
        .await;
    assert_eq!(s2.data["source"]["app"], "zhihu");
    assert_eq!(s2.data["title"], "www.zhihu.com/question/1");
    // 用 POST /notes 带 source.url 也会排队补全；app=import 不补全
    let imp = env
        .post(
            "/notes",
            json!({"kind": "clip", "source": {"app": "import", "url": "https://example.com/x"}}),
        )
        .await;
    assert_eq!(imp.data["source"]["enrich_status"], "none");
    assert_eq!(
        env.post(
            "/notes",
            json!({"kind": "clip", "source": {"app": "web", "url": "ftp://x"}})
        )
        .await
        .status,
        400
    );
    assert_eq!(
        env.post(
            "/notes",
            json!({"kind": "clip", "source": {"url": "https://x"}})
        )
        .await
        .status,
        400
    );
    env.idle().await;
}

struct FailBili;
impl PageFetcher for FailBili {
    fn fetch<'a>(
        &'a self,
        url: &'a str,
        _h: &'a [(&'static str, &'static str)],
    ) -> futures_util::future::BoxFuture<'a, Result<SafeResponse, FetchError>> {
        Box::pin(async move {
            if url.starts_with("https://api.bilibili.com") {
                return Err(FetchError::Other("接口失败".into()));
            }
            Ok(page(
                "https://www.bilibili.com/video/BV1GJ411x7h7",
                "text/html; charset=utf-8",
                r#"<meta property="og:title" content="OG 回退标题">"#,
            ))
        })
    }
}

#[tokio::test]
async fn bilibili_api_failure_falls_back_to_og() {
    let (_, meta) = fetch_meta("https://b23.tv/x", &FailBili).await.unwrap();
    assert_eq!(meta["title"], "OG 回退标题");
}
