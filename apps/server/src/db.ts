// 数据库：node:sqlite DatabaseSync，WAL 模式；schema 版本表 + 有序迁移函数。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export type DB = DatabaseSync;

type Migration = (db: DB) => void;

/**
 * 有序迁移列表。下标 i 的迁移把 schema 从版本 i 升到 i+1。
 * 只允许在末尾追加，不得修改已发布的迁移。
 */
const MIGRATIONS: Migration[] = [
  // v1：初始结构
  (db) => {
    db.exec(`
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
    `);
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function currentVersion(db: DB): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  if (!row) {
    db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
    return 0;
  }
  return row.version;
}

export function migrate(db: DB): void {
  let v = currentVersion(db);
  if (v > MIGRATIONS.length) {
    throw new Error(`数据库 schema 版本 ${v} 高于程序支持的 ${MIGRATIONS.length}，请升级程序`);
  }
  while (v < MIGRATIONS.length) {
    tx(db, () => {
      MIGRATIONS[v](db);
      db.prepare('UPDATE schema_version SET version = ?').run(v + 1);
    });
    v++;
  }
}

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  migrate(db);
  return db;
}

let txDepth = 0;

/** 事务包装：支持嵌套（内层直接执行）。 */
export function tx<T>(db: DB, fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    txDepth--;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
