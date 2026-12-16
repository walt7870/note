#!/usr/bin/env node
// 检查界面代码里没有写死的中文：src 下 .ts/.tsx 去掉注释后，字符串、JSX 文本里出现中文即报错。
// 语言包（src/i18n/zh.ts、en.ts）不检查。确需保留中文的行（如按中文字符判断的正则）在行尾加注释 `i18n-ok`。
// 用法：node scripts/check-i18n.mjs（npm test 会调用）
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const CJK = /[㐀-鿿！-～、-】]/;
const skip = (p) => /(^|\/)i18n\/((zh|en)\.ts|parts\/[^/]+\.(zh|en)\.ts)$/.test(p);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(name)) yield p;
  }
}

/** 把注释替换成空格（保留换行以便报行号）；字符串、模板串、正则字面量原样保留。 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = null; // ' " `
  let prevSignificant = '';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      const text = src.slice(i, stop);
      out += /i18n-ok/.test(text) ? ' /*i18n-ok*/' + ' '.repeat(Math.max(0, text.length - 12)) : ' '.repeat(text.length);
      i = stop;
      continue;
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (c === '/' && /[(,=:[!&|?{};]|^$|return$/.test(prevSignificant)) {
      // 正则字面量
      let j = i + 1;
      let inClass = false;
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
      prevSignificant = '/';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    out += c;
    if (!/\s/.test(c)) prevSignificant = c;
    i++;
  }
  return out;
}

const problems = [];
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (skip(rel)) continue;
  const lines = stripComments(readFileSync(file, 'utf8')).split('\n');
  lines.forEach((line, idx) => {
    if (CJK.test(line) && !line.includes('i18n-ok')) problems.push(`src/${rel}:${idx + 1}: ${line.trim().slice(0, 120)}`);
  });
}

if (problems.length) {
  console.error(`界面代码里还有 ${problems.length} 处写死的中文（应放进 src/i18n 语言包）：`);
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log('i18n：界面代码里没有写死的中文');
