//! 管理命令。结果行固定输出在最后一行，脚本可用 `tail -n1` 取结果。
//! 密码一律从标准输入读取（终端里不回显，并要求输入两次），不接受命令行参数，避免进入 shell 历史和进程列表。

use std::collections::HashMap;
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};

use crate::auth::{create_token, hash_password, list_tokens, parse_scopes, revoke_token};
use crate::config::{EnvSource, data_dir_from};
use crate::db::{Db, DbRef, tx};
use crate::import_xhs::import_xhs;
use crate::store::Store;
use crate::theme::{SITE_KEY, get_setting, parse_theme, put_setting};
use crate::users::{
    REGISTRATION_MODES, ROLES, User, claim_orphans, count_admins, create_invite, get_user_by_email,
    insert_user, list_invites, list_users, normalize_email, revoke_invite, revoke_sessions,
    set_password_hash, set_registration_mode, set_site_name, site_settings_json, update_user_admin,
    valid_email, validate_password,
};

pub const USAGE: &str = "用法：
  note-server [serve]                   启动服务（默认）
  note-server user create --email <邮箱> [--admin] [--name <显示名>]
                                        （密码从标准输入读取；第一个管理员会认领单人版遗留的全部数据与令牌）
  note-server user set-password <邮箱>   （密码从标准输入读取；吊销该用户全部会话；用户不存在时退出码 3）
  note-server user list
  note-server user set-role <邮箱> admin|member
  note-server user disable <邮箱>        （停用后该用户的全部令牌立即失效）
  note-server user enable <邮箱>
  note-server user verify <邮箱>         （未配置邮件时手动标记邮箱已验证）
  note-server sso-link <tenant> <ext_user> <邮箱>
                                        （把统一身份 (tenant, user) 关联到已有账号；已关联则改绑；不会自动建号）
  note-server sso-unlink <tenant> <ext_user>
                                        （解除关联，该统一身份不能再登录）
  note-server invite create [--max-uses N] [--days N] [--note <备注>]
  note-server invite list
  note-server invite revoke <id>
  note-server settings get
  note-server settings set registration invite|open|closed
  note-server settings set site-name <站点名称>
  note-server token create --user <邮箱> --name <名称> --scopes read,usage[,write,admin,secrets]
  note-server token list
  note-server token revoke <id>
  note-server backup <目标文件>          （在线备份数据库，目标文件不能已存在）
  note-server vault-keygen <路径>        （生成密钥箱密钥文件，已存在则拒绝；不输出密钥内容）
  note-server reindex                   （重建全文索引）
  note-server files check-s3 [节点]     （按环境变量里的 S3 配置写入、读取、删除一个探测对象）
  note-server import-xhs <md路径> --user <邮箱>
                                        （导入小红书收藏清单到该用户名下，可重复执行）
  note-server xhs-links <csv|json> --user <邮箱>
                                        （按「标题 → 链接」给小红书收藏补链接：CSV 表头 title,url[,cover_url,author]，
                                         或 JSON 数组；只更新已有条目，对不上或对上多条的列出来，不新建）
  note-server theme get                 （输出站点模板 JSON，未设置时输出 null）
  note-server theme set <文件|->         （校验后写入站点模板，- 表示从标准输入读取）
  note-server theme reset               （清除站点模板，恢复内置默认）
  note-server version
环境变量 NOTE_DATA_DIR 指定数据目录（默认 ./.data）。";

/// 命令的输入输出，正式运行用进程的标准输入输出，测试中可替换。
pub struct Io<'a> {
    pub input: &'a mut dyn BufRead,
    /// 标准输入是终端时提示输入密码（不回显，输两次）
    pub interactive: bool,
    pub out: &'a mut dyn Write,
    pub err: &'a mut dyn Write,
}

fn open_db(data_dir: &Path) -> Result<DbRef, String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("无法创建数据目录 {}：{e}", data_dir.display()))?;
    Db::open(&data_dir.join("note.db"), 1)
}

fn plain_store() -> Store {
    Store::new(std::sync::Arc::new(|_uid: &str, id: &str| id.to_string()))
}

/// 解析选项：`known` 为 (名称, 是否带值)。支持 `--name x` 与 `--name=x`；其余为位置参数。
fn parse_opts(
    args: &[String],
    known: &[(&str, bool)],
) -> Result<(HashMap<String, String>, Vec<String>), String> {
    let mut opts = HashMap::new();
    let mut pos = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if let Some(flag) = a.strip_prefix("--") {
            let (name, inline) = match flag.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (flag, None),
            };
            let Some((_, takes)) = known.iter().find(|(k, _)| *k == name) else {
                return Err(format!("未知选项 --{name}"));
            };
            let v = if *takes {
                match inline {
                    Some(v) => v,
                    None => {
                        i += 1;
                        args.get(i)
                            .cloned()
                            .ok_or_else(|| format!("选项 --{name} 需要一个值"))?
                    }
                }
            } else {
                if inline.is_some() {
                    return Err(format!("选项 --{name} 不带值"));
                }
                "1".into()
            };
            opts.insert(name.to_string(), v);
        } else {
            pos.push(a.clone());
        }
        i += 1;
    }
    Ok((opts, pos))
}

fn read_password(io: &mut Io) -> Result<String, String> {
    if io.interactive {
        let a = rpassword::prompt_password("请输入密码后回车：").map_err(|e| e.to_string())?;
        let b = rpassword::prompt_password("再输入一次：").map_err(|e| e.to_string())?;
        if a != b {
            return Err("两次输入的密码不一致".into());
        }
        return Ok(a);
    }
    let mut s = String::new();
    io.input.read_to_string(&mut s).map_err(|e| e.to_string())?;
    let s = s
        .strip_suffix('\n')
        .map(|x| x.strip_suffix('\r').unwrap_or(x))
        .unwrap_or(&s)
        .to_string();
    Ok(s)
}

pub fn backup_database(db: &Db, target: &Path) -> Result<PathBuf, String> {
    let abs = crate::config::absolute(target);
    if abs.exists() {
        return Err(format!("目标文件已存在：{}", abs.display()));
    }
    if let Some(dir) = abs.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let c = db.get().map_err(|e| e.message)?;
    c.execute("VACUUM INTO ?", [abs.to_string_lossy().as_ref()])
        .map_err(|e| format!("备份失败：{e}"))?;
    Ok(abs)
}

/// 执行管理命令（进程入口），返回退出码。
pub fn run(args: &[String]) -> i32 {
    let data_dir = data_dir_from(&EnvSource::Process);
    let stdin = std::io::stdin();
    let interactive = stdin.is_terminal();
    let mut input = stdin.lock();
    let mut out = std::io::stdout();
    let mut err = std::io::stderr();
    let mut io = Io {
        input: &mut input,
        interactive,
        out: &mut out,
        err: &mut err,
    };
    run_with(args, &data_dir, &mut io)
}

/// 执行管理命令（可测试的入口）。
pub fn run_with(args: &[String], data_dir: &Path, io: &mut Io) -> i32 {
    match run_inner(args, data_dir, io) {
        Ok(code) => code,
        Err(e) => {
            let _ = writeln!(io.err, "{e}");
            1
        }
    }
}

macro_rules! outln {
    ($io:expr, $($arg:tt)*) => {
        writeln!($io.out, $($arg)*).map_err(|e| e.to_string())?
    };
}
macro_rules! errln {
    ($io:expr, $($arg:tt)*) => {
        writeln!($io.err, $($arg)*).map_err(|e| e.to_string())?
    };
}

fn find_user(db: &Db, email: &str) -> Result<Option<User>, String> {
    let c = db.get().map_err(|e| e.message)?;
    get_user_by_email(&c, email).map_err(|e| e.message)
}

fn user_line(u: &User) -> String {
    [
        u.id.clone(),
        u.email.clone(),
        u.role.clone(),
        u.status.clone(),
        if u.email_verified_at.is_some() {
            "已验证".into()
        } else {
            "未验证".into()
        },
        format!("创建 {}", u.created_at),
        format!(
            "最近登录 {}",
            u.last_login_at.clone().unwrap_or_else(|| "-".into())
        ),
        u.display_name.clone(),
    ]
    .join("\t")
}

fn run_inner(args: &[String], data_dir: &Path, io: &mut Io) -> Result<i32, String> {
    let cmd = args.first().map(String::as_str);
    let sub = args.get(1).map(String::as_str);
    let rest: &[String] = if args.len() > 2 { &args[2..] } else { &[] };
    match (cmd, sub) {
        // ---------- 用户 ----------
        (Some("user"), Some("create")) => {
            let (o, _) = parse_opts(rest, &[("email", true), ("admin", false), ("name", true)])?;
            let Some(email) = o.get("email").map(|e| normalize_email(e)) else {
                errln!(io, "需要 --email <邮箱>");
                return Ok(2);
            };
            if !valid_email(&email) {
                errln!(io, "邮箱格式不正确：{email}");
                return Ok(2);
            }
            let admin = o.contains_key("admin");
            let name = o.get("name").cloned().unwrap_or_default();
            let db = open_db(data_dir)?;
            if find_user(&db, &email)?.is_some() {
                errln!(
                    io,
                    "邮箱 {email} 已有账号；要重置密码请用 note-server user set-password {email}"
                );
                return Ok(1);
            }
            let pw = read_password(io)?;
            if let Err(e) = validate_password(&pw, &email) {
                errln!(io, "{}", e.message);
                return Ok(2);
            }
            let hash = hash_password(&pw)?;
            let mut c = db.get().map_err(|e| e.message)?;
            let (u, claimed) = tx(&mut c, |c| {
                let first_admin = admin && count_admins(c)? == 0;
                let role = if admin { "admin" } else { "member" };
                // 管理命令由运维直接执行，视为邮箱已核实
                let u = insert_user(c, &email, &hash, &name, role, true)?;
                let claimed = if first_admin {
                    Some(claim_orphans(c, &u.id)?)
                } else {
                    None
                };
                Ok((u, claimed))
            })
            .map_err(|e| e.message)?;
            if let Some(n) = claimed {
                outln!(
                    io,
                    "已把单人版遗留的数据归到 {}：知识库 {} 个，笔记与目录 {} 条，标签关联 {} 条，使用登记 {} 条，附件 {} 个，令牌 {} 个，个人模板 {} 份",
                    u.email,
                    n.spaces,
                    n.notes,
                    n.tags,
                    n.usages,
                    n.attachments,
                    n.tokens,
                    n.prefs
                );
            }
            outln!(
                io,
                "已创建{} {}（{}）",
                if admin { "管理员" } else { "用户" },
                u.email,
                u.id
            );
            Ok(0)
        }
        (Some("user"), Some("set-password")) => {
            let Some(email) = rest.first().map(|e| normalize_email(e)) else {
                errln!(io, "用法：note-server user set-password <邮箱>");
                return Ok(2);
            };
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, &email)? else {
                errln!(io, "没有邮箱为 {email} 的用户");
                return Ok(3);
            };
            let pw = read_password(io)?;
            if let Err(e) = validate_password(&pw, &email) {
                errln!(io, "{}", e.message);
                return Ok(2);
            }
            let hash = hash_password(&pw)?;
            let mut c = db.get().map_err(|e| e.message)?;
            let n = tx(&mut c, |c| {
                set_password_hash(c, &u.id, &hash)?;
                revoke_sessions(c, &u.id, None)
            })
            .map_err(|e| e.message)?;
            outln!(io, "已重置 {} 的密码，吊销了 {n} 个已登录会话", u.email);
            Ok(0)
        }
        (Some("user"), Some("list")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let list = list_users(&c).map_err(|e| e.message)?;
            if list.is_empty() {
                outln!(io, "（没有用户）");
            }
            for u in list {
                outln!(io, "{}", user_line(&u));
            }
            Ok(0)
        }
        (Some("user"), Some(action @ ("set-role" | "disable" | "enable" | "verify"))) => {
            let Some(email) = rest.first().map(|e| normalize_email(e)) else {
                errln!(io, "用法：note-server user {action} <邮箱>");
                return Ok(2);
            };
            let role = if action == "set-role" {
                match rest.get(1).map(String::as_str) {
                    Some(r) if ROLES.contains(&r) => Some(r.to_string()),
                    _ => {
                        errln!(io, "用法：note-server user set-role <邮箱> admin|member");
                        return Ok(2);
                    }
                }
            } else {
                None
            };
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, &email)? else {
                errln!(io, "没有邮箱为 {email} 的用户");
                return Ok(3);
            };
            let status = match action {
                "disable" => Some("disabled"),
                "enable" => Some("active"),
                _ => None,
            };
            let verified = (action == "verify").then_some(true);
            let mut c = db.get().map_err(|e| e.message)?;
            let u = tx(&mut c, |c| {
                update_user_admin(c, &u.id, status, role.as_deref(), verified, None)
            })
            .map_err(|e| e.message)?;
            outln!(io, "已更新：{}", user_line(&u));
            Ok(0)
        }
        (Some("user"), _) => {
            errln!(io, "{USAGE}");
            Ok(2)
        }

        // ---------- 统一身份映射 ----------
        (Some("sso-link"), _) => {
            let (Some(tenant), Some(ext), Some(email)) = (args.get(1), args.get(2), args.get(3))
            else {
                errln!(io, "用法：note-server sso-link <tenant> <ext_user> <邮箱>");
                return Ok(2);
            };
            let (tenant, ext) = (tenant.trim(), ext.trim());
            if !crate::users::valid_sso_part(tenant) || !crate::users::valid_sso_part(ext) {
                errln!(
                    io,
                    "tenant 与 ext_user 不能为空，且不能含控制字符、不超过 200 个字符"
                );
                return Ok(2);
            }
            let email = normalize_email(email);
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, &email)? else {
                errln!(io, "没有邮箱为 {email} 的用户（sso-link 不会自动建号）");
                return Ok(3);
            };
            let c = db.get().map_err(|e| e.message)?;
            crate::users::link_sso(&c, tenant, ext, &u.id).map_err(|e| e.message)?;
            outln!(io, "已关联：({tenant}, {ext}) -> {}", u.email);
            Ok(0)
        }
        (Some("sso-unlink"), _) => {
            let (Some(tenant), Some(ext)) = (args.get(1), args.get(2)) else {
                errln!(io, "用法：note-server sso-unlink <tenant> <ext_user>");
                return Ok(2);
            };
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            if crate::users::unlink_sso(&c, tenant.trim(), ext.trim()).map_err(|e| e.message)? {
                outln!(io, "已解除关联：({}, {})", tenant.trim(), ext.trim());
                Ok(0)
            } else {
                errln!(io, "没有找到 ({}, {}) 的关联", tenant.trim(), ext.trim());
                Ok(3)
            }
        }

        // ---------- 邀请码 ----------
        (Some("invite"), Some("create")) => {
            let (o, _) = parse_opts(rest, &[("max-uses", true), ("days", true), ("note", true)])?;
            let int = |k: &str, min: i64, max: i64, def: i64| -> Result<i64, String> {
                match o.get(k) {
                    None => Ok(def),
                    Some(v) => v
                        .parse::<i64>()
                        .ok()
                        .filter(|n| (min..=max).contains(n))
                        .ok_or_else(|| format!("--{k} 必须是 {min}–{max} 的整数")),
                }
            };
            let max_uses = int("max-uses", 1, 100, 1)?;
            let days = int("days", 1, 90, 7)?;
            let note = o.get("note").cloned().unwrap_or_default();
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let inv = create_invite(&c, max_uses, days, &note, None).map_err(|e| e.message)?;
            let base = std::env::var("NOTE_PUBLIC_URL").unwrap_or_default();
            if let Ok(Some(base)) = crate::config::normalize_public_url(Some(&base)) {
                outln!(io, "注册链接：{base}#/register?invite={}", inv.code);
            }
            outln!(
                io,
                "可用 {max_uses} 次，{} 前有效（id {}）。邀请码：",
                inv.expires_at,
                inv.id
            );
            outln!(io, "{}", inv.code);
            Ok(0)
        }
        (Some("invite"), Some("list")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let list = list_invites(&c).map_err(|e| e.message)?;
            if list.is_empty() {
                outln!(io, "（没有邀请码）");
            }
            for i in list {
                outln!(
                    io,
                    "{}",
                    [
                        i.id.clone(),
                        i.code.clone(),
                        i.state().to_string(),
                        format!("已用 {}/{}", i.used_count, i.max_uses),
                        format!("到期 {}", i.expires_at),
                        i.note.clone()
                    ]
                    .join("\t")
                );
            }
            Ok(0)
        }
        (Some("invite"), Some("revoke")) => {
            let Some(id) = rest.first() else {
                errln!(io, "需要邀请码 id");
                return Ok(2);
            };
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let ok = revoke_invite(&c, id).map_err(|e| e.message)?;
            outln!(
                io,
                "{}",
                if ok {
                    format!("已作废 {id}")
                } else {
                    format!("未找到邀请码 {id}")
                }
            );
            Ok(if ok { 0 } else { 1 })
        }
        (Some("invite"), _) => {
            errln!(io, "用法：note-server invite create|list|revoke");
            Ok(2)
        }

        // ---------- 站点设置 ----------
        (Some("settings"), Some("get")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let v = site_settings_json(&c).map_err(|e| e.message)?;
            outln!(
                io,
                "{}",
                serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        (Some("settings"), Some("set")) => {
            let (key, value) = (rest.first().map(String::as_str), rest.get(1));
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            match (key, value) {
                (Some("registration"), Some(v)) if REGISTRATION_MODES.contains(&v.as_str()) => {
                    set_registration_mode(&c, v).map_err(|e| e.message)?;
                    outln!(io, "注册方式已设为 {v}");
                }
                (Some("site-name"), Some(v)) => {
                    set_site_name(&c, v).map_err(|e| e.message)?;
                    outln!(io, "站点名称已设为 {}", crate::jsutil::js_trim(v));
                }
                _ => {
                    errln!(
                        io,
                        "用法：note-server settings set registration invite|open|closed\n      note-server settings set site-name <站点名称>"
                    );
                    return Ok(2);
                }
            }
            Ok(0)
        }
        (Some("settings"), _) => {
            errln!(io, "用法：note-server settings get | set ...");
            Ok(2)
        }

        // ---------- 令牌 ----------
        (Some("token"), Some("create")) => {
            let (o, _) = parse_opts(rest, &[("name", true), ("scopes", true), ("user", true)])?;
            let (Some(name), Some(scopes), Some(email)) =
                (o.get("name"), o.get("scopes"), o.get("user"))
            else {
                errln!(io, "需要 --user <邮箱>、--name 和 --scopes");
                return Ok(2);
            };
            let scopes = parse_scopes(scopes)?;
            if scopes.is_empty() {
                errln!(io, "--scopes 不能为空");
                return Ok(2);
            }
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, email)? else {
                errln!(io, "没有邮箱为 {} 的用户", normalize_email(email));
                return Ok(3);
            };
            if scopes.iter().any(|s| s == "admin") && !u.is_admin() {
                errln!(io, "{} 不是管理员，不能签发带 admin 的令牌", u.email);
                return Ok(2);
            }
            let c = db.get().map_err(|e| e.message)?;
            let t = create_token(&c, &u.id, name, &scopes, "api", None).map_err(|e| e.message)?;
            outln!(
                io,
                "已为 {} 创建令牌 {}（{}），只显示这一次：",
                u.email,
                t.id,
                scopes.join(",")
            );
            outln!(io, "{}", t.token);
            Ok(0)
        }
        (Some("token"), Some("list")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let list = list_tokens(&c).map_err(|e| e.message)?;
            if list.is_empty() {
                outln!(io, "（没有令牌）");
            }
            let now = crate::jsutil::now_ms();
            for (t, email) in list {
                let state = match (
                    &t.revoked_at,
                    t.expires_at
                        .as_deref()
                        .and_then(crate::jsutil::parse_iso_ms),
                ) {
                    (Some(r), _) => format!("已吊销 {r}"),
                    (None, Some(e)) if e < now => "已过期".into(),
                    _ => "有效".into(),
                };
                outln!(
                    io,
                    "{}",
                    [
                        t.id,
                        email.unwrap_or_else(|| "（无主）".into()),
                        t.kind,
                        t.scopes.join(","),
                        state,
                        format!("创建 {}", t.created_at),
                        format!("最近使用 {}", t.last_used_at.unwrap_or_else(|| "-".into())),
                        t.name
                    ]
                    .join("\t")
                );
            }
            Ok(0)
        }
        (Some("token"), Some("revoke")) => {
            let Some(id) = rest.first() else {
                errln!(io, "需要令牌 id");
                return Ok(2);
            };
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let ok = revoke_token(&c, id).map_err(|e| e.message)?;
            outln!(
                io,
                "{}",
                if ok {
                    format!("已吊销 {id}")
                } else {
                    format!("未找到有效令牌 {id}")
                }
            );
            Ok(if ok { 0 } else { 1 })
        }

        // ---------- 文件存储 ----------
        (Some("files"), Some("check-s3")) => {
            let cfg = crate::objstore::FilesConfig::from_env(&crate::config::EnvSource::Process)?;
            let selected = match args.get(2).map(String::as_str) {
                Some(id) if id != "s3" => cfg.nodes.get(id).map(|node| node.config.clone()),
                _ => cfg.s3,
            };
            let Some(s3) = selected else {
                errln!(io, "没有配置指定的 S3 存储节点");
                return Ok(2);
            };
            let desc = format!("{} 存储桶 {} 前缀「{}」", s3.endpoint, s3.bucket, s3.prefix);
            let store = crate::objstore::S3Store::new(s3)?;
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| e.to_string())?;
            match rt.block_on(store.check()) {
                Ok(()) => {
                    outln!(io, "S3 可用：{desc}（写入、读取、删除探测对象都成功）");
                    Ok(0)
                }
                Err(e) => {
                    errln!(io, "S3 不可用：{desc}：{e}");
                    Ok(1)
                }
            }
        }
        (Some("files"), _) => {
            errln!(io, "{USAGE}");
            Ok(2)
        }

        // ---------- 运维 ----------
        (Some("backup"), target) => {
            let Some(target) = target else {
                errln!(io, "需要目标文件路径");
                return Ok(2);
            };
            let db = open_db(data_dir)?;
            let file = backup_database(&db, Path::new(target))?;
            let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
            outln!(io, "已备份到 {}（{size} 字节）", file.display());
            Ok(0)
        }
        (Some("vault-keygen"), target) => {
            let Some(target) = target else {
                errln!(io, "需要密钥文件路径");
                return Ok(2);
            };
            crate::vaultkey::generate_key_file(Path::new(target))?;
            outln!(
                io,
                "已生成 {target}（权限 600，请单独备份，丢失后已保存的密码无法解密）"
            );
            Ok(0)
        }
        (Some("reindex"), _) => {
            let db = open_db(data_dir)?;
            let mut c = db.get().map_err(|e| e.message)?;
            let n = plain_store().rebuild_index(&mut c).map_err(|e| e.message)?;
            outln!(io, "已重建 {n} 条笔记的全文索引");
            Ok(0)
        }
        (Some("import-xhs"), _) => {
            let (o, pos) = parse_opts(&args[1..], &[("user", true)])?;
            let (Some(file), Some(email)) = (pos.first(), o.get("user")) else {
                errln!(io, "用法：note-server import-xhs <md路径> --user <邮箱>");
                return Ok(2);
            };
            let md = std::fs::read_to_string(file).map_err(|e| format!("无法读取 {file}：{e}"))?;
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, email)? else {
                errln!(io, "没有邮箱为 {} 的用户", normalize_email(email));
                return Ok(3);
            };
            let mut c = db.get().map_err(|e| e.message)?;
            let r = import_xhs(&plain_store(), &mut c, &u.id, &md).map_err(|e| e.message)?;
            outln!(
                io,
                "收件箱（属于 {}），新建笔记 {} 条，跳过已存在 {} 条",
                u.email,
                r.notes_created,
                r.notes_skipped
            );
            Ok(0)
        }
        (Some("xhs-links"), _) => {
            let (o, pos) = parse_opts(&args[1..], &[("user", true)])?;
            let (Some(file), Some(email)) = (pos.first(), o.get("user")) else {
                errln!(io, "用法：note-server xhs-links <csv|json> --user <邮箱>");
                return Ok(2);
            };
            let text =
                std::fs::read_to_string(file).map_err(|e| format!("无法读取 {file}：{e}"))?;
            let (items, errors) = crate::collection::parse_links_file(&text)?;
            let db = open_db(data_dir)?;
            let Some(u) = find_user(&db, email)? else {
                errln!(io, "没有邮箱为 {} 的用户", normalize_email(email));
                return Ok(3);
            };
            let mut c = db.get().map_err(|e| e.message)?;
            let site = crate::collection::site("xhs").expect("xhs");
            let mut total = crate::collection::Report::default();
            for chunk in items.chunks(crate::collection::MAX_ITEMS) {
                let r = crate::collection::import_collection(
                    &plain_store(),
                    &mut c,
                    &u.id,
                    site,
                    chunk,
                    crate::collection::Mode::LinkOnly,
                )
                .map_err(|e| e.message)?;
                total.updated += r.updated;
                total.matched_legacy += r.matched_legacy;
                total.unchanged += r.unchanged;
                total.conflicts.extend(r.conflicts);
                total.legacy_remaining = r.legacy_remaining;
            }
            outln!(
                io,
                "补上链接 {} 条（其中对上旧数据 {} 条），已是最新 {} 条，未处理 {} 条，格式错误 {} 行；还有 {} 条旧数据没有链接",
                total.updated + total.matched_legacy,
                total.matched_legacy,
                total.unchanged,
                total.conflicts.len(),
                errors.len(),
                total.legacy_remaining
            );
            for cf in &total.conflicts {
                outln!(io, "未处理\t{}\t{}\t{}", cf.reason, cf.title, cf.message);
            }
            for e in &errors {
                outln!(io, "格式错误\t{}", e.message);
            }
            Ok(0)
        }
        (Some("theme"), Some("get")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            let v = get_setting(&c, SITE_KEY)
                .map_err(|e| e.message)?
                .map(|(v, _)| v)
                .unwrap_or(serde_json::Value::Null);
            outln!(
                io,
                "{}",
                serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        (Some("theme"), Some("set")) => {
            let Some(file) = rest.first() else {
                errln!(io, "用法：note-server theme set <文件|->");
                return Ok(2);
            };
            let bytes = if file == "-" {
                let mut b = Vec::new();
                io.input
                    .read_to_end(&mut b)
                    .map_err(|e| format!("无法读取标准输入：{e}"))?;
                b
            } else {
                std::fs::read(file).map_err(|e| format!("无法读取 {file}：{e}"))?
            };
            // 与 PUT /theme/site 共用同一个校验函数
            let theme = parse_theme(&bytes).map_err(|e| format!("模板无效：{}", e.message))?;
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            put_setting(&c, SITE_KEY, &theme).map_err(|e| e.message)?;
            outln!(
                io,
                "已保存站点模板 {}（{}）",
                theme["id"].as_str().unwrap_or(""),
                theme["name"].as_str().unwrap_or("")
            );
            Ok(0)
        }
        (Some("theme"), Some("reset")) => {
            let db = open_db(data_dir)?;
            let c = db.get().map_err(|e| e.message)?;
            put_setting(&c, SITE_KEY, &serde_json::Value::Null).map_err(|e| e.message)?;
            outln!(io, "已清除站点模板，恢复内置默认");
            Ok(0)
        }
        (Some("theme"), _) => {
            errln!(io, "用法：note-server theme get | set <文件|-> | reset");
            Ok(2)
        }
        (Some("password"), _) => {
            errln!(
                io,
                "password hash 已移除：登录改为邮箱 + 密码，请用 note-server user create / user set-password"
            );
            Ok(2)
        }
        (Some("version" | "--version" | "-V"), _) => {
            outln!(io, "note-server {}", crate::config::VERSION);
            Ok(0)
        }
        (Some("help" | "--help" | "-h"), _) => {
            outln!(io, "{USAGE}");
            Ok(0)
        }
        _ => {
            errln!(io, "{USAGE}");
            Ok(2)
        }
    }
}
