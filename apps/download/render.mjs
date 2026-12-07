// 发布页正文渲染：manifest → <main> 内的 HTML。
// 同一个函数既在生成时由 Node 调用（写进 index.html，无 JS 也能看到下载链接），
// 也被原样内联进页面，浏览器读到更新的 manifest.json 时再渲染一次。
// 所以函数体必须自包含：不能引用外部变量、不能用 Node API。

export function renderMain(m) {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function size(b) {
    if (!b) return '';
    return b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  }
  function day(iso) {
    return iso ? String(iso).slice(0, 10) : '';
  }
  function safeFile(f) {
    // 只允许同目录下的普通文件名，防止 manifest 被篡改后指向别处
    return /^[A-Za-z0-9._-]+$/.test(f || '') ? f : '';
  }
  function hashRow(label, value) {
    if (!value) return '';
    return (
      '<div class="hash"><dt>' + esc(label) + '</dt><dd><code>' + esc(value) + '</code>' +
      '<button type="button" class="copy js-only" data-copy="' + esc(value) + '">复制</button></dd></div>'
    );
  }
  function checks(pkg, isApk) {
    var rows = hashRow('文件 SHA-256', pkg.sha256) + (isApk ? hashRow('签名证书 SHA-256', pkg.cert_sha256) : '');
    if (!rows) return '';
    return '<details class="check"><summary>校验值</summary><dl>' + rows + '</dl></details>';
  }
  function pkgLink(pkg, label, cls) {
    var f = safeFile(pkg.file);
    if (!f) return '';
    return (
      '<a class="btn ' + cls + '" href="' + esc(f) + '" download="' + esc(pkg.display_name || f) + '">' +
      esc(label) + '<span class="btn-meta">' + esc(size(pkg.bytes)) + '</span></a>'
    );
  }

  var v = esc(m.version);
  var webUrl = m.web_url || 'https://www.niuwancheng.cn/note/';
  var cards = [];
  if (m.apk && safeFile(m.apk.file)) {
    cards.push(
      '<article class="dl" data-platform="android">' +
        '<p class="match-tag">适合这台设备</p>' +
        '<h3>Android 手机和平板</h3>' +
        '<p class="req">Android ' + esc(m.apk.min_android || '8.0') + ' 及以上 · 版本 ' + v + '</p>' +
        pkgLink(m.apk, '下载 Android 安装包', 'btn-primary') +
        '<p class="hint">安装时提示「未知来源」或「有风险」，确认是从本页下载的，允许本次安装即可。鸿蒙 NEXT 不能安装 APK，请用网页版。</p>' +
        checks(m.apk, true) +
      '</article>'
    );
  }
  if (m.windows && safeFile(m.windows.file)) {
    cards.push(
      '<article class="dl" data-platform="windows">' +
        '<p class="match-tag">适合这台设备</p>' +
        '<h3>Windows 电脑</h3>' +
        '<p class="req">' + esc(m.windows.min_os || 'Windows 10/11 64 位') + ' · 需要 WebView2 · 版本 ' + v + '</p>' +
        pkgLink(m.windows, '下载 Windows 安装程序', 'btn-primary') +
        '<p class="hint">首次运行如出现「Windows 已保护你的电脑」，点「更多信息」，再点「仍要运行」。</p>' +
        checks(m.windows, false) +
      '</article>'
    );
  }
  cards.push(
    '<article class="dl" data-platform="web">' +
      '<p class="match-tag">适合这台设备</p>' +
      '<h3>在浏览器中使用</h3>' +
      '<p class="req">不用安装，电脑上用新版 Chrome、Edge 或 Safari 打开</p>' +
      '<a class="btn btn-primary" href="' + esc(webUrl) + '">打开网页版</a>' +
      '<p class="hint url">' + esc(webUrl.replace(/^https:\/\//, '')) + '</p>' +
    '</article>'
  );

  var notes = (m.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');

  var prev = '';
  var p = m.previous;
  if (p && p.version && ((p.apk && safeFile(p.apk.file)) || (p.windows && safeFile(p.windows.file)))) {
    var items = '';
    if (p.apk && safeFile(p.apk.file)) {
      items += '<li>' + pkgLink(p.apk, 'Android 安装包', 'btn-secondary btn-small') + checks(p.apk, true) + '</li>';
    }
    if (p.windows && safeFile(p.windows.file)) {
      items += '<li>' + pkgLink(p.windows, 'Windows 安装程序', 'btn-secondary btn-small') + checks(p.windows, false) + '</li>';
    }
    var pnotes = (p.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    prev =
      '<section class="block" aria-labelledby="h-prev">' +
        '<h2 id="h-prev">上一个版本</h2>' +
        '<p class="sub">版本 ' + esc(p.version) + (p.released_at ? ' · ' + esc(day(p.released_at)) + ' 发布' : '') + '</p>' +
        '<p>新版本有问题时可以装回这一版。Android 不允许直接装旧版本，需要先卸载新版，卸载前请确认速记都已同步。</p>' +
        '<ul class="prev-list">' + items + '</ul>' +
        (pnotes ? '<details class="check"><summary>这一版的更新说明</summary><ul class="notes">' + pnotes + '</ul></details>' : '') +
      '</section>';
  }

  return (
    '<section class="hero">' +
      '<h1><svg class="logo" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#1a7f5a"/><rect x="18" y="14" width="28" height="36" rx="3" fill="#fff"/><rect x="23" y="22" width="18" height="3" rx="1.5" fill="#1a7f5a"/><rect x="23" y="29" width="18" height="3" rx="1.5" fill="#1a7f5a"/><rect x="23" y="36" width="11" height="3" rx="1.5" fill="#1a7f5a"/></svg>笔记</h1>' +
      '<p class="lead">手机上从任意应用分享一步存下，随手速记；电脑上按知识库整理成文档，随时搜索。</p>' +
      '<p class="sub">最新版本 ' + v + (m.released_at ? ' · ' + esc(day(m.released_at)) + ' 发布' : '') + '</p>' +
    '</section>' +
    '<section class="block" aria-labelledby="h-get"><h2 id="h-get" class="visually-hidden">下载</h2><div class="cards">' + cards.join('') + '</div></section>' +
    (notes ? '<section class="block" aria-labelledby="h-notes"><h2 id="h-notes">更新说明</h2><p class="sub">版本 ' + v + '</p><ul class="notes">' + notes + '</ul></section>' : '') +
    prev
  );
}
