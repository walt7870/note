//! 运行配置：全部来自环境变量，带默认值。变量名与 Node 版相同。

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const DEFAULT_CORS_ORIGINS: [&str; 8] = [
    "https://localhost",
    "capacitor://localhost",
    "http://localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    // Tauri 桌面端（Windows/Android 为 http(s)://tauri.localhost，macOS/Linux 为 tauri://localhost）
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
];

/// 与 Node 版 package.json 的 version 保持一致，`/health` 返回该值。
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone)]
pub struct Config {
    pub port: u16,
    pub host: String,
    /// 例如 `/note`，空字符串表示挂在根路径
    pub base_path: String,
    pub data_dir: PathBuf,
    /// 设置了已废弃的 NOTE_PASSWORD_HASH（只用于启动时提示，不再参与登录）
    pub legacy_password_hash: bool,
    /// 邮件里链接的前缀（NOTE_PUBLIC_URL），以 `/` 结尾
    pub public_url: Option<String>,
    /// 公网分享链接的前缀（NOTE_SHARE_URL，不设则用 NOTE_PUBLIC_URL）：必须是不需要登录就能打开的地址
    pub share_url: Option<String>,
    pub mail: crate::mail::MailConfig,
    pub cors_origins: Vec<String>,
    pub web_dist: PathBuf,
    pub signing_secret: String,
    /// 密钥箱密钥文件（NOTE_VAULT_KEY_FILE，默认 `<数据目录>/vault-key`）
    pub vault_key_file: PathBuf,
    pub version: String,
    /// 图片处理、图片空间与附件清理
    pub media: crate::media::MediaConfig,
    /// 文件管理：存储后端、空间与大小上限
    pub files: crate::objstore::FilesConfig,
}

/// 环境变量来源：正式运行读进程环境，测试中可以替换为固定表。
#[derive(Debug, Clone, Default)]
pub enum EnvSource {
    #[default]
    Process,
    Map(HashMap<String, String>),
}

impl EnvSource {
    pub fn get(&self, key: &str) -> Option<String> {
        match self {
            EnvSource::Process => std::env::var(key).ok(),
            EnvSource::Map(m) => m.get(key).cloned(),
        }
    }

    /// 非空才算有值（等价于 JS 的 truthy 判断）。
    pub fn non_empty(&self, key: &str) -> Option<String> {
        self.get(key).filter(|v| !v.is_empty())
    }
}

pub fn normalize_base_path(raw: Option<&str>) -> String {
    let p = crate::jsutil::js_trim(raw.unwrap_or("/note"));
    if p.is_empty() || p == "/" {
        return String::new();
    }
    let mut p = p.to_string();
    if !p.starts_with('/') {
        p.insert(0, '/');
    }
    p.trim_end_matches('/').to_string()
}

/// 读取或生成附件签名密钥：优先 NOTE_SIGNING_SECRET，否则在数据目录中生成并保存（权限 600）。
pub fn load_signing_secret(data_dir: &Path, from_env: Option<&str>) -> std::io::Result<String> {
    if let Some(s) = from_env
        .map(crate::jsutil::js_trim)
        .filter(|s| !s.is_empty())
    {
        return Ok(s.to_string());
    }
    let file = data_dir.join("signing-secret");
    if let Ok(s) = std::fs::read_to_string(&file) {
        let s = crate::jsutil::js_trim(&s);
        if !s.is_empty() {
            return Ok(s.to_string());
        }
    }
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| std::io::Error::other(e.to_string()))?;
    let secret = URL_SAFE_NO_PAD.encode(bytes);
    write_private(&file, format!("{secret}\n").as_bytes())?;
    Ok(secret)
}

fn write_private(file: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(file)?.write_all(data)
}

pub fn absolute(p: &Path) -> PathBuf {
    let joined = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("/"))
            .join(p)
    };
    // 词法规范化（不解析符号链接），等价于 path.resolve
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 数据目录：NOTE_DATA_DIR，默认 `./.data`（相对当前目录）。
pub fn data_dir_from(env: &EnvSource) -> PathBuf {
    absolute(Path::new(
        &env.non_empty("NOTE_DATA_DIR")
            .unwrap_or_else(|| "./.data".into()),
    ))
}

/// Web 构建产物目录。
/// - 设置了 WEB_DIST：绝对路径直接用，相对路径按**当前工作目录**解析（早期 Node 版按其包目录解析）；
/// - 未设置：依次尝试「可执行文件所在目录/../web/dist」（发布布局 `<release>/bin/note-server`）
///   和「源码目录/../web/dist」（仅开发构建，即 apps/web/dist）。
pub fn web_dist_from(env: &EnvSource) -> PathBuf {
    if let Some(v) = env.non_empty("WEB_DIST") {
        return absolute(Path::new(&v));
    }
    let beside_exe = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| absolute(&d.join("../web/dist"))));
    if let Some(candidate) = &beside_exe {
        if candidate.join("index.html").exists() {
            return candidate.clone();
        }
    }
    // 只有开发构建才回退到源码目录（release 产物里不嵌入本机路径）
    if cfg!(debug_assertions) {
        return absolute(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/dist"));
    }
    beside_exe.unwrap_or_else(|| absolute(Path::new("web/dist")))
}

/// NOTE_PUBLIC_URL：必须是 http(s) 地址，统一以 `/` 结尾。
pub fn normalize_public_url(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = raw.map(crate::jsutil::js_trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let u = url::Url::parse(raw).map_err(|_| format!("NOTE_PUBLIC_URL 无效：{raw}"))?;
    if !matches!(u.scheme(), "http" | "https") || u.query().is_some() || u.fragment().is_some() {
        return Err(format!(
            "NOTE_PUBLIC_URL 必须是不带查询参数和 # 的 http(s) 地址：{raw}"
        ));
    }
    let mut s = u.to_string();
    if !s.ends_with('/') {
        s.push('/');
    }
    Ok(Some(s))
}

pub fn load_config(env: &EnvSource) -> std::io::Result<Config> {
    let data_dir = data_dir_from(env);
    std::fs::create_dir_all(&data_dir)?;
    let mut origins: Vec<String> = DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect();
    for o in env.get("NOTE_CORS_ORIGINS").unwrap_or_default().split(',') {
        let o = crate::jsutil::js_trim(o);
        if !o.is_empty() && !origins.iter().any(|x| x == o) {
            origins.push(o.to_string());
        }
    }
    let port_raw = env.non_empty("PORT").unwrap_or_else(|| "18940".into());
    let port = crate::jsutil::js_number(&port_raw);
    if !(port.is_finite() && port.fract() == 0.0 && (0.0..=65535.0).contains(&port)) {
        return Err(std::io::Error::other(format!("PORT 无效：{port_raw}")));
    }
    Ok(Config {
        port: port as u16,
        host: env.non_empty("HOST").unwrap_or_else(|| "127.0.0.1".into()),
        base_path: normalize_base_path(env.get("BASE_PATH").as_deref()),
        signing_secret: load_signing_secret(&data_dir, env.get("NOTE_SIGNING_SECRET").as_deref())?,
        vault_key_file: env
            .non_empty("NOTE_VAULT_KEY_FILE")
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("vault-key")),
        data_dir,
        legacy_password_hash: env
            .get("NOTE_PASSWORD_HASH")
            .is_some_and(|s| !crate::jsutil::js_trim(&s).is_empty()),
        public_url: normalize_public_url(env.non_empty("NOTE_PUBLIC_URL").as_deref())
            .map_err(std::io::Error::other)?,
        share_url: normalize_public_url(
            env.non_empty("NOTE_SHARE_URL")
                .or_else(|| env.non_empty("NOTE_PUBLIC_URL"))
                .as_deref(),
        )
        .map_err(|e| std::io::Error::other(e.replace("NOTE_PUBLIC_URL", "NOTE_SHARE_URL")))?,
        mail: crate::mail::mail_config_from(env).map_err(std::io::Error::other)?,
        cors_origins: origins,
        web_dist: web_dist_from(env),
        version: VERSION.to_string(),
        media: crate::media::MediaConfig::from_env(env),
        files: crate::objstore::FilesConfig::from_env(env).map_err(std::io::Error::other)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_path() {
        assert_eq!(normalize_base_path(None), "/note");
        assert_eq!(normalize_base_path(Some("/")), "");
        assert_eq!(normalize_base_path(Some("")), "");
        assert_eq!(normalize_base_path(Some("note/")), "/note");
        assert_eq!(normalize_base_path(Some(" /a/b// ")), "/a/b");
    }

    #[test]
    fn public_url() {
        assert_eq!(normalize_public_url(None).unwrap(), None);
        assert_eq!(
            normalize_public_url(Some("https://www.example.com/note")).unwrap(),
            Some("https://www.example.com/note/".into())
        );
        assert!(normalize_public_url(Some("ftp://x/")).is_err());
        assert!(normalize_public_url(Some("https://x/#/a")).is_err());
    }
}
