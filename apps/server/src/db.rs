//! 数据库：rusqlite（内置 SQLite，含 FTS5），WAL 模式；schema 版本表 + 有序迁移。
//! v1 迁移 SQL 与早期 Node 版逐字一致；v2 起为 Rust 版新增（settings 表），
//! 升级后的数据库不能再被只认识 v1 的旧程序打开（旧程序会报 schema 版本过高）。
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
];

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
    let mut v = current_version(conn).map_err(|e| e.to_string())?;
    if v > SCHEMA_VERSION {
        return Err(format!(
            "数据库 schema 版本 {v} 高于程序支持的 {SCHEMA_VERSION}，请升级程序"
        ));
    }
    while v < SCHEMA_VERSION {
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute_batch(MIGRATIONS[v as usize])
            .map_err(|e| e.to_string())?;
        tx.execute("UPDATE schema_version SET version = ?", [v + 1])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        v += 1;
    }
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
