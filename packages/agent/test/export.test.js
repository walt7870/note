import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveExportTarget, exportNote, ExportPathError, realpathLoose } from '../src/export.js';
import { tmpHome } from './helpers.js';

const NOTE = { id: 'N1', title: 'KV Cache 原理', kind: 'clip', status: 'filed', visibility: 'private', tags: [], body_md: '正文', created_at: 'a', updated_at: 'b', version: 1 };

function setup() {
  const home = tmpHome();
  const env = { HOME: home };
  return { home, env };
}

test('默认写到 ~/.cache/note/export/，相对路径相对该目录', () => {
  const { home, env } = setup();
  const def = path.join(home, '.cache', 'note', 'export');
  assert.equal(resolveExportTarget(NOTE, undefined, { env }), path.join(def, 'KV-Cache-原理-N1.md'));
  assert.equal(resolveExportTarget(NOTE, 'sub/x.md', { env }), path.join(def, 'sub', 'x.md'));
  assert.equal(resolveExportTarget(NOTE, 'sub/', { env }), path.join(def, 'sub', 'KV-Cache-原理-N1.md'));
  const res = exportNote(NOTE, undefined, { env });
  assert.ok(fs.readFileSync(res.path, 'utf8').startsWith('---\nid: "N1"'));
  assert.equal(fs.statSync(res.path).mode & 0o777, 0o600);
});

test('白名单之外的目录被拒绝；路径穿越被拒绝', () => {
  const { home, env } = setup();
  assert.throws(() => resolveExportTarget(NOTE, path.join(home, 'Desktop', 'a.md'), { env }), ExportPathError);
  assert.throws(() => resolveExportTarget(NOTE, '../../../Desktop/a.md', { env }), /NOTE_EXPORT_DIRS/);
  assert.throws(() => resolveExportTarget(NOTE, 'a.txt', { env }), /\.md/);
});

test('经软链跳出导出目录会被拒绝', () => {
  const { home, env } = setup();
  const def = path.join(home, '.cache', 'note', 'export');
  fs.mkdirSync(def, { recursive: true });
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(def, 'escape'));
  assert.throws(() => resolveExportTarget(NOTE, 'escape/a.md', { env }), ExportPathError);
});

test('NOTE_EXPORT_DIRS 允许额外目录；目录内或上方是 git 仓库时显式允许即放行', () => {
  const { home } = setup();
  const reviewDir = path.join(home, 'review');
  const env = { HOME: home, NOTE_EXPORT_DIRS: `/nonexistent:${reviewDir}` };
  assert.equal(resolveExportTarget(NOTE, path.join(reviewDir, 'a.md'), { env }), path.join(reviewDir, 'a.md'));

  // 允许目录本身是私有仓库根（显式允许）→ 放行
  const priv = path.join(home, 'private-repo');
  fs.mkdirSync(path.join(priv, '.git'), { recursive: true });
  const env2 = { HOME: home, NOTE_EXPORT_DIRS: priv };
  assert.equal(resolveExportTarget(NOTE, path.join(priv, 'notes', 'a.md'), { env: env2 }), path.join(priv, 'notes', 'a.md'));
});

test('白名单目录下嵌套的 git 仓库（如 ~/project/blog）仍被拒绝；.git 为文件（子模块）也算', () => {
  const { home } = setup();
  const project = path.join(home, 'project');
  fs.mkdirSync(path.join(project, 'blog', '.git'), { recursive: true });
  fs.mkdirSync(path.join(project, 'creation', 'repos', 'technology-skill'), { recursive: true });
  fs.writeFileSync(path.join(project, 'creation', 'repos', 'technology-skill', '.git'), 'gitdir: ../../.git/modules/x\n');
  const env = { HOME: home, NOTE_EXPORT_DIRS: project };
  assert.throws(() => resolveExportTarget(NOTE, path.join(project, 'blog', '.maintenance', 'a.md'), { env }), /git 仓库/);
  assert.throws(() => resolveExportTarget(NOTE, path.join(project, 'creation', 'repos', 'technology-skill', 'a.md'), { env }), /git 仓库/);
  assert.equal(resolveExportTarget(NOTE, path.join(project, 'scratch', 'a.md'), { env }), path.join(project, 'scratch', 'a.md'));
});

test('默认导出目录位于 git 仓库内时也拒绝', () => {
  const { home, env } = setup();
  fs.mkdirSync(path.join(home, '.git'));
  assert.throws(() => resolveExportTarget(NOTE, undefined, { env }), /git 仓库/);
});

test('CLI 模式：不强制白名单，但仍拒绝 git 仓库；相对路径相对 cwd', () => {
  const { home, env } = setup();
  const cwd = path.join(home, 'work');
  fs.mkdirSync(cwd);
  assert.equal(resolveExportTarget(NOTE, 'out.md', { env, mode: 'cli', cwd }), path.join(cwd, 'out.md'));
  fs.mkdirSync(path.join(home, 'blog', '.git'), { recursive: true });
  assert.throws(() => resolveExportTarget(NOTE, path.join(home, 'blog', 'docs', 'x.md'), { env, mode: 'cli', cwd }), /git 仓库/);
});

test('realpathLoose 处理不存在的尾部', () => {
  const { home } = setup();
  assert.equal(realpathLoose(path.join(home, 'a', 'b.md')), path.join(home, 'a', 'b.md'));
});
