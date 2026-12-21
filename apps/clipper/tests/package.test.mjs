import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('ZIP 根目录能直接加载 MV3 插件，更新保持固定 ID', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const run = (cmd, args) => execFileSync(cmd, args, {cwd, encoding:'utf8'});
  const output = run('bash', ['pack.sh']);
  const zip = output.match(/note-clipper-[0-9.]+\.zip/)[0];
  const entries = run('unzip', ['-Z1', 'dist/' + zip]).trim().split('\n');
  assert.equal(entries.filter(f => /(^|\/)manifest\.json$/.test(f)).length, 1);
  assert.ok(entries.includes('manifest.json'));
  const m = JSON.parse(run('unzip', ['-p', 'dist/' + zip, 'manifest.json']));
  assert.equal(m.manifest_version, 3);
  assert.ok(m.key);
  assert.equal(m.key, JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url))).key);
  assert.equal(zip, 'note-clipper-' + m.version + '.zip');
  for (const f of [m.background.service_worker, m.action.default_popup, m.options_ui.page,
    ...Object.values(m.icons), '_locales/' + m.default_locale + '/messages.json']) {
    assert.ok(entries.includes(f), f);
  }
  assert.ok(!entries.some(f => f.startsWith('tests/') || f.startsWith('note-clipper/')));
});
