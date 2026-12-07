//! 管理命令（与 Node 版 admin.ts / import-xhs.ts 的输出保持一致，脚本可用 `tail -n1` 取结果）。

use std::io::{IsTerminal, Read};
use std::path::{Path, PathBuf};

use crate::auth::{create_token, hash_password, list_tokens, parse_scopes, revoke_token};
use crate::config::{EnvSource, data_dir_from};
use crate::db::{Db, DbRef};
use crate::import_xhs::{SPACE_NAME, import_xhs};
use crate::store::Store;
use crate::theme::{SITE_KEY, get_setting, parse_theme, put_setting};

pub const USAGE: &str = "用法：
  note-server [serve]                   启动服务（默认）
  note-server token create --name <名称> --scopes read,usage[,write,admin]
  note-server token list
  note-server token revoke <id>
  note-server password hash             （从标准输入读取密码，输出 NOTE_PASSWORD_HASH 的值）
  note-server backup <目标文件>          （在线备份数据库，目标文件不能已存在）
  note-server reindex                   （重建全文索引）
  note-server import-xhs <md路径>        （导入小红书收藏清单，可重复执行）
  note-server theme get                 （输出站点模板 JSON，未设置时输出 null）
  note-server theme set <文件|->         （校验后写入站点模板，- 表示从标准输入读取）
  note-server theme reset               （清除站点模板，恢复内置默认）
  note-server version
环境变量 NOTE_DATA_DIR 指定数据目录（默认 ./.data）。";

fn open_db() -> Result<DbRef, String> {
    let dir = data_dir_from(&EnvSource::Process);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("无法创建数据目录 {}：{e}", dir.display()))?;
    Db::open(&dir.join("note.db"), 1)
}

fn plain_store() -> Store {
    Store::new(std::sync::Arc::new(|id: &str| id.to_string()))
}

/// 解析 `--name x` / `--name=x` 形式的选项。
fn opt_value(args: &[String], name: &str) -> Result<Option<String>, String> {
    let flag = format!("--{name}");
    let mut i = 0;
    let mut out = None;
    while i < args.len() {
        let a = &args[i];
        if let Some(v) = a.strip_prefix(&format!("{flag}=")) {
            out = Some(v.to_string());
        } else if a == &flag {
            let v = args
                .get(i + 1)
                .ok_or_else(|| format!("选项 {flag} 需要一个值"))?;
            out = Some(v.clone());
            i += 1;
        } else if a.starts_with("--")
            && a != "--name"
            && a != "--scopes"
            && !a.starts_with("--name=")
            && !a.starts_with("--scopes=")
        {
            return Err(format!("未知选项 {a}"));
        }
        i += 1;
    }
    Ok(out)
}

fn read_password() -> Result<String, String> {
    if std::io::stdin().is_terminal() {
        // 交互模式不回显
        return rpassword::prompt_password("请输入密码后回车：").map_err(|e| e.to_string());
    }
    let mut s = String::new();
    std::io::stdin()
        .read_to_string(&mut s)
        .map_err(|e| e.to_string())?;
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

/// 执行管理命令，返回进程退出码。
pub fn run(args: &[String]) -> i32 {
    match run_inner(args) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

fn run_inner(args: &[String]) -> Result<i32, String> {
    let cmd = args.first().map(String::as_str);
    let sub = args.get(1).map(String::as_str);
    let rest = if args.len() > 2 { &args[2..] } else { &[] };
    match (cmd, sub) {
        (Some("token"), Some("create")) => {
            let name = opt_value(rest, "name")?;
            let scopes = opt_value(rest, "scopes")?;
            let (Some(name), Some(scopes)) = (name, scopes) else {
                eprintln!("需要 --name 和 --scopes");
                return Ok(2);
            };
            let scopes = parse_scopes(&scopes)?;
            if scopes.is_empty() {
                eprintln!("--scopes 不能为空");
                return Ok(2);
            }
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            let t = create_token(&c, &name, &scopes, "api", None).map_err(|e| e.message)?;
            println!(
                "已创建令牌 {}（{}），只显示这一次：",
                t.id,
                scopes.join(",")
            );
            println!("{}", t.token);
            Ok(0)
        }
        (Some("token"), Some("list")) => {
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            let list = list_tokens(&c).map_err(|e| e.message)?;
            if list.is_empty() {
                println!("（没有令牌）");
            }
            let now = crate::jsutil::now_ms();
            for t in list {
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
                println!(
                    "{}",
                    [
                        t.id,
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
                eprintln!("需要令牌 id");
                return Ok(2);
            };
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            let ok = revoke_token(&c, id).map_err(|e| e.message)?;
            println!(
                "{}",
                if ok {
                    format!("已吊销 {id}")
                } else {
                    format!("未找到有效令牌 {id}")
                }
            );
            Ok(if ok { 0 } else { 1 })
        }
        (Some("password"), Some("hash")) => {
            let pw = read_password()?;
            if pw.is_empty() {
                eprintln!("密码不能为空");
                return Ok(2);
            }
            println!("{}", hash_password(&pw)?);
            Ok(0)
        }
        (Some("backup"), target) => {
            let Some(target) = target else {
                eprintln!("需要目标文件路径");
                return Ok(2);
            };
            let db = open_db()?;
            let file = backup_database(&db, Path::new(target))?;
            let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
            println!("已备份到 {}（{size} 字节）", file.display());
            Ok(0)
        }
        (Some("reindex"), _) => {
            let db = open_db()?;
            let mut c = db.get().map_err(|e| e.message)?;
            let n = plain_store().rebuild_index(&mut c).map_err(|e| e.message)?;
            println!("已重建 {n} 条笔记的全文索引");
            Ok(0)
        }
        (Some("import-xhs"), file) => {
            let Some(file) = file else {
                eprintln!("用法：note-server import-xhs <md路径>");
                return Ok(2);
            };
            let md = std::fs::read_to_string(file).map_err(|e| format!("无法读取 {file}：{e}"))?;
            let db = open_db()?;
            let mut c = db.get().map_err(|e| e.message)?;
            let r = import_xhs(&plain_store(), &mut c, &md).map_err(|e| e.message)?;
            println!(
                "知识库「{SPACE_NAME}」{}（{}）；新建目录 {} 个，新建笔记 {} 条，跳过已存在 {} 条",
                if r.space_created {
                    "已创建"
                } else {
                    "已存在"
                },
                r.space_id,
                r.folders_created,
                r.notes_created,
                r.notes_skipped
            );
            Ok(0)
        }
        (Some("theme"), Some("get")) => {
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            let v = get_setting(&c, SITE_KEY)
                .map_err(|e| e.message)?
                .map(|(v, _)| v)
                .unwrap_or(serde_json::Value::Null);
            println!(
                "{}",
                serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?
            );
            Ok(0)
        }
        (Some("theme"), Some("set")) => {
            let Some(file) = rest.first() else {
                eprintln!("用法：note-server theme set <文件|->");
                return Ok(2);
            };
            let bytes = if file == "-" {
                let mut b = Vec::new();
                std::io::stdin()
                    .read_to_end(&mut b)
                    .map_err(|e| format!("无法读取标准输入：{e}"))?;
                b
            } else {
                std::fs::read(file).map_err(|e| format!("无法读取 {file}：{e}"))?
            };
            // 与 PUT /theme/site 共用同一个校验函数
            let theme = parse_theme(&bytes).map_err(|e| format!("模板无效：{}", e.message))?;
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            put_setting(&c, SITE_KEY, &theme).map_err(|e| e.message)?;
            println!(
                "已保存站点模板 {}（{}）",
                theme["id"].as_str().unwrap_or(""),
                theme["name"].as_str().unwrap_or("")
            );
            Ok(0)
        }
        (Some("theme"), Some("reset")) => {
            let db = open_db()?;
            let c = db.get().map_err(|e| e.message)?;
            put_setting(&c, SITE_KEY, &serde_json::Value::Null).map_err(|e| e.message)?;
            println!("已清除站点模板，恢复内置默认");
            Ok(0)
        }
        (Some("theme"), _) => {
            eprintln!("用法：note-server theme get | set <文件|-> | reset");
            Ok(2)
        }
        (Some("version" | "--version" | "-V"), _) => {
            println!("note-server {}", crate::config::VERSION);
            Ok(0)
        }
        (Some("help" | "--help" | "-h"), _) => {
            println!("{USAGE}");
            Ok(0)
        }
        _ => {
            eprintln!("{USAGE}");
            Ok(2)
        }
    }
}
