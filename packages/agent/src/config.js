// 配置读写：~/.config/note/config.json（目录 700，文件 600）。
// 环境变量 NOTE_BASE_URL、NOTE_TOKEN 优先于配置文件；NOTE_CONFIG_DIR 可改配置目录（主要用于测试）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_BASE_URL = 'https://www.niuwancheng.cn/note/api/v1';

/**
 * @typedef {{ base_url: string, token: string | null, base_url_source: 'env'|'config'|'default', token_source: 'env'|'config'|null, config_path: string }} ResolvedConfig
 */

/** @param {NodeJS.ProcessEnv} [env] */
export function configDir(env = process.env) {
  if (env.NOTE_CONFIG_DIR) return path.resolve(env.NOTE_CONFIG_DIR);
  return path.join(homeDir(env), '.config', 'note');
}

/** @param {NodeJS.ProcessEnv} [env] */
export function configPath(env = process.env) {
  return path.join(configDir(env), 'config.json');
}

/** @param {NodeJS.ProcessEnv} [env] */
export function homeDir(env = process.env) {
  return env.HOME || os.homedir();
}

/**
 * 读取配置文件；不存在时返回空对象。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ base_url?: string, token?: string }}
 */
export function readConfigFile(env = process.env) {
  const p = configPath(env);
  let text;
  try {
    text = fs.readFileSync(p, 'utf8');
  } catch (err) {
    if (/** @type {any} */ (err).code === 'ENOENT') return {};
    throw err;
  }
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch {
    throw new Error(`配置文件不是合法 JSON：${p}`);
  }
}

/**
 * 合并环境变量与配置文件。
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ResolvedConfig}
 */
export function loadConfig(env = process.env) {
  const file = readConfigFile(env);
  /** @type {ResolvedConfig['base_url_source']} */
  let base_url_source = 'default';
  let base_url = DEFAULT_BASE_URL;
  if (env.NOTE_BASE_URL) {
    base_url = env.NOTE_BASE_URL;
    base_url_source = 'env';
  } else if (file.base_url) {
    base_url = file.base_url;
    base_url_source = 'config';
  }
  /** @type {ResolvedConfig['token_source']} */
  let token_source = null;
  let token = null;
  if (env.NOTE_TOKEN) {
    token = env.NOTE_TOKEN;
    token_source = 'env';
  } else if (file.token) {
    token = file.token;
    token_source = 'config';
  }
  return { base_url: normalizeBaseUrl(base_url), token, base_url_source, token_source, config_path: configPath(env) };
}

/** @param {string} url */
export function normalizeBaseUrl(url) {
  return String(url).trim().replace(/\/+$/, '');
}

/**
 * 写配置文件，并显式把目录设为 700、文件设为 600（写入时的 mode 受 umask 影响，且只对新建生效）。
 * @param {{ base_url: string, token: string }} data
 * @param {NodeJS.ProcessEnv} [env]
 */
export function writeConfigFile(data, env = process.env) {
  const dir = configDir(env);
  const p = configPath(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ base_url: normalizeBaseUrl(data.base_url), token: data.token }, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, p);
  fs.chmodSync(p, 0o600);
  return p;
}

/**
 * 令牌掩码：只显示前 4 位。
 * @param {string | null | undefined} token
 */
export function maskToken(token) {
  if (!token) return '（未设置）';
  return `${token.slice(0, 4)}${'*'.repeat(8)}`;
}

/**
 * 检查配置文件权限，返回问题描述（无问题返回 null）。
 * @param {NodeJS.ProcessEnv} [env]
 */
export function checkConfigPermissions(env = process.env) {
  const p = configPath(env);
  const problems = [];
  try {
    const st = fs.statSync(p);
    const mode = st.mode & 0o777;
    if (mode & 0o077) problems.push(`配置文件权限为 ${mode.toString(8)}，建议 chmod 600 ${p}`);
  } catch {
    return null;
  }
  try {
    const st = fs.statSync(configDir(env));
    const mode = st.mode & 0o777;
    if (mode & 0o077) problems.push(`配置目录权限为 ${mode.toString(8)}，建议 chmod 700 ${configDir(env)}`);
  } catch {}
  return problems.length ? problems.join('；') : null;
}
