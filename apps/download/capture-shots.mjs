#!/usr/bin/env node
// 官网截图：用 Web 端开发服务器的展示数据截浅色、深色两套图，写到 apps/download/assets/。
//
// 1. 启动展示数据的开发服务器：(cd apps/web && NOTE_MOCK_SEED=showcase npx vite --port 5391 --strictPort)
// 2. 运行：node apps/download/capture-shots.mjs [开发服务器地址] [--lang en]
//    --lang en：英文界面截图（cookie nwc_lang=en + localStorage note.lang=en），输出 <name>-en-light.jpg / <name>-en-dark.jpg；
//    英文官网优先用它们，缺哪张就回退到同名中文截图（lib.mjs 的 shotFile）。默认 --lang zh，输出 <name>-light.jpg / <name>-dark.jpg。
//
// 依赖 playwright（不在仓库依赖里：在任意临时目录 npm i playwright，再用 PLAYWRIGHT_DIR=<那个目录> 指过去）和本机 Chrome；
// 截图先存 PNG，再用 macOS 自带的 sips 转成 JPEG（电脑端宽 1600，手机端宽 780）。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR || process.cwd(), 'package.json'))('playwright');

const args = process.argv.slice(2);
let lang = 'zh';
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--lang') lang = args[++i];
  else if (args[i].startsWith('--lang=')) lang = args[i].slice(7);
  else rest.push(args[i]);
}
if (lang !== 'zh' && lang !== 'en') throw new Error(`--lang 只支持 zh 或 en：${lang}`);
const suffix = lang === 'zh' ? '' : `-${lang}`;
const B = (rest[0] || 'http://127.0.0.1:5391/').replace(/\/?$/, '/');
const out = fileURLToPath(new URL('./assets/', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'note-shots-'));
const browser = await chromium.launch({ channel: 'chrome' });

async function session(opts) {
  // 界面语言：中文截图也显式设 zh，免得跟着无头浏览器的 en-US 变成英文
  const ctx = await browser.newContext({ ...opts, locale: lang === 'en' ? 'en-US' : 'zh-CN' });
  await ctx.addCookies([{ name: 'nwc_lang', value: lang, url: B }]);
  await ctx.addInitScript((l) => { try { localStorage.setItem('note.lang', l); } catch {} }, lang);
  const p = await ctx.newPage();
  await p.goto(B + '#/login');
  await p.fill('input[type=email]', 'admin@note.test');
  await p.fill('input[type=password]', 'admin-pass-2026');
  await p.click('button[type=submit]');
  await p.waitForTimeout(1200);
  const got = await p.evaluate(() => document.documentElement.lang);
  if (!got.toLowerCase().startsWith(lang)) throw new Error(`界面语言是 ${got}，不是 ${lang}（Web 端 i18n 还没就绪？）`);
  return p;
}
async function shot(p, hash, base, width) {
  const name = base.replace(/-(light|dark)$/, `${suffix}-$1`);
  await p.goto(B + hash);
  await p.waitForTimeout(900);
  const png = join(tmp, `${name}.png`);
  await p.screenshot({ path: png });
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '--resampleWidth', String(width), png, '--out', join(out, `${name}.jpg`)], { stdio: 'ignore' });
}
for (const scheme of ['light', 'dark']) {
  const d = await session({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: scheme });
  await shot(d, '#/inbox/S1', `desk-inbox-${scheme}`, 1600);
  await shot(d, '#/note/D1', `desk-doc-${scheme}`, 1600);
  await shot(d, '#/space/SPACE_TECH/D3', `desk-space-${scheme}`, 1600);
  await shot(d, '#/search/D1?q=显存', `desk-search-${scheme}`, 1600);
  const m = await session({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: scheme, isMobile: true, hasTouch: true });
  await shot(m, '#/inbox', `m-inbox-${scheme}`, 780);
  await shot(m, '#/memo', `m-memo-${scheme}`, 780);
}
await browser.close();
rmSync(tmp, { recursive: true, force: true });
console.log(`已写入 ${out}`);
