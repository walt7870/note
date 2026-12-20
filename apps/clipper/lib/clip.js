// service worker：随手收藏（弹窗、右键菜单、快捷键共用），以及图片转存与截图。
// 三个入口最终都调用 clipPage / clipLink / clipImage / clipScreenshot，便于测试和以后复用。
/* global NoteClipper, NoteClipperApi, NoteClipperFiles, NoteClipperI18n */
(function (g) {
  'use strict';
  const { api, getSettings, webUrl, normalizeServer } = NoteClipperApi;
  const NC = NoteClipper;
  const I18n = NoteClipperI18n;
  const { t } = I18n;
  const MAX_IMAGES = 20;
  // 来源设备：服务端存的数据（与安卓等客户端的取值并列），不随界面语言变化
  const DEVICE = '浏览器扩展'; // i18n-ok

  function clipFiles() {
    return [
      'vendor/Readability.js',
      'vendor/Readability-readerable.js',
      'vendor/turndown.js',
      'vendor/turndown-plugin-gfm.js',
      ...NoteClipperFiles.i18n,
      'lib/registry.js',
      ...NoteClipperFiles.adapters,
      'content/extract.js',
    ];
  }

  async function inject(tabId) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: clipFiles() });
    } catch (e) {
      throw new Error(
        /Cannot access|cannot be scripted|chrome:\/\/|edge:\/\/|webstore/i.test(String(e && e.message))
          ? t('error.pageBlocked')
          : t('error.readPage', { error: e.message }),
      );
    }
    // 页面里的脚本与扩展用同一种界面语言（页面脚本读不到设置时也不会用错）
    await inTab(tabId, (l) => globalThis.NoteClipperI18n && NoteClipperI18n.use(l), [I18n.lang]).catch(() => {});
  }

  async function inTab(tabId, func, args = []) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
    return r && r.result;
  }

  async function inspect(tabId) {
    await inject(tabId);
    return inTab(tabId, () => NoteClipperExtract.inspect());
  }

  function quote(text) {
    return text
      .trim()
      .split('\n')
      .map((l) => '> ' + l)
      .join('\n');
  }

  function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'application/octet-stream' });
  }

  function fileName(url, mime) {
    let base = 'image';
    try {
      base = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'image').slice(0, 80) || 'image';
    } catch {
      /* 用默认名 */
    }
    if (!/\.[a-z0-9]{2,5}$/i.test(base)) base += '.' + ((mime || '').split('/')[1] || 'png').replace(/[^a-z0-9].*$/i, '');
    return base;
  }

  /** 上传一张图片到附件，返回正文里引用的不带签名的路径（如 /note/api/v1/attachments/<id>）。 */
  async function upload(noteId, img) {
    const form = new FormData();
    form.append('file', b64ToBlob(img.b64, img.mime), fileName(img.url, img.mime));
    if (noteId) form.append('note_id', noteId);
    const { data } = await api('/attachments', { form });
    return String(data.url).split('?')[0];
  }

  /** 改写正文：先读最新版本再 PATCH（服务端补全会让 version 加 1），版本冲突时重试。 */
  async function patchBody(noteId, fn) {
    for (let i = 0; i < 3; i++) {
      const { data: cur } = await api(`/notes/${noteId}`);
      try {
        await api(`/notes/${noteId}`, { method: 'PATCH', json: { version: cur.version, body_md: fn(cur.body_md || '') } });
        return;
      } catch (e) {
        if (e.status !== 409 || i === 2) throw e;
      }
    }
  }

  /** 把正文里的图片逐张转存为附件并替换链接；返回 {saved, failed, skipped}。 */
  async function saveImages(tabId, note, urls) {
    const list = Array.from(new Set(urls)).slice(0, MAX_IMAGES);
    const skipped = Math.max(0, new Set(urls).size - list.length);
    if (!list.length) return { saved: 0, failed: 0, skipped };
    const fetched = await inTab(tabId, (u) => NoteClipperExtract.fetchImages(u), [list]);
    const map = [];
    let saved = 0;
    let failed = 0;
    for (const f of fetched || []) {
      if (!f.ok) {
        failed++;
        continue;
      }
      try {
        map.push([f.url, await upload(note.id, f)]);
        saved++;
      } catch {
        failed++;
      }
    }
    if (saved) {
      await patchBody(note.id, (body) => map.reduce((b, [from, to]) => b.split(`(${from})`).join(`(${to})`), body));
    }
    return { saved, failed, skipped };
  }

  function sourceMeta(info) {
    const m = {};
    for (const k of ['title', 'author', 'published_at', 'image', 'description', 'site']) {
      if (info[k]) m[k] = String(info[k]).slice(0, k === 'description' ? 2000 : k === 'image' ? 2048 : 500);
    }
    if (m.image && !/^https?:\/\//.test(m.image)) delete m.image;
    return m;
  }

  async function result(status, note, extra) {
    const s = await getSettings();
    return { ok: true, created: status === 201, note: { id: note.id, title: note.title }, note_url: webUrl(normalizeServer(s.serverUrl), `note/${note.id}`), ...extra };
  }

  /**
   * 收藏当前页。form：{title?, remark?, tags?, space_id?, parent_id?, save_body?, save_images?, selection?, mode?: 'page'|'selection'}
   * 同一页面（规范化链接相同）重复收藏返回已有笔记，不新建。
   */
  async function clipPage(tabId, form = {}) {
    const info = await inspect(tabId);
    const selection = (form.selection != null ? form.selection : form.mode === 'selection' ? info.selection : '') || '';
    const parts = [];
    if (form.remark && form.remark.trim()) parts.push(form.remark.trim());
    if (selection.trim()) parts.push(quote(selection));
    let images = [];
    const saveBody = form.save_body != null ? !!form.save_body : !!info.save_body_default;
    if (saveBody) {
      const b = await inTab(tabId, () => NoteClipperExtract.body());
      if (b && b.markdown) {
        if (parts.length) parts.push('---');
        parts.push(b.markdown);
        images = b.images || [];
      }
    }
    const key = selection.trim() ? `${info.url}\n${selection.trim()}` : info.url;
    const client_id = await NC.clipClientId(selection.trim() ? 'sel' : 'page', key);
    const tags = (form.tags || []).map((t) => String(t).trim()).filter(Boolean).slice(0, 50);
    const { status, data } = await api('/notes', {
      json: {
        kind: 'clip',
        title: (form.title || info.title || '').trim().slice(0, 500) || undefined,
        body_md: parts.join('\n\n'),
        tags,
        status: form.space_id ? 'filed' : 'inbox',
        space_id: form.space_id || undefined,
        parent_id: form.parent_id || undefined,
        client_id,
        source: { app: info.app, url: info.url, device: DEVICE, meta: sourceMeta(info) },
      },
    });
    let imageReport;
    if (status === 201 && form.save_images && images.length) imageReport = await saveImages(tabId, data, images);
    return result(status, data, { images: imageReport, saved_body: saveBody });
  }

  /** 右键「收藏此链接」：只存链接，标题等由服务端补全。 */
  async function clipLink(linkUrl, linkText) {
    const url = NC.canonicalUrl(linkUrl);
    const { status, data } = await api('/notes', {
      json: {
        kind: 'clip',
        title: linkText ? String(linkText).trim().slice(0, 200) || undefined : undefined,
        status: 'inbox',
        client_id: await NC.clipClientId('page', url),
        source: { app: NC.detectApp(url), url: linkUrl, device: DEVICE },
      },
    });
    return result(status, data);
  }

  /** 右键「收藏此图片」：在页面里取图片字节（带 Referer 和登录态）存成附件；取不到时只存链接并说明。 */
  async function clipImage(tabId, srcUrl, pageUrl, remark) {
    let info = { url: pageUrl, title: '', app: NC.detectApp(pageUrl) };
    let fetched = null;
    try {
      info = await inspect(tabId);
      [fetched] = (await inTab(tabId, (u) => NoteClipperExtract.fetchImages(u), [[srcUrl]])) || [];
    } catch (e) {
      fetched = { ok: false, error: e.message };
    }
    const title = t('note.imageTitle', { title: (info.title || NC.hostOf(pageUrl)).slice(0, 80) });
    const head = remark && remark.trim() ? remark.trim() + '\n\n' : '';
    const link = `[${(info.title || pageUrl).replace(/[\[\]]/g, '')}](${pageUrl})`;
    const tail = `\n\n${t('note.imageFrom', { link })}\n\n${t('note.imageOriginal', { url: srcUrl })}`;
    const { status, data } = await api('/notes', {
      json: {
        kind: 'clip',
        title,
        body_md: `${head}![](${srcUrl})${tail}`,
        status: 'inbox',
        client_id: await NC.clipClientId('img', srcUrl),
        source: { app: info.app || NC.detectApp(pageUrl), url: info.url || pageUrl, device: DEVICE, meta: { ...sourceMeta(info), image: /^https?:/.test(srcUrl) ? srcUrl : undefined } },
      },
    });
    let image = { saved: 0, failed: 0 };
    if (status === 201) {
      if (fetched && fetched.ok) {
        try {
          const path = await upload(data.id, fetched);
          await patchBody(data.id, (b) => b.replace(`![](${srcUrl})`, `![](${path})`));
          image = { saved: 1, failed: 0 };
        } catch {
          image = { saved: 0, failed: 1 };
        }
      } else {
        image = { saved: 0, failed: 1, error: fetched && fetched.error };
      }
    }
    return result(status, data, { images: image });
  }

  /** 截取当前标签页的可见区域，存为附件笔记。 */
  async function clipScreenshot(tabId, remark, form = {}) {
    const tab = await chrome.tabs.get(tabId);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const title = t('note.shotTitle', { title: (tab.title || NC.hostOf(tab.url || '') || t('note.shotFallback')).slice(0, 80) });
    const http = /^https?:/.test(tab.url || '');
    const { data } = await api('/notes', {
      json: {
        kind: 'clip',
        title,
        body_md: (remark && remark.trim() ? remark.trim() + '\n\n' : '') + t('note.shotUploading'),
        status: form.space_id ? 'filed' : 'inbox',
        space_id: form.space_id || undefined,
        parent_id: form.parent_id || undefined,
        tags: form.tags || [],
        source: http ? { app: NC.detectApp(tab.url), url: tab.url, device: DEVICE, meta: { title: (tab.title || '').slice(0, 500) } } : { app: 'manual', device: DEVICE },
      },
    });
    const path = await upload(data.id, { b64, mime: 'image/png', url: 'screenshot.png' });
    const body = (remark && remark.trim() ? remark.trim() + '\n\n' : '') + `![${t('note.shotAlt')}](${path})` + (http ? `\n\n${t('note.shotPage', { url: tab.url })}` : '');
    await patchBody(data.id, () => body);
    return result(201, data, { images: { saved: 1, failed: 0 } });
  }

  async function toast(tabId, text, kind) {
    try {
      await inTab(tabId, (t, k) => globalThis.NoteClipperExtract && NoteClipperExtract.toast(t, k), [text, kind]);
    } catch {
      /* 页面不允许注入时只用徽标提示 */
    }
  }

  g.NoteClipperClip = { inspect, clipPage, clipLink, clipImage, clipScreenshot, toast, inject };
})(self);
