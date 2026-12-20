import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

test('插件独立比较版本，缓存 6 小时，手动强制检查，忽略外部下载地址', async () => {
  let hits = 0, badge;
  const cache = {};
  const listener = { addListener() {} };
  const ctx = vm.createContext({
    AbortSignal,
    chrome: {
      alarms: { onAlarm: listener },
      action: { setBadgeText: ({ text }) => { badge = text; } },
      runtime: { getManifest: () => ({ version: '0.6.0.3' }), onInstalled: listener, onStartup: listener },
      storage: { local: { get: () => cache, set: v => Object.assign(cache, v) } },
    },
    fetch: async (url, opts) => {
      assert.equal(url, 'https://www.niuwancheng.cn/note/download/manifest.json');
      assert.equal(opts.credentials, 'omit');
      hits++;
      return { ok: true, json: () => ({ version: '0.6.0', extension: { version: '0.6.0.10', file: 'note-clipper-0.6.0.10.zip' } }) };
    },
  });
  vm.runInContext(fs.readFileSync(new URL('../lib/update.js', import.meta.url), 'utf8'), ctx);
  const u = ctx.NoteClipperUpdate;
  assert.equal((await u.check()).available, true);
  assert.equal(badge, '↑');
  await u.check();
  assert.equal(hits, 1);
  await u.check(true);
  assert.equal(hits, 2);
  cache.clipperRelease.at -= 7 * 3600000;
  await u.check();
  assert.equal(hits, 3);
  assert.equal(u.newer('0.6.0','0.6.0.3'),false);
  assert.equal(u.release({version:'0.7.0',extension:{file:'note-clipper-0.7.0.zip'}}).version,'0.7.0');
  assert.throws(() => u.release({version:'0.9.0', extension:{file:'https://example.org/bad.zip'}}));
  ctx.fetch = async () => { throw Error('offline'); };
  assert.equal((await u.check(true)).ok, false);
});
