// Markdown 导出与路径拦截。
// 规则（MCP export_markdown）：
//   1. 目标必须在默认目录 ~/.cache/note/export/ 或 NOTE_EXPORT_DIRS（冒号分隔）列出的目录下；
//   2. 目标所在目录向上找到 .git（目录或文件，子模块/worktree 中是文件）即拒绝；
//      对 NOTE_EXPORT_DIRS 中显式允许的目录，豁免仅覆盖该目录本身及其上方的 .git，
//      目标与允许目录之间若还有 .git（例如允许 ~/project，而目标在 ~/project/blog 下）仍然拒绝。
// CLI 的 note export --out 不强制白名单，但同样执行 .git 拒绝（见 mode: 'cli'）。
import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from './config.js';
import { noteToMarkdown, slugify } from './markdown.js';

export class ExportPathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExportPathError';
  }
}

/** @param {NodeJS.ProcessEnv} [env] */
export function defaultExportDir(env = process.env) {
  return path.join(homeDir(env), '.cache', 'note', 'export');
}

/** @param {NodeJS.ProcessEnv} [env] */
export function allowedExportDirs(env = process.env) {
  const extra = (env.NOTE_EXPORT_DIRS || '')
    .split(':')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('~/') ? path.join(homeDir(env), s.slice(2)) : s))
    .filter((s) => path.isAbsolute(s))
    .map((s) => path.resolve(s));
  return { defaultDir: path.resolve(defaultExportDir(env)), extra };
}

/**
 * 对一个可能尚不存在的路径做 realpath：找到最近的已存在祖先，realpath 它，再拼回剩余部分。
 * @param {string} p 绝对路径
 */
export function realpathLoose(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch (err) {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** child 是否在 parent 之内（含相等）。 */
export function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 从 dir 向上查找 .git，直到（不含）stopAt；stopAt 为 null 时一直查到根。
 * @param {string} dir
 * @param {string|null} stopAt
 * @returns {string|null} 找到的 .git 所在目录
 */
function findGitBetween(dir, stopAt) {
  let cur = dir;
  for (;;) {
    if (stopAt && path.relative(stopAt, cur) === '') return null;
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * 计算并校验导出目标文件路径。
 * @param {{ id: string, title: string }} note
 * @param {string|undefined} dest 文件或目录；相对路径相对默认导出目录（mcp）或当前目录（cli）
 * @param {{ env?: NodeJS.ProcessEnv, mode?: 'mcp'|'cli', cwd?: string }} [opts]
 */
export function resolveExportTarget(note, dest, opts = {}) {
  const env = opts.env ?? process.env;
  const mode = opts.mode ?? 'mcp';
  const { defaultDir, extra } = allowedExportDirs(env);
  const fileName = `${slugify(note.title)}-${note.id}.md`;

  let target;
  if (!dest) {
    target = path.join(defaultDir, fileName);
  } else {
    let d = dest.startsWith('~/') ? path.join(homeDir(env), dest.slice(2)) : dest;
    const base = mode === 'mcp' ? defaultDir : opts.cwd ?? process.cwd();
    d = path.resolve(base, d);
    const looksDir = dest.endsWith('/') || (fs.existsSync(d) && fs.statSync(d).isDirectory()) || !path.extname(d);
    target = looksDir ? path.join(d, fileName) : d;
  }
  if (path.extname(target).toLowerCase() !== '.md') {
    throw new ExportPathError(`导出文件必须以 .md 结尾：${target}`);
  }
  return checkWritableTarget(target, { env, mode, verb: '导出' });
}

/**
 * 校验本地写入位置（导出笔记、下载文件共用）：MCP 只能写到默认目录或 NOTE_EXPORT_DIRS；任何情况下都拒绝 git 仓库内。
 * @param {string} target 绝对路径
 * @param {{ env?: NodeJS.ProcessEnv, mode?: 'mcp'|'cli', verb?: string }} [opts]
 */
export function checkWritableTarget(target, opts = {}) {
  const env = opts.env ?? process.env;
  const mode = opts.mode ?? 'mcp';
  const verb = opts.verb ?? '写入';
  const { defaultDir, extra } = allowedExportDirs(env);
  const realTarget = realpathLoose(target);
  const realDir = path.dirname(realTarget);
  const realDefault = realpathLoose(defaultDir);
  const realExtra = extra.map(realpathLoose);

  const explicitRoot = realExtra
    .filter((r) => isInside(realTarget, r))
    .sort((a, b) => b.length - a.length)[0];
  const inDefault = isInside(realTarget, realDefault);

  if (mode === 'mcp' && !explicitRoot && !inDefault) {
    throw new ExportPathError(
      `拒绝${verb}到 ${target}：只能写到 ${defaultDir}/ 或环境变量 NOTE_EXPORT_DIRS（冒号分隔）显式允许的目录下。` +
        '笔记和文件是私人素材，不能直接写进公开仓库（如博客）。'
    );
  }

  // 显式允许目录：只检查目标与该目录之间；其他情况：一路查到根。
  const gitAt = findGitBetween(realDir, explicitRoot ?? null);
  if (gitAt) {
    throw new ExportPathError(
      `拒绝${verb}到 ${target}：该位置在 git 仓库 ${gitAt} 内。笔记和文件是私人素材，博客等仓库是公开的，不能把原文写进去。` +
        '如确需写到某个仓库内的目录，请把该目录加入 NOTE_EXPORT_DIRS。'
    );
  }
  return target;
}

/**
 * 导出笔记为 Markdown 文件，返回写入路径。
 * @param {import('./client.js').Note} note
 * @param {string|undefined} dest
 * @param {{ env?: NodeJS.ProcessEnv, mode?: 'mcp'|'cli', cwd?: string, spaceName?: string|null }} [opts]
 */
export function exportNote(note, dest, opts = {}) {
  const target = resolveExportTarget(note, dest, opts);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const md = noteToMarkdown(note, { spaceName: opts.spaceName });
  fs.writeFileSync(target, md, { mode: 0o600 });
  return { path: target, bytes: Buffer.byteLength(md) };
}

/**
 * 计算下载文件的保存位置。dest 可为文件或目录；省略时保存到默认目录下的 files/。
 * @param {string} name 服务端文件名
 * @param {string|undefined} dest
 * @param {{ env?: NodeJS.ProcessEnv, mode?: 'mcp'|'cli', cwd?: string }} [opts]
 */
export function resolveDownloadTarget(name, dest, opts = {}) {
  const env = opts.env ?? process.env;
  const mode = opts.mode ?? 'mcp';
  const safe = safeFileName(name);
  const { defaultDir } = allowedExportDirs(env);
  let target;
  if (!dest) {
    target = path.join(mode === 'mcp' ? path.join(defaultDir, 'files') : opts.cwd ?? process.cwd(), safe);
  } else {
    let d = dest.startsWith('~/') ? path.join(homeDir(env), dest.slice(2)) : dest;
    d = path.resolve(mode === 'mcp' ? defaultDir : opts.cwd ?? process.cwd(), d);
    const looksDir = dest.endsWith('/') || (fs.existsSync(d) && fs.statSync(d).isDirectory());
    target = looksDir ? path.join(d, safe) : d;
  }
  return checkWritableTarget(target, { env, mode, verb: '保存' });
}

/** 把服务端文件名变成安全的本地文件名（去掉路径分隔符和控制字符）。 */
export function safeFileName(name) {
  // eslint-disable-next-line no-control-regex
  const s = String(name || '').replace(/[\\/\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim();
  return s.slice(0, 200) || 'file';
}
