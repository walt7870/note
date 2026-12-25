import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startPath, saveStartPage, startPages } from '../src/lib/startPage.ts';

test('启动页按设备默认，可选固定入口并忽略未知路径', () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  for (const page of startPages) {
    saveStartPage(page);
    assert.equal(startPath(true), '/' + page);
    assert.equal(startPath(false), '/' + page);
  }
  for (const page of ['settings/admin', 'login', '']) {
    saveStartPage(page);
    assert.equal(startPath(true), '/recent');
    assert.equal(startPath(false), '/recent');
  }
  // 旧版本存的「收件箱」改去笔记列表
  storage.set('note.startPage', 'inbox');
  assert.equal(startPath(true), '/recent');
});
