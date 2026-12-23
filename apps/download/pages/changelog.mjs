// 更新日志：{BASE}/site/changelog/（英文 {BASE}/site/en/changelog/）。逐版列出更新说明和当时发布的全部安装包（文件都还在下载目录里）。
// 英文页的更新说明：manifest 的 notes_en → i18n/en.mjs 的 releaseNotes[版本] → 中文 notes（列表标 lang="zh-CN"）。
import { esc, ic, safeFile, copyBtn } from '../lib.mjs';
import { LOCALE, releaseNotesFor } from '../i18n/index.mjs';

function files(r, L) {
  return [
    r.apk && ['Android', 'smartphone', r.apk],
    r.windows && ['Windows', 'monitor', r.windows],
    r.extension && [L.t('log.extension'), 'puzzle', r.extension],
  ].filter((x) => x && safeFile(x[2].file));
}

function release(r, latest, L) {
  const { t, U } = L;
  const rn = releaseNotesFor(r, L.lang);
  const notes = rn.notes.map((n) => `<li>${esc(n)}</li>`).join('');
  const notesLang = rn.lang !== L.lang ? ` lang="${LOCALE[rn.lang]}"` : '';
  const fs = files(r, L);
  const btns = fs
    .map(([label, icon, f]) =>
      `<a class="btn" href="${U.pkg}${esc(f.file)}" download="${esc(L.lang === 'zh' ? f.display_name || f.file : f.file)}">${ic(icon, 16)}<span>${label}</span><span class="meta">${esc(L.size(f.bytes))}</span></a>`)
    .join('');
  const sums = fs
    .map(([label, , f]) => `<div class="sum"><span>${label} · <code>${esc(f.file)}</code></span><div class="hash"><code>${esc(f.sha256)}</code>${copyBtn(L, f.sha256, t('log.shaOf', { version: r.version, label }))}</div></div>`)
    .join('');
  return `<article class="rel" id="v${esc(r.version)}" aria-labelledby="h-v${esc(r.version)}">
  <div class="rel-side"><h2 id="h-v${esc(r.version)}" class="num">${esc(r.version)}</h2><p class="num">${esc(L.day(r.released_at))}</p>${latest ? `<span class="rel-latest">${t('log.latest')}</span>` : ''}</div>
  <div class="rel-body">
    ${notes ? `<ul class="rel-notes"${notesLang}>${notes}</ul>` : ''}
    ${btns ? `<div class="rel-dl">${btns}${sums ? `<details class="rel-sums"><summary>${t('log.sums')}</summary>${sums}</details>` : ''}</div>` : `<p class="rel-gone">${t('log.gone')}</p>`}
  </div>
</article>`;
}

export function changelogPage(m, L) {
  const { t, U } = L;
  const past = Array.isArray(m.history) ? m.history : m.previous ? [m.previous] : [];
  const all = [m, ...past].filter((r) => r && r.version);
  const released = m.released_at ? t('common.released', { date: esc(L.day(m.released_at)) }) : '';
  return {
    title: t('log.title'),
    description: t('log.description'),
    key: 'changelog',
    active: 'changelog',
    body: `
<div class="wrap">
<header class="page-h">
  <div class="page-h-t"><span class="eyebrow">${t('log.eyebrow')}</span>
  <h1>${t('log.h1')}</h1></div>
  <div class="page-h-d"><p class="lead">${t('log.lead', { version: `<b class="num">${esc(m.version)}</b>`, released, download: U.download })}</p></div>
</header>
<div class="rels">${all.map((r, i) => release(r, i === 0, L)).join('')}</div>
</div>`,
  };
}

export const CHANGELOG_CSS = String.raw`
.rels { padding-bottom: var(--sec); }
.rels > .rel:first-child { border-top: 0; padding-top: 8px; }
.rel { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 8fr); gap: var(--gut); padding: 40px 0; border-top: 1px solid var(--line); }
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
