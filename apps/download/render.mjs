// 发布页正文渲染：manifest → <main> 内的 HTML。
// 同一个函数既在生成时由 Node 调用（写进 index.html，无 JS 也能看到下载链接），
// 也被原样内联进页面，浏览器读到更新的 manifest.json 时再渲染一次。
// 所以函数体必须自包含：不能引用外部变量、不能用 Node API。
// 样式只用主题变量（packages/theme 的 crisp 预设），这里不写颜色。
// 第二个参数 qr 是本页地址的二维码 SVG（由 build.mjs 在生成时用 qrcode-generator 画好，固定白底黑码）；
// 浏览器里重新渲染时，页面脚本从现有 DOM 里取出同一段 SVG 传回来。

export function renderMain(m, qr) {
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
  // Lucide 图标（ISC），与 Web 端 lucide-react 同一套，内联避免外部请求
  var ICONS = {
    download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    smartphone: '<rect x="6" y="2" width="12" height="20" rx="2" ry="2"/><path d="M12 18h.01"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
    link: '<path d="m11 6 1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13"/><path d="m13 18-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11"/><path d="m9 15 6-6"/>',
    ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    puzzle: '<path d="M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"/>'
  };
  function ic(name, s) {
    s = s || 18;
    return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }
  function hashBox(label, value, what) {
    if (!value) return '';
    return (
      '<div class="hash"><div class="hash-h"><span class="label">' + esc(label) + '</span>' +
      '<button type="button" class="copy js-only" data-copy="' + esc(value) + '" aria-label="复制' + esc(what) + '的' + esc(label) + '">' +
      ic('copy', 16) + '<span class="copy-t">复制</span></button></div>' +
      '<code>' + esc(value) + '</code></div>'
    );
  }
  function spec(rows) {
    var out = '';
    for (var i = 0; i < rows.length; i++) {
      if (rows[i][1]) out += '<dt>' + esc(rows[i][0]) + '</dt><dd' + (rows[i][2] ? ' class="' + rows[i][2] + '"' : '') + '>' + esc(rows[i][1]) + '</dd>';
    }
    return '<dl class="spec">' + out + '</dl>';
  }
  function pkgLink(pkg, label, cls) {
    var f = safeFile(pkg.file);
    if (!f) return '';
    return (
      '<a class="btn ' + cls + '" href="' + esc(f) + '" download="' + esc(pkg.display_name || f) + '">' +
      ic('download') + '<span>' + esc(label) + '</span>' +
      (pkg.bytes ? '<span class="btn-meta">' + esc(size(pkg.bytes)) + '</span>' : '') + '</a>'
    );
  }
  function steps(items) {
    return '<ol class="steps">' + items.map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ol>';
  }
  // signed === false：确认未签名，显示标记和 SmartScreen 说明；true：已签名，都不显示；
  // 缺省（旧 manifest）：不标记，只给一句条件式提示
  function winSteps(w) {
    var first = w.signed === true
      ? '运行安装程序，按提示完成安装。'
      : w.signed === false
        ? '运行安装程序。安装程序未做代码签名，会出现 <b>Windows 已保护你的电脑</b>：点「更多信息」，再点「仍要运行」。'
        : '运行安装程序。如果出现 <b>Windows 已保护你的电脑</b>，点「更多信息」，再点「仍要运行」。';
    return steps([first, '打开后用网页端的同一账号登录。']);
  }
  var match = '<span class="chip rec match-tag">适合这台设备</span>';
  // 浏览器扩展支持的浏览器，例如「Chrome 或 Edge 116 及以上」
  function extBrowsers(e) {
    var min = /^\d+$/.test(String(e.min_chrome || '')) ? ' ' + e.min_chrome + ' 及以上' : '';
    return '电脑版 Chrome 或 Edge' + min;
  }

  var v = esc(m.version);
  var webUrl = /^https:\/\//.test(m.web_url || '') ? m.web_url : 'https://www.niuwancheng.cn/note/';
  var cards = [];
  if (m.apk && safeFile(m.apk.file)) {
    cards.push(
      '<section class="pkg" data-platform="android" aria-labelledby="pkg-android">' +
        '<div class="pkg-h">' + ic('smartphone') + '<h2 id="pkg-android">Android</h2>' + match + '</div>' +
        spec([['文件', m.apk.file, 'file'], ['大小', size(m.apk.bytes), 'num'], ['系统', 'Android ' + (m.apk.min_android || '8.0') + ' 及以上，手机和平板']]) +
        // 电脑上访问时显示；窄屏和安卓手机上由样式隐藏
        (qr && /^<svg[\s>]/.test(qr)
          ? '<figure class="qr-box"><div class="qr-img">' + qr + '</div>' +
            '<figcaption><b>用手机扫码下载</b><span>手机扫码打开本页，按提示下载安卓安装包</span></figcaption></figure>'
          : '') +
        pkgLink(m.apk, '下载 Android 安装包', 'primary') +
        hashBox('SHA-256', m.apk.sha256, ' Android 安装包') +
        steps([
          '下载完成后，在通知栏或「文件」里点开安装包。',
          '如果提示<b>禁止安装未知应用</b>，按提示允许浏览器安装，再返回继续。',
          '打开后用网页端的同一账号登录。鸿蒙 NEXT 不能安装 APK，请用网页版。'
        ]) +
        (m.apk.cert_sha256
          ? '<details class="more"><summary>签名证书指纹</summary>' + hashBox('签名证书 SHA-256', m.apk.cert_sha256, ' Android 安装包') +
            '<p class="hint">用 <code>apksigner verify --print-certs 文件名</code> 核对，忽略冒号和大小写。</p></details>'
          : '') +
      '</section>'
    );
  }
  if (m.windows && safeFile(m.windows.file)) {
    var w = m.windows;
    cards.push(
      '<section class="pkg" data-platform="windows" aria-labelledby="pkg-win">' +
        '<div class="pkg-h">' + ic('monitor') + '<h2 id="pkg-win">Windows</h2>' +
          (w.signed === false ? '<span class="chip warn">' + ic('alert', 14) + '未签名</span>' : '') + match + '</div>' +
        spec([['文件', w.file, 'file'], ['大小', size(w.bytes), 'num'], ['系统', (w.min_os || 'Windows 10/11 64 位') + '，需要 WebView2']]) +
        pkgLink(w, '下载 Windows 安装程序', 'primary') +
        hashBox('SHA-256', w.sha256, ' Windows 安装程序') +
        winSteps(w) +
      '</section>'
    );
  }
  // 浏览器扩展卡片排在网页版之后；页面脚本识别为电脑版 Chrome / Edge 时另行高亮
  var extCard = '';
  if (m.extension && safeFile(m.extension.file)) {
    var e = m.extension;
    extCard =
      '<section class="pkg" data-platform="extension" aria-labelledby="pkg-ext">' +
        '<div class="pkg-h">' + ic('puzzle') + '<h2 id="pkg-ext">浏览器扩展：笔记剪藏</h2><span class="chip rec match-tag">适合这个浏览器</span></div>' +
        '<p class="pkg-desc">随手收藏正在看的网页、选中的文字和图片；一键同步小红书、B 站、知乎、抖音上的收藏。</p>' +
        spec([['文件', e.file, 'file'], ['大小', size(e.bytes), 'num'], ['浏览器', extBrowsers(e)]]) +
        pkgLink(e, '下载扩展压缩包', 'primary') +
        hashBox('SHA-256', e.sha256, '浏览器扩展') +
        steps([
          '下载后解压，把得到的 <b>note-clipper</b> 文件夹放在长期保留的位置。浏览器每次启动都从这个文件夹加载扩展，不要删掉。',
          'Chrome 打开 <code>chrome://extensions</code>，Edge 打开 <code>edge://extensions</code>（复制到地址栏）。',
          '打开<b>开发者模式</b>，并一直保持打开。',
          '点<b>加载已解压的扩展程序</b>，选择 note-clipper 文件夹（里面有 manifest.json 的那一层）。',
          '打开扩展设置，填入服务地址 <code>' + esc(webUrl) + '</code> 和 API 令牌（在笔记「设置 → API 令牌」新建，勾选读取和写入）。'
        ]) +
        '<details class="more"><summary>升级到新版本</summary>' +
          '<p class="more-body">下载新版压缩包，解压后覆盖原来的 note-clipper 文件夹，再到扩展页点这个扩展的<b>重新加载</b>。扩展 ID 固定，服务地址、令牌和站点设置都会保留；已打开的网页刷新一下即可用上新版。</p>' +
          '<p class="more-body">不要先点「移除」，移除扩展会清掉它的设置。</p>' +
        '</details>' +
      '</section>';
  }
  cards.push(
    '<section class="pkg" data-platform="web" aria-labelledby="pkg-web">' +
      '<div class="pkg-h">' + ic('link') + '<h2 id="pkg-web">网页版</h2>' + match + '</div>' +
      spec([['地址', webUrl.replace(/^https:\/\//, ''), 'file'], ['系统', '新版 Chrome、Edge 或 Safari，不用安装']]) +
      '<a class="btn primary" href="' + esc(webUrl) + '">' + ic('ext') + '<span>打开网页版</span></a>' +
      steps([
        'iPhone、iPad 和 Mac 暂无安装包，用网页版即可。',
        '在 Safari 里可以「添加到主屏幕」，像应用一样打开。'
      ]) +
    '</section>'
  );
  if (extCard) cards.push(extCard);

  var notes = (m.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');

  var prev = '';
  var p = m.previous;
  if (p && p.version && ((p.apk && safeFile(p.apk.file)) || (p.windows && safeFile(p.windows.file)) || (p.extension && safeFile(p.extension.file)))) {
    var items = '';
    if (p.apk && safeFile(p.apk.file)) {
      items += '<li>' + pkgLink(p.apk, 'Android 安装包', 'small') +
        '<details class="more"><summary>校验值</summary>' + hashBox('SHA-256', p.apk.sha256, '上一版 Android 安装包') +
        hashBox('签名证书 SHA-256', p.apk.cert_sha256, '上一版 Android 安装包') + '</details></li>';
    }
    if (p.windows && safeFile(p.windows.file)) {
      items += '<li>' + pkgLink(p.windows, 'Windows 安装程序', 'small') +
        (p.windows.signed === false ? '<span class="chip warn">' + ic('alert', 14) + '未签名</span>' : '') +
        '<details class="more"><summary>校验值</summary>' + hashBox('SHA-256', p.windows.sha256, '上一版 Windows 安装程序') + '</details></li>';
    }
    if (p.extension && safeFile(p.extension.file)) {
      items += '<li>' + pkgLink(p.extension, '浏览器扩展', 'small') +
        '<details class="more"><summary>校验值</summary>' + hashBox('SHA-256', p.extension.sha256, '上一版浏览器扩展') + '</details></li>';
    }
    var pnotes = (p.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    prev =
      '<section class="block" aria-labelledby="h-prev">' +
        '<h2 id="h-prev">上一个版本</h2>' +
        '<p class="meta">版本 ' + esc(p.version) + (p.released_at ? ' · ' + esc(day(p.released_at)) + ' 发布' : '') + '</p>' +
        '<p class="body">新版本有问题时可以装回这一版。Android 不允许直接装旧版本，需要先卸载新版，卸载前请确认速记都已同步。</p>' +
        '<ul class="prev-list">' + items + '</ul>' +
        (pnotes ? '<details class="more"><summary>这一版的更新说明</summary><ul class="notes">' + pnotes + '</ul></details>' : '') +
      '</section>';
  }

  return (
    '<section class="hero" aria-labelledby="h-title">' +
      '<h1 id="h-title">下载客户端</h1>' +
      '<p class="meta">最新版本 <span class="num">' + v + '</span>' + (m.released_at ? '，<span class="num">' + esc(day(m.released_at)) + '</span> 发布' : '') + '</p>' +
      '<p class="lead">手机上从任意应用分享一步存下，随手速记；电脑上按知识库整理成文档，随时搜索。</p>' +
      (notes ? '<h2 class="visually-hidden">更新说明</h2><ul class="notes">' + notes + '</ul>' : '') +
    '</section>' +
    '<div class="cards">' + cards.join('') + '</div>' +
    '<p class="alt-src">' + ic('ext', 16) + '<span>也可以在 <a href="https://github.com/walt7870/note/releases" rel="noopener noreferrer">GitHub Releases</a> 下载同版本安装包，需要仓库访问权限。</span></p>' +
    prev
  );
}
