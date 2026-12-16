//! 检查：会出现在接口响应里的中文文案都有英文对照（src/i18n/en.rs）。
//!
//! 扫描下列源文件（截到 `#[cfg(test)]` 为止）中的所有含中文的字符串字面量，跳过注释、
//! 日志宏（tracing / println / eprintln）、`expect(...)` 与 `panic!(...)`。
//! 每个字面量把 `{占位}` 换成 `x` 后交给翻译，结果里不能再有中文；
//! 确实不该翻译的（数据约定、给模型的提示词、存库的默认名等）写进 `NOT_UI`。

use note_server::i18n::{Lang, tr};

const FILES: &[&str] = &[
    "account.rs",
    "app.rs",
    "auth.rs",
    "classifier.rs",
    "collection.rs",
    "errors.rs",
    "files.rs",
    "netguard.rs",
    "store.rs",
    "theme.rs",
    "users.rs",
];

/// 不扫描的源文件及理由。新增源文件必须放进 `FILES` 或这里（见 `every_source_file_is_classified`）。
const SKIP_FILES: &[(&str, &str)] = &[
    ("admin.rs", "命令行管理命令，不翻译"),
    ("main.rs", "启动与命令行入口"),
    ("server.rs", "启动日志"),
    ("config.rs", "启动配置错误"),
    ("db.rs", "迁移与启动错误"),
    (
        "mail.rs",
        "邮件文案在 i18n 语言包里；其余为 SMTP 配置错误与日志",
    ),
    ("media.rs", "图片处理错误只进日志"),
    (
        "objstore.rs",
        "对象存储错误只进日志，用户看到固定的「保存到文件存储失败」等",
    ),
    ("enrich.rs", "补全失败原因不返回给客户端；站点名是数据"),
    ("attachments.rs", "无界面文案"),
    ("share.rs", "分享文本清洗用的正则（匹配中文 App 文案）"),
    ("import_xhs.rs", "命令行导入；知识库名与正文模板是数据约定"),
    ("downloads.rs", "无界面文案"),
    ("static_files.rs", "无界面文案"),
    ("text.rs", "无界面文案"),
    ("tokenize.rs", "分词"),
    ("jsutil.rs", "无界面文案"),
    ("types.rs", "无界面文案"),
    ("ulid.rs", "无界面文案"),
    ("lib.rs", "模块声明"),
];

/// 按开头匹配的非界面文案（长文本）。
const NOT_UI_PREFIX: &[&str] = &[
    // classifier::SYSTEM_PROMPT：给模型的系统提示词
    "你是个人笔记的整理助手。",
];

/// 不是界面文案的中文字面量（按源码原文）。
const NOT_UI: &[&str] = &[
    // 内部错误的详情只进日志，用户看到的是「服务器内部错误」
    "数据库错误：{e}",
    "IO 错误：{e}",
    "后台任务失败：{e}",
    "读不到文件：{e}",
    "新建用户后读取失败",
    "读取用户失败",
    "生成邀请码失败",
    // 启动配置与 HTTP 客户端初始化（只在日志 / 命令行出现）
    "无法创建 HTTP 客户端：{e}",
    "N 必须是大于 1 的 2 的幂",
    "scrypt 参数所需内存超过上限",
    // 存进数据库的默认名称与令牌名（数据，不随界面语言变化）
    "web 登录 {ip}",
    "web 统一登录 {ip}",
    "未命名目录",
    "未命名",
    "新建文件夹",
    "下载的文件",
    "笔记",
    // 收藏同步：知识库名、目录名与正文模板，按名字匹配已有数据
    "未分组",
    "小红书收藏",
    "从小红书收藏同步，按专辑分目录",
    "小红书",
    "专辑",
    "作者",
    "B站收藏",
    "从 B 站收藏夹同步，按收藏夹分目录",
    "哔哩哔哩",
    "收藏夹",
    "UP 主",
    "知乎收藏",
    "从知乎收藏夹同步，按收藏夹分目录",
    "知乎",
    "抖音收藏",
    "从抖音收藏同步，按收藏夹分目录",
    "抖音",
    "[在{}查看原文]({})\n",
    "- 时长：{}",
    "{}收藏 {}",
    "[查看原文]({url})\n",
    // 分类服务：给模型的提示词
    "（无）",
    " 说明={}",
    "- id={} 名称={}{desc}",
    "## 已有知识库",
    "## 已有标签",
    "## 待整理的笔记",
    "类型：{}",
    "标题：{}",
    "当前标签：{cur_tags}",
    "来源：{} {url}",
    "来源标题：{t}",
    "来源摘要：{d}",
    "正文：",
    "（空）",
    "、",
    "- {}：{}",
    // theme.rs：路径名的内部比较值（显示时经翻译）
    "模板",
];

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(c, '\u{3000}'..='\u{303f}' | '\u{4e00}'..='\u{9fff}' | '\u{ff00}'..='\u{ffef}')
    })
}

/// 极简 Rust 词法扫描：返回（行号，字面量源码原文）。
fn literals(src: &str) -> Vec<(usize, String)> {
    let src = match src.find("#[cfg(test)]") {
        Some(i) => &src[..i],
        None => src,
    };
    let b: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    let mut line = 1;
    // 最近的代码字符（去掉空白），用于识别括号前的宏名 / 方法名
    let mut recent = String::new();
    // 括号栈：true 表示这对括号里的字面量要跳过
    let mut stack: Vec<bool> = Vec::new();
    const SKIP: &[&str] = &[
        "info!",
        "warn!",
        "error!",
        "debug!",
        "trace!",
        "println!",
        "eprintln!",
        "panic!",
        "unreachable!",
        ".expect",
        "Regex::new",
    ];
    while i < b.len() {
        let c = b[i];
        if c == '\n' {
            line += 1;
        }
        // 注释
        if c == '/' && b.get(i + 1) == Some(&'/') {
            while i < b.len() && b[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && b.get(i + 1) == Some(&'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == '*' && b[i + 1] == '/') {
                if b[i] == '\n' {
                    line += 1;
                }
                i += 1;
            }
            i += 2;
            continue;
        }
        // 原始字符串 r"..." / r#"..."#
        if c == 'r' && (b.get(i + 1) == Some(&'"') || b.get(i + 1) == Some(&'#')) {
            let prev_ident = i > 0 && (b[i - 1].is_alphanumeric() || b[i - 1] == '_');
            if !prev_ident {
                let mut j = i + 1;
                let mut hashes = 0;
                while b.get(j) == Some(&'#') {
                    hashes += 1;
                    j += 1;
                }
                if b.get(j) == Some(&'"') {
                    let start_line = line;
                    j += 1;
                    let mut s = String::new();
                    loop {
                        if j >= b.len() {
                            break;
                        }
                        if b[j] == '"' && (0..hashes).all(|k| b.get(j + 1 + k) == Some(&'#')) {
                            j += 1 + hashes;
                            break;
                        }
                        if b[j] == '\n' {
                            line += 1;
                        }
                        s.push(b[j]);
                        j += 1;
                    }
                    if !stack.iter().any(|x| *x) {
                        out.push((start_line, s));
                    }
                    i = j;
                    recent.push('"');
                    continue;
                }
            }
        }
        if c == '"' {
            let start_line = line;
            let mut j = i + 1;
            let mut s = String::new();
            while j < b.len() && b[j] != '"' {
                if b[j] == '\\' {
                    let n = b.get(j + 1).copied().unwrap_or(' ');
                    match n {
                        'n' => s.push('\n'),
                        't' => s.push('\t'),
                        '"' => s.push('"'),
                        '\\' => s.push('\\'),
                        '\'' => s.push('\''),
                        '\n' => {
                            // 续行：跳过换行与下一行开头的空白
                            line += 1;
                            j += 2;
                            while j < b.len() && b[j].is_whitespace() {
                                if b[j] == '\n' {
                                    line += 1;
                                }
                                j += 1;
                            }
                            continue;
                        }
                        other => {
                            s.push('\\');
                            s.push(other);
                        }
                    }
                    j += 2;
                    continue;
                }
                if b[j] == '\n' {
                    line += 1;
                }
                s.push(b[j]);
                j += 1;
            }
            if !stack.iter().any(|x| *x) {
                out.push((start_line, s));
            }
            i = j + 1;
            recent.push('"');
            continue;
        }
        // 字符字面量与生命周期
        if c == '\'' {
            if b.get(i + 1) == Some(&'\\') {
                let mut j = i + 2;
                while j < b.len() && b[j] != '\'' {
                    j += 1;
                }
                i = j + 1;
                continue;
            }
            if b.get(i + 2) == Some(&'\'') {
                i += 3;
                continue;
            }
        }
        if c == '(' {
            let skip = SKIP.iter().any(|m| recent.ends_with(m));
            stack.push(skip);
        } else if c == ')' {
            stack.pop();
        }
        if !c.is_whitespace() {
            recent.push(c);
            if recent.len() > 64 {
                let cut = recent.len() - 32;
                let cut = (cut..recent.len())
                    .find(|k| recent.is_char_boundary(*k))
                    .unwrap();
                recent.drain(..cut);
            }
        }
        i += 1;
    }
    out
}

/// 把格式占位换成样例值：`{}`、`{name}`、`{:?}`、`{0}` → x；`{{` / `}}` → 字面花括号。
fn sample(s: &str) -> String {
    let re = regex::Regex::new(r"\{\{|\}\}|\{[A-Za-z0-9_.]*(:[^{}]*)?\}").unwrap();
    re.replace_all(s, |m: &regex::Captures| match &m[0] {
        "{{" => "{".to_string(),
        "}}" => "}".to_string(),
        _ => "x".to_string(),
    })
    .into_owned()
}

#[test]
fn every_ui_message_has_english() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut missing = Vec::new();
    let mut checked = 0;
    for f in FILES {
        let src = std::fs::read_to_string(dir.join(f)).unwrap();
        for (line, lit) in literals(&src) {
            if !has_cjk(&lit)
                || NOT_UI.contains(&lit.as_str())
                || NOT_UI_PREFIX.iter().any(|p| lit.starts_with(p))
            {
                continue;
            }
            checked += 1;
            let s = sample(&lit);
            let en = tr(Lang::En, &s);
            if has_cjk(&en) {
                missing.push(format!("src/{f}:{line}: {lit:?} → {en:?}"));
            }
        }
    }
    assert!(
        checked > 150,
        "扫描到的文案太少（{checked}），扫描器可能坏了"
    );
    assert!(
        missing.is_empty(),
        "以下 {} 条文案没有英文（加到 src/i18n/en.rs，或确实不是界面文案就加到 NOT_UI）：\n{}",
        missing.len(),
        missing.join("\n")
    );
}

#[test]
fn not_ui_entries_still_exist() {
    // 防止 NOT_UI 里留下源码中已经不存在的条目
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let all: Vec<String> = FILES
        .iter()
        .flat_map(|f| {
            literals(&std::fs::read_to_string(dir.join(f)).unwrap())
                .into_iter()
                .map(|(_, l)| l)
        })
        .collect();
    for n in NOT_UI {
        assert!(
            all.iter().any(|l| l == n),
            "NOT_UI 里的 {n:?} 在源码中已找不到"
        );
    }
}

#[test]
fn every_source_file_is_classified() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for e in std::fs::read_dir(&dir).unwrap() {
        let name = e.unwrap().file_name().to_string_lossy().into_owned();
        if !name.ends_with(".rs") {
            continue;
        }
        assert!(
            FILES.contains(&name.as_str()) || SKIP_FILES.iter().any(|(f, _)| *f == name),
            "src/{name} 既不在 FILES 也不在 SKIP_FILES：含接口文案就加到 FILES，否则写明理由加到 SKIP_FILES"
        );
        // 扫描在第一个 #[cfg(test)] 处截断，它必须是文件末尾的测试模块
        if FILES.contains(&name.as_str()) {
            let src = std::fs::read_to_string(dir.join(&name)).unwrap();
            if let Some(i) = src.find("#[cfg(test)]") {
                assert!(
                    src[i..]
                        .trim_start_matches("#[cfg(test)]")
                        .trim_start()
                        .starts_with("mod tests"),
                    "src/{name} 的第一个 #[cfg(test)] 不是测试模块，扫描会漏掉后面的代码"
                );
            }
        }
    }
}
