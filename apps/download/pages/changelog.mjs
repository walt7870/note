// 更新日志：{BASE}/site/changelog/。逐版列出更新说明和当时发布的全部安装包（文件都还在下载目录里）。
import { URLS, esc, ic, size, day, safeFile, copyBtn } from '../lib.mjs';

function files(r) {
  return [
    r.apk && ['Android', 'smartphone', r.apk],
    r.windows && ['Windows', 'monitor', r.windows],
    r.extension && ['浏览器扩展', 'puzzle', r.extension],
  ].filter((x) => x && safeFile(x[2].file));
}

function release(r, latest) {
  const notes = (r.notes || []).map((n) => `<li>${esc(n)}</li>`).join('');
  const fs = files(r);
  const btns = fs
    .map(([label, icon, f]) =>
      `<a class="btn" href="${URLS.download}${esc(f.file)}" download="${esc(f.display_name || f.file)}">${ic(icon, 16)}<span>${label}</span><span class="meta">${esc(size(f.bytes))}</span></a>`)
    .join('');
  const sums = fs
    .map(([label, , f]) => `<div class="sum"><span>${label} · <code>${esc(f.file)}</code></span><div class="hash"><code>${esc(f.sha256)}</code>${copyBtn(f.sha256, `${r.version} ${label}的 SHA-256`)}</div></div>`)
    .join('');
  return `<article class="rel" id="v${esc(r.version)}" aria-labelledby="h-v${esc(r.version)}">
  <div class="rel-side"><h2 id="h-v${esc(r.version)}" class="num">${esc(r.version)}</h2><p class="num">${esc(day(r.released_at))}</p>${latest ? '<span class="rel-latest">最新</span>' : ''}</div>
  <div class="rel-body">
    ${notes ? `<ul class="rel-notes">${notes}</ul>` : ''}
    ${btns ? `<div class="rel-dl">${btns}${sums ? `<details class="rel-sums"><summary>校验值</summary>${sums}</details>` : ''}</div>` : '<p class="rel-gone">这一版的安装包已不再提供。</p>'}
  </div>
</article>`;
}

export function changelogPage(m) {
  const past = Array.isArray(m.history) ? m.history : m.previous ? [m.previous] : [];
  const all = [m, ...past].filter((r) => r && r.version);
  return {
    title: '更新日志',
    description: '笔记每个版本的更新说明，以及各版本的 Android、Windows 安装包和浏览器扩展下载。',
    path: URLS.changelog,
    active: 'changelog',
    body: `
<div class="wrap">
<header class="page-h">
  <span class="eyebrow">更新日志</span>
  <h1>每一版改了什么</h1>
  <p class="lead">最新版本 <b class="num">${esc(m.version)}</b>${m.released_at ? `，${esc(day(m.released_at))} 发布` : ''}。每一版的安装包和扩展都保留在这里，需要时可以装回旧版（<a href="${URLS.download}#faq">怎么装回旧版</a>）。</p>
</header>
<div class="rels">${all.map((r, i) => release(r, i === 0)).join('')}</div>
</div>`,
  };
}

export const CHANGELOG_CSS = String.raw`
.rels { padding-bottom: var(--sec); }
.rel { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 40px; padding: 40px 0; border-top: 1px solid var(--line); }
.rel-side h2 { font-size: 26px; }
.rel-side p { margin-top: 4px; color: var(--text-3); font-size: var(--fs-s); }
.rel-latest { display: inline-block; margin-top: 10px; padding: 2px 10px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-ink); font-size: var(--fs-xs); font-weight: 600; }
.rel-notes { margin: 0; padding-left: 1.2em; color: var(--text); font-size: 15px; line-height: 1.8; }
.rel-notes li::marker { color: var(--accent); }
.rel-dl { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.rel-gone { margin-top: 16px; color: var(--text-3); }
.rel-sums { flex-basis: 100%; margin-top: 4px; color: var(--text-2); font-size: var(--fs-s); }
.rel-sums summary { cursor: pointer; width: fit-content; min-height: 32px; display: flex; align-items: center; }
.rel-sums summary:hover { color: var(--text); }
.sum { margin-top: 10px; padding: 10px 12px; border-radius: var(--r-l); background: var(--code-bg); }
.sum > span { color: var(--text-3); font-size: var(--fs-xs); }
.sum code { font-size: var(--fs-xs); }
.hash { display: flex; align-items: flex-start; gap: 8px; margin-top: 4px; }
.hash code { flex: 1; min-width: 0; line-height: 1.6; color: var(--text-2); word-break: break-all; user-select: all; -webkit-user-select: all; }
@media (max-width: 699px) { .rel { grid-template-columns: 1fr; gap: 12px; padding: 32px 0; } .rel-side { display: flex; align-items: baseline; gap: 12px; } .rel-latest { margin-top: 0; } }
`;
