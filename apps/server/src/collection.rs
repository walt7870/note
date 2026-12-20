//! 站点收藏同步：`POST /import/collection`（浏览器扩展「笔记剪藏」读出用户在各站点的收藏后分批提交）。
//!
//! - 服务端只接收扩展整理好的字段（标题、链接、封面、作者、专辑或收藏夹），**不经手站点 Cookie，也不去站点抓取**；
//!   因此写入的来源 `enrich_status` 直接是 `done`，不排队补全。
//! - 每个站点一个知识库（「小红书收藏」「B站收藏」「知乎收藏」「抖音收藏」），专辑或收藏夹对应同名目录，
//!   不在任何专辑里的放进「未分组」。目录沿用 `import_xhs` 的幂等键 `<app>-album:<名称>`。
//! - 幂等键 `client_id = <app>:n:<item_id>`，按用户唯一。只新增和更新，不删除，不改用户编辑过的标题和正文。
//! - 小红书另有一步：第一次遇到某条收藏时，按「同一用户、同一知识库、标题 trim 后完全一致」对上
//!   `import_xhs` 导入的旧条目（`client_id = xhs:<编号>`），补上链接、封面、作者并改用新的幂等键；
//!   旧编号记进来源 meta 的 `legacy_id`，`import_xhs` 重跑时据此跳过，不会再建一份。

use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use url::Url;

use crate::db::tx;
use crate::errors::{ApiResult, bad_request};
use crate::import_xhs::{legacy_body, parse_legacy_body};
use crate::jsutil::{js_trim, now_iso, truncate, utf16_len};
use crate::store::{CreateNoteInput, SourceInput, Store, parse_meta, validate_iso};
use crate::text::make_excerpt;

/// 单次请求最多条数（扩展分批发送）。
pub const MAX_ITEMS: usize = 200;
/// 「未分组」目录名。
pub const UNFILED: &str = "未分组";

const MAX_TITLE: usize = 500;
const MAX_URL: usize = 2048;
const MAX_AUTHOR: usize = 100;
const MAX_AUTHOR_ID: usize = 100;
const MAX_ALBUM: usize = 100;
const MAX_ALBUMS: usize = 50;
const MAX_DESC: usize = 2000;

/// 链接路径规则：正则的第 1 个分组加上前缀，必须等于 item_id。
struct PathRule {
    re: &'static str,
    prefix: &'static str,
}

/// 一个站点的同步规则。
pub struct Site {
    pub app: &'static str,
    pub space: &'static str,
    pub space_desc: &'static str,
    pub site_name: &'static str,
    /// 正文模板里专辑/收藏夹的叫法
    pub album_label: &'static str,
    /// 正文模板里作者的叫法
    pub author_label: &'static str,
    link_hosts: &'static [&'static str],
    paths: &'static [PathRule],
    /// 封面域名后缀（按域名层级匹配，`evilxhscdn.com` 不算 `xhscdn.com`）
    cover_suffixes: &'static [&'static str],
}

pub const SITES: &[Site] = &[
    Site {
        app: "xhs",
        space: "小红书收藏",
        space_desc: "从小红书收藏同步，按专辑分目录",
        site_name: "小红书",
        album_label: "专辑",
        author_label: "作者",
        link_hosts: &["www.xiaohongshu.com"],
        paths: &[
            PathRule {
                re: r"^/explore/([0-9A-Za-z]+)/?$",
                prefix: "",
            },
            PathRule {
                re: r"^/discovery/item/([0-9A-Za-z]+)/?$",
                prefix: "",
            },
        ],
        cover_suffixes: &["xhscdn.com"],
    },
    Site {
        app: "bilibili",
        space: "B站收藏",
        space_desc: "从 B 站收藏夹同步，按收藏夹分目录",
        site_name: "哔哩哔哩",
        album_label: "收藏夹",
        author_label: "UP 主",
        link_hosts: &["www.bilibili.com", "m.bilibili.com"],
        paths: &[
            PathRule {
                re: r"^/video/(BV[0-9A-Za-z]{10}|av[0-9]+)/?$",
                prefix: "",
            },
            PathRule {
                re: r"^/audio/(au[0-9]+)/?$",
                prefix: "",
            },
            PathRule {
                re: r"^/bangumi/play/((?:ep|ss)[0-9]+)/?$",
                prefix: "",
            },
        ],
        cover_suffixes: &["hdslb.com", "biliimg.com"],
    },
    Site {
        app: "zhihu",
        space: "知乎收藏",
        space_desc: "从知乎收藏夹同步，按收藏夹分目录",
        site_name: "知乎",
        album_label: "收藏夹",
        author_label: "作者",
        link_hosts: &["www.zhihu.com", "zhuanlan.zhihu.com"],
        paths: &[
            PathRule {
                re: r"^/question/[0-9]+/answer/([0-9]+)/?$",
                prefix: "answer_",
            },
            PathRule {
                re: r"^/answer/([0-9]+)/?$",
                prefix: "answer_",
            },
            PathRule {
                re: r"^/p/([0-9]+)/?$",
                prefix: "article_",
            },
            PathRule {
                re: r"^/zvideo/([0-9]+)/?$",
                prefix: "zvideo_",
            },
            PathRule {
                re: r"^/pin/([0-9]+)/?$",
                prefix: "pin_",
            },
            PathRule {
                re: r"^/question/([0-9]+)/?$",
                prefix: "question_",
            },
        ],
        cover_suffixes: &["zhimg.com"],
    },
    Site {
        app: "douyin",
        space: "抖音收藏",
        space_desc: "从抖音收藏同步，按收藏夹分目录",
        site_name: "抖音",
        album_label: "收藏夹",
        author_label: "作者",
        link_hosts: &["www.douyin.com"],
        paths: &[
            PathRule {
                re: r"^/video/([0-9]+)/?$",
                prefix: "",
            },
            PathRule {
                re: r"^/note/([0-9]+)/?$",
                prefix: "",
            },
        ],
        cover_suffixes: &["douyinpic.com", "douyincdn.com", "douyinstatic.com"],
    },
];

pub fn site(app: &str) -> Option<&'static Site> {
    SITES.iter().find(|s| s.app == app)
}

static ITEM_ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9A-Za-z_-]{1,64}$").unwrap());
static PATH_RES: LazyLock<HashMap<&'static str, Regex>> = LazyLock::new(|| {
    let mut m = HashMap::new();
    for s in SITES {
        for p in s.paths {
            m.insert(p.re, Regex::new(p.re).unwrap());
        }
    }
    m
});

fn host_under(host: &str, suffix: &str) -> bool {
    host == suffix || host.ends_with(&format!(".{suffix}"))
}

impl Site {
    /// 校验作品链接：https、白名单域名、路径中的 id 等于 item_id。保留查询参数（如小红书的 xsec_token），去掉 `#` 片段。
    pub fn check_link(&self, raw: &str, item_id: &str) -> Result<String, &'static str> {
        let u = Url::parse(raw).map_err(|_| "链接无效")?;
        if u.scheme() != "https" {
            return Err("链接必须是 https");
        }
        if u.username() != "" || u.password().is_some() || u.port().is_some() {
            return Err("链接不能带用户名、密码或端口");
        }
        let host = u.host_str().unwrap_or("").to_ascii_lowercase();
        if !self.link_hosts.contains(&host.as_str()) {
            return Err("链接域名不在该站点的白名单内");
        }
        let ok = self.paths.iter().any(|p| {
            PATH_RES[p.re]
                .captures(u.path())
                .is_some_and(|c| format!("{}{}", p.prefix, &c[1]) == item_id)
        });
        if !ok {
            return Err("链接路径不是该站点的作品页，或与 item_id 不符");
        }
        let mut u = u;
        u.set_fragment(None);
        Ok(u.to_string())
    }

    /// 校验封面：https，域名属于该站点的图床。
    pub fn check_cover(&self, raw: &str) -> Result<String, &'static str> {
        let u = Url::parse(raw).map_err(|_| "封面链接无效")?;
        if u.scheme() != "https" {
            return Err("封面必须是 https");
        }
        if u.username() != "" || u.password().is_some() {
            return Err("封面链接不能带用户名或密码");
        }
        let host = u.host_str().unwrap_or("").to_ascii_lowercase();
        if !self.cover_suffixes.iter().any(|s| host_under(&host, s)) {
            return Err("封面域名不在该站点的图床白名单内");
        }
        Ok(u.to_string())
    }
}

/// 一条已校验的收藏。
#[derive(Debug, Clone, Default)]
pub struct Item {
    pub item_id: String,
    pub title: String,
    pub url: String,
    pub cover_url: Option<String>,
    pub author: Option<String>,
    pub author_id: Option<String>,
    /// None 表示这次没有读到专辑信息（不改动已有的目录与标签）；Some(空) 表示确认不在任何专辑里
    pub albums: Option<Vec<String>>,
    pub collected_at: Option<String>,
    pub description: Option<String>,
    /// 时长（秒），视频类站点用
    pub duration: Option<u64>,
}

/// 单条失败（校验不通过等），不影响同批其余条目。
#[derive(Debug, Clone)]
pub struct ItemError {
    pub index: usize,
    pub item_id: Option<String>,
    pub code: &'static str,
    pub message: String,
}

impl ItemError {
    fn to_json(&self) -> Value {
        json!({"index": self.index, "item_id": self.item_id, "code": self.code, "message": self.message})
    }
}

fn clean_text(v: Option<&Value>, key: &str, max: usize) -> Result<Option<String>, String> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let t = js_trim(s);
            if t.is_empty() {
                Ok(None)
            } else if utf16_len(t) > max {
                Err(format!("{key} 过长（最多 {max} 字符）"))
            } else {
                Ok(Some(t.to_string()))
            }
        }
        Some(_) => Err(format!("{key} 必须是字符串")),
    }
}

fn clean_albums(v: Option<&Value>, key: &str) -> Result<Option<Vec<String>>, String> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(a)) => {
            if a.len() > MAX_ALBUMS {
                return Err(format!("{key} 最多 {MAX_ALBUMS} 个"));
            }
            let mut out: Vec<String> = Vec::new();
            for x in a {
                let Value::String(s) = x else {
                    return Err(format!("{key} 必须是字符串数组"));
                };
                let t = js_trim(s);
                if t.is_empty() {
                    continue;
                }
                if utf16_len(t) > MAX_ALBUM {
                    return Err(format!("专辑名过长（最多 {MAX_ALBUM} 字符）"));
                }
                if !out.iter().any(|o| o == t) {
                    out.push(t.to_string());
                }
            }
            Ok(Some(out))
        }
        Some(_) => Err(format!("{key} 必须是字符串数组")),
    }
}

fn parse_one(s: &Site, v: &Value) -> Result<Item, (Option<String>, &'static str, String)> {
    let Value::Object(o) = v else {
        return Err((None, "invalid_item", "每一项必须是对象".into()));
    };
    let item_id = match o.get("item_id").or_else(|| o.get("note_id")) {
        Some(Value::String(x)) if ITEM_ID.is_match(x) => x.clone(),
        Some(Value::Number(n)) if n.is_u64() => n.to_string(),
        _ => {
            return Err((
                None,
                "invalid_item_id",
                "item_id 必填，只能是 1–64 位字母、数字、下划线或连字符".into(),
            ));
        }
    };
    let id = Some(item_id.clone());
    let bad = |code: &'static str, m: String| (id.clone(), code, m);
    let title = clean_text(o.get("title"), "title", MAX_TITLE)
        .map_err(|m| bad("invalid_field", m))?
        .unwrap_or_default();
    let url_raw = clean_text(o.get("url"), "url", MAX_URL)
        .map_err(|m| bad("invalid_url", m))?
        .ok_or_else(|| bad("invalid_url", "url 必填".into()))?;
    let url = s
        .check_link(&url_raw, &item_id)
        .map_err(|m| bad("invalid_url", m.into()))?;
    let cover_url = match clean_text(o.get("cover_url"), "cover_url", MAX_URL)
        .map_err(|m| bad("invalid_cover", m))?
    {
        Some(c) => Some(
            s.check_cover(&c)
                .map_err(|m| bad("invalid_cover", m.into()))?,
        ),
        None => None,
    };
    let author =
        clean_text(o.get("author"), "author", MAX_AUTHOR).map_err(|m| bad("invalid_field", m))?;
    let author_id = clean_text(o.get("author_id"), "author_id", MAX_AUTHOR_ID)
        .map_err(|m| bad("invalid_field", m))?;
    let albums = clean_albums(o.get("albums"), "albums").map_err(|m| bad("invalid_field", m))?;
    let collected_at = match clean_text(o.get("collected_at"), "collected_at", 64)
        .map_err(|m| bad("invalid_field", m))?
    {
        Some(t) => {
            Some(validate_iso(&t, "collected_at").map_err(|e| bad("invalid_field", e.message))?)
        }
        None => None,
    };
    let description = clean_text(o.get("description"), "description", MAX_DESC)
        .map_err(|m| bad("invalid_field", m))?;
    let duration = match o.get("duration") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => match n.as_f64() {
            Some(f) if f.is_finite() && (0.0..=1e7).contains(&f) => Some(f.round() as u64),
            _ => {
                return Err(bad(
                    "invalid_field",
                    "duration 必须是 0–10000000 的秒数".into(),
                ));
            }
        },
        Some(_) => return Err(bad("invalid_field", "duration 必须是数字（秒）".into())),
    };
    Ok(Item {
        item_id,
        title,
        url,
        cover_url,
        author,
        author_id,
        albums,
        collected_at,
        description,
        duration,
    })
}

/// 解析请求体。结构性错误（不是对象、app 不支持、条数超限）返回 400；单条错误放进 errors。
pub fn parse_request(
    b: &Map<String, Value>,
) -> ApiResult<(&'static Site, Vec<Item>, Vec<ItemError>)> {
    let app = match b.get("app") {
        Some(Value::String(a)) => a.as_str(),
        _ => return Err(bad_request("app 必填")),
    };
    let Some(s) = site(app) else {
        return Err(bad_request(format!(
            "app 必须是 {} 之一",
            SITES.iter().map(|s| s.app).collect::<Vec<_>>().join(" / ")
        )));
    };
    let items = match b.get("items") {
        Some(Value::Array(a)) => a,
        _ => return Err(bad_request("items 必须是数组")),
    };
    if items.len() > MAX_ITEMS {
        return Err(bad_request(format!(
            "items 单次最多 {MAX_ITEMS} 条，请分批提交"
        )));
    }
    // 顶层 albums: [{name, item_ids}]，合并到各条目的 albums
    let mut extra: HashMap<String, Vec<String>> = HashMap::new();
    match b.get("albums") {
        None | Some(Value::Null) => {}
        Some(Value::Array(a)) => {
            if a.len() > 500 {
                return Err(bad_request("albums 最多 500 个"));
            }
            for al in a {
                let Value::Object(o) = al else {
                    return Err(bad_request("albums 每一项必须是 {name, item_ids}"));
                };
                let name = clean_text(o.get("name"), "albums.name", MAX_ALBUM)
                    .map_err(bad_request)?
                    .ok_or_else(|| bad_request("albums.name 必填"))?;
                let ids = match o.get("item_ids").or_else(|| o.get("note_ids")) {
                    Some(Value::Array(ids)) => ids,
                    _ => return Err(bad_request("albums.item_ids 必须是数组")),
                };
                for id in ids {
                    let id = match id {
                        Value::String(x) => x.clone(),
                        Value::Number(n) => n.to_string(),
                        _ => return Err(bad_request("albums.item_ids 必须是字符串数组")),
                    };
                    let e = extra.entry(id).or_default();
                    if !e.contains(&name) {
                        e.push(name.clone());
                    }
                }
            }
        }
        Some(_) => return Err(bad_request("albums 必须是数组")),
    }
    let mut out = Vec::new();
    let mut errors = Vec::new();
    let mut seen = HashSet::new();
    for (i, v) in items.iter().enumerate() {
        match parse_one(s, v) {
            Ok(mut it) => {
                if !seen.insert(it.item_id.clone()) {
                    errors.push(ItemError {
                        index: i,
                        item_id: Some(it.item_id),
                        code: "duplicate_item",
                        message: "同一批里重复出现，已忽略后一条".into(),
                    });
                    continue;
                }
                if let Some(names) = extra.get(&it.item_id) {
                    let list = it.albums.get_or_insert_with(Vec::new);
                    for n in names {
                        if !list.contains(n) {
                            list.push(n.clone());
                        }
                    }
                    list.truncate(MAX_ALBUMS);
                }
                out.push(it);
            }
            Err((item_id, code, message)) => errors.push(ItemError {
                index: i,
                item_id,
                code,
                message,
            }),
        }
    }
    Ok((s, out, errors))
}

/// 同步结果中的一条冲突（标题对不上或对上多条时按新条目建）。
#[derive(Debug, Clone)]
pub struct Conflict {
    pub item_id: String,
    pub title: String,
    pub reason: &'static str,
    pub message: String,
    pub note_id: Option<String>,
    pub candidates: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    pub space_id: String,
    pub created: usize,
    pub updated: usize,
    pub matched_legacy: usize,
    pub unchanged: usize,
    pub conflicts: Vec<Conflict>,
    pub errors: Vec<ItemError>,
    /// 还没对上新数据的旧条目数（只有小红书有旧数据）
    pub legacy_remaining: usize,
}

impl Report {
    pub fn to_json(&self) -> Value {
        json!({
            "space_id": self.space_id,
            "created": self.created,
            "updated": self.updated,
            "matched_legacy": self.matched_legacy,
            "unchanged": self.unchanged,
            "legacy_remaining": self.legacy_remaining,
            "conflicts": self.conflicts.iter().map(|c| json!({
                "item_id": c.item_id, "title": c.title, "reason": c.reason, "message": c.message,
                "note_id": c.note_id, "candidates": c.candidates,
            })).collect::<Vec<_>>(),
            "errors": self.errors.iter().map(ItemError::to_json).collect::<Vec<_>>(),
        })
    }
}

/// 导入方式：网页同步会新建；`xhs-links` 命令只给已有条目补链接，对不上时报告、不新建。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Sync,
    LinkOnly,
}

fn fmt_duration(sec: u64) -> String {
    let (h, m, s) = (sec / 3600, sec / 60 % 60, sec % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// 同步条目的正文模板（新建与改写旧模板共用）。只用 meta 里的字段，方便以后按旧 meta 重算比对。
pub fn render_body(s: &Site, url: &str, meta: &Map<String, Value>) -> String {
    let get = |k: &str| {
        meta.get(k)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
    };
    let mut out = format!("[在{}查看原文]({})\n", s.site_name, url);
    let mut lines: Vec<String> = Vec::new();
    if let Some(a) = get("author") {
        lines.push(format!("- {}：{}", s.author_label, a));
    }
    if let Some(d) = meta.get("duration").and_then(Value::as_u64) {
        lines.push(format!("- 时长：{}", fmt_duration(d)));
    }
    let albums: Vec<&str> = meta
        .get("albums")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if !albums.is_empty() {
        lines.push(format!("- {}：{}", s.album_label, albums.join("、")));
    }
    if !lines.is_empty() {
        out.push('\n');
        out.push_str(&lines.join("\n"));
        out.push('\n');
    }
    if let Some(d) = get("description") {
        out.push('\n');
        for l in d.lines() {
            out.push_str("> ");
            out.push_str(l);
            out.push('\n');
        }
    }
    out
}

/// 由条目生成来源 meta（只放非空字段）。
fn item_meta(s: &Site, it: &Item) -> Map<String, Value> {
    let mut m = Map::new();
    if !it.title.is_empty() {
        m.insert("title".into(), json!(it.title));
    }
    if let Some(c) = &it.cover_url {
        m.insert("image".into(), json!(c));
    }
    if let Some(a) = &it.author {
        m.insert("author".into(), json!(a));
    }
    if let Some(a) = &it.author_id {
        m.insert("author_id".into(), json!(a));
    }
    m.insert("site".into(), json!(s.site_name));
    if let Some(d) = &it.description {
        m.insert("description".into(), json!(d));
    }
    if let Some(d) = it.duration {
        m.insert("duration".into(), json!(d));
    }
    if let Some(t) = &it.collected_at {
        m.insert("collected_at".into(), json!(t));
    }
    m.insert("item_id".into(), json!(it.item_id));
    if let Some(a) = &it.albums {
        m.insert("albums".into(), json!(a));
    }
    m
}

fn album_tag(s: &Site, name: &str) -> String {
    truncate(&format!("{}:{}", s.app, name), 64)
}

struct Ctx<'a> {
    store: &'a Store,
    c: &'a Connection,
    uid: &'a str,
    site: &'static Site,
    space_id: String,
    folders: HashMap<String, Option<String>>,
}

impl Ctx<'_> {
    /// 专辑目录（不存在就建）。目录被用户挪到别的知识库或删进回收站时，返回 None（条目放到知识库根下）。
    fn folder(&mut self, name: &str) -> ApiResult<Option<String>> {
        if let Some(f) = self.folders.get(name) {
            return Ok(f.clone());
        }
        let cid = format!("{}-album:{}", self.site.app, name);
        let existing: Option<(String, Option<String>, String)> = self
            .c
            .query_row(
                "SELECT id, space_id, status FROM notes WHERE user_id = ? AND client_id = ?",
                params![self.uid, cid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let id = match existing {
            Some((id, sp, st)) => {
                if sp.as_deref() == Some(self.space_id.as_str()) && st != "trash" {
                    Some(id)
                } else {
                    None
                }
            }
            None => {
                let (f, _) = self.store.create_note_in(
                    self.c,
                    self.uid,
                    &CreateNoteInput {
                        kind: "folder".into(),
                        title: Some(name.to_string()),
                        status: Some("filed".into()),
                        space_id: Some(self.space_id.clone()),
                        client_id: Some(cid),
                        ..Default::default()
                    },
                )?;
                f["id"].as_str().map(String::from)
            }
        };
        self.folders.insert(name.to_string(), id.clone());
        Ok(id)
    }

    fn placement(&mut self, it: &Item) -> ApiResult<Option<String>> {
        match it.albums.as_ref().and_then(|a| a.first()) {
            Some(first) => self.folder(first),
            None => self.folder(UNFILED),
        }
    }
}

/// 一条已有笔记的当前状态。
struct Existing {
    id: String,
    title: String,
    body: String,
    parent_id: Option<String>,
    client_id: Option<String>,
    source: Option<crate::store::SourceRow>,
    tags: Vec<String>,
}

fn load_existing(ctx: &Ctx, id: &str) -> ApiResult<Existing> {
    let r = ctx
        .store
        .row(ctx.c, ctx.uid, id)?
        .ok_or_else(|| bad_request("笔记不存在"))?;
    let tags: Vec<String> = ctx
        .c
        .prepare("SELECT tag FROM note_tags WHERE note_id = ? AND user_id = ? ORDER BY rowid")?
        .query_map(params![id, ctx.uid], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(Existing {
        id: r.id,
        title: r.title,
        body: r.body_md,
        parent_id: r.parent_id,
        client_id: r.client_id,
        source: ctx.store.get_source_row(ctx.c, id)?,
        tags,
    })
}

/// 把条目合并进已有笔记。只补空字段、更新来源 meta 与专辑标签；正文只在仍是系统模板时改写。
/// `legacy` 为对上的旧条目编号（会改 client_id、清掉 md 原始行）。返回是否有改动。
fn merge_into(ctx: &mut Ctx, ex: &Existing, it: &Item, legacy: Option<&str>) -> ApiResult<bool> {
    let s = ctx.site;
    let old_meta = match ex.source.as_ref().map(|x| parse_meta(x.meta.as_deref())) {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    let old_url = ex
        .source
        .as_ref()
        .and_then(|x| x.url.clone())
        .filter(|u| !u.is_empty());
    // 链接只补空：小红书链接里的 xsec_token 每次都不同，不算更新
    let url = old_url.clone().unwrap_or_else(|| it.url.clone());

    let mut meta = old_meta.clone();
    // 用户手动填过链接（PUT /notes/:id/source）：链接不动，meta 只补空字段（专辑信息照常更新）
    let user_url = old_meta.get("url_by_user") == Some(&Value::Bool(true));
    for (k, v) in item_meta(s, it) {
        if user_url && k != "albums" && meta.get(&k).is_some_and(|x| !x.is_null()) {
            continue;
        }
        // meta 里的标题以站点为准更新；笔记标题本身不动
        meta.insert(k, v);
    }
    if let Some(l) = legacy {
        meta.insert("legacy_id".into(), json!(l));
    }

    // 正文：空、旧导入模板（逐字一致）、或按旧 meta 渲染的同步模板，才改写
    let old_rendered = old_url.as_deref().map(|u| render_body(s, u, &old_meta));
    let body_is_template = ex.body.trim().is_empty()
        || old_rendered.as_deref() == Some(ex.body.as_str())
        || (s.app == "xhs" && is_legacy_template(&ex.body, ex.client_id.as_deref(), legacy));
    let new_body = if body_is_template {
        render_body(s, &url, &meta)
    } else {
        ex.body.clone()
    };
    let new_title = if js_trim(&ex.title).is_empty() && !it.title.is_empty() {
        truncate(&it.title, 200)
    } else {
        ex.title.clone()
    };

    // 专辑标签：只增不删，只碰本站点前缀
    let mut tags = ex.tags.clone();
    if let Some(albums) = &it.albums {
        for a in albums.iter().skip(1) {
            let t = album_tag(s, a);
            if !tags.contains(&t) {
                tags.push(t);
            }
        }
    }

    // 位置：只有还在本站点「未分组」目录里、这次读到了专辑时，才挪到第一个专辑目录
    let unfiled = ctx.folder(UNFILED)?;
    let mut new_parent = ex.parent_id.clone();
    if ex.parent_id.is_some() && ex.parent_id == unfiled {
        if let Some(first) = it.albums.as_ref().and_then(|a| a.first()) {
            if let Some(f) = ctx.folder(first)? {
                new_parent = Some(f);
            }
        }
    }

    let new_cid = format!("{}:n:{}", s.app, it.item_id);
    let src_changed = match &ex.source {
        None => true,
        Some(src) => {
            src.app != s.app
                || old_url.is_none()
                || Value::Object(meta.clone()) != Value::Object(old_meta.clone())
                || src.enrich_status != "done"
                || (legacy.is_some() && src.raw_payload.is_some())
        }
    };
    let note_changed = new_body != ex.body
        || new_title != ex.title
        || tags != ex.tags
        || new_parent != ex.parent_id
        || ex.client_id.as_deref() != Some(new_cid.as_str());
    if !src_changed && !note_changed {
        return Ok(false);
    }
    let c = ctx.c;
    let collected = meta
        .get("collected_at")
        .and_then(Value::as_str)
        .map(String::from);
    match &ex.source {
        None => {
            c.execute(
                "INSERT INTO sources (note_id, app, url, original_url, meta, enrich_status) VALUES (?, ?, ?, ?, ?, 'done')",
                params![ex.id, s.app, url, url, Value::Object(meta).to_string()],
            )?;
        }
        Some(src) => {
            // 对上旧数据时清掉 md 原始行，卡片才会显示成正常的链接卡片
            let raw = if legacy.is_some() {
                None
            } else {
                src.raw_payload.clone()
            };
            c.execute(
                "UPDATE sources SET app = ?, url = ?, original_url = COALESCE(original_url, ?), raw_payload = ?, meta = ?,
                 enrich_status = 'done', enrich_error = NULL WHERE note_id = ?",
                params![s.app, url, url, raw, Value::Object(meta).to_string(), ex.id],
            )?;
        }
    }
    c.execute(
        "UPDATE notes SET title = ?, body_md = ?, excerpt = ?, parent_id = ?, client_id = ?, updated_at = ?,
         recent_at = CASE WHEN kind = 'clip' THEN COALESCE(?, recent_at) ELSE recent_at END, version = version + 1
         WHERE id = ? AND user_id = ?",
        params![
            new_title,
            new_body,
            make_excerpt(&new_body),
            new_parent,
            new_cid,
            now_iso(),
            collected,
            ex.id,
            ctx.uid
        ],
    )?;
    if tags != ex.tags {
        c.execute(
            "DELETE FROM note_tags WHERE note_id = ? AND user_id = ?",
            params![ex.id, ctx.uid],
        )?;
        let mut ins =
            c.prepare("INSERT OR IGNORE INTO note_tags (note_id, tag, user_id) VALUES (?, ?, ?)")?;
        for t in &tags {
            ins.execute(params![ex.id, t, ctx.uid])?;
        }
    }
    ctx.store.reindex(c, &ex.id)?;
    Ok(true)
}

/// 正文是否仍与 import_xhs 生成的模板逐字一致（按生成函数重算比对，编号必须与旧 client_id 一致）。
fn is_legacy_template(body: &str, client_id: Option<&str>, legacy: Option<&str>) -> bool {
    let Some((album, id)) = parse_legacy_body(body) else {
        return false;
    };
    let expected_id = legacy.map(String::from).or_else(|| {
        client_id
            .and_then(|c| c.strip_prefix("xhs:"))
            .map(String::from)
    });
    expected_id.as_deref() == Some(id.as_str()) && legacy_body(&album, &id) == body
}

fn create_new(ctx: &mut Ctx, it: &Item) -> ApiResult<String> {
    let s = ctx.site;
    let parent = ctx.placement(it)?;
    let meta = item_meta(s, it);
    let body = render_body(s, &it.url, &meta);
    let tags: Vec<String> = it
        .albums
        .as_ref()
        .map(|a| a.iter().skip(1).map(|n| album_tag(s, n)).collect())
        .unwrap_or_default();
    let title = if it.title.is_empty() {
        format!("{}收藏 {}", s.site_name, it.item_id)
    } else {
        truncate(&it.title, 200)
    };
    let (note, _) = ctx.store.create_note_in(
        ctx.c,
        ctx.uid,
        &CreateNoteInput {
            kind: "clip".into(),
            title: Some(title),
            title_auto: it.title.is_empty(),
            body_md: Some(body),
            tags: Some(crate::text::normalize_tags(&tags)),
            status: Some("filed".into()),
            space_id: Some(ctx.space_id.clone()),
            parent_id: parent,
            source: Some(SourceInput {
                app: s.app.into(),
                url: Some(it.url.clone()),
                original_url: Some(it.url.clone()),
                meta: Some(Value::Object(meta)),
                enrich_status: Some("done".into()),
                ..Default::default()
            }),
            client_id: Some(format!("{}:n:{}", s.app, it.item_id)),
            ..Default::default()
        },
    )?;
    Ok(note["id"].as_str().unwrap_or_default().to_string())
}

/// 旧条目（import_xhs 导入、尚未对上）：(笔记 id, trim 后标题, 编号)。
fn legacy_candidates(
    c: &Connection,
    uid: &str,
    space_id: &str,
) -> ApiResult<Vec<(String, String, String)>> {
    let mut st = c.prepare(
        "SELECT id, title, client_id FROM notes WHERE user_id = ? AND space_id = ? AND kind != 'folder'
         AND client_id GLOB 'xhs:[0-9]*' AND client_id NOT GLOB 'xhs:*[^0-9]*'",
    )?;
    let rows = st
        .query_map(params![uid, space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(id, t, cid)| (id, js_trim(&t).to_string(), cid["xhs:".len()..].to_string()))
        .collect())
}

/// 找到或新建该站点的知识库。LinkOnly 模式下不新建（返回 None）。
fn ensure_space(
    store: &Store,
    c: &Connection,
    uid: &str,
    s: &Site,
    create: bool,
) -> ApiResult<Option<String>> {
    if let Some(sp) = store.find_space_by_name(c, uid, s.space)? {
        return Ok(sp["id"].as_str().map(String::from));
    }
    if !create {
        return Ok(None);
    }
    let sp = store.create_space(c, uid, s.space, s.space_desc, None)?;
    Ok(sp["id"].as_str().map(String::from))
}

/// 导入一批收藏（一个事务）。
pub fn import_collection(
    store: &Store,
    conn: &mut Connection,
    uid: &str,
    s: &'static Site,
    items: &[Item],
    mode: Mode,
) -> ApiResult<Report> {
    tx(conn, |c| {
        let mut rep = Report::default();
        let Some(space_id) = ensure_space(store, c, uid, s, mode == Mode::Sync)? else {
            for it in items {
                rep.conflicts.push(Conflict {
                    item_id: it.item_id.clone(),
                    title: it.title.clone(),
                    reason: "not_found",
                    message: format!("还没有知识库「{}」", s.space),
                    note_id: None,
                    candidates: vec![],
                });
            }
            return Ok(rep);
        };
        rep.space_id = space_id.clone();
        let mut ctx = Ctx {
            store,
            c,
            uid,
            site: s,
            space_id: space_id.clone(),
            folders: HashMap::new(),
        };
        // 旧数据按标题建索引；同一批里标题重复的条目也算对上多条
        let mut legacy: HashMap<String, Vec<(String, String)>> = HashMap::new();
        if s.app == "xhs" {
            for (id, t, n) in legacy_candidates(c, uid, &space_id)? {
                legacy.entry(t).or_default().push((id, n));
            }
        }
        let mut batch_titles: HashMap<String, usize> = HashMap::new();
        for it in items {
            *batch_titles
                .entry(js_trim(&it.title).to_string())
                .or_default() += 1;
        }
        for it in items {
            let cid = format!("{}:n:{}", s.app, it.item_id);
            let found: Option<String> = c
                .query_row(
                    "SELECT id FROM notes WHERE user_id = ? AND client_id = ?",
                    params![uid, cid],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(id) = found {
                let ex = load_existing(&ctx, &id)?;
                if merge_into(&mut ctx, &ex, it, None)? {
                    rep.updated += 1;
                } else {
                    rep.unchanged += 1;
                }
                continue;
            }
            // 第一次遇到：小红书先按标题对旧数据
            let title = js_trim(&it.title).to_string();
            let mut conflict: Option<Conflict> = None;
            if s.app == "xhs" && !legacy.is_empty() {
                let cands = if title.is_empty() {
                    Vec::new()
                } else {
                    legacy.get(&title).cloned().unwrap_or_default()
                };
                let dup_in_batch = batch_titles.get(&title).copied().unwrap_or(0) > 1;
                if cands.len() == 1 && !dup_in_batch {
                    let (nid, num) = cands[0].clone();
                    let ex = load_existing(&ctx, &nid)?;
                    merge_into(&mut ctx, &ex, it, Some(&num))?;
                    legacy.remove(&title);
                    rep.matched_legacy += 1;
                    continue;
                }
                conflict = Some(if cands.len() > 1 || (dup_in_batch && !cands.is_empty()) {
                    Conflict {
                        item_id: it.item_id.clone(),
                        title: it.title.clone(),
                        reason: "ambiguous_title",
                        message: if cands.len() > 1 {
                            format!("标题对上 {} 条旧数据，已按新条目建", cands.len())
                        } else {
                            "同一批里有多条收藏标题相同，无法确定对应哪一条旧数据，已按新条目建"
                                .into()
                        },
                        note_id: None,
                        candidates: cands.iter().map(|x| x.0.clone()).collect(),
                    }
                } else {
                    Conflict {
                        item_id: it.item_id.clone(),
                        title: it.title.clone(),
                        reason: "no_legacy_match",
                        message: "没有标题相同的旧数据，已按新条目建".into(),
                        note_id: None,
                        candidates: vec![],
                    }
                });
            }
            if mode == Mode::LinkOnly {
                let mut cf = conflict.unwrap_or(Conflict {
                    item_id: it.item_id.clone(),
                    title: it.title.clone(),
                    reason: "not_found",
                    message: String::new(),
                    note_id: None,
                    candidates: vec![],
                });
                if cf.reason == "no_legacy_match" {
                    cf.reason = "not_found";
                }
                cf.message = match cf.reason {
                    "ambiguous_title" => {
                        format!("标题对上 {} 条，未处理", cf.candidates.len().max(2))
                    }
                    _ => "没有标题相同的条目，未处理".into(),
                };
                rep.conflicts.push(cf);
                continue;
            }
            let nid = create_new(&mut ctx, it)?;
            rep.created += 1;
            if let Some(mut cf) = conflict {
                cf.note_id = Some(nid);
                rep.conflicts.push(cf);
            }
        }
        if s.app == "xhs" {
            rep.legacy_remaining = legacy_candidates(c, uid, &space_id)?.len();
        }
        Ok(rep)
    })
}

/// `PUT /notes/:id/source`：用户手动填写或修改来源链接。
/// 覆盖 url 与 original_url，按域名重新识别 app，清掉旧 meta 并标记 `url_by_user`（之后的站点同步不再改链接），
/// 补全状态改为 pending（由调用方调度补全），version 加 1。
/// 小红书旧导入条目：正文仍与导入模板逐字一致时改写成新模板，并清掉 md 原始行；
/// 链接是小红书笔记页时同时改用新幂等键 `xhs:n:<笔记 id>`（已被别的条目占用时不改），以后同步直接对上它。
pub fn set_source_url(
    store: &Store,
    conn: &mut Connection,
    uid: &str,
    id: &str,
    url: &str,
) -> ApiResult<Value> {
    tx(conn, |c| {
        let Some(r) = store.row(c, uid, id)? else {
            return Err(crate::errors::not_found("笔记不存在"));
        };
        let app = crate::share::detect_app(Some(url)).to_string();
        let src = store.get_source_row(c, id)?;
        let mut meta = Map::new();
        meta.insert("url_by_user".into(), json!(true));
        let mut body = r.body_md.clone();
        let mut client_id = r.client_id.clone();
        let mut clear_raw = false;
        let legacy_no = r
            .client_id
            .as_deref()
            .and_then(|c| c.strip_prefix("xhs:"))
            .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            .map(String::from);
        if let Some(no) = &legacy_no {
            meta.insert("legacy_id".into(), json!(no));
            // 链接是小红书笔记页：记下笔记 id，换成同步用的幂等键
            if let Some(nid) = Regex::new(
                r"^https://www\.xiaohongshu\.com/(?:explore|discovery/item)/([0-9A-Za-z]+)",
            )
            .unwrap()
            .captures(url)
            .map(|m| m[1].to_string())
            {
                let cid = format!("xhs:n:{nid}");
                let taken = c
                    .query_row(
                        "SELECT 1 FROM notes WHERE user_id = ? AND client_id = ?",
                        params![uid, cid],
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some();
                if !taken {
                    meta.insert("item_id".into(), json!(nid));
                    client_id = Some(cid);
                }
            }
            if is_legacy_template(&r.body_md, r.client_id.as_deref(), None) {
                if let Some((album, _)) = parse_legacy_body(&r.body_md) {
                    meta.insert("albums".into(), json!([album]));
                }
                body = match site(&app) {
                    Some(s) => render_body(s, url, &meta),
                    None => format!("[查看原文]({url})\n"),
                };
                clear_raw = true;
            }
        }
        let meta_s = Value::Object(meta).to_string();
        match &src {
            Some(s) => {
                let raw = if clear_raw {
                    None
                } else {
                    s.raw_payload.clone()
                };
                c.execute(
                    "UPDATE sources SET app = ?, url = ?, original_url = ?, raw_payload = ?, meta = ?, enrich_status = 'pending', enrich_error = NULL
                     WHERE note_id = ?",
                    params![app, url, url, raw, meta_s, id],
                )?;
            }
            None => {
                c.execute(
                    "INSERT INTO sources (note_id, app, url, original_url, meta, enrich_status) VALUES (?, ?, ?, ?, ?, 'pending')",
                    params![id, app, url, url, meta_s],
                )?;
            }
        }
        c.execute(
            "UPDATE notes SET body_md = ?, excerpt = ?, client_id = ?, updated_at = ?, version = version + 1 WHERE id = ? AND user_id = ?",
            params![body, make_excerpt(&body), client_id, now_iso(), id, uid],
        )?;
        store.reindex(c, id)?;
        store.must_get_note(c, uid, id)
    })
}

/// `note-server xhs-links` 的输入：CSV（表头含 title、url，可选 cover_url、author）或 JSON 数组。
/// 返回可直接导入的条目（item_id 从链接里取）与解析错误。
pub fn parse_links_file(text: &str) -> Result<(Vec<Item>, Vec<ItemError>), String> {
    let s = site("xhs").expect("xhs");
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let rows: Vec<Map<String, Value>> = if js_trim(text).starts_with('[') {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("JSON 解析失败：{e}"))?;
        v.as_array()
            .ok_or("JSON 必须是数组")?
            .iter()
            .map(|x| x.as_object().cloned().ok_or("JSON 数组的每一项必须是对象"))
            .collect::<Result<_, _>>()?
    } else {
        let recs = parse_csv(text);
        let Some(head) = recs.first() else {
            return Err("文件为空".into());
        };
        let head: Vec<String> = head
            .iter()
            .map(|h| js_trim(h).to_ascii_lowercase())
            .collect();
        if !head.iter().any(|h| h == "title") || !head.iter().any(|h| h == "url") {
            return Err("CSV 第一行必须是表头，至少包含 title、url 两列".into());
        }
        recs[1..]
            .iter()
            .filter(|r| r.iter().any(|x| !js_trim(x).is_empty()))
            .map(|r| {
                head.iter()
                    .zip(r.iter())
                    .map(|(k, v)| (k.clone(), Value::String(v.clone())))
                    .collect()
            })
            .collect()
    };
    let mut items = Vec::new();
    let mut errors = Vec::new();
    let id_re = Regex::new(r"/(?:explore|discovery/item)/([0-9A-Za-z]+)").unwrap();
    for (i, mut r) in rows.into_iter().enumerate() {
        let url = r
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let Some(id) = id_re.captures(&url).map(|c| c[1].to_string()) else {
            errors.push(ItemError {
                index: i,
                item_id: None,
                code: "invalid_url",
                message: format!("第 {} 行：链接不是小红书笔记页（/explore/<id>）", i + 1),
            });
            continue;
        };
        r.insert("item_id".into(), json!(id));
        r.remove("albums");
        match parse_one(s, &Value::Object(r)) {
            Ok(it) => items.push(it),
            Err((item_id, code, message)) => errors.push(ItemError {
                index: i,
                item_id,
                code,
                message: format!("第 {} 行：{message}", i + 1),
            }),
        }
    }
    Ok((items, errors))
}

/// 最小 CSV 解析：逗号分隔，双引号包裹，`""` 表示引号，支持字段内换行。
fn parse_csv(text: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if quoted {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }
        match ch {
            '"' => quoted = true,
            ',' => row.push(std::mem::take(&mut field)),
            '\r' => {}
            '\n' => {
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            _ => field.push(ch),
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_and_covers() {
        let x = site("xhs").unwrap();
        let id = "64a1b2c3d4e5f6a7b8c9d0e1";
        assert!(x.check_link(&format!("https://www.xiaohongshu.com/explore/{id}?xsec_token=AB%3D&xsec_source=pc_collect"), id).unwrap().contains("xsec_token=AB%3D"));
        assert!(
            x.check_link(
                &format!("https://www.xiaohongshu.com/discovery/item/{id}"),
                id
            )
            .is_ok()
        );
        assert!(
            x.check_link(&format!("http://www.xiaohongshu.com/explore/{id}"), id)
                .is_err()
        );
        assert!(
            x.check_link(
                &format!("https://xiaohongshu.com.evil.com/explore/{id}"),
                id
            )
            .is_err()
        );
        assert!(
            x.check_link(
                &format!("https://www.xiaohongshu.com/user/profile/{id}"),
                id
            )
            .is_err()
        );
        assert!(
            x.check_link("https://www.xiaohongshu.com/explore/other", id)
                .is_err()
        );
        assert!(
            x.check_cover("https://sns-webpic-qc.xhscdn.com/a/b.jpg")
                .is_ok()
        );
        assert!(x.check_cover("https://xhscdn.com/a.jpg").is_ok());
        assert!(x.check_cover("https://evilxhscdn.com/a.jpg").is_err());
        assert!(x.check_cover("http://sns.xhscdn.com/a.jpg").is_err());
        let b = site("bilibili").unwrap();
        assert!(
            b.check_link(
                "https://www.bilibili.com/video/BV1xx411c7mD",
                "BV1xx411c7mD"
            )
            .is_ok()
        );
        assert!(
            b.check_cover("https://i0.hdslb.com/bfs/archive/x.jpg")
                .is_ok()
        );
        let z = site("zhihu").unwrap();
        assert!(
            z.check_link("https://www.zhihu.com/question/1/answer/22", "answer_22")
                .is_ok()
        );
        assert!(
            z.check_link("https://zhuanlan.zhihu.com/p/33", "article_33")
                .is_ok()
        );
        assert!(
            z.check_link("https://zhuanlan.zhihu.com/p/33", "answer_33")
                .is_err()
        );
        let d = site("douyin").unwrap();
        assert!(
            d.check_link(
                "https://www.douyin.com/video/7300000000000000001",
                "7300000000000000001"
            )
            .is_ok()
        );
    }

    #[test]
    fn csv() {
        let r = parse_csv("title,url\n\"a,\"\"b\"\"\",https://x\nc,d\n");
        assert_eq!(r[1], vec!["a,\"b\"", "https://x"]);
        assert_eq!(r[2], vec!["c", "d"]);
    }

    #[test]
    fn body_template() {
        let b = site("bilibili").unwrap();
        let mut m = Map::new();
        m.insert("author".into(), json!("UP"));
        m.insert("duration".into(), json!(3725));
        m.insert("albums".into(), json!(["默认收藏夹", "学习"]));
        m.insert("description".into(), json!("第一行\n第二行"));
        assert_eq!(
            render_body(b, "https://www.bilibili.com/video/BV1xx411c7mD", &m),
            "[在哔哩哔哩查看原文](https://www.bilibili.com/video/BV1xx411c7mD)\n\n- UP 主：UP\n- 时长：1:02:05\n- 收藏夹：默认收藏夹、学习\n\n> 第一行\n> 第二行\n"
        );
    }
}
