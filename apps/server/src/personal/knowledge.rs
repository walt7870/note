//! Read-only, owner-scoped catalog. Never return object keys or signed download URLs.
use super::*;
use crate::app::{parse_query, q_first};
use axum::extract::RawQuery;

const PAGE: usize = 200;

// Keep the visibility rules identical for pagination, live checks and document reads.
const CATALOG: &str = "
 SELECT 'n' AS kind_key, id AS object_id, title, updated_at, version AS revision, id AS parent
 FROM notes WHERE user_id=?1 AND status!='trash' AND kind!='folder'
 UNION ALL
 SELECT 'a', a.id, a.name, a.created_at, 0, n.id
 FROM attachments a JOIN notes n ON n.id=a.note_id AND n.user_id=a.user_id
 WHERE a.user_id=?1 AND n.status!='trash'
 UNION ALL
 SELECT 'f', id, name, updated_at, 0, id
 FROM files WHERE user_id=?1 AND kind='file' AND status='ready'";

pub async fn catalog(
    State(st): State<St>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let query = parse_query(raw.as_deref());
    let after = q_first(&query, "after").unwrap_or_default().to_owned();
    let key = q_first(&query, "id").map(str::to_owned);
    let read = q_first(&query, "content") == Some("1") && key.is_some();
    let owner = uid.clone();
    let (mut items, file) = st
        .db
        .run(move |c| {
            let (comparison, cursor) = match key {
                Some(key) => ("=", key),
                None => (">", after),
            };
            let (kind, id) = cursor.split_once(':').unwrap_or_default();
            let sql = format!(
                "SELECT * FROM ({CATALOG}) WHERE (kind_key, object_id) {comparison} (?2, ?3)
             ORDER BY kind_key, object_id LIMIT {}",
                PAGE + 1
            );
            let mut stmt = c.prepare_cached(&sql)?;
            let mut rows = stmt.query([uid.as_str(), kind, id])?;
            let mut items = Vec::new();
            let mut file = None;
            while let Some(row) = rows.next()? {
                let kind: String = row.get(0)?;
                let id: String = row.get(1)?;
                let title: String = row.get(2)?;
                let updated: String = row.get(3)?;
                let revision: i64 = row.get(4)?;
                let parent: String = row.get(5)?;
                let version =
                    crate::auth::sha256_hex(&format!("{updated}\0{revision}\0{parent}\0{title}"));
                let mut item = json!({"id":format!("{kind}:{id}"), "version":version});
                if read {
                    let path = if kind == "f" {
                        file = get_file(c, &uid, &parent)?;
                        format!("#/files?file={parent}")
                    } else {
                        format!("#/recent/{parent}")
                    };
                    let text = if kind == "n" {
                        c.query_row(
                            "SELECT body_md FROM notes WHERE user_id=? AND id=? AND status!='trash'",
                            [&uid, &parent],
                            |r| r.get::<_, String>(0),
                        )?
                    } else {
                        String::new()
                    };
                    item["document"] = json!({
                        "title": title, "path": path, "text": text,
                        "updated": crate::jsutil::parse_iso_ms(&updated).unwrap_or_default()
                    });
                }
                items.push(item);
            }
            Ok((items, file))
        })
        .await?;
    if let Some(f) = file
        && f.mime.as_deref().is_some_and(crate::files::is_text)
    {
        let content = crate::files::read_text(&st, &f, 512 * 1024).await?;
        items[0]["document"]["text"] = content["text"].clone();
    }
    let more = items.len() > PAGE;
    items.truncate(PAGE);
    Ok(private(json!({"owner":owner,"items":items,"more":more})))
}
