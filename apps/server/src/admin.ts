// 管理命令。用法：
//   node src/admin.ts token create --name <名称> --scopes read,usage
//   node src/admin.ts token list
//   node src/admin.ts token revoke <id>
//   node src/admin.ts password hash            （从 stdin 读密码）
//   node src/admin.ts backup <目标文件>         （VACUUM INTO 在线备份）
//   node src/admin.ts reindex                  （重建全文索引）
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { openDb } from './db.ts';
import type { DB } from './db.ts';
import { createToken, hashPassword, listTokens, parseScopes, revokeToken } from './auth.ts';
import { Store } from './store.ts';

const USAGE = `用法：
  node src/admin.ts token create --name <名称> --scopes read,usage[,write,admin]
  node src/admin.ts token list
  node src/admin.ts token revoke <id>
  node src/admin.ts password hash      （从标准输入读取密码，输出 NOTE_PASSWORD_HASH 的值）
  node src/admin.ts backup <目标文件>   （在线备份数据库，目标文件不能已存在）
  node src/admin.ts reindex            （重建全文索引）
环境变量 NOTE_DATA_DIR 指定数据目录（默认 ./.data）。`;

function dataDir(): string {
  const dir = path.resolve(process.env.NOTE_DATA_DIR || './.data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function withDb<T>(fn: (db: DB) => T): T {
  const db = openDb(path.join(dataDir(), 'note.db'));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) process.stderr.write('请输入密码后回车（输入会显示在屏幕上，建议用管道传入）：');
  const chunks: Buffer[] = [];
  if (process.stdin.isTTY) {
    // 交互模式只读一行
    return await new Promise((resolve) => {
      process.stdin.once('data', (d) => {
        process.stdin.pause();
        resolve(d.toString('utf8'));
      });
    });
  }
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export function backupDatabase(db: DB, target: string): string {
  const abs = path.resolve(target);
  if (fs.existsSync(abs)) throw new Error(`目标文件已存在：${abs}`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  db.prepare('VACUUM INTO ?').run(abs);
  return abs;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'token' && sub === 'create') {
    const { values } = parseArgs({ args: rest, options: { name: { type: 'string' }, scopes: { type: 'string' } } });
    if (!values.name || !values.scopes) {
      console.error('需要 --name 和 --scopes');
      return 2;
    }
    const scopes = parseScopes(values.scopes);
    if (!scopes.length) {
      console.error('--scopes 不能为空');
      return 2;
    }
    const t = withDb((db) => createToken(db, { name: values.name!, scopes, kind: 'api' }));
    console.log(`已创建令牌 ${t.id}（${scopes.join(',')}），只显示这一次：`);
    console.log(t.token);
    return 0;
  }
  if (cmd === 'token' && sub === 'list') {
    const list = withDb((db) => listTokens(db));
    if (!list.length) console.log('（没有令牌）');
    for (const t of list) {
      const state = t.revoked_at ? `已吊销 ${t.revoked_at}` : t.expires_at && Date.parse(t.expires_at) < Date.now() ? '已过期' : '有效';
      console.log(
        [t.id, t.kind, t.scopes.join(','), state, `创建 ${t.created_at}`, `最近使用 ${t.last_used_at ?? '-'}`, t.name].join('\t'),
      );
    }
    return 0;
  }
  if (cmd === 'token' && sub === 'revoke') {
    const id = rest[0];
    if (!id) {
      console.error('需要令牌 id');
      return 2;
    }
    const ok = withDb((db) => revokeToken(db, id));
    console.log(ok ? `已吊销 ${id}` : `未找到有效令牌 ${id}`);
    return ok ? 0 : 1;
  }
  if (cmd === 'password' && sub === 'hash') {
    const pw = (await readStdin()).replace(/\r?\n$/, '');
    if (!pw) {
      console.error('密码不能为空');
      return 2;
    }
    console.log(await hashPassword(pw));
    return 0;
  }
  if (cmd === 'backup') {
    if (!sub) {
      console.error('需要目标文件路径');
      return 2;
    }
    const file = withDb((db) => backupDatabase(db, sub));
    console.log(`已备份到 ${file}（${fs.statSync(file).size} 字节）`);
    return 0;
  }
  if (cmd === 'reindex') {
    const n = withDb((db) => new Store(db, { attachmentUrl: (id) => id }).rebuildIndex());
    console.log(`已重建 ${n} 条笔记的全文索引`);
    return 0;
  }
  console.error(USAGE);
  return cmd ? 2 : 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(String(err?.message ?? err));
      process.exit(1);
    },
  );
}
