import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const NOTE_BIN = path.join(ROOT, 'bin', 'note.js');
export const MCP_BIN = path.join(ROOT, 'bin', 'note-mcp.js');

/** 临时 HOME（realpath，避免 macOS /var → /private/var 差异）。 */
export function tmpHome() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'note-agent-test-')));
}

/** 干净的环境：不继承真实 NOTE_* 变量和真实 HOME。 */
export function cleanEnv(extra = {}) {
  return { PATH: process.env.PATH, ...extra };
}

/**
 * 异步运行（模拟服务与测试在同一进程，不能用 spawnSync）。
 * @param {string} bin @param {string[]} args @param {{ env: Record<string,string>, input?: string, cwd?: string }} opts
 */
export function run(bin, args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { env: opts.env, cwd: opts.cwd ?? ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(opts.input ?? '');
  });
}

/** 直接执行一个可执行文件（用于软链测试）。 */
export function runExe(exe, args, opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end('');
  });
}
