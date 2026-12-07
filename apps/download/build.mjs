#!/usr/bin/env node
// 用 manifest.json 生成发布页 index.html（数据直接写进 HTML，无 JS 也能下载）。
// 用法：node apps/download/build.mjs <manifest.json> <输出 index.html>
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderMain } from './render.mjs';

const [manifestPath, outPath] = process.argv.slice(2);
if (!manifestPath || !outPath) {
  console.error('用法：node apps/download/build.mjs <manifest.json> <输出 index.html>');
  process.exit(2);
}
const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!m.version) throw new Error('manifest 缺少 version');

const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const template = readFileSync(fileURLToPath(new URL('./template.html', import.meta.url)), 'utf8');
const fill = {
  '{{MAIN}}': renderMain(m),
  '{{RELEASED_AT}}': escAttr(m.released_at),
  // 内联同一个渲染函数（toString 只含 function 本身，不含 export）
  '{{RENDER_FN}}': renderMain.toString(),
};
let html = template;
for (const [k, v] of Object.entries(fill)) {
  if (!html.includes(k)) throw new Error(`template.html 缺少占位符 ${k}`);
  html = html.split(k).join(v);
}
if (/<\/script/i.test(renderMain.toString())) throw new Error('渲染函数里出现了 </script，会截断内联脚本');
writeFileSync(outPath, html);
console.log(`已生成 ${outPath}（版本 ${m.version}）`);
