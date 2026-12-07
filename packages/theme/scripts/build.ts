// 生成 dist/theme-crisp.css：默认主题（crisp）的静态 CSS 变量，供发布页和无 JS 场景使用。
// 同时生成 dist/theme-paper.css、dist/theme-soft.css，便于静态页面切换。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCss, contrastErrors, explain, PRESET_ORDER, resolveTheme } from '../src/index.ts';

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
mkdirSync(dist, { recursive: true });
let failed = false;
for (const base of PRESET_ORDER) {
  const t = resolveTheme({ personal: { schema: 1, id: base, name: base, base } });
  const bad = contrastErrors(t);
  if (bad.length) {
    failed = true;
    console.error(`预设 ${base} 对比度不达标：\n  ${bad.map(explain).join('\n  ')}`);
  }
  writeFileSync(join(dist, `theme-${base}.css`), buildCss(t));
  console.log(`dist/theme-${base}.css`);
}
if (failed) process.exit(1);
