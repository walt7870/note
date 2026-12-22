//! 与 docs/API.md 对应的枚举取值。

pub const KINDS: [&str; 4] = ["memo", "clip", "doc", "folder"];
pub const STATUSES: [&str; 4] = ["inbox", "filed", "archived", "trash"];
pub const VISIBILITIES: [&str; 2] = ["private", "blog-candidate"];
pub const APPS: [&str; 15] = [
    "wechat", "xhs", "bilibili", "zhihu", "douyin", "weibo", "youtube", "github", "juejin", "csdn",
    "sspai", "web", "manual", "agent", "import",
];
/// `secrets`：允许令牌读取密钥箱明文（单独授予，admin 不隐含它）
pub const SCOPES: [&str; 5] = ["read", "usage", "write", "admin", "secrets"];

pub fn is_one_of(list: &[&str], v: &str) -> bool {
    list.contains(&v)
}
