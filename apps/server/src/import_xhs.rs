//! 导入小红书收藏清单（Markdown）：`## 专辑名` 下的 `- 标题 <!--编号-->` 列表。
//! 创建知识库「小红书收藏」，每个专辑一个目录节点，每条收藏一个 clip 笔记挂在对应目录下。
//! 以编号作幂等键（client_id = xhs:<编号>，按用户唯一），可重复执行；已存在的条目跳过，不覆盖手工修改。
//! 导入到指定用户名下（`note-server import-xhs <md> --user <邮箱>`）。
//! 浏览器扩展同步时会把对上的旧条目改用新幂等键 `xhs:n:<笔记 id>`，旧编号留在来源 meta 的 `legacy_id`；
//! 重跑本命令时按 `legacy_id` 识别，同样跳过。

use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use std::sync::LazyLock;

use crate::db::tx;
use crate::errors::ApiResult;
use crate::jsutil::js_trim;
use crate::store::{CreateNoteInput, SourceInput, Store};

pub const SPACE_NAME: &str = "小红书收藏";

pub struct XhsItem {
    pub id: String,
    pub title: String,
    pub line: String,
}

pub struct XhsAlbum {
    pub name: String,
    pub items: Vec<XhsItem>,
}

/// 旧导入生成的正文模板（浏览器同步据此判断正文是否被用户改过）。
pub fn legacy_body(album: &str, id: &str) -> String {
    format!("来自小红书收藏清单，原链接待补。\n\n- 专辑：{album}\n- 清单编号：{id}")
}

static LEGACY_BODY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^来自小红书收藏清单，原链接待补。\n\n- 专辑：(.+)\n- 清单编号：([0-9]+)$").unwrap()
});

/// 从正文里取出（专辑，编号）；调用方再用 `legacy_body` 重算比对是否逐字一致。
pub fn parse_legacy_body(body: &str) -> Option<(String, String)> {
    LEGACY_BODY
        .captures(body)
        .map(|c| (c[1].to_string(), c[2].to_string()))
}

/// 该编号是否已被浏览器同步认领（client_id 已改成新格式）。
fn claimed_by_sync(c: &Connection, uid: &str, id: &str) -> ApiResult<bool> {
    Ok(c
        .query_row(
            "SELECT 1 FROM notes n JOIN sources s ON s.note_id = n.id
             WHERE n.user_id = ? AND n.client_id GLOB 'xhs:n:*' AND json_extract(s.meta, '$.legacy_id') = ? LIMIT 1",
            params![uid, id],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^##[ \t]+(.+?)[ \t]*$").unwrap());
static ITEM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^-[ \t]+(.*?)[ \t]*<!--[ \t]*([0-9]+)[ \t]*-->[ \t]*$").unwrap());

pub fn parse_xhs_markdown(md: &str) -> Vec<XhsAlbum> {
    let mut albums: Vec<XhsAlbum> = Vec::new();
    for raw in md.split('\n') {
        let line = raw
            .strip_suffix('\r')
            .unwrap_or(raw)
            .trim_end_matches(crate::jsutil::is_js_ws);
        if let Some(h) = HEADING.captures(line) {
            albums.push(XhsAlbum {
                name: h[1].to_string(),
                items: Vec::new(),
            });
            continue;
        }
        let Some(current) = albums.last_mut() else {
            continue;
        };
        if let Some(m) = ITEM.captures(line) {
            current.items.push(XhsItem {
                id: m[2].to_string(),
                title: js_trim(&m[1]).to_string(),
                line: line.to_string(),
            });
        }
    }
    albums.retain(|a| !a.items.is_empty());
    albums
}

#[derive(Debug, Clone)]
pub struct ImportResult {
    pub space_id: String,
    pub space_created: bool,
    pub folders_created: usize,
    pub notes_created: usize,
    pub notes_skipped: usize,
}

pub fn import_xhs(
    store: &Store,
    conn: &mut Connection,
    uid: &str,
    md: &str,
) -> ApiResult<ImportResult> {
    let albums = parse_xhs_markdown(md);
    tx(conn, |c| {
        let existing = store.find_space_by_name(c, uid, SPACE_NAME)?;
        let space_created = existing.is_none();
        let space = match existing {
            Some(s) => s,
            None => store.create_space(
                c,
                uid,
                SPACE_NAME,
                "从小红书收藏清单导入，按专辑分目录",
                None,
            )?,
        };
        let space_id = space["id"].as_str().unwrap_or_default().to_string();
        let mut r = ImportResult {
            space_id: space_id.clone(),
            space_created,
            folders_created: 0,
            notes_created: 0,
            notes_skipped: 0,
        };
        for (ai, album) in albums.iter().enumerate() {
            let (folder, created) = store.create_note_in(
                c,
                uid,
                &CreateNoteInput {
                    kind: "folder".into(),
                    title: Some(album.name.clone()),
                    status: Some("filed".into()),
                    space_id: Some(space_id.clone()),
                    sort_order: Some((ai + 1) as f64),
                    client_id: Some(format!("xhs-album:{}", album.name)),
                    ..Default::default()
                },
            )?;
            if created {
                r.folders_created += 1;
            }
            let folder_id = folder["id"].as_str().unwrap_or_default().to_string();
            for (ii, item) in album.items.iter().enumerate() {
                if claimed_by_sync(c, uid, &item.id)? {
                    r.notes_skipped += 1;
                    continue;
                }
                let (_, created) = store.create_note_in(
                    c,
                    uid,
                    &CreateNoteInput {
                        kind: "clip".into(),
                        title: Some(item.title.clone()),
                        body_md: Some(legacy_body(&album.name, &item.id)),
                        tags: Some(vec![format!("xhs:{}", album.name)]),
                        status: Some("filed".into()),
                        space_id: Some(space_id.clone()),
                        parent_id: Some(folder_id.clone()),
                        sort_order: Some((ii + 1) as f64),
                        source: Some(SourceInput {
                            app: "xhs".into(),
                            raw_payload: Some(item.line.clone()),
                            enrich_status: Some("none".into()),
                            ..Default::default()
                        }),
                        client_id: Some(format!("xhs:{}", item.id)),
                        ..Default::default()
                    },
                )?;
                if created {
                    r.notes_created += 1;
                } else {
                    r.notes_skipped += 1;
                }
            }
        }
        Ok(r)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "# 小红书收藏分类清单\n\n说明文字，- 不是列表 <!--999-->\n\n## 大模型\n\n- 手推 KV Cache｜大模型的省钱神器 <!--16-->\n- 最生动直观的大模型KV Cache介绍 <!--81-->\n\n## 旅游\n\n- 云南七日游 <!--200-->\n";

    #[test]
    fn parse_format() {
        let albums = parse_xhs_markdown(SAMPLE);
        let got: Vec<(String, Vec<String>)> = albums
            .iter()
            .map(|a| {
                (
                    a.name.clone(),
                    a.items.iter().map(|i| i.id.clone()).collect(),
                )
            })
            .collect();
        assert_eq!(
            got,
            vec![
                ("大模型".into(), vec!["16".into(), "81".into()]),
                ("旅游".into(), vec!["200".into()])
            ]
        );
        assert_eq!(albums[0].items[0].title, "手推 KV Cache｜大模型的省钱神器");
    }
}
