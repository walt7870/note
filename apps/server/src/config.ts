// 运行配置：全部来自环境变量，带默认值。
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

export interface Config {
  port: number;
  host: string;
  basePath: string; // 例如 /note，空字符串表示挂在根路径
  dataDir: string;
  passwordHash: string | null;
  corsOrigins: string[];
  webDist: string;
  signingSecret: string;
  version: string;
}

export const DEFAULT_CORS_ORIGINS = [
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

/** 服务端包根目录（apps/server），用于解析 WEB_DIST 等相对路径。 */
export const SERVER_ROOT = path.resolve(import.meta.dirname, '..');

export function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(SERVER_ROOT, 'package.json'), 'utf8'));
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

export function normalizeBasePath(raw: string | undefined): string {
  let p = (raw ?? '/note').trim();
  if (p === '' || p === '/') return '';
  if (!p.startsWith('/')) p = '/' + p;
  return p.replace(/\/+$/, '');
}

/** 读取或生成附件签名密钥：优先 NOTE_SIGNING_SECRET，否则在数据目录中生成并保存。 */
export function loadSigningSecret(dataDir: string, fromEnv: string | undefined): string {
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  const file = path.join(dataDir, 'signing-secret');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s) return s;
  } catch {
    // 文件不存在则生成
  }
  const secret = randomBytes(32).toString('base64url');
  fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
  return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.NOTE_DATA_DIR || './.data');
  fs.mkdirSync(dataDir, { recursive: true });
  const extraOrigins = (env.NOTE_CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    port: Number(env.PORT || 18940),
    host: env.HOST || '127.0.0.1',
    basePath: normalizeBasePath(env.BASE_PATH),
    dataDir,
    passwordHash: env.NOTE_PASSWORD_HASH?.trim() || null,
    corsOrigins: [...new Set([...DEFAULT_CORS_ORIGINS, ...extraOrigins])],
    webDist: path.resolve(SERVER_ROOT, env.WEB_DIST || '../web/dist'),
    signingSecret: loadSigningSecret(dataDir, env.NOTE_SIGNING_SECRET),
    version: readVersion(),
  };
}
