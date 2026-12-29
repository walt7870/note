//! 数据库：rusqlite（内置 SQLite，含 FTS5），WAL 模式；schema 版本表 + 有序迁移。
//! v1 迁移 SQL 与早期 Node 版逐字一致；v2 起为 Rust 版新增（v2 settings 表，v3 多用户），
//! 升级后的数据库不能再被旧程序打开（旧程序会报 schema 版本过高），升级前先备份。
//!
//! 并发模型：一个小连接池（默认 4 个连接），所有数据库操作放在 `spawn_blocking` 中执行；
//! 写事务一律 `BEGIN IMMEDIATE`，配合 `busy_timeout = 5000` 让写入串行化。

use rusqlite::{Connection, TransactionBehavior};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use crate::errors::{ApiError, ApiResult};

/// 有序迁移列表。下标 i 的迁移把 schema 从版本 i 升到 i+1。只允许在末尾追加，不得修改已发布的迁移。
const MIGRATIONS: &[&str] = &[
    // v1：初始结构
    r#"
      CREATE TABLE spaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon TEXT,
        sort_order REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- seq 为显式整数主键，作为 FTS 表的 rowid（VACUUM 后保持不变）
      CREATE TABLE notes (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        title_auto INTEGER NOT NULL DEFAULT 0, -- 1 表示标题由系统推导，可被来源补全覆盖
        body_md TEXT NOT NULL DEFAULT '',
        excerpt TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'inbox',
        visibility TEXT NOT NULL DEFAULT 'private',
        space_id TEXT REFERENCES spaces(id),
        parent_id TEXT,
        sort_order REAL NOT NULL DEFAULT 0,
        client_id TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX notes_updated ON notes(updated_at DESC, id DESC);
      CREATE INDEX notes_space_parent ON notes(space_id, parent_id, sort_order);
      CREATE INDEX notes_status ON notes(status);

      CREATE TABLE note_tags (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        tag TEXT NOT NULL,
        PRIMARY KEY (note_id, tag)
      );
      CREATE INDEX note_tags_tag ON note_tags(tag);

      CREATE TABLE sources (
        note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        app TEXT NOT NULL,
        url TEXT,
        original_url TEXT,
        raw_payload TEXT,
        meta TEXT, -- JSON
        enrich_status TEXT NOT NULL DEFAULT 'none',
        enrich_error TEXT,
        device TEXT
      );

      CREATE TABLE usages (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        project TEXT NOT NULL,
        ref TEXT NOT NULL DEFAULT '',
        by_name TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL
      );
      CREATE INDEX usages_note ON usages(note_id);

      CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        note_id TEXT REFERENCES notes(id) ON DELETE SET NULL,
        sha256 TEXT NOT NULL,
        mime TEXT NOT NULL,
        name TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX attachments_note ON attachments(note_id);
      CREATE INDEX attachments_sha ON attachments(sha256);

      CREATE TABLE tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, -- 只存 SHA-256
        scopes TEXT NOT NULL,
        kind TEXT NOT NULL, -- session（Web 登录）或 api（长期令牌）
        created_at TEXT NOT NULL,
        expires_at TEXT,
        last_used_at TEXT,
        revoked_at TEXT
      );

      -- 全文索引：写入的是预处理后、空格分隔的词元文本
      CREATE VIRTUAL TABLE notes_fts USING fts5(
        title, body, extra,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    "#,
    // v2：键值设置（主题模板等），value 为 JSON 文本
    r#"
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    "#,
    // v3：多用户。新增 users / invites / email_tokens / user_settings；
    // 业务表加 user_id（已有数据为 NULL，即「无主」，由第一个管理员认领，见 users::claim_orphans）。
    // notes 的 client_id 原为全局 UNIQUE，改为 (user_id, client_id) 唯一，需要重建 notes 表：
    // 本步骤在 foreign_keys = OFF 下执行（见 FK_OFF_STEPS），保留 seq（全文索引的 rowid）。
    r#"
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,              -- trim + 小写后保存
        password_hash TEXT NOT NULL,             -- scrypt$N$r$p$盐$哈希
        display_name TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'member',     -- admin | member
        status TEXT NOT NULL DEFAULT 'active',   -- active | disabled
        email_verified_at TEXT,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE invites (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        max_uses INTEGER NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );

      -- 谁用哪个邀请码注册了账号（邮箱已存在时邀请码照样计数，但这里没有记录）
      CREATE TABLE invite_uses (
        invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        used_at TEXT NOT NULL,
        PRIMARY KEY (invite_id, user_id)
      );

      -- 邮箱验证与重置密码的一次性令牌，只存 SHA-256
      CREATE TABLE email_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,                      -- verify | reset
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE INDEX email_tokens_user ON email_tokens(user_id, kind);

      -- 个人设置（个人模板等），value 为 JSON 文本
      CREATE TABLE user_settings (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      );

      ALTER TABLE spaces ADD COLUMN user_id TEXT REFERENCES users(id);
      CREATE INDEX spaces_user ON spaces(user_id, sort_order);

      CREATE TABLE notes_v3 (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        user_id TEXT REFERENCES users(id),
        kind TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        title_auto INTEGER NOT NULL DEFAULT 0,
        body_md TEXT NOT NULL DEFAULT '',
        excerpt TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'inbox',
        visibility TEXT NOT NULL DEFAULT 'private',
        space_id TEXT REFERENCES spaces(id),
        parent_id TEXT,
        sort_order REAL NOT NULL DEFAULT 0,
        client_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        UNIQUE (user_id, client_id)
      );
      INSERT INTO notes_v3 (seq, id, user_id, kind, title, title_auto, body_md, excerpt, status, visibility,
                            space_id, parent_id, sort_order, client_id, created_at, updated_at, version)
        SELECT seq, id, NULL, kind, title, title_auto, body_md, excerpt, status, visibility,
               space_id, parent_id, sort_order, client_id, created_at, updated_at, version FROM notes;
      DROP TABLE notes;
      ALTER TABLE notes_v3 RENAME TO notes;
      CREATE INDEX notes_updated ON notes(user_id, updated_at DESC, id DESC);
      CREATE INDEX notes_space_parent ON notes(user_id, space_id, parent_id, sort_order);
      CREATE INDEX notes_status ON notes(user_id, status);

      ALTER TABLE note_tags ADD COLUMN user_id TEXT REFERENCES users(id);
      CREATE INDEX note_tags_user_tag ON note_tags(user_id, tag);

      ALTER TABLE usages ADD COLUMN user_id TEXT REFERENCES users(id);

      ALTER TABLE attachments ADD COLUMN user_id TEXT REFERENCES users(id);
      CREATE INDEX attachments_user_sha ON attachments(user_id, sha256);

      ALTER TABLE tokens ADD COLUMN user_id TEXT REFERENCES users(id);
      CREATE INDEX tokens_user ON tokens(user_id, kind);
    "#,
    // v4：图片处理（去定位后的显示文件、原图、缩略图、预览图）与每个用户的图片空间
    // sha256/mime/size 指对外显示的文件；orig_* 只在原图与显示文件不同时填写（原图只有作者本人能下载）。
    // media_state：pending 未处理（旧数据，由后台补处理）；ready 可显示；original_only 只有原图（不给签名地址看）。
    r#"
      ALTER TABLE attachments ADD COLUMN orig_sha256 TEXT;
      ALTER TABLE attachments ADD COLUMN orig_mime TEXT;
      ALTER TABLE attachments ADD COLUMN orig_size INTEGER;
      ALTER TABLE attachments ADD COLUMN thumb_sha256 TEXT;
      ALTER TABLE attachments ADD COLUMN preview_sha256 TEXT;
      ALTER TABLE attachments ADD COLUMN width INTEGER;
      ALTER TABLE attachments ADD COLUMN height INTEGER;
      ALTER TABLE attachments ADD COLUMN media_state TEXT NOT NULL DEFAULT 'pending';
      CREATE INDEX attachments_state ON attachments(media_state);
      CREATE INDEX attachments_orig ON attachments(orig_sha256);
      CREATE INDEX attachments_thumb ON attachments(thumb_sha256);
      CREATE INDEX attachments_preview ON attachments(preview_sha256);
      ALTER TABLE users ADD COLUMN storage_quota INTEGER;
    "#,
    // v6：文件管理（与图片附件分开：任意类型、可放 S3、按文件夹组织）
    r#"
      CREATE TABLE files (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        parent_id TEXT,
        kind TEXT NOT NULL,            -- folder / file
        name TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        mime TEXT,
        sha256 TEXT,
        backend TEXT,                  -- local / s3（文件夹为空）
        object_key TEXT,               -- 服务端生成，不含用户文件名
        status TEXT NOT NULL DEFAULT 'ready', -- ready / importing / failed
        source_url TEXT,               -- 转存的原链接
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX files_parent ON files(user_id, parent_id);
      CREATE UNIQUE INDEX files_name ON files(user_id, IFNULL(parent_id, ''), name);
      CREATE INDEX files_status ON files(status);
      ALTER TABLE users ADD COLUMN files_quota INTEGER;
    "#,
    // 统一用户体系（ai-native-id）：外部身份 (tenant, user) 到笔记账号的映射；只做映射，不自动建号
    r#"
      CREATE TABLE sso_identities (
        tenant_key TEXT NOT NULL,
        ext_user TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        PRIMARY KEY (tenant_key, ext_user)
      );
      CREATE INDEX sso_identities_user ON sso_identities(user_id);
    "#,
    // 旧文档没有独立编写时间；同步收藏的 collected_at 已规范化为 UTC 毫秒。
    r#"
      ALTER TABLE notes ADD COLUMN recent_at TEXT NOT NULL DEFAULT '';
      UPDATE notes SET recent_at = CASE WHEN kind = 'clip' THEN
        COALESCE((SELECT CASE WHEN json_valid(meta) THEN json_extract(meta, '$.collected_at') END
                  FROM sources WHERE note_id = notes.id), created_at)
        ELSE updated_at END;
      CREATE INDEX notes_recent ON notes(user_id, recent_at DESC, id DESC);
    "#,
    // 原始素材可支撑多篇文档，版本用于判断是否需要重新阅读。
    r#"
      CREATE TABLE knowledge_sources (
        doc_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        material_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        material_version INTEGER NOT NULL,
        PRIMARY KEY (doc_id, material_id),
        CHECK(doc_id <> material_id)
      );
      CREATE INDEX knowledge_material ON knowledge_sources(material_id, material_version);
    "#,
    // 需求与团队（docs/PLAN-requirements.md）：需求归作者所有，可分享给团队或同团队的个人，接收方只读。
    // 需求附件是作者「文件」里的记录，parent_id 为 `req:<需求 id>`，不出现在「文件」列表里。
    r#"
      CREATE TABLE teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        invite_code TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE team_members (
        team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        role TEXT NOT NULL DEFAULT 'member',   -- owner | member
        joined_at TEXT NOT NULL,
        PRIMARY KEY (team_id, user_id)
      );
      CREATE INDEX team_members_user ON team_members(user_id);

      CREATE TABLE requirements (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',      -- draft | open | doing | done | closed
        priority TEXT NOT NULL DEFAULT 'normal',   -- low | normal | high | urgent
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX requirements_user ON requirements(user_id, updated_at);

      -- 分享目标：team（团队全体成员）或 user（同团队的个人）
      CREATE TABLE requirement_shares (
        req_id TEXT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (req_id, target_type, target_id)
      );
      CREATE INDEX requirement_shares_target ON requirement_shares(target_type, target_id);
    "#,
    // 通用分享与密钥箱（docs/PLAN-sharing-vault.md）：需求、密钥箱、笔记、文件统一用 shares 分享给
    // 个人 / 团队 / 公网链接；requirement_shares 的数据搬过来后删除。
    // 密钥箱的 secret、notes 与公网链接令牌（token_enc）用独立密钥文件加密，库里只有密文。
    r#"
      CREATE TABLE shares (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id),
        res_type TEXT NOT NULL,          -- req | vault | note | file
        res_id TEXT NOT NULL,
        target_type TEXT NOT NULL,       -- user | team | public
        target_id TEXT,                  -- public 为空
        token_hash TEXT UNIQUE,          -- 公网链接令牌的 SHA-256
        token_enc BLOB,                  -- 公网链接令牌密文（所有者再次复制用）
        code_hash TEXT,                  -- 访问码 HMAC
        expires_at TEXT,
        max_views INTEGER,
        view_count INTEGER NOT NULL DEFAULT 0,
        failed_codes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE UNIQUE INDEX shares_member ON shares(res_type, res_id, target_type, target_id)
        WHERE target_type != 'public';
      CREATE INDEX shares_target ON shares(target_type, target_id);
      CREATE INDEX shares_owner ON shares(owner_id, created_at);
      INSERT INTO shares (id, owner_id, res_type, res_id, target_type, target_id, created_at)
        SELECT 'm' || lower(hex(randomblob(12))), r.user_id, 'req', s.req_id, s.target_type, s.target_id, s.created_at
        FROM requirement_shares s JOIN requirements r ON r.id = s.req_id;
      DROP TABLE requirement_shares;

      CREATE TABLE vault_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id),
        kind TEXT NOT NULL DEFAULT 'login',   -- login | api_key | other
        title TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        username TEXT NOT NULL DEFAULT '',
        secret_enc BLOB,
        notes_enc BLOB,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX vault_items_user ON vault_items(user_id, updated_at);

      -- 取明文的记录：所有者可查看谁在什么时候看过
      CREATE TABLE vault_access_log (
        id INTEGER PRIMARY KEY,
        item_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        viewer_id TEXT,                 -- 公网链接为空
        via TEXT NOT NULL,              -- web | token | public
        share_id TEXT,
        ip TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX vault_access_item ON vault_access_log(item_id, created_at);
    "#,
    r#"
      CREATE TABLE work_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        note INTEGER NOT NULL,
        revision INTEGER,
        target TEXT NOT NULL,
        space_id TEXT,
        instruction TEXT,
        claim_hash TEXT UNIQUE,
        created INTEGER NOT NULL,
        expires INTEGER NOT NULL,
        claimed INTEGER,
        revoked INTEGER
      );
      CREATE INDEX work_jobs_user ON work_jobs(user_id,created DESC,id DESC);
      CREATE INDEX work_jobs_expiry ON work_jobs(expires) WHERE claim_hash IS NOT NULL;
    "#,
    // 离线存储也要能删除。与元数据同一事务入队，包含目录、需求和用户的级联删除。
    r#"
      CREATE TABLE file_deletions (
        backend TEXT NOT NULL,
        object_key TEXT NOT NULL,
        retry_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (backend, object_key)
      );
      CREATE INDEX file_deletions_due ON file_deletions(retry_at);
      CREATE TRIGGER files_queue_delete AFTER DELETE ON files
      WHEN OLD.backend IS NOT NULL AND OLD.object_key IS NOT NULL
      BEGIN
        INSERT OR IGNORE INTO file_deletions(backend, object_key) VALUES(OLD.backend, OLD.object_key);
      END;
    "#,
    r#"
      ALTER TABLE work_jobs ADD COLUMN work_device TEXT;
      ALTER TABLE work_jobs ADD COLUMN work_chat TEXT;
      ALTER TABLE work_jobs ADD COLUMN completed INTEGER NOT NULL DEFAULT 0;
      UPDATE work_jobs SET completed=1, instruction=NULL, claim_hash=NULL
      WHERE EXISTS (SELECT 1 FROM notes WHERE user_id=work_jobs.user_id AND client_id='work-'||work_jobs.id);
      -- 手动保存和自动回传都经由 notes；彻底删除结果后也不能重新领取或回传。
      CREATE TRIGGER work_result_saved AFTER INSERT ON notes
      WHEN substr(NEW.client_id, 1, 5) = 'work-'
      BEGIN
        UPDATE work_jobs SET completed=1, instruction=NULL, claim_hash=NULL
        WHERE id=substr(NEW.client_id, 6) AND user_id=NEW.user_id;
      END;
    "#,
    r#"
      CREATE TABLE file_operations (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target TEXT NOT NULL,
        copy INTEGER NOT NULL,
        result_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        PRIMARY KEY(user_id, request_id)
      );
      CREATE INDEX file_operations_result ON file_operations(result_id);
    "#,
    r#"
      ALTER TABLE work_jobs ADD COLUMN token_hash TEXT;
      ALTER TABLE work_jobs ADD COLUMN event_seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE work_jobs ADD COLUMN event_hash TEXT;
      ALTER TABLE work_jobs ADD COLUMN event_stop INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE work_jobs ADD COLUMN stop_requested INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE work_job_sources (
        job_id TEXT NOT NULL REFERENCES work_jobs(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('file','note')),
        source_id TEXT NOT NULL,
        revision INTEGER,
        PRIMARY KEY(job_id,position),
        UNIQUE(job_id,kind,source_id)
      );
      CREATE INDEX work_source_lookup ON work_job_sources(kind,source_id);
      INSERT INTO work_job_sources(job_id,position,kind,source_id,revision)
        SELECT id,0,CASE WHEN note THEN 'note' ELSE 'file' END,source_id,revision FROM work_jobs;
      CREATE TABLE work_job_turns (
        job_id TEXT NOT NULL REFERENCES work_jobs(id) ON DELETE CASCADE,
        turn INTEGER NOT NULL,
        state TEXT NOT NULL,
        result TEXT,
        result_note_id TEXT,
        updated INTEGER NOT NULL,
        PRIMARY KEY(job_id,turn)
      );
      INSERT INTO work_job_turns(job_id,turn,state,result_note_id,updated)
        SELECT j.id,1,'completed',n.id,COALESCE(j.claimed,j.created)
        FROM work_jobs j JOIN notes n ON n.user_id=j.user_id AND n.client_id='work-'||j.id
        WHERE j.completed=1 AND n.status!='trash';
      -- Removing a source or result invalidates the grant even if the item is later restored.
      CREATE TRIGGER work_note_trashed AFTER UPDATE OF status ON notes
      WHEN NEW.status='trash' AND OLD.status!='trash'
      BEGIN
        UPDATE work_jobs SET revoked=unixepoch(),claim_hash=NULL,instruction=NULL,token_hash=NULL
        WHERE user_id=OLD.user_id AND revoked IS NULL AND
          (id IN (SELECT job_id FROM work_job_sources WHERE kind='note' AND source_id=OLD.id)
           OR (OLD.client_id='work-'||id AND token_hash IS NOT NULL));
      END;
      CREATE TRIGGER work_note_deleted AFTER DELETE ON notes
      BEGIN
        UPDATE work_jobs SET revoked=unixepoch(),claim_hash=NULL,instruction=NULL,token_hash=NULL
        WHERE user_id=OLD.user_id AND revoked IS NULL AND
          (id IN (SELECT job_id FROM work_job_sources WHERE kind='note' AND source_id=OLD.id)
           OR (OLD.client_id='work-'||id AND token_hash IS NOT NULL));
      END;
      CREATE TRIGGER work_file_deleted AFTER DELETE ON files
      BEGIN
        UPDATE work_jobs SET revoked=unixepoch(),claim_hash=NULL,instruction=NULL,token_hash=NULL
        WHERE user_id=OLD.user_id AND revoked IS NULL AND id IN
          (SELECT job_id FROM work_job_sources WHERE kind='file' AND source_id=OLD.id);
      END;
    "#,
];

/// 需要在 `foreign_keys = OFF` 下执行的迁移（下标同 MIGRATIONS）：重建被外键引用的表时，
/// 若外键开着，DROP TABLE 会级联删除子表数据。该 PRAGMA 在事务内无效，所以在事务外切换，
/// 并在提交前用 foreign_key_check 确认没有悬空引用。
const FK_OFF_STEPS: &[usize] = &[2];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

pub fn current_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")?;
    let row: Option<i64> = conn
        .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
        .map(Some)
        .or_else(|e| {
            if e == rusqlite::Error::QueryReturnedNoRows {
                Ok(None)
            } else {
                Err(e)
            }
        })?;
    match row {
        Some(v) => Ok(v),
        None => {
            conn.execute("INSERT INTO schema_version (version) VALUES (0)", [])?;
            Ok(0)
        }
    }
}

pub fn migrate(conn: &mut Connection) -> Result<(), String> {
    migrate_to(conn, SCHEMA_VERSION)
}

/// 迁移到指定版本（测试用它造出旧版本的数据库，正式运行一律迁移到最新）。
pub fn migrate_to(conn: &mut Connection, target: i64) -> Result<(), String> {
    let mut v = current_version(conn).map_err(|e| e.to_string())?;
    if v > SCHEMA_VERSION {
        return Err(format!(
            "数据库 schema 版本 {v} 高于程序支持的 {SCHEMA_VERSION}，请升级程序"
        ));
    }
    while v < target.min(SCHEMA_VERSION) {
        let step = v as usize;
        let fk_off = FK_OFF_STEPS.contains(&step);
        if fk_off {
            conn.execute_batch("PRAGMA foreign_keys = OFF")
                .map_err(|e| e.to_string())?;
        }
        let r = run_step(conn, step, fk_off);
        if fk_off {
            conn.execute_batch("PRAGMA foreign_keys = ON")
                .map_err(|e| e.to_string())?;
        }
        r?;
        v += 1;
    }
    Ok(())
}

fn run_step(conn: &mut Connection, step: usize, check_fk: bool) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let fk_problems = |t: &rusqlite::Transaction| -> Result<i64, String> {
        t.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })
        .map_err(|e| e.to_string())
    };
    // 旧库里若本来就有悬空引用（正常写入不会产生），不因此拒绝升级，只要求迁移不新增
    let before = if check_fk { fk_problems(&tx)? } else { 0 };
    tx.execute_batch(MIGRATIONS[step])
        .map_err(|e| format!("迁移到 v{} 失败：{e}", step + 1))?;
    if check_fk {
        let after = fk_problems(&tx)?;
        if after > before {
            return Err(format!(
                "迁移到 v{} 后外键无效引用从 {before} 处增加到 {after} 处，已回滚",
                step + 1
            ));
        }
    }
    tx.execute("UPDATE schema_version SET version = ?", [step as i64 + 1])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn open_connection(file: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(file)?;
    // journal_mode 返回一行结果，用 query_row 执行
    let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;",
    )?;
    Ok(conn)
}

struct PoolState {
    idle: Vec<Connection>,
    created: usize,
}

/// 极简连接池：最多 `max` 个连接，取不到时等待归还。
pub struct Db {
    path: PathBuf,
    max: usize,
    state: Mutex<PoolState>,
    cv: Condvar,
}

pub type DbRef = Arc<Db>;

/// 借出的连接，离开作用域时归还。
pub struct PooledConn<'a> {
    db: &'a Db,
    conn: Option<Connection>,
}

impl std::ops::Deref for PooledConn<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.conn.as_ref().expect("连接已归还")
    }
}

impl std::ops::DerefMut for PooledConn<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.conn.as_mut().expect("连接已归还")
    }
}

impl Drop for PooledConn<'_> {
    fn drop(&mut self) {
        if let Some(c) = self.conn.take() {
            let mut st = self.db.state.lock().unwrap_or_else(|e| e.into_inner());
            // 连接若停在未结束的事务里（异常路径），回滚后再放回
            if !c.is_autocommit() {
                let _ = c.execute_batch("ROLLBACK");
            }
            st.idle.push(c);
            self.db.cv.notify_one();
        }
    }
}

impl Db {
    /// 打开数据库（不存在则创建），执行迁移。
    pub fn open(file: &Path, max: usize) -> Result<DbRef, String> {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("无法创建目录 {}：{e}", dir.display()))?;
        }
        let mut first =
            open_connection(file).map_err(|e| format!("无法打开数据库 {}：{e}", file.display()))?;
        migrate(&mut first)?;
        Ok(Arc::new(Db {
            path: file.to_path_buf(),
            max: max.max(1),
            state: Mutex::new(PoolState {
                idle: vec![first],
                created: 1,
            }),
            cv: Condvar::new(),
        }))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 阻塞地借一个连接（只能在阻塞线程中调用）。
    pub fn get(&self) -> ApiResult<PooledConn<'_>> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(c) = st.idle.pop() {
                return Ok(PooledConn {
                    db: self,
                    conn: Some(c),
                });
            }
            if st.created < self.max {
                st.created += 1;
                drop(st);
                return match open_connection(&self.path) {
                    Ok(c) => Ok(PooledConn {
                        db: self,
                        conn: Some(c),
                    }),
                    Err(e) => {
                        self.state.lock().unwrap_or_else(|e| e.into_inner()).created -= 1;
                        Err(ApiError::from(e))
                    }
                };
            }
            st = self.cv.wait(st).unwrap_or_else(|e| e.into_inner());
        }
    }

    /// 在阻塞线程池中借连接执行 `f`。
    pub async fn run<T, F>(self: &Arc<Self>, f: F) -> ApiResult<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> ApiResult<T> + Send + 'static,
    {
        let db = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut c = db.get()?;
            f(&mut c)
        })
        .await?
    }

    /// 关闭全部空闲连接（WAL 检查点由 SQLite 在最后一个连接关闭时完成）。
    pub fn close(&self) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.idle.clear();
    }
}

/// 事务包装：`BEGIN IMMEDIATE`，出错自动回滚。
pub fn tx<T>(conn: &mut Connection, f: impl FnOnce(&Connection) -> ApiResult<T>) -> ApiResult<T> {
    let t = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let out = f(&t)?;
    t.commit()?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_work_sources_migrate_once() {
        let mut c = rusqlite::Connection::open_in_memory().unwrap();
        let step = MIGRATIONS.iter().position(|sql| sql.contains("CREATE TABLE work_job_sources")).unwrap();
        migrate_to(&mut c, step as i64).unwrap();
        c.execute_batch("
            INSERT INTO users (id,email,password_hash,created_at) VALUES ('u','a@example.test','h','t');
            INSERT INTO work_jobs (id,user_id,session_id,source_id,note,revision,target,created,expires,claim_hash)
            VALUES ('a','u','s','original',1,42,'work',1,1801,'pending'),
                   ('b','u','s','file',0,NULL,'dsh',1,1801,NULL);
        ").unwrap();
        migrate(&mut c).unwrap();
        migrate(&mut c).unwrap();
        let rows: i64 = c.query_row("SELECT COUNT(*) FROM work_job_sources WHERE position=0 AND
            ((job_id='a' AND kind='note' AND revision=42 AND source_id='original')
             OR (job_id='b' AND kind='file' AND revision IS NULL AND source_id='file'))", [], |r|r.get(0)).unwrap();
        assert_eq!(rows, 2);
        let legacy: bool = c.query_row("SELECT claim_hash='pending' AND token_hash IS NULL AND expires=1801 FROM work_jobs WHERE id='a'", [], |r|r.get(0)).unwrap();
        assert!(legacy);
    }

    #[test]
    fn fts5_and_migrations() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.db");
        let db = Db::open(&file, 2).unwrap();
        let c = db.get().unwrap();
        let v: i64 = c
            .query_row("SELECT version FROM schema_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v, SCHEMA_VERSION);
        let opts: Vec<String> = c
            .prepare("PRAGMA compile_options")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(opts.iter().any(|o| o == "ENABLE_FTS5"), "{opts:?}");
        let mode: String = c
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        drop(c);
        // 重新打开不重复迁移
        drop(db);
        let db = Db::open(&file, 2).unwrap();
        let mut c = db.get().unwrap();
        assert!(migrate(&mut c).is_ok());
        let n: i64 = c
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn recent_backfills_writing_and_collection_dates() {
        let mut c = Connection::open_in_memory().unwrap();
        migrate_to(&mut c, 6).unwrap();
        c.execute_batch(
            r#"
            INSERT INTO notes (id, kind, created_at, updated_at) VALUES
              ('A', 'doc', 'created', 'edited'),
              ('B', 'clip', 'saved', 'enriched'),
              ('C', 'clip', 'imported', 'synced');
            INSERT INTO sources (note_id, app, meta, enrich_status)
              VALUES ('C', 'bilibili', '{"collected_at":"2025-02-01T00:00:00.000Z"}', 'done');
            "#,
        )
        .unwrap();
        migrate(&mut c).unwrap();
        let dates = c
            .prepare("SELECT recent_at FROM notes ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(dates, ["edited", "saved", "2025-02-01T00:00:00.000Z"]);
    }

    /// 需求分享从 requirement_shares 搬到通用 shares 表，搬完删除旧表。
    #[test]
    fn requirement_shares_move_to_shares() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.db");
        let before = MIGRATIONS
            .iter()
            .position(|sql| sql.contains("CREATE TABLE shares ("))
            .unwrap() as i64;
        {
            let mut c = open_connection(&file).unwrap();
            migrate_to(&mut c, before).unwrap();
            c.execute_batch(
                r#"
                INSERT INTO users (id, email, password_hash, display_name, role, status, created_at)
                  VALUES ('U1', 'a@example.com', 'x', 'A', 'member', 'active', 't'),
                         ('U2', 'b@example.com', 'x', 'B', 'member', 'active', 't');
                INSERT INTO teams (id, name, invite_code, created_by, created_at, updated_at) VALUES ('T1', '组', 'C1', 'U1', 't', 't');
                INSERT INTO requirements (id, user_id, title, created_at, updated_at) VALUES ('R1', 'U1', '需求', 't', 't');
                INSERT INTO requirement_shares (req_id, target_type, target_id, created_at)
                  VALUES ('R1', 'team', 'T1', 't1'), ('R1', 'user', 'U2', 't2');
                "#,
            )
            .unwrap();
        }
        let db = Db::open(&file, 1).unwrap();
        let c = db.get().unwrap();
        assert_eq!(current_version(&c).unwrap(), SCHEMA_VERSION);
        let rows = c
            .prepare("SELECT owner_id, res_type, res_id, target_type, target_id, created_at FROM shares ORDER BY created_at")
            .unwrap()
            .query_map([], |r| {
                Ok(format!(
                    "{}|{}|{}|{}|{}|{}",
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?
                ))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(rows, ["U1|req|R1|team|T1|t1", "U1|req|R1|user|U2|t2"]);
        let old: i64 = c
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'requirement_shares'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(old, 0);
    }

    #[test]
    fn upgrade_from_v1() {
        // 模拟只做过 v1 迁移、已有数据的旧库，升级后数据保留、settings 表可用
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.db");
        {
            let mut c = Connection::open(&file).unwrap();
            current_version(&c).unwrap();
            let tx = c.transaction().unwrap();
            tx.execute_batch(MIGRATIONS[0]).unwrap();
            tx.execute("UPDATE schema_version SET version = 1", [])
                .unwrap();
            tx.execute(
                "INSERT INTO spaces (id, name, created_at, updated_at) VALUES ('s1', '旧库', 't', 't')",
                [],
            )
            .unwrap();
            tx.commit().unwrap();
        }
        let db = Db::open(&file, 1).unwrap();
        let c = db.get().unwrap();
        assert_eq!(current_version(&c).unwrap(), SCHEMA_VERSION);
        let name: String = c
            .query_row("SELECT name FROM spaces WHERE id = 's1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "旧库");
        c.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('k', 'null', 't')",
            [],
        )
        .unwrap();
    }

    /// 单人版（v2）数据库：每张表都有数据，升级到 v3 后一行不少、子表没有被级联删除、
    /// seq 与全文索引对得上、client_id 改为按用户唯一。
    #[test]
    fn upgrade_from_v2_keeps_every_row() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.db");
        {
            let mut c = open_connection(&file).unwrap();
            migrate_to(&mut c, 2).unwrap();
            assert_eq!(current_version(&c).unwrap(), 2);
            c.execute_batch(
                r#"
                INSERT INTO spaces (id, name, created_at, updated_at) VALUES ('S1', '知识库', 't', 't');
                INSERT INTO notes (seq, id, kind, title, body_md, status, space_id, parent_id, sort_order, client_id, created_at, updated_at, version)
                  VALUES (10, 'F1', 'folder', '目录', '', 'filed', 'S1', NULL, 1, 'xhs-album:a', 't', 't', 1),
                         (11, 'N1', 'clip', '标题一', '正文 alpha', 'filed', 'S1', 'F1', 1, 'xhs:1', 't', 't', 3),
                         (12, 'N2', 'memo', '标题二', '正文 beta', 'inbox', NULL, NULL, 1, NULL, 't', 't', 1);
                INSERT INTO note_tags (note_id, tag) VALUES ('N1', 'xhs:a'), ('N1', 't2'), ('N2', 't2');
                INSERT INTO sources (note_id, app, url, enrich_status) VALUES ('N1', 'xhs', 'https://x', 'done');
                INSERT INTO usages (id, note_id, project, ref, by_name, at) VALUES ('U1', 'N1', 'blog', 'a.md', 'agent', 't');
                INSERT INTO attachments (id, note_id, sha256, mime, name, size, created_at) VALUES ('A1', 'N1', 'abc', 'image/png', 'a.png', 1, 't'),
                                                                                              ('A2', NULL, 'def', 'image/png', 'b.png', 1, 't');
                INSERT INTO tokens (id, name, token_hash, scopes, kind, created_at) VALUES ('T1', 'agent', 'h1', 'read,usage', 'api', 't'),
                                                                                           ('T2', 'web', 'h2', 'read,usage,write,admin', 'session', 't');
                INSERT INTO settings (key, value, updated_at) VALUES ('prefs.theme', '{"schema":1}', 't'), ('theme.site', 'null', 't');
                INSERT INTO notes_fts (rowid, title, body, extra) VALUES (11, '标题一', '正文 alpha', ''), (12, '标题二', '正文 beta', '');
                "#,
            )
            .unwrap();
        }
        let db = Db::open(&file, 1).unwrap();
        let c = db.get().unwrap();
        assert_eq!(current_version(&c).unwrap(), SCHEMA_VERSION);
        let count = |t: &str| -> i64 {
            c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0))
                .unwrap()
        };
        for (t, n) in [
            ("spaces", 1),
            ("notes", 3),
            ("note_tags", 3),
            ("sources", 1),
            ("usages", 1),
            ("attachments", 2),
            ("tokens", 2),
            ("settings", 2),
            ("notes_fts", 2),
            ("users", 0),
        ] {
            assert_eq!(count(t), n, "{t}");
        }
        // 附件仍挂在原笔记上（没有被 ON DELETE SET NULL 清空）
        let note_id: Option<String> = c
            .query_row("SELECT note_id FROM attachments WHERE id = 'A1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(note_id.as_deref(), Some("N1"));
        // seq 保留，全文索引仍能连上笔记
        let hit: String = c
            .query_row(
                "SELECT n.id FROM notes_fts JOIN notes n ON n.seq = notes_fts.rowid WHERE notes_fts MATCH 'alpha'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hit, "N1");
        // 字段值原样保留
        let (v, parent, cid): (i64, Option<String>, Option<String>) = c
            .query_row(
                "SELECT version, parent_id, client_id FROM notes WHERE id = 'N1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            (v, parent.as_deref(), cid.as_deref()),
            (3, Some("F1"), Some("xhs:1"))
        );
        // 全部无主
        for t in [
            "spaces",
            "notes",
            "note_tags",
            "usages",
            "attachments",
            "tokens",
        ] {
            let n: i64 = c
                .query_row(
                    &format!("SELECT count(*) FROM {t} WHERE user_id IS NOT NULL"),
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(n, 0, "{t}");
        }
        // 外键仍然开着，且没有悬空引用
        let fk: i64 = c
            .query_row("PRAGMA foreign_keys", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fk, 1);
        let bad: i64 = c
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(bad, 0);
        // client_id 按用户唯一：两个用户可以用同一个 client_id，同一用户不行
        c.execute_batch(
            "INSERT INTO users (id, email, password_hash, created_at) VALUES ('UA', 'a@x.co', 'h', 't'), ('UB', 'b@x.co', 'h', 't');
             INSERT INTO notes (id, user_id, kind, client_id, created_at, updated_at) VALUES ('X1', 'UA', 'memo', 'same', 't', 't');
             INSERT INTO notes (id, user_id, kind, client_id, created_at, updated_at) VALUES ('X2', 'UB', 'memo', 'same', 't', 't');",
        )
        .unwrap();
        assert!(
            c.execute(
                "INSERT INTO notes (id, user_id, kind, client_id, created_at, updated_at) VALUES ('X3', 'UA', 'memo', 'same', 't', 't')",
                [],
            )
            .is_err()
        );
        // 删除笔记仍会级联删除标签与来源（外键定义随新表保留）
        c.execute("DELETE FROM notes WHERE id = 'N2'", []).unwrap();
        let n: i64 = c
            .query_row(
                "SELECT count(*) FROM note_tags WHERE note_id = 'N2'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 0);
    }

    #[test]
    fn newer_schema_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.db");
        drop(Db::open(&file, 1).unwrap());
        let c = Connection::open(&file).unwrap();
        c.execute(
            "UPDATE schema_version SET version = ?",
            [SCHEMA_VERSION + 1],
        )
        .unwrap();
        drop(c);
        assert!(Db::open(&file, 1).is_err());
    }
}
