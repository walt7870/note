// 测试辅助：临时数据目录 + 内存外的 SQLite + 不监听端口的应用实例。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.ts';
import { createApp } from '../src/app.ts';
import type { AppDeps } from '../src/app.ts';
import { createToken } from '../src/auth.ts';
import type { Config } from '../src/config.ts';
import { DEFAULT_CORS_ORIGINS } from '../src/config.ts';
import type { Scope } from '../src/types.ts';

export function makeEnv(overrides: Partial<Config> = {}, deps: Partial<AppDeps> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-test-'));
  const config: Config = {
    port: 0,
    host: '127.0.0.1',
    basePath: '/note',
    dataDir,
    passwordHash: null,
    corsOrigins: DEFAULT_CORS_ORIGINS,
    webDist: path.join(dataDir, 'no-web'),
    signingSecret: 'test-secret',
    version: '0.0.0-test',
    ...overrides,
  };
  const db = openDb(path.join(dataDir, 'note.db'));
  // 默认的抓取函数直接失败，保证测试不访问网络
  const fetchPage = deps.fetchPage ?? (async () => Promise.reject(new Error('测试中禁止联网')));
  const { app, store, enricher } = createApp({ db, config, fetchPage, ...deps });
  const tokens = new Map<string, string>();
  const token = (scopes: Scope[]) => {
    const key = scopes.join(',');
    if (!tokens.has(key)) tokens.set(key, createToken(db, { name: `test-${key}`, scopes, kind: 'api' }).token);
    return tokens.get(key)!;
  };
  const full = token(['read', 'usage', 'write']);
  async function req(
    method: string,
    p: string,
    opts: { token?: string | null; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const t = opts.token === undefined ? full : opts.token;
    if (t) headers.authorization = `Bearer ${t}`;
    let body = opts.body;
    if (opts.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    const url = p.startsWith('http') ? p : `http://localhost${p.startsWith('/note/') || p === '/note' ? p : '/note/api/v1' + p}`;
    const res = await app.fetch(new Request(url, { method, headers, body }));
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers, text };
  }
  async function cleanup() {
    await enricher.idle();
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return { app, db, store, enricher, config, dataDir, token, req, cleanup };
}
