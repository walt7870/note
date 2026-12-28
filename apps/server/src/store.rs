//! 数据访问层：笔记、知识库、标签、来源、使用登记与全文索引。逐项对应 Node 版 `store.ts`。
//! 写操作在事务内完成，并同步维护 notes_fts。函数接收 `&Connection`，由调用方决定事务边界。
//!
//! 多用户隔离：凡是由请求触发的读写，函数都带必填的 `uid` 参数，SQL 一律带 `user_id = ?` 条件；
//! 别人的资源与不存在的资源返回同样的结果（404 或空）。不带 uid 的函数只有以下几个，都只给系统内部用：
//! `row_unscoped`、`get_source_row`、`reindex`、`rebuild_index`、`set_enrich_status`、
//! `apply_enrich_result`、`pending_enrich_ids`（来源补全后台任务与重建索引，按笔记 id 定位，
//! 调用前已由请求路径做过归属检查）。

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::Arc;

use crate::db::tx;
use crate::errors::{ApiResult, bad_request, bad_request_code, conflict, not_found};
use crate::jsutil::{iso, js_trim, now_iso, num_value, parse_js_date, truncate};
use crate::text::{collapse_spaces, derive_title, make_excerpt, markdown_to_plain};
use crate::tokenize::{make_snippet, to_fts_query, to_index_text};
use crate::types::{APPS, KINDS, STATUSES, is_one_of};
use crate::ulid::ulid;

/// 为附件生成带签名的访问地址：参数为（所属用户 id，附件 id）。
pub type UrlSigner = Arc<dyn Fn(&str, &str) -> String + Send + Sync>;

#[derive(Debug, Clone)]
pub struct NoteRow {
    pub seq: i64,
    pub id: String,
    pub kind: String,
    pub title: String,
    pub title_auto: i64,
    pub body_md: String,
    pub excerpt: String,
    pub status: String,
    pub visibility: String,
    pub space_id: Option<String>,
    pub parent_id: Option<String>,
    pub sort_order: f64,
    pub client_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub recent_at: String,
    pub version: i64,
    pub user_id: Option<String>,
    pub source_app: Option<String>,
    pub source_url: Option<String>,
}

const NOTE_COLS: &str =
    "n.seq, n.id, n.kind, n.title, n.title_auto, n.body_md, n.excerpt, n.status, n.visibility,
  n.space_id, n.parent_id, n.sort_order, n.client_id, n.created_at, n.updated_at, n.version, n.user_id, n.recent_at";
const SUMMARY_COLS: &str =
    "n.seq, n.id, n.kind, n.title, n.title_auto, n.body_md, n.excerpt, n.status, n.visibility,
  n.space_id, n.parent_id, n.sort_order, n.client_id, n.created_at, n.updated_at, n.version, n.user_id,
  n.recent_at, s.app AS source_app, s.url AS source_url";

fn note_from_row(r: &Row, with_source: bool) -> rusqlite::Result<NoteRow> {
    Ok(NoteRow {
        seq: r.get(0)?,
        id: r.get(1)?,
        kind: r.get(2)?,
        title: r.get(3)?,
        title_auto: r.get(4)?,
        body_md: r.get(5)?,
        excerpt: r.get(6)?,
        status: r.get(7)?,
        visibility: r.get(8)?,
        space_id: r.get(9)?,
        parent_id: r.get(10)?,
        sort_order: r.get(11)?,
        client_id: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        version: r.get(15)?,
        user_id: r.get(16)?,
        recent_at: r.get(17)?,
        source_app: if with_source { r.get(18)? } else { None },
        source_url: if with_source { r.get(19)? } else { None },
    })
}

#[derive(Debug, Clone)]
pub struct SourceRow {
    pub note_id: String,
    pub app: String,
    pub url: Option<String>,
    pub original_url: Option<String>,
    pub raw_payload: Option<String>,
    pub meta: Option<String>,
    pub enrich_status: String,
    pub enrich_error: Option<String>,
    pub device: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct SourceInput {
    pub app: String,
    pub url: Option<String>,
    pub original_url: Option<String>,
    pub raw_payload: Option<String>,
    pub device: Option<String>,
    pub meta: Option<Value>,
    pub enrich_status: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct CreateNoteInput {
    pub kind: String,
    pub title: Option<String>,
    /// 为 true 时即使给了 title 也视为系统推导（来源补全成功后可覆盖）。
    pub title_auto: bool,
    pub body_md: Option<String>,
    pub tags: Option<Vec<String>>,
    pub status: Option<String>,
    pub visibility: Option<String>,
    pub space_id: Option<String>,
    pub parent_id: Option<String>,
    pub sort_order: Option<f64>,
    pub source: Option<SourceInput>,
    pub client_id: Option<String>,
}

pub struct KnowledgeInput {
    pub target: Option<String>,
    pub version: Option<i64>,
    pub key: Option<String>,
    pub space_id: Option<String>,
    pub parent_id: Option<String>,
    pub title: String,
    pub body_md: String,
    pub tags: Option<Vec<String>>,
    pub refs: std::collections::BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Default)]
pub struct PatchInput {
    pub version: f64,
    pub title: Option<String>,
    pub body_md: Option<String>,
    pub tags: Option<Vec<String>>,
    pub status: Option<String>,
    pub visibility: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ListParams {
    pub scope: Option<String>,
    pub recent: bool,
    pub q: Option<String>,
    pub kind: Option<Vec<String>>,
    pub status: Option<Vec<String>>,
    pub tags: Vec<String>,
    /// `none` 表示未归入知识库
    pub space_id: Option<String>,
    /// `none` 表示顶层
    pub parent_id: Option<String>,
    pub app: Option<String>,
    pub since: Option<String>,
    pub limit: f64,
    pub cursor: Option<String>,
}

fn encode_cursor(v: &Value) -> String {
    URL_SAFE_NO_PAD.encode(serde_json::to_vec(v).unwrap_or_default())
}

/// 宽松的 base64url 解码（与 Node 的 `Buffer.from(s, 'base64url')` 一样忽略非法字符）。
fn decode_cursor(c: &str) -> ApiResult<Value> {
    let mut s: String = c
        .chars()
        .filter_map(|ch| match ch {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' => Some(ch),
            '+' => Some('-'),
            '/' => Some('_'),
            _ => None,
        })
        .collect();
    if s.len() % 4 == 1 {
        s.pop();
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(s.as_bytes())
        .map_err(|_| bad_request("cursor 无效"))?;
    serde_json::from_slice(&String::from_utf8_lossy(&bytes).into_owned().into_bytes())
        .map_err(|_| bad_request("cursor 无效"))
}

pub fn parse_meta(raw: Option<&str>) -> Value {
    match raw {
        Some(s) if !s.is_empty() => serde_json::from_str(s).unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

fn meta_str<'a>(m: &'a Value, key: &str) -> Option<&'a str> {
    m.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

pub fn validate_iso(v: &str, field: &str) -> ApiResult<String> {
    parse_js_date(v)
        .map(iso)
        .ok_or_else(|| bad_request(format!("{field} 不是有效时间")))
}

#[derive(Clone)]
pub struct Store {
    pub attachment_url: UrlSigner,
}

impl Store {
    pub fn new(attachment_url: UrlSigner) -> Self {
        Store { attachment_url }
    }

    // ---------- 读取 ----------

    /// 当前用户的一条笔记（原始行）；别人的笔记返回 None。
    pub fn row(&self, c: &Connection, uid: &str, id: &str) -> ApiResult<Option<NoteRow>> {
        Ok(c.query_row(
            &format!("SELECT {NOTE_COLS} FROM notes n WHERE n.id = ? AND n.user_id = ?"),
            params![id, uid],
            |r| note_from_row(r, false),
        )
        .optional()?)
    }

    /// 不分用户按 id 取行，只给后台补全与重建索引用。
    pub fn row_unscoped(&self, c: &Connection, id: &str) -> ApiResult<Option<NoteRow>> {
        Ok(c.query_row(
            &format!("SELECT {NOTE_COLS} FROM notes n WHERE n.id = ?"),
            [id],
            |r| note_from_row(r, false),
        )
        .optional()?)
    }

    /// 列表里的配图：每条笔记最多 3 张可显示的缩略图，以及图片总数。
    fn images_for(
        &self,
        c: &Connection,
        uid: &str,
        ids: &[&str],
    ) -> ApiResult<HashMap<String, (i64, Vec<Value>)>> {
        let mut map: HashMap<String, (i64, Vec<Value>)> = HashMap::new();
        if ids.is_empty() {
            return Ok(map);
        }
        let sql = format!(
            "SELECT note_id, id, width, height, media_state, cnt FROM (
               SELECT note_id, id, width, height, media_state,
                      row_number() OVER (PARTITION BY note_id, media_state = 'ready' ORDER BY created_at, id) AS rn,
                      count(*) OVER (PARTITION BY note_id) AS cnt
               FROM attachments WHERE user_id = ? AND note_id IN ({}))
             WHERE rn <= 3 ORDER BY note_id, rn",
            vec!["?"; ids.len()].join(",")
        );
        let mut args = vec![SqlValue::Text(uid.to_string())];
        args.extend(ids.iter().map(|i| SqlValue::Text(i.to_string())));
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(args.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<i64>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?;
        for row in rows {
            let (nid, aid, w, h, state, cnt) = row?;
            let e = map.entry(nid).or_insert((cnt, Vec::new()));
            if state == "ready" {
                e.1.push(json!({
                    "id": aid,
                    "thumb_url": format!("{}&v=thumb", (self.attachment_url)(uid, &aid)),
                    "width": w,
                    "height": h,
                }));
            }
        }
        Ok(map)
    }

    fn add_images(
        map: &mut Map<String, Value>,
        images: &HashMap<String, (i64, Vec<Value>)>,
        id: &str,
    ) {
        let (count, list) = images.get(id).cloned().unwrap_or((0, Vec::new()));
        map.insert("image_count".into(), json!(count));
        map.insert("images".into(), Value::Array(list));
    }

    /// 标签（uid 为 None 只用于尚未认领的旧数据重建索引）。
    fn tags_for(
        &self,
        c: &Connection,
        uid: Option<&str>,
        ids: &[&str],
    ) -> ApiResult<HashMap<String, Vec<String>>> {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        if ids.is_empty() {
            return Ok(map);
        }
        let sql = format!(
            "SELECT note_id, tag FROM note_tags WHERE user_id IS ? AND note_id IN ({}) ORDER BY rowid",
            vec!["?"; ids.len()].join(",")
        );
        let mut args: Vec<SqlValue> = vec![match uid {
            Some(u) => SqlValue::Text(u.to_string()),
            None => SqlValue::Null,
        }];
        args.extend(ids.iter().map(|i| SqlValue::Text(i.to_string())));
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(args.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (id, tag) = row?;
            map.entry(id).or_default().push(tag);
        }
        Ok(map)
    }

    fn summary_map(r: &NoteRow, tags: &[String]) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("id".into(), json!(r.id));
        m.insert("kind".into(), json!(r.kind));
        m.insert("title".into(), json!(r.title));
        m.insert("excerpt".into(), json!(r.excerpt));
        m.insert("status".into(), json!(r.status));
        m.insert("visibility".into(), json!(r.visibility));
        m.insert("tags".into(), json!(tags));
        m.insert("space_id".into(), json!(r.space_id));
        m.insert("parent_id".into(), json!(r.parent_id));
        m.insert("sort_order".into(), num_value(r.sort_order));
        m.insert("source_app".into(), json!(r.source_app));
        m.insert("source_url".into(), json!(r.source_url));
        m.insert("created_at".into(), json!(r.created_at));
        m.insert("updated_at".into(), json!(r.updated_at));
        m.insert("recent_at".into(), json!(r.recent_at));
        m.insert("version".into(), json!(r.version));
        m
    }

    /// 来源行（不分用户；调用方须先确认笔记归属）。
    pub fn get_source_row(&self, c: &Connection, id: &str) -> ApiResult<Option<SourceRow>> {
        Ok(c
            .query_row(
                "SELECT note_id, app, url, original_url, raw_payload, meta, enrich_status, enrich_error, device FROM sources WHERE note_id = ?",
                [id],
                |r| {
                    Ok(SourceRow {
                        note_id: r.get(0)?,
                        app: r.get(1)?,
                        url: r.get(2)?,
                        original_url: r.get(3)?,
                        raw_payload: r.get(4)?,
                        meta: r.get(5)?,
                        enrich_status: r.get(6)?,
                        enrich_error: r.get(7)?,
                        device: r.get(8)?,
                    })
                },
            )
            .optional()?)
    }

    /// 完整笔记（`Note`），不存在返回 None。
    pub fn get_note(&self, c: &Connection, uid: &str, id: &str) -> ApiResult<Option<Value>> {
        let r = c
            .query_row(
                &format!("SELECT {SUMMARY_COLS} FROM notes n LEFT JOIN sources s ON s.note_id = n.id WHERE n.id = ? AND n.user_id = ?"),
                params![id, uid],
                |r| note_from_row(r, true),
            )
            .optional()?;
        let Some(r) = r else { return Ok(None) };
        let tags = self
            .tags_for(c, Some(uid), &[id])?
            .remove(id)
            .unwrap_or_default();
        let source = match self.get_source_row(c, id)? {
            Some(s) => json!({
                "app": s.app,
                "url": s.url,
                "original_url": s.original_url,
                "raw_payload": s.raw_payload,
                "meta": parse_meta(s.meta.as_deref()),
                "enrich_status": s.enrich_status,
                "device": s.device,
            }),
            None => Value::Null,
        };
        let mut st = c.prepare(&format!(
            "SELECT {} FROM attachments WHERE note_id = ? AND user_id = ? ORDER BY created_at, id",
            crate::attachments::COLS
        ))?;
        let attachments = st
            .query_map(params![id, uid], crate::attachments::row_from)?
            .collect::<Result<Vec<_>, _>>()?
            .iter()
            .map(|a| a.to_json(&(self.attachment_url)(uid, &a.id)))
            .collect::<Vec<_>>();
        let mut st = c.prepare(
            "SELECT project, ref, by_name, at FROM usages WHERE note_id = ? AND user_id = ? ORDER BY at, id",
        )?;
        let usages = st
            .query_map(params![id, uid], |row| {
                Ok(json!({
                    "project": row.get::<_, String>(0)?,
                    "ref": row.get::<_, String>(1)?,
                    "by": row.get::<_, String>(2)?,
                    "at": row.get::<_, String>(3)?,
                }))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut m = Self::summary_map(&r, &tags);
        m.insert("body_md".into(), json!(r.body_md));
        m.insert("source".into(), source);
        m.insert("attachments".into(), Value::Array(attachments));
        m.insert("usages".into(), Value::Array(usages));
        let mut refs = c.prepare(
            "SELECT n.id,n.title,n.version,k.material_version,0 FROM knowledge_sources k
             JOIN notes n ON n.id=k.material_id WHERE k.doc_id=?1 AND n.user_id=?2 AND n.status!='trash'
             UNION ALL SELECT n.id,n.title,n.version,k.material_version,1 FROM knowledge_sources k
             JOIN notes n ON n.id=k.doc_id WHERE k.material_id=?1 AND n.user_id=?2 AND n.status!='trash'
             ORDER BY 1")?;
        for link in refs.query_map(params![id,uid], |row| {
            let reverse = row.get::<_,bool>(4)?;
            let version = row.get::<_,i64>(2)?;
            let used = row.get::<_,i64>(3)?;
            Ok((if reverse {"used_in"} else {"materials"}, json!({
                "id":row.get::<_,String>(0)?, "title":row.get::<_,String>(1)?, "version":version,
                "material_version":used, "outdated":used != if reverse {r.version} else {version}
            })))
        })? {
            let (key,item) = link?;
            m.entry(key).or_insert_with(|| json!([])).as_array_mut().unwrap().push(item);
        }
        Ok(Some(Value::Object(m)))
    }

    pub fn must_get_note(&self, c: &Connection, uid: &str, id: &str) -> ApiResult<Value> {
        self.get_note(c, uid, id)?
            .ok_or_else(|| not_found("笔记不存在"))
    }

    /// 离线补传的幂等键按用户区分：不同用户可以用相同的 client_id。
    pub fn find_by_client_id(
        &self,
        c: &Connection,
        uid: &str,
        client_id: &str,
    ) -> ApiResult<Option<Value>> {
        let id: Option<String> = c
            .query_row(
                "SELECT id FROM notes WHERE client_id = ? AND user_id = ?",
                params![client_id, uid],
                |r| r.get(0),
            )
            .optional()?;
        match id {
            Some(id) => self.get_note(c, uid, &id),
            None => Ok(None),
        }
    }

    /// 按来源链接找笔记（不含回收站），用于规范化链接的跨入口去重（见 `share::canonical_url`）。
    pub fn find_by_source_url(
        &self,
        c: &Connection,
        uid: &str,
        url: &str,
    ) -> ApiResult<Option<Value>> {
        let id: Option<String> = c
            .query_row(
                "SELECT n.id FROM notes n JOIN sources s ON s.note_id = n.id
                 WHERE n.user_id = ? AND s.url = ? AND n.status != 'trash' ORDER BY n.created_at LIMIT 1",
                params![uid, url],
                |r| r.get(0),
            )
            .optional()?;
        match id {
            Some(id) => self.get_note(c, uid, &id),
            None => Ok(None),
        }
    }

    fn meta_for(&self, c: &Connection, ids: &[&str]) -> ApiResult<HashMap<String, Value>> {
        let mut map = HashMap::new();
        if ids.is_empty() {
            return Ok(map);
        }
        let sql = format!(
            "SELECT note_id, meta FROM sources WHERE note_id IN ({})",
            vec!["?"; ids.len()].join(",")
        );
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(ids.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        for row in rows {
            let (id, meta) = row?;
            let m = parse_meta(meta.as_deref());
            if !m.is_null() {
                map.insert(id, m);
            }
        }
        Ok(map)
    }

    pub fn list_notes(&self, c: &Connection, uid: &str, p: &ListParams) -> ApiResult<Value> {
        let limit = p.limit.floor().clamp(1.0, 100.0) as i64;
        // 第一个条件永远是归属（全文检索分支同样带上）
        let mut wheres: Vec<String> = vec!["n.user_id = ?".into()];
        let mut args: Vec<SqlValue> = vec![SqlValue::Text(uid.to_string())];

        match p.scope.as_deref() {
            None => {}
            Some("knowledge") => {
                wheres.push("n.kind='doc' AND n.status='filed' AND n.space_id IS NOT NULL".into())
            }
            Some("materials" | "pending" | "referenced") => {
                wheres.push(
                    "(n.kind IN ('clip','memo') OR (n.kind='doc' AND n.status='inbox'))".into(),
                );
                if p.scope.as_deref() != Some("materials") {
                    let negate = if p.scope.as_deref() == Some("pending") {
                        "NOT"
                    } else {
                        ""
                    };
                    wheres.push(format!("n.status IN ('inbox','filed') AND {negate} EXISTS (
                        SELECT 1 FROM knowledge_sources k JOIN notes d ON d.id=k.doc_id
                        WHERE k.material_id=n.id AND k.material_version=n.version AND d.user_id=n.user_id
                          AND d.kind='doc' AND d.status='filed' AND d.space_id IS NOT NULL)"));
                }
            }
            _ => return Err(bad_request("scope 无效")),
        }
        if let Some(kinds) = p.kind.as_ref().filter(|k| !k.is_empty()) {
            for k in kinds {
                if !is_one_of(&KINDS, k) {
                    return Err(bad_request(format!("kind 无效：{k}")));
                }
            }
            wheres.push(format!("n.kind IN ({})", vec!["?"; kinds.len()].join(",")));
            args.extend(kinds.iter().map(|k| SqlValue::Text(k.clone())));
        }
        if let Some(sts) = p.status.as_ref().filter(|s| !s.is_empty()) {
            for s in sts {
                if !is_one_of(&STATUSES, s) {
                    return Err(bad_request(format!("status 无效：{s}")));
                }
            }
            wheres.push(format!("n.status IN ({})", vec!["?"; sts.len()].join(",")));
            args.extend(sts.iter().map(|s| SqlValue::Text(s.clone())));
        } else {
            wheres.push("n.status != 'trash'".into());
        }
        for t in &p.tags {
            wheres.push(
                "EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id AND t.tag = ?)".into(),
            );
            args.push(SqlValue::Text(t.clone()));
        }
        if let Some(sp) = &p.space_id {
            if sp == "none" {
                wheres.push("n.space_id IS NULL".into());
            } else {
                wheres.push("n.space_id = ?".into());
                args.push(SqlValue::Text(sp.clone()));
            }
        }
        if let Some(pid) = &p.parent_id {
            if pid == "none" {
                wheres.push("n.parent_id IS NULL".into());
            } else {
                wheres.push("n.parent_id = ?".into());
                args.push(SqlValue::Text(pid.clone()));
            }
        }
        if let Some(app) = &p.app {
            if !is_one_of(&APPS, app) {
                return Err(bad_request(format!("app 无效：{app}")));
            }
            wheres.push("s.app = ?".into());
            args.push(SqlValue::Text(app.clone()));
        }
        if let Some(since) = &p.since {
            wheres.push("n.updated_at >= ?".into());
            args.push(SqlValue::Text(validate_iso(since, "since")?));
        }

        let q = p.q.as_deref().map(js_trim).unwrap_or("");
        if !q.is_empty() {
            let Some(m) = to_fts_query(q) else {
                return Ok(json!({ "items": [], "next_cursor": null }));
            };
            let mut offset: i64 = 0;
            if let Some(cur) = &p.cursor {
                let v = decode_cursor(cur)?;
                let o = v.get("o").and_then(Value::as_f64).filter(|o| *o >= 0.0);
                match o {
                    Some(o) => offset = o.floor() as i64,
                    None => return Err(bad_request("cursor 无效")),
                }
            }
            let sql = format!(
                "SELECT {SUMMARY_COLS}, bm25(notes_fts, 8.0, 1.0, 3.0) AS rank
        FROM notes_fts JOIN notes n ON n.seq = notes_fts.rowid
        LEFT JOIN sources s ON s.note_id = n.id
        WHERE notes_fts MATCH ? {}
        ORDER BY rank, n.updated_at DESC, n.id DESC
        LIMIT ? OFFSET ?",
                if wheres.is_empty() {
                    String::new()
                } else {
                    format!("AND {}", wheres.join(" AND "))
                }
            );
            let mut all: Vec<SqlValue> = vec![SqlValue::Text(m)];
            all.extend(args);
            all.push(SqlValue::Integer(limit + 1));
            all.push(SqlValue::Integer(offset));
            let mut st = c.prepare(&sql)?;
            let rows = st
                .query_map(params_from_iter(all.iter()), |r| note_from_row(r, true))?
                .collect::<Result<Vec<_>, _>>()?;
            let page: Vec<&NoteRow> = rows.iter().take(limit as usize).collect();
            let ids: Vec<&str> = page.iter().map(|r| r.id.as_str()).collect();
            let tags = self.tags_for(c, Some(uid), &ids)?;
            let images = self.images_for(c, uid, &ids)?;
            let metas = self.meta_for(c, &ids)?;
            let empty = Vec::new();
            let items: Vec<Value> = page
                .iter()
                .map(|r| {
                    let t = tags.get(&r.id).unwrap_or(&empty);
                    let meta = metas.get(&r.id).cloned().unwrap_or(Value::Null);
                    let body = collapse_spaces(&markdown_to_plain(&r.body_md));
                    let candidates = [
                        body,
                        r.title.clone(),
                        meta_str(&meta, "description").unwrap_or("").to_string(),
                        meta_str(&meta, "title").unwrap_or("").to_string(),
                        t.join(" "),
                    ];
                    let mut map = Self::summary_map(r, t);
                    Self::add_images(&mut map, &images, &r.id);
                    map.insert("snippet".into(), json!(make_snippet(q, &candidates, 100)));
                    Value::Object(map)
                })
                .collect();
            let next = if rows.len() as i64 > limit {
                json!(encode_cursor(&json!({ "o": offset + limit })))
            } else {
                Value::Null
            };
            return Ok(json!({ "items": items, "next_cursor": next }));
        }

        let order = if p.recent {
            "n.recent_at"
        } else {
            "n.updated_at"
        };
        if let Some(cur) = &p.cursor {
            let v = decode_cursor(cur)?;
            let (a, b) = match v.as_array() {
                Some(arr) => match (
                    arr.first().and_then(Value::as_str),
                    arr.get(1).and_then(Value::as_str),
                ) {
                    (Some(a), Some(b)) => (a.to_string(), b.to_string()),
                    _ => return Err(bad_request("cursor 无效")),
                },
                None => return Err(bad_request("cursor 无效")),
            };
            wheres.push(format!("({order}, n.id) < (?, ?)"));
            args.push(SqlValue::Text(a));
            args.push(SqlValue::Text(b));
        }
        let sql = format!(
            "SELECT {SUMMARY_COLS} FROM notes n LEFT JOIN sources s ON s.note_id = n.id
      {}
      ORDER BY {order} DESC, n.id DESC LIMIT ?",
            if wheres.is_empty() {
                String::new()
            } else {
                format!("WHERE {}", wheres.join(" AND "))
            }
        );
        args.push(SqlValue::Integer(limit + 1));
        let mut st = c.prepare(&sql)?;
        let rows = st
            .query_map(params_from_iter(args.iter()), |r| note_from_row(r, true))?
            .collect::<Result<Vec<_>, _>>()?;
        let page: Vec<&NoteRow> = rows.iter().take(limit as usize).collect();
        let ids: Vec<&str> = page.iter().map(|r| r.id.as_str()).collect();
        let tags = self.tags_for(c, Some(uid), &ids)?;
        let images = self.images_for(c, uid, &ids)?;
        let empty = Vec::new();
        let items: Vec<Value> = page
            .iter()
            .map(|r| {
                let mut map = Self::summary_map(r, tags.get(&r.id).unwrap_or(&empty));
                Self::add_images(&mut map, &images, &r.id);
                Value::Object(map)
            })
            .collect();
        let next = match page.last() {
            Some(last) if rows.len() as i64 > limit => {
                let at = if p.recent {
                    &last.recent_at
                } else {
                    &last.updated_at
                };
                json!(encode_cursor(&json!([at, last.id])))
            }
            _ => Value::Null,
        };
        Ok(json!({ "items": items, "next_cursor": next }))
    }

    // ---------- 全文索引 ----------

    pub fn reindex(&self, c: &Connection, id: &str) -> ApiResult<()> {
        let Some(r) = self.row_unscoped(c, id)? else {
            return Ok(());
        };
        let tags = self
            .tags_for(c, r.user_id.as_deref(), &[id])?
            .remove(id)
            .unwrap_or_default();
        let s = self.get_source_row(c, id)?;
        let m = parse_meta(s.as_ref().and_then(|s| s.meta.as_deref()));
        let tag_text = tags.join(" ");
        let mut parts: Vec<&str> = Vec::new();
        if !tag_text.is_empty() {
            parts.push(&tag_text);
        }
        for k in ["title", "description", "author", "site"] {
            if let Some(v) = meta_str(&m, k) {
                parts.push(v);
            }
        }
        let extra = parts.join(" ");
        c.execute("DELETE FROM notes_fts WHERE rowid = ?", [r.seq])?;
        c.execute(
            "INSERT INTO notes_fts (rowid, title, body, extra) VALUES (?, ?, ?, ?)",
            params![
                r.seq,
                to_index_text(&r.title),
                to_index_text(&markdown_to_plain(&r.body_md)),
                to_index_text(&extra)
            ],
        )?;
        Ok(())
    }

    pub fn rebuild_index(&self, conn: &mut Connection) -> ApiResult<usize> {
        tx(conn, |c| {
            c.execute_batch("DELETE FROM notes_fts")?;
            let ids: Vec<String> = c
                .prepare("SELECT id FROM notes")?
                .query_map([], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            for id in &ids {
                self.reindex(c, id)?;
            }
            Ok(ids.len())
        })
    }

    // ---------- 写入 ----------

    /// 调用方已确认 id 属于 uid。
    fn set_tags(&self, c: &Connection, uid: &str, id: &str, tags: &[String]) -> ApiResult<()> {
        c.execute(
            "DELETE FROM note_tags WHERE note_id = ? AND user_id IS ?",
            params![id, uid],
        )?;
        let mut ins =
            c.prepare("INSERT OR IGNORE INTO note_tags (note_id, tag, user_id) VALUES (?, ?, ?)")?;
        for t in tags {
            ins.execute(params![id, t, uid])?;
        }
        Ok(())
    }

    fn next_sort_order(
        &self,
        c: &Connection,
        uid: &str,
        space_id: Option<&str>,
        parent_id: Option<&str>,
    ) -> ApiResult<f64> {
        let m: Option<f64> = c.query_row(
            "SELECT MAX(sort_order) AS m FROM notes WHERE user_id = ? AND space_id IS ? AND parent_id IS ?",
            params![uid, space_id, parent_id],
            |r| r.get(0),
        )?;
        Ok(m.unwrap_or(0.0) + 1.0)
    }

    fn space_exists(&self, c: &Connection, uid: &str, id: &str) -> ApiResult<bool> {
        Ok(c.query_row(
            "SELECT 1 FROM spaces WHERE id = ? AND user_id = ?",
            params![id, uid],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
    }

    /// 校验目标知识库与父节点都属于 uid；别人的 id 与不存在的 id 得到同样的 400。
    fn check_placement(
        &self,
        c: &Connection,
        uid: &str,
        space_id: Option<&str>,
        parent_id: Option<&str>,
    ) -> ApiResult<()> {
        if let Some(sp) = space_id {
            if !self.space_exists(c, uid, sp)? {
                return Err(bad_request_code(
                    "space_id 对应的知识库不存在",
                    "invalid_space",
                ));
            }
        }
        if let Some(pid) = parent_id {
            let Some(parent) = self.row(c, uid, pid)? else {
                return Err(bad_request_code(
                    "parent_id 对应的节点不存在",
                    "invalid_parent",
                ));
            };
            let Some(sp) = space_id else {
                return Err(bad_request_code(
                    "指定 parent_id 时必须同时指定 space_id",
                    "invalid_parent",
                ));
            };
            if parent.space_id.as_deref() != Some(sp) {
                return Err(bad_request_code("父节点不在该知识库中", "invalid_parent"));
            }
        }
        Ok(())
    }

    /// 新建笔记（不开事务，供导入等批量操作复用）。client_id 已存在时返回已有笔记（created=false）。
    pub fn create_note_in(
        &self,
        c: &Connection,
        uid: &str,
        input: &CreateNoteInput,
    ) -> ApiResult<(Value, bool)> {
        if let Some(cid) = input.client_id.as_deref() {
            if let Some(existing) = self.find_by_client_id(c, uid, cid)? {
                return Ok((existing, false));
            }
        }
        let now = now_iso();
        let id = ulid();
        let body = input.body_md.clone().unwrap_or_default();
        let mut title = truncate(js_trim(input.title.as_deref().unwrap_or("")), 200);
        let mut title_auto = i64::from(input.title_auto);
        if title.is_empty() {
            title = derive_title(&body);
            title_auto = 1;
            if title.is_empty() && input.kind == "folder" {
                title = "未命名目录".into();
            }
        }
        let mut space_id = input.space_id.clone();
        let parent_id = input.parent_id.clone();
        if let (Some(pid), None) = (&parent_id, &space_id) {
            space_id = self.row(c, uid, pid)?.and_then(|r| r.space_id);
        }
        self.check_placement(c, uid, space_id.as_deref(), parent_id.as_deref())?;
        // 默认 inbox（按 API.md）；目录节点不是内容，默认 filed，不会出现在收件箱
        let status = input.status.clone().unwrap_or_else(|| {
            if input.kind == "folder" {
                "filed".into()
            } else {
                "inbox".into()
            }
        });
        let sort_order = match input.sort_order {
            Some(v) => v,
            None => self.next_sort_order(c, uid, space_id.as_deref(), parent_id.as_deref())?,
        };
        let collected = input
            .source
            .as_ref()
            .filter(|_| input.kind == "clip")
            .and_then(|s| s.meta.as_ref())
            .and_then(|m| meta_str(m, "collected_at"));
        c.execute(
            "INSERT INTO notes (id, user_id, kind, title, title_auto, body_md, excerpt, status, visibility, space_id, parent_id,
            sort_order, client_id, created_at, updated_at, recent_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
            params![
                id,
                uid,
                input.kind,
                title,
                title_auto,
                body,
                make_excerpt(&body),
                status,
                input.visibility.as_deref().unwrap_or("private"),
                space_id,
                parent_id,
                sort_order,
                input.client_id,
                now,
                now,
                collected.unwrap_or(&now)
            ],
        )?;
        self.set_tags(c, uid, &id, input.tags.as_deref().unwrap_or(&[]))?;
        if let Some(s) = &input.source {
            c.execute(
                "INSERT INTO sources (note_id, app, url, original_url, raw_payload, meta, enrich_status, device)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    id,
                    s.app,
                    s.url,
                    s.original_url,
                    s.raw_payload,
                    s.meta.as_ref().map(|m| m.to_string()),
                    s.enrich_status.as_deref().unwrap_or("none"),
                    s.device
                ],
            )?;
        }
        self.reindex(c, &id)?;
        Ok((self.must_get_note(c, uid, &id)?, true))
    }

    pub fn create_note(
        &self,
        conn: &mut Connection,
        uid: &str,
        input: &CreateNoteInput,
    ) -> ApiResult<(Value, bool)> {
        tx(conn, |c| self.create_note_in(c, uid, input))
    }

    pub fn patch_note(
        &self,
        conn: &mut Connection,
        uid: &str,
        id: &str,
        patch: &PatchInput,
    ) -> ApiResult<Value> {
        tx(conn, |c| self.patch_note_in(c, uid, id, patch))
    }

    fn patch_note_in(
        &self,
        c: &Connection,
        uid: &str,
        id: &str,
        patch: &PatchInput,
    ) -> ApiResult<Value> {
        let Some(r) = self.row(c, uid, id)? else {
            return Err(not_found("笔记不存在"));
        };
        if r.version as f64 != patch.version {
            let current = self.must_get_note(c, uid, id)?;
            return Err(conflict("版本冲突：笔记已被其他端修改", "version_conflict")
                .with_extra("current", current));
        }
        let body = patch.body_md.clone().unwrap_or_else(|| r.body_md.clone());
        let mut title = r.title.clone();
        let mut title_auto = r.title_auto;
        if let Some(t) = &patch.title {
            title = truncate(js_trim(t), 200);
            title_auto = 0;
            if title.is_empty() {
                title = derive_title(&body);
                title_auto = 1;
            }
        } else if r.title_auto != 0
            && patch.body_md.is_some()
            && r.title == derive_title(&r.body_md)
        {
            // 标题确实是从旧正文首行推导的，正文变了就跟着更新（分享、补全得到的标题不受影响）
            let derived = derive_title(&body);
            if !derived.is_empty() {
                title = derived;
            }
        }
        let now = now_iso();
        let kind = patch.kind.as_deref().unwrap_or(&r.kind);
        let recent = if kind == "clip" && r.kind != "clip" {
            &r.created_at
        } else if matches!(kind, "memo" | "doc")
            && (body != r.body_md || title != r.title || r.kind == "clip")
        {
            &now
        } else {
            &r.recent_at
        };
        c.execute(
                "UPDATE notes SET title = ?, title_auto = ?, body_md = ?, excerpt = ?, status = ?, visibility = ?, kind = ?,
             updated_at = ?, recent_at = ?, version = version + 1 WHERE id = ? AND user_id = ?",
                params![
                    title,
                    title_auto,
                    body,
                    make_excerpt(&body),
                    patch.status.as_deref().unwrap_or(&r.status),
                    patch.visibility.as_deref().unwrap_or(&r.visibility),
                    kind,
                    now,
                    recent,
                    id,
                    uid
                ],
            )?;
        if let Some(tags) = &patch.tags {
            self.set_tags(c, uid, id, tags)?;
        }
        self.reindex(c, id)?;
        self.must_get_note(c, uid, id)
    }

    pub fn save_knowledge(
        &self,
        conn: &mut Connection,
        uid: &str,
        input: KnowledgeInput,
    ) -> ApiResult<(Value, bool)> {
        let KnowledgeInput {
            target,
            version,
            key,
            space_id,
            parent_id,
            title,
            body_md,
            tags,
            refs,
        } = input;
        tx(conn, |c| {
            let invalid = || bad_request("知识文档参数无效");
            let conflict = || conflict("版本冲突：笔记已被其他端修改", "version_conflict");
            for (id, v) in &refs {
                let material = self
                    .row(c, uid, id)?
                    .filter(|n| {
                        n.status != "trash"
                            && (matches!(n.kind.as_str(), "memo" | "clip")
                                || n.kind == "doc" && n.status == "inbox")
                    })
                    .ok_or_else(|| not_found("笔记不存在"))?;
                if material.version != *v {
                    return Err(conflict());
                }
            }
            let (id, created) = if let Some(id) = target {
                let doc = self
                    .row(c, uid, &id)?
                    .filter(|n| n.kind == "doc" && n.status == "filed" && n.space_id.is_some())
                    .ok_or_else(|| not_found("笔记不存在"))?;
                if Some(doc.version) != version {
                    return Err(conflict());
                }
                self.patch_note_in(
                    c,
                    uid,
                    &id,
                    &PatchInput {
                        version: doc.version as f64,
                        title: Some(title),
                        body_md: Some(body_md),
                        tags,
                        ..Default::default()
                    },
                )?;
                (id, false)
            } else {
                let (doc, created) = self.create_note_in(
                    c,
                    uid,
                    &CreateNoteInput {
                        kind: "doc".into(),
                        status: Some("filed".into()),
                        space_id: space_id.clone(),
                        parent_id: parent_id.clone(),
                        title: Some(title.clone()),
                        body_md: Some(body_md.clone()),
                        tags: tags.clone(),
                        client_id: key.map(|k| format!("knowledge:{k}")),
                        ..Default::default()
                    },
                )?;
                let id = doc["id"].as_str().ok_or_else(invalid)?.to_owned();
                if !created {
                    let mut stmt = c.prepare(
                        "SELECT material_id,material_version FROM knowledge_sources WHERE doc_id=?",
                    )?;
                    let saved = stmt
                        .query_map([&id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                        .collect::<Result<std::collections::BTreeMap<_, _>, _>>()?;
                    if saved != refs
                        || doc["kind"] != "doc"
                        || doc["status"] != "filed"
                        || doc["title"] != title
                        || doc["body_md"] != body_md
                        || doc["space_id"] != json!(space_id)
                        || doc["parent_id"] != json!(parent_id)
                        || doc["tags"] != json!(tags.unwrap_or_default())
                    {
                        return Err(conflict());
                    }
                    return Ok((doc, false));
                }
                (id, true)
            };
            for (material, v) in refs {
                c.execute("INSERT INTO knowledge_sources(doc_id,material_id,material_version) VALUES(?,?,?)
             ON CONFLICT(doc_id,material_id) DO UPDATE SET material_version=excluded.material_version",rusqlite::params![id,material,v])?;
            }
            Ok((self.must_get_note(c, uid, &id)?, created))
        })
    }

    pub fn trash_note(&self, conn: &mut Connection, uid: &str, id: &str) -> ApiResult<Value> {
        tx(conn, |c| {
            if self.row(c, uid, id)?.is_none() {
                return Err(not_found("笔记不存在"));
            }
            c.execute(
                "UPDATE notes SET status = 'trash', updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?",
                params![now_iso(), id, uid],
            )?;
            self.must_get_note(c, uid, id)
        })
    }

    /// 彻底删除。子节点挂到被删节点的父节点下。返回不再被引用的附件 sha256，供调用方清理文件。
    pub fn purge_note(&self, conn: &mut Connection, uid: &str, id: &str) -> ApiResult<Vec<String>> {
        tx(conn, |c| {
            let Some(r) = self.row(c, uid, id)? else {
                return Err(not_found("笔记不存在"));
            };
            let now = now_iso();
            c.execute(
                "UPDATE notes SET parent_id = ?, updated_at = ?, version = version + 1 WHERE parent_id = ? AND user_id = ?",
                params![r.parent_id, now, id, uid],
            )?;
            let shas: Vec<String> = c
                .prepare(&format!(
                    "SELECT {} FROM attachments WHERE note_id = ? AND user_id = ?",
                    crate::attachments::COLS
                ))?
                .query_map(params![id, uid], crate::attachments::row_from)?
                .collect::<Result<Vec<_>, _>>()?
                .iter()
                .flat_map(|a| a.files())
                .collect();
            c.execute(
                "DELETE FROM attachments WHERE note_id = ? AND user_id = ?",
                params![id, uid],
            )?;
            c.execute("DELETE FROM notes_fts WHERE rowid = ?", [r.seq])?;
            c.execute(
                "DELETE FROM notes WHERE id = ? AND user_id = ?",
                params![id, uid],
            )?;
            // 磁盘文件按内容哈希跨用户共用：只有全库再无任何记录引用时才删除文件（这里故意不按用户过滤）
            crate::attachments::unused_files(c, shas)
        })
    }

    pub fn move_note(
        &self,
        conn: &mut Connection,
        uid: &str,
        id: &str,
        space_id: Option<String>,
        parent_id: Option<String>,
        sort_order: Option<f64>,
    ) -> ApiResult<Value> {
        tx(conn, |c| {
            let Some(r) = self.row(c, uid, id)? else {
                return Err(not_found("笔记不存在"));
            };
            self.check_placement(c, uid, space_id.as_deref(), parent_id.as_deref())?;
            if let Some(pid) = &parent_id {
                // 防成环：从新父节点向上走，不能遇到自己
                let mut cur: Option<String> = Some(pid.clone());
                let mut seen = std::collections::HashSet::new();
                while let Some(x) = cur {
                    if x == id {
                        return Err(bad_request_code("不能移动到自身或其子节点下", "move_cycle"));
                    }
                    if !seen.insert(x.clone()) {
                        break;
                    }
                    cur = c
                        .query_row(
                            "SELECT parent_id FROM notes WHERE id = ? AND user_id = ?",
                            params![&x, uid],
                            |row| row.get::<_, Option<String>>(0),
                        )
                        .optional()?
                        .flatten();
                }
            }
            let now = now_iso();
            let sort = match sort_order {
                Some(v) => v,
                None => self.next_sort_order(c, uid, space_id.as_deref(), parent_id.as_deref())?,
            };
            let status = if space_id.is_some() && r.status == "inbox" {
                "filed".to_string()
            } else {
                r.status.clone()
            };
            c.execute(
                "UPDATE notes SET space_id = ?, parent_id = ?, sort_order = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?",
                params![space_id, parent_id, sort, status, now, id, uid],
            )?;
            if space_id != r.space_id {
                // 子孙节点随之进入新知识库（只沿着本人的节点走）
                c.execute(
                    "WITH RECURSIVE d(id) AS (SELECT id FROM notes WHERE parent_id = ?1 AND user_id = ?4
                       UNION SELECT n.id FROM notes n JOIN d ON n.parent_id = d.id WHERE n.user_id = ?4)
             UPDATE notes SET space_id = ?2, updated_at = ?3, version = version + 1 WHERE user_id = ?4 AND id IN (SELECT id FROM d)",
                    params![id, space_id, now, uid],
                )?;
            }
            self.must_get_note(c, uid, id)
        })
    }

    pub fn add_usage(
        &self,
        conn: &mut Connection,
        uid: &str,
        id: &str,
        project: &str,
        reference: &str,
        by: &str,
    ) -> ApiResult<Value> {
        tx(conn, |c| {
            if self.row(c, uid, id)?.is_none() {
                return Err(not_found("笔记不存在"));
            }
            let at = now_iso();
            c.execute(
                "INSERT INTO usages (id, note_id, project, ref, by_name, at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![ulid(), id, project, reference, by, at, uid],
            )?;
            Ok(json!({ "project": project, "ref": reference, "by": by, "at": at }))
        })
    }

    /// 来源补全的状态写回。
    pub fn set_enrich_status(
        &self,
        c: &Connection,
        id: &str,
        status: &str,
        error: Option<&str>,
    ) -> ApiResult<()> {
        c.execute(
            "UPDATE sources SET enrich_status = ?, enrich_error = ? WHERE note_id = ?",
            params![status, error, id],
        )?;
        Ok(())
    }

    /// 补全结果写回。title 仅在标题为系统推导时覆盖。
    pub fn apply_enrich_result(
        &self,
        conn: &mut Connection,
        id: &str,
        url: Option<&str>,
        meta: &Map<String, Value>,
    ) -> ApiResult<()> {
        tx(conn, |c| {
            let Some(r) = self.row_unscoped(c, id)? else {
                return Ok(());
            };
            let Some(s) = self.get_source_row(c, id)? else {
                return Ok(());
            };
            let mut merged = match parse_meta(s.meta.as_deref()) {
                Value::Object(m) => m,
                _ => Map::new(),
            };
            // 浏览器扩展提交的元数据（provided_by = clipper）比服务端抓到的更准：只补缺的键
            let client_first = merged.get("provided_by").and_then(Value::as_str) == Some("clipper");
            for (k, v) in meta {
                if client_first && merged.contains_key(k) {
                    continue;
                }
                merged.insert(k.clone(), v.clone());
            }
            // 跳转后的地址同样做规范化（微信文章去掉跟踪参数），保证与其他入口去重一致
            let url = url.map(|u| crate::share::canonical_url(u).unwrap_or_else(|| u.to_string()));
            c.execute(
                "UPDATE sources SET url = COALESCE(?, url), meta = ?, enrich_status = 'done', enrich_error = NULL WHERE note_id = ?",
                params![url, Value::Object(merged.clone()).to_string(), id],
            )?;
            let meta_title = merged
                .get("title")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty());
            let new_title = match meta_title {
                Some(t) if r.title_auto != 0 => truncate(js_trim(t), 200),
                _ => r.title.clone(),
            };
            let new_auto = if new_title != r.title {
                0
            } else {
                r.title_auto
            };
            c.execute(
                "UPDATE notes SET title = ?, title_auto = ?, updated_at = ?, version = version + 1 WHERE id = ?",
                params![new_title, new_auto, now_iso(), id],
            )?;
            self.reindex(c, id)
        })
    }

    pub fn pending_enrich_ids(&self, c: &Connection) -> ApiResult<Vec<String>> {
        Ok(
            c.prepare("SELECT note_id FROM sources WHERE enrich_status = 'pending'")?
                .query_map([], |r| r.get(0))?
                .collect::<Result<_, _>>()?,
        )
    }

    // ---------- 知识库 ----------

    const SPACE_SELECT: &'static str = "SELECT sp.id, sp.name, sp.description, sp.icon, sp.sort_order, sp.created_at, sp.updated_at,
               (SELECT COUNT(*) FROM notes n WHERE n.space_id = sp.id AND n.user_id = sp.user_id AND n.status != 'trash' AND n.kind != 'folder') AS note_count,
               (SELECT COUNT(*) FROM notes n WHERE n.space_id = sp.id AND n.user_id = sp.user_id AND n.status = 'filed' AND n.kind = 'doc') AS document_count
         FROM spaces sp WHERE sp.user_id = ?";

    fn space_json(r: &Row) -> rusqlite::Result<Value> {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "name": r.get::<_, String>(1)?,
            "description": r.get::<_, String>(2)?,
            "icon": r.get::<_, Option<String>>(3)?,
            "sort_order": num_value(r.get::<_, f64>(4)?),
            "created_at": r.get::<_, String>(5)?,
            "updated_at": r.get::<_, String>(6)?,
            "note_count": r.get::<_, i64>(7)?,
            "document_count": r.get::<_, i64>(8)?,
        }))
    }

    /// 知识库图库：该库所有笔记（不含回收站）里可显示的图片，按上传时间倒序分页。
    pub fn space_images(
        &self,
        c: &Connection,
        uid: &str,
        space_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> ApiResult<Value> {
        if !c
            .query_row(
                "SELECT 1 FROM spaces WHERE id = ? AND user_id = ?",
                params![space_id, uid],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(not_found("知识库不存在"));
        }
        let (after_at, after_id) = match cursor {
            Some(cur) => {
                let v = decode_cursor(cur)?;
                match (
                    v.get(0).and_then(Value::as_str),
                    v.get(1).and_then(Value::as_str),
                ) {
                    (Some(a), Some(b)) => (a.to_string(), b.to_string()),
                    _ => return Err(bad_request("cursor 无效")),
                }
            }
            None => ("\u{10ffff}".to_string(), String::new()),
        };
        let mut st = c.prepare(&format!(
            "SELECT {}, n.title FROM attachments a JOIN notes n ON n.id = a.note_id AND n.user_id = a.user_id
             WHERE a.user_id = ? AND n.space_id = ? AND n.status != 'trash' AND a.media_state = 'ready'
               AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))
             ORDER BY a.created_at DESC, a.id DESC LIMIT ?",
            crate::attachments::COLS
                .split(", ")
                .map(|c| format!("a.{c}"))
                .collect::<Vec<_>>()
                .join(", ")
        ))?;
        let rows = st
            .query_map(
                params![uid, space_id, after_at, after_at, after_id, limit + 1],
                |r| Ok((crate::attachments::row_from(r)?, r.get::<_, String>(16)?)),
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let page: Vec<_> = rows.iter().take(limit as usize).collect();
        let items: Vec<Value> = page
            .iter()
            .map(|(a, title)| {
                let mut v = a.to_json(&(self.attachment_url)(uid, &a.id));
                v["note_id"] = json!(a.note_id);
                v["note_title"] = json!(title);
                v["created_at"] = json!(a.created_at);
                v
            })
            .collect();
        let next = match page.last() {
            Some((a, _)) if rows.len() as i64 > limit => {
                json!(encode_cursor(&json!([a.created_at, a.id])))
            }
            _ => Value::Null,
        };
        Ok(json!({ "items": items, "next_cursor": next }))
    }

    pub fn list_spaces(&self, c: &Connection, uid: &str) -> ApiResult<Vec<Value>> {
        let mut st = c.prepare(&format!(
            "{} ORDER BY sp.sort_order, sp.created_at",
            Self::SPACE_SELECT
        ))?;
        let rows = st.query_map([uid], Self::space_json)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn get_space(&self, c: &Connection, uid: &str, id: &str) -> ApiResult<Value> {
        c.query_row(
            &format!("{} AND sp.id = ?", Self::SPACE_SELECT),
            params![uid, id],
            Self::space_json,
        )
        .optional()?
        .ok_or_else(|| not_found("知识库不存在"))
    }

    pub fn find_space_by_name(
        &self,
        c: &Connection,
        uid: &str,
        name: &str,
    ) -> ApiResult<Option<Value>> {
        Ok(self
            .list_spaces(c, uid)?
            .into_iter()
            .find(|s| s["name"] == name))
    }

    pub fn create_space(
        &self,
        c: &Connection,
        uid: &str,
        name: &str,
        description: &str,
        icon: Option<&str>,
    ) -> ApiResult<Value> {
        let now = now_iso();
        let id = ulid();
        let m: Option<f64> = c.query_row(
            "SELECT MAX(sort_order) AS m FROM spaces WHERE user_id = ?",
            [uid],
            |r| r.get(0),
        )?;
        c.execute(
            "INSERT INTO spaces (id, user_id, name, description, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![id, uid, name, description, icon, m.unwrap_or(0.0) + 1.0, now, now],
        )?;
        self.get_space(c, uid, &id)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_space(
        &self,
        c: &Connection,
        uid: &str,
        id: &str,
        name: Option<&str>,
        description: Option<&str>,
        icon: Option<Option<String>>,
        sort_order: Option<f64>,
    ) -> ApiResult<Value> {
        type SpaceRow = (String, String, Option<String>, f64);
        let s: Option<SpaceRow> = c
            .query_row(
                "SELECT name, description, icon, sort_order FROM spaces WHERE id = ? AND user_id = ?",
                params![id, uid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((old_name, old_desc, old_icon, old_sort)) = s else {
            return Err(not_found("知识库不存在"));
        };
        c.execute(
            "UPDATE spaces SET name = ?, description = ?, icon = ?, sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            params![
                name.unwrap_or(&old_name),
                description.unwrap_or(&old_desc),
                match icon {
                    Some(v) => v,
                    None => old_icon,
                },
                sort_order.unwrap_or(old_sort),
                now_iso(),
                id,
                uid
            ],
        )?;
        self.get_space(c, uid, id)
    }

    /// 只能删除空知识库（不含回收站以外的任何节点）；回收站里的笔记会被移出该知识库。
    pub fn delete_space(&self, conn: &mut Connection, uid: &str, id: &str) -> ApiResult<()> {
        tx(conn, |c| {
            if !self.space_exists(c, uid, id)? {
                return Err(not_found("知识库不存在"));
            }
            let n: i64 = c.query_row(
                "SELECT COUNT(*) AS c FROM notes WHERE space_id = ? AND user_id = ? AND status != 'trash'",
                params![id, uid],
                |r| r.get(0),
            )?;
            if n > 0 {
                return Err(conflict(
                    format!("知识库不为空（还有 {n} 个节点）"),
                    "space_not_empty",
                ));
            }
            c.execute(
                "UPDATE notes SET space_id = NULL, parent_id = NULL, updated_at = ?, version = version + 1 WHERE space_id = ? AND user_id = ?",
                params![now_iso(), id, uid],
            )?;
            c.execute(
                "DELETE FROM spaces WHERE id = ? AND user_id = ?",
                params![id, uid],
            )?;
            Ok(())
        })
    }

    pub fn tree(&self, c: &Connection, uid: &str, space_id: &str) -> ApiResult<Value> {
        if !self.space_exists(c, uid, space_id)? {
            return Err(not_found("知识库不存在"));
        }
        type TreeRow = (String, String, String, Option<String>, f64, String, String);
        let rows: Vec<TreeRow> = c
            .prepare(
                "SELECT id, title, kind, parent_id, sort_order, status,
                    CASE WHEN kind='doc' AND status='filed' THEN substr(excerpt, 1, 120) ELSE '' END
             FROM notes WHERE space_id = ? AND user_id = ? AND status != 'trash' ORDER BY sort_order, created_at, id",
            )?
            .query_map(params![space_id, uid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))?
            .collect::<Result<_, _>>()?;
        // 父节点在回收站或不存在时，提升到顶层显示
        let present: std::collections::HashSet<&str> = rows.iter().map(|r| r.0.as_str()).collect();
        let mut children: HashMap<&str, Vec<usize>> = HashMap::new();
        let mut roots = Vec::new();
        for (i, r) in rows.iter().enumerate() {
            match r.3.as_deref() {
                Some(p) if present.contains(p) => children.entry(p).or_default().push(i),
                _ => roots.push(i),
            }
        }
        fn build(
            i: usize,
            rows: &[TreeRow],
            children: &HashMap<&str, Vec<usize>>,
            depth: usize,
        ) -> Value {
            let r = &rows[i];
            // 数据里若已有环（正常写入不会产生），限制深度避免无限递归
            let kids: Vec<Value> = if depth > 1000 {
                vec![]
            } else {
                children
                    .get(r.0.as_str())
                    .map(|v| {
                        v.iter()
                            .map(|&k| build(k, rows, children, depth + 1))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let mut node = json!({ "id": r.0, "title": r.1, "kind": r.2, "sort_order": num_value(r.4), "children": kids });
            if r.2 == "doc" {
                node["status"] = json!(r.5);
                node["excerpt"] = json!(r.6);
            }
            node
        }
        Ok(Value::Array(
            roots
                .into_iter()
                .map(|i| build(i, &rows, &children, 0))
                .collect(),
        ))
    }

    /// 批量调整同级节点顺序：按 ids 的顺序把 sort_order 设为 1、2、3……
    /// 只改 sort_order，不改 version、updated_at 和 status。ids 必须都是 parent_id 下的直接子节点。
    pub fn reorder(
        &self,
        conn: &mut Connection,
        uid: &str,
        space_id: &str,
        parent_id: Option<&str>,
        ids: &[String],
    ) -> ApiResult<Value> {
        tx(conn, |c| {
            if !self.space_exists(c, uid, space_id)? {
                return Err(not_found("知识库不存在"));
            }
            if let Some(pid) = parent_id {
                match self.row(c, uid, pid)? {
                    Some(p) if p.space_id.as_deref() == Some(space_id) => {}
                    _ => {
                        return Err(bad_request_code(
                            "parent_id 不是该知识库中的节点",
                            "invalid_parent",
                        ));
                    }
                }
            }
            let mut seen = std::collections::HashSet::new();
            for id in ids {
                if !seen.insert(id.as_str()) {
                    return Err(bad_request_code(
                        format!("ids 中有重复的节点 {id}"),
                        "invalid_reorder",
                    ));
                }
                let ok = match self.row(c, uid, id)? {
                    Some(r) => {
                        r.space_id.as_deref() == Some(space_id)
                            && r.parent_id.as_deref() == parent_id
                    }
                    None => false,
                };
                if !ok {
                    return Err(bad_request_code(
                        format!("{id} 不是该父节点下的直接子节点"),
                        "invalid_reorder",
                    ));
                }
            }
            let mut up =
                c.prepare("UPDATE notes SET sort_order = ? WHERE id = ? AND user_id = ?")?;
            for (i, id) in ids.iter().enumerate() {
                up.execute(params![(i + 1) as f64, id, uid])?;
            }
            drop(up);
            self.tree(c, uid, space_id)
        })
    }

    pub fn list_tags(&self, c: &Connection, uid: &str) -> ApiResult<Value> {
        let mut st = c.prepare(
            "SELECT t.tag AS name, COUNT(*) AS count FROM note_tags t JOIN notes n ON n.id = t.note_id
         WHERE t.user_id = ?1 AND n.user_id = ?1 AND n.status != 'trash' GROUP BY t.tag ORDER BY count DESC, name",
        )?;
        let rows = st.query_map([uid], |r| {
            Ok(json!({ "name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)? }))
        })?;
        Ok(Value::Array(rows.collect::<Result<_, _>>()?))
    }
}
