//! 密钥箱加密（docs/PLAN-sharing-vault.md）：XChaCha20-Poly1305，密钥放在独立文件里（不随数据库备份）。
//!
//! 密文格式：`[版本 1 字节][nonce 24 字节][密文 + 标签]`；AAD 为调用方给的上下文（如 `vault:<id>:secret`），
//! 把密文绑定到具体条目和字段，挪到别处解不开。
//!
//! 启动规则：
//! - 密钥文件存在：用库里的校验值（settings `vault.key_check`）确认是同一把钥匙，不符拒绝启动；
//! - 密钥文件不存在：库里已有任何密文时拒绝启动（绝不重新生成，否则旧数据永远解不开）；
//!   否则生成新密钥（权限 600）。线上放在数据目录之外（NOTE_VAULT_KEY_FILE），需另行备份。

use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rusqlite::{Connection, OptionalExtension, params};

const VERSION: u8 = 1;
const NONCE_LEN: usize = 24;
const CHECK_KEY: &str = "vault.key_check";
const CHECK_AAD: &str = "vault:key-check";
const CHECK_TEXT: &[u8] = b"note-vault-key-ok";

pub struct VaultKey {
    cipher: XChaCha20Poly1305,
}

impl std::fmt::Debug for VaultKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("VaultKey(..)")
    }
}

impl VaultKey {
    pub fn from_bytes(key: &[u8; 32]) -> Self {
        VaultKey {
            cipher: XChaCha20Poly1305::new(key.into()),
        }
    }

    pub fn encrypt(&self, aad: &str, plain: &[u8]) -> Vec<u8> {
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).expect("系统随机数不可用");
        let ct = self
            .cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: plain,
                    aad: aad.as_bytes(),
                },
            )
            .expect("加密失败");
        let mut out = Vec::with_capacity(1 + NONCE_LEN + ct.len());
        out.push(VERSION);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        out
    }

    /// 解密失败（钥匙不对、数据损坏、AAD 不符）返回 None。
    pub fn decrypt(&self, aad: &str, data: &[u8]) -> Option<Vec<u8>> {
        if data.len() < 1 + NONCE_LEN + 16 || data[0] != VERSION {
            return None;
        }
        self.cipher
            .decrypt(
                XNonce::from_slice(&data[1..1 + NONCE_LEN]),
                Payload {
                    msg: &data[1 + NONCE_LEN..],
                    aad: aad.as_bytes(),
                },
            )
            .ok()
    }

    pub fn encrypt_str(&self, aad: &str, plain: &str) -> Vec<u8> {
        self.encrypt(aad, plain.as_bytes())
    }

    pub fn decrypt_str(&self, aad: &str, data: &[u8]) -> Option<String> {
        self.decrypt(aad, data)
            .and_then(|v| String::from_utf8(v).ok())
    }
}

/// 生成一个新密钥文件（`note-server vault-keygen <路径>` 与首次启动用）。已存在时报错，不覆盖。
pub fn generate_key_file(path: &Path) -> Result<(), String> {
    if path.exists() {
        return Err(format!("{} 已存在，不覆盖", path.display()));
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| e.to_string())?;
    let text = format!("{}\n", URL_SAFE_NO_PAD.encode(key));
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
        .and_then(|mut f| f.write_all(text.as_bytes()))
        .map_err(|e| format!("无法写入密钥文件 {}：{e}", path.display()))
}

fn read_key_file(path: &Path) -> Result<[u8; 32], String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("无法读取密钥箱密钥文件 {}：{e}", path.display()))?;
    let bytes = URL_SAFE_NO_PAD
        .decode(raw.trim())
        .map_err(|_| format!("密钥箱密钥文件 {} 格式不对", path.display()))?;
    bytes
        .try_into()
        .map_err(|_| format!("密钥箱密钥文件 {} 长度不对（应为 32 字节）", path.display()))
}

/// 库里是否已有用密钥箱密钥加密的数据。
fn has_ciphertext(c: &Connection) -> rusqlite::Result<bool> {
    c.query_row(
        "SELECT EXISTS (SELECT 1 FROM vault_items WHERE secret_enc IS NOT NULL OR notes_enc IS NOT NULL)
             OR EXISTS (SELECT 1 FROM shares WHERE token_enc IS NOT NULL)
             OR EXISTS (SELECT 1 FROM settings WHERE key = ?)",
        [CHECK_KEY],
        |r| r.get(0),
    )
}

/// 按启动规则加载密钥（见模块说明）。
pub fn load(path: &Path, c: &Connection) -> Result<VaultKey, String> {
    if !path.exists() {
        if has_ciphertext(c).map_err(|e| e.to_string())? {
            return Err(format!(
                "密钥箱密钥文件 {} 不存在，但数据库里已有加密数据。请恢复原来的密钥文件（不要新建，否则已保存的密码将无法解密）",
                path.display()
            ));
        }
        generate_key_file(path)?;
        tracing::info!("已生成密钥箱密钥 {}，请单独备份", path.display());
    }
    let key = VaultKey::from_bytes(&read_key_file(path)?);
    let check: Option<String> = c
        .query_row(
            "SELECT value FROM settings WHERE key = ?",
            [CHECK_KEY],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match check {
        Some(v) => {
            let ok = URL_SAFE_NO_PAD
                .decode(v.trim_matches('"'))
                .ok()
                .and_then(|d| key.decrypt(CHECK_AAD, &d))
                .is_some_and(|p| p == CHECK_TEXT);
            if !ok {
                return Err(format!(
                    "密钥箱密钥文件 {} 与数据库不匹配，拒绝启动（换错了密钥文件？）",
                    path.display()
                ));
            }
        }
        None => {
            let v =
                serde_json::to_string(&URL_SAFE_NO_PAD.encode(key.encrypt(CHECK_AAD, CHECK_TEXT)))
                    .unwrap_or_default();
            c.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                params![CHECK_KEY, v, crate::jsutil::now_iso()],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_aad_binding() {
        let k = VaultKey::from_bytes(&[7u8; 32]);
        let ct = k.encrypt_str("vault:a:secret", "example-not-a-real-password");
        assert_eq!(
            k.decrypt_str("vault:a:secret", &ct).as_deref(),
            Some("example-not-a-real-password")
        );
        assert!(k.decrypt_str("vault:b:secret", &ct).is_none());
        let other = VaultKey::from_bytes(&[8u8; 32]);
        assert!(other.decrypt_str("vault:a:secret", &ct).is_none());
        let mut bad = ct.clone();
        *bad.last_mut().unwrap() ^= 1;
        assert!(k.decrypt_str("vault:a:secret", &bad).is_none());
    }
}
