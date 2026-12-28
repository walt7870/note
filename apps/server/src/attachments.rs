//! 附件：只收图片（按文件头魔数判断），单个最大 20 MB、每条笔记最多 50 张，按 SHA-256 去重存放在 数据目录/attachments/。
//! 上传后在子进程里处理（见 media.rs）：对外显示的文件去掉定位信息，另存原图、缩略图和预览图，都按内容哈希存放。
//! 访问地址带短期签名（HMAC-SHA256），便于 `<img>` 直接引用。
//!
//! 多用户：磁盘文件按内容哈希跨用户共用，但附件记录（attachments 行）按用户区分，
//! 签名里包含记录所属用户的 id；不带签名的请求只能读到令牌所属用户自己的记录。

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, KeyInit, Mac};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use subtle::ConstantTimeEq;

use crate::errors::ApiResult;
use crate::jsutil::{js_num_to_string, js_number, now_ms, truncate};

pub const MAX_ATTACHMENT_BYTES: usize = 20 * 1024 * 1024;
/// 每条笔记最多挂多少张图
pub const MAX_PER_NOTE: i64 = 50;
/// 签名有效期（秒）。Note 每次读取都会重新签发。
pub const SIGNATURE_TTL_SECONDS: i64 = 7 * 24 * 3600;

/// 按魔数识别图片类型；不是支持的图片返回 None。不接受 SVG（可内嵌脚本）。
pub fn detect_image_mime(b: &[u8]) -> Option<&'static str> {
    let ascii = |start: usize, len: usize| -> &[u8] {
        b.get(start..(start + len).min(b.len())).unwrap_or(&[])
    };
    if b.len() >= 3 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff {
        return Some("image/jpeg");
    }
    if b.len() >= 8 && b[0] == 0x89 && ascii(1, 3) == b"PNG" && b[4..8] == [0x0d, 0x0a, 0x1a, 0x0a]
    {
        return Some("image/png");
    }
    if b.len() >= 6 && (ascii(0, 6) == b"GIF87a" || ascii(0, 6) == b"GIF89a") {
        return Some("image/gif");
    }
    if b.len() >= 12 && ascii(0, 4) == b"RIFF" && ascii(8, 4) == b"WEBP" {
        return Some("image/webp");
    }
    if b.len() >= 12 && ascii(4, 4) == b"ftyp" {
        let brand = ascii(8, 4);
        if brand == b"avif" || brand == b"avis" {
            return Some("image/avif");
        }
        if [
            b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1",
        ]
        .iter()
        .any(|x| brand == *x)
        {
            return Some("image/heic");
        }
    }
    if b.len() >= 2 && ascii(0, 2) == b"BM" {
        return Some("image/bmp");
    }
    None
}

pub fn attachment_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("attachments")
}

pub fn attachment_path(data_dir: &Path, sha256: &str) -> PathBuf {
    attachment_dir(data_dir)
        .join(sha256.get(..2).unwrap_or("00"))
        .join(sha256)
}

#[derive(Debug, Clone, Default)]
pub struct AttachmentRow {
    pub id: String,
    pub note_id: Option<String>,
    /// 对外显示的文件（ready 时已去定位；original_only/pending 时就是原图）
    pub sha256: String,
    pub mime: String,
    pub name: String,
    pub size: i64,
    pub created_at: String,
    pub user_id: Option<String>,
    /// 原图（与显示文件不同时才有）
    pub orig_sha256: Option<String>,
    pub orig_mime: Option<String>,
    pub orig_size: Option<i64>,
    pub thumb_sha256: Option<String>,
    pub preview_sha256: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    /// pending / ready / original_only
    pub media_state: String,
}

impl AttachmentRow {
    /// 用户上传的原始内容的哈希（去重、配额都按它算）
    pub fn original_sha(&self) -> &str {
        self.orig_sha256.as_deref().unwrap_or(&self.sha256)
    }
    pub fn original_mime(&self) -> &str {
        self.orig_mime.as_deref().unwrap_or(&self.mime)
    }
    pub fn original_size(&self) -> i64 {
        self.orig_size.unwrap_or(self.size)
    }
    /// 这条记录用到的全部文件
    pub fn files(&self) -> Vec<String> {
        [
            Some(&self.sha256),
            self.orig_sha256.as_ref(),
            self.thumb_sha256.as_ref(),
            self.preview_sha256.as_ref(),
        ]
        .into_iter()
        .flatten()
        .cloned()
        .collect()
    }
    /// 接口里的附件描述。`url` 是带签名的显示地址；缩略图、预览图在它后面加 `&v=`。
    pub fn to_json(&self, url: &str) -> serde_json::Value {
        let ready = self.media_state == "ready";
        let variant = |has: bool, v: &str| -> serde_json::Value {
            if !ready {
                serde_json::Value::Null
            } else if has {
                format!("{url}&v={v}").into()
            } else {
                url.into()
            }
        };
        serde_json::json!({
            "id": self.id,
            "url": url,
            "mime": self.mime,
            "name": self.name,
            "size": self.original_size(),
            "width": self.width,
            "height": self.height,
            "state": self.media_state,
            "thumb_url": variant(self.thumb_sha256.is_some(), "thumb"),
            "preview_url": variant(self.preview_sha256.is_some(), "preview"),
            "original_mime": self.original_mime(),
        })
    }
}

pub fn row_from(r: &rusqlite::Row) -> rusqlite::Result<AttachmentRow> {
    Ok(AttachmentRow {
        id: r.get(0)?,
        note_id: r.get(1)?,
        sha256: r.get(2)?,
        mime: r.get(3)?,
        name: r.get(4)?,
        size: r.get(5)?,
        created_at: r.get(6)?,
        user_id: r.get(7)?,
        orig_sha256: r.get(8)?,
        orig_mime: r.get(9)?,
        orig_size: r.get(10)?,
        thumb_sha256: r.get(11)?,
        preview_sha256: r.get(12)?,
        width: r.get(13)?,
        height: r.get(14)?,
        media_state: r.get(15)?,
    })
}

pub const COLS: &str = "id, note_id, sha256, mime, name, size, created_at, user_id, orig_sha256, orig_mime, orig_size, thumb_sha256, preview_sha256, width, height, media_state";

pub fn sanitize_name(name: Option<&str>, mime: &str) -> String {
    let base: String = name
        .unwrap_or("")
        .chars()
        .map(|c| {
            if matches!(
                c,
                '\\' | '/' | '\u{0}'..='\u{1f}' | '"' | '<' | '>' | '|' | ':' | '*' | '?'
            ) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let base = crate::jsutil::js_trim(&base);
    let fallback = format!("image.{}", mime.split('/').nth(1).unwrap_or("bin"));
    truncate(if base.is_empty() { &fallback } else { base }, 200)
}

pub fn sha256_hex(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// 把文件写到按哈希命名的位置（已存在则跳过），先写临时文件再改名。
pub fn store_file(data_dir: &Path, sha: &str, data: &[u8]) -> std::io::Result<()> {
    let file = attachment_path(data_dir, sha);
    if file.exists() {
        return Ok(());
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_file_name(format!(
        "{sha}.{}.{}.tmp",
        std::process::id(),
        crate::ulid::ulid()
    ));
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, &file)
}

/// 同一用户、同一原图、挂在同一笔记（或都未挂）的已有记录。
pub fn find_existing(
    c: &Connection,
    uid: &str,
    orig_sha: &str,
    note_id: Option<&str>,
) -> ApiResult<Option<AttachmentRow>> {
    Ok(c.query_row(
        &format!(
            "SELECT {COLS} FROM attachments WHERE user_id = ? AND coalesce(orig_sha256, sha256) = ? AND note_id IS ? LIMIT 1"
        ),
        params![uid, orig_sha, note_id],
        row_from,
    )
    .optional()?)
}

/// 任何用户已经处理好的同一原图（可直接复用处理结果，不再解码）。
pub fn find_processed(c: &Connection, orig_sha: &str) -> ApiResult<Option<AttachmentRow>> {
    Ok(c.query_row(
        &format!(
            "SELECT {COLS} FROM attachments WHERE coalesce(orig_sha256, sha256) = ? AND media_state = 'ready' LIMIT 1"
        ),
        [orig_sha],
        row_from,
    )
    .optional()?)
}

/// 用户已用的图片空间：按原图去重后的原图大小之和（缩略图、预览图、去定位副本不计）。
pub fn storage_used(c: &Connection, uid: &str) -> ApiResult<(i64, i64)> {
    Ok(c.query_row(
        "SELECT coalesce(sum(sz), 0), count(*) FROM (
           SELECT max(coalesce(orig_size, size)) AS sz FROM attachments WHERE user_id = ?
           GROUP BY coalesce(orig_sha256, sha256))",
        [uid],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// 用户的图片空间上限：管理员单独设置过的值，否则为默认值。
pub fn storage_quota(c: &Connection, uid: &str, default: i64) -> ApiResult<i64> {
    let v: Option<i64> = c
        .query_row("SELECT storage_quota FROM users WHERE id = ?", [uid], |r| {
            r.get(0)
        })
        .optional()?
        .flatten();
    Ok(v.unwrap_or(default))
}

pub fn count_for_note(c: &Connection, uid: &str, note_id: &str) -> ApiResult<i64> {
    Ok(c.query_row(
        "SELECT count(*) FROM attachments WHERE user_id = ? AND note_id = ?",
        params![uid, note_id],
        |r| r.get(0),
    )?)
}

pub fn insert_attachment(c: &Connection, a: &AttachmentRow) -> ApiResult<()> {
    c.execute(
        &format!("INSERT INTO attachments ({COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
        params![
            a.id, a.note_id, a.sha256, a.mime, a.name, a.size, a.created_at, a.user_id,
            a.orig_sha256, a.orig_mime, a.orig_size, a.thumb_sha256, a.preview_sha256,
            a.width, a.height, a.media_state
        ],
    )?;
    Ok(())
}

/// 把处理结果写回已有记录（后台补处理旧附件用）。
pub fn update_media(c: &Connection, a: &AttachmentRow) -> ApiResult<()> {
    c.execute(
        "UPDATE attachments SET sha256 = ?, mime = ?, size = ?, orig_sha256 = ?, orig_mime = ?, orig_size = ?,
           thumb_sha256 = ?, preview_sha256 = ?, width = ?, height = ?, media_state = ? WHERE id = ?",
        params![
            a.sha256, a.mime, a.size, a.orig_sha256, a.orig_mime, a.orig_size, a.thumb_sha256,
            a.preview_sha256, a.width, a.height, a.media_state, a.id
        ],
    )?;
    Ok(())
}

/// 全库是否还有记录用到这个文件（任何用户、任何一列）。
pub fn file_in_use(c: &Connection, sha: &str) -> ApiResult<bool> {
    Ok(c
        .query_row(
            "SELECT 1 FROM attachments WHERE sha256 = ?1 OR orig_sha256 = ?1 OR thumb_sha256 = ?1 OR preview_sha256 = ?1 LIMIT 1",
            [sha],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// 从候选文件里挑出已不再被任何记录引用的（调用方随后删除磁盘文件）。
pub fn unused_files(c: &Connection, mut shas: Vec<String>) -> ApiResult<Vec<String>> {
    shas.sort();
    shas.dedup();
    let mut out = Vec::new();
    for sha in shas {
        if !file_in_use(c, &sha)? {
            out.push(sha);
        }
    }
    Ok(out)
}

/// 当前用户的附件记录；别人的返回 None。
pub fn get_attachment(c: &Connection, uid: &str, id: &str) -> ApiResult<Option<AttachmentRow>> {
    Ok(c.query_row(
        &format!("SELECT {COLS} FROM attachments WHERE id = ? AND user_id = ?"),
        params![id, uid],
        row_from,
    )
    .optional()?)
}

/// 不分用户取记录，只用于校验签名（签名里含所属用户 id，校验通过才返回文件）。
pub fn get_attachment_unscoped(c: &Connection, id: &str) -> ApiResult<Option<AttachmentRow>> {
    Ok(c.query_row(
        &format!("SELECT {COLS} FROM attachments WHERE id = ?"),
        [id],
        row_from,
    )
    .optional()?)
}

/// 删除不再被任何记录引用的文件。
pub fn remove_files(data_dir: &Path, shas: &[String]) {
    for sha in shas {
        let _ = std::fs::remove_file(attachment_path(data_dir, sha));
    }
}

type HmacSha256 = Hmac<Sha256>;

/// 签名内容：`<用户 id>.<附件 id>.<过期时间>`（用户 id 为空表示尚未认领的旧附件）。
fn hmac(secret: &str, uid: &str, id: &str, exp: &str) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC 接受任意长度密钥");
    mac.update(format!("{uid}.{id}.{exp}").as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

/// 签名：有效期按小时取整，同一小时内签出的地址相同，便于浏览器缓存。返回 (exp, sig)。
pub fn sign_attachment_at(secret: &str, uid: &str, id: &str, now_ms: i64) -> (i64, String) {
    sign_attachment_ttl_at(secret, uid, id, now_ms, SIGNATURE_TTL_SECONDS)
}

/// 指定有效期（秒）的签名；到期时间向上取整到整点，便于浏览器缓存。
pub fn sign_attachment_ttl_at(
    secret: &str,
    uid: &str,
    id: &str,
    now_ms: i64,
    ttl_seconds: i64,
) -> (i64, String) {
    let exp = ((now_ms as f64 / 1000.0 + ttl_seconds as f64) / 3600.0).ceil() as i64 * 3600;
    (exp, hmac(secret, uid, id, &exp.to_string()))
}

pub fn sign_attachment_ttl(secret: &str, uid: &str, id: &str, ttl_seconds: i64) -> (i64, String) {
    sign_attachment_ttl_at(secret, uid, id, now_ms(), ttl_seconds)
}

pub(crate) fn sign_until(secret: &str, uid: &str, id: &str, expires: i64) -> String {
    hmac(secret, uid, id, &expires.to_string())
}

pub fn sign_attachment(secret: &str, uid: &str, id: &str) -> (i64, String) {
    sign_attachment_at(secret, uid, id, now_ms())
}

pub fn verify_attachment_sig(
    secret: &str,
    uid: &str,
    id: &str,
    exp: Option<&str>,
    sig: Option<&str>,
) -> bool {
    let (Some(exp), Some(sig)) = (exp, sig) else {
        return false;
    };
    if exp.is_empty() || sig.is_empty() {
        return false;
    }
    let e = js_number(exp);
    if !(e.is_finite() && e.fract() == 0.0) || e * 1000.0 < now_ms() as f64 {
        return false;
    }
    let expected = hmac(secret, uid, id, &js_num_to_string(e));
    expected.len() == sig.len() && bool::from(expected.as_bytes().ct_eq(sig.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub const PNG_HEX: &str = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a3d1b3b30000000049454e44ae426082";

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn magic_numbers() {
        assert_eq!(detect_image_mime(&hex(PNG_HEX)), Some("image/png"));
        assert_eq!(
            detect_image_mime(&[0xff, 0xd8, 0xff, 0xe0, 0, 0]),
            Some("image/jpeg")
        );
        assert_eq!(detect_image_mime(b"GIF89a......"), Some("image/gif"));
        assert_eq!(
            detect_image_mime(b"RIFF\0\0\0\0WEBPVP8 "),
            Some("image/webp")
        );
        assert_eq!(
            detect_image_mime(b"\0\0\0\x18ftypheic\0\0\0\0"),
            Some("image/heic")
        );
        assert_eq!(
            detect_image_mime(b"\0\0\0\x18ftypavif\0\0\0\0"),
            Some("image/avif")
        );
        assert_eq!(detect_image_mime(b"BM\0\0"), Some("image/bmp"));
        assert_eq!(
            detect_image_mime(b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
            None
        );
        assert_eq!(detect_image_mime(b"%PDF-1.7"), None);
        assert_eq!(detect_image_mime(b"\0\0\0\x18ftypmp42\0\0\0\0"), None);
    }

    #[test]
    fn signatures() {
        let (exp, sig) = sign_attachment("s", "U", "ID");
        assert_eq!(exp % 3600, 0);
        assert!(verify_attachment_sig(
            "s",
            "U",
            "ID",
            Some(&exp.to_string()),
            Some(&sig)
        ));
        // 换一个用户，签名不成立
        assert!(!verify_attachment_sig(
            "s",
            "U2",
            "ID",
            Some(&exp.to_string()),
            Some(&sig)
        ));
        assert!(!verify_attachment_sig(
            "s",
            "U",
            "ID2",
            Some(&exp.to_string()),
            Some(&sig)
        ));
        assert!(!verify_attachment_sig(
            "other",
            "U",
            "ID",
            Some(&exp.to_string()),
            Some(&sig)
        ));
        assert!(!verify_attachment_sig(
            "s",
            "U",
            "ID",
            Some("1000"),
            Some(&sig)
        ));
        assert!(!verify_attachment_sig("s", "U", "ID", None, Some(&sig)));
        // 过期的签名
        let (old, old_sig) = sign_attachment_at("s", "U", "ID", 0);
        assert!(!verify_attachment_sig(
            "s",
            "U",
            "ID",
            Some(&old.to_string()),
            Some(&old_sig)
        ));
        assert_eq!(sanitize_name(Some("a/b:c?.png"), "image/png"), "a_b_c_.png");
        assert_eq!(sanitize_name(Some("  "), "image/png"), "image.png");
    }
}
