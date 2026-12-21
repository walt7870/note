# 笔记剪藏（浏览器扩展）

Chrome / Edge（Manifest V3）扩展，做两件事：

- **随手收藏**：把正在看的网页、选中的文字、链接、图片或截图存进笔记。入口有工具栏弹窗、右键菜单和快捷键 Alt+Shift+S。
- **站点收藏同步**：把小红书、B 站、抖音、知乎上「我的收藏」一键同步到笔记。新素材进入收件箱，专辑或收藏夹保留在来源信息中。

所有站点数据都在你自己的浏览器里、用你在该站点的登录状态读取，然后用你的个人 API 令牌发到你的笔记服务。笔记服务端从不经手任何站点的 Cookie，也不会自己去抓取这些站点。

## 安装

需要电脑版 Chrome 或 Edge 116 及以上（`manifest.json` 的 `minimum_chrome_version`）。

1. 从发布页 <https://www.niuwancheng.cn/note/download/>（或「设置 → 客户端」）下载 `note-clipper-<版本>.zip`，可以用卡片上的 SHA-256 核对。开发时也可以直接用本目录。
2. 解压到一个**长期保留**的位置，例如 `~/Applications/note-clipper/`。不要放在「下载」目录里随手删掉：浏览器每次启动都从这个文件夹加载扩展。
3. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），打开「开发者模式」。
4. 点「加载已解压的扩展程序」，选解压出的 `note-clipper` 文件夹（含 `manifest.json` 的那一层）；也可以把文件夹直接拖进页面。
5. 首次安装会自动打开设置页，填服务地址和 API 令牌（见下一节）。

- **开发者模式要一直开着**：关掉后，浏览器会在下次启动时停用已解压的扩展。Chrome 偶尔会提示「停用开发者模式扩展」，选保留即可。
- **提示「清单文件缺失或不可读取」「无法加载」**：多半是选了压缩包本身或外层文件夹，要选直接包含 `manifest.json` 的 `note-clipper`；文件夹被移动或删除后也会这样，放回原处再点「重新加载」。

## 升级

从 0.6.0.3 起，浏览器启动、打开弹窗和每 6 小时的定时检查会读取公开发布清单，手动检查可在插件设置中执行。检查请求不带 Cookie 或个人令牌。发现新版本时工具栏显示 ↑，弹窗和设置页提供 ZIP 链接。解压版只提示，不自动覆盖代码。

1. 下载新版 zip，解压后**覆盖原来的 `note-clipper` 文件夹**（路径不变）。
2. 在 `chrome://extensions` 找到「笔记剪藏」，点「重新加载」。没点之前，旧代码会继续运行。
3. 已打开的网页刷新一下，才会用上新的页面脚本。

`manifest.json` 带固定的 `key`，扩展 ID 恒为 `niofcpnikdohhfaajgecaicfcffhmjkg`，与文件夹位置无关，所以服务地址、令牌、站点授权和同步记录都会保留。不要先「移除」扩展再加载：移除会清掉扩展存储里的设置。回退到上一版同理，用发布页「上一个版本」里的 zip 覆盖即可。

## 设置令牌

1. 在笔记网页打开「设置 → API 令牌」，新建一个令牌，**勾选「读取」和「写入」**（写入不包含读取，两个都要）。令牌只显示一次。
2. 在扩展设置页填服务地址（默认 `https://www.niuwancheng.cn/note/`）和令牌，点「保存」。浏览器会请求访问该地址的权限，这是扩展唯一需要固定访问的网站。
3. 点「测试连接」，显示你的邮箱即为成功。

令牌只存在本机浏览器的扩展存储里（`chrome.storage.local`），保存后不再显示；留空保存表示不修改。只有扩展后台（service worker）会读取令牌并发请求，网页里的脚本拿不到它。

## 随手收藏

- **工具栏弹窗 / Alt+Shift+S**：自动读出标题、作者、发布时间、封面，可改标题、填写标签和备注。
  - 「先存收件箱」是每次打开的默认选项。「按主题存放」可以选已有位置，也可直接新建知识库和目录。已选目录时，新增的目录建在它下面。
  - 主动选择「按主题存放」后才会恢复上次使用的位置。重复收藏不会移动原笔记，也不会改变记住的位置。切换服务或令牌会清除位置偏好。
  - 底部「最近收藏」可查看已分类和待整理的收藏，「收件箱」只看待整理内容，「全部知识库」浏览所有知识库。「原始素材」「待整理」「知识文档」分别打开对应检索范围。
  - 「保存正文」：文章默认勾选，视频页默认不勾。正文用 Readability 识别、turndown 转成 Markdown，图片只保留链接。
  - 「保存图片」：仅在图文页出现（小红书笔记、微博、公众号文章），默认关闭。最多 20 张，单张 10 MB 以内，转存为笔记附件并替换正文里的图片链接。
  - 「截取可见区域」：把当前窗口可见部分截成 PNG 附件，使用当前选择的位置、标签和备注。
- **右键菜单**：默认存入收件箱。收藏此页、收藏链接、收藏选中文字、收藏图片。右键收藏图片会用页面的身份（带 Referer 与登录态）读取图片字节，存为附件，来源记录原页面和原图链接；读不到时只存链接并说明原因。
- **去重**：同一页面重复收藏会提示「已经收藏过」，并给出原笔记链接。判断依据是规范化后的链接（去掉 `utm_*` 等跟踪参数和 `#`）的哈希；选中文字按「链接 + 文字」判断。公众号文章由服务端规范化链接（只留 `__biz`、`mid`、`idx`、`sn`），安卓分享进来的同一篇也会对上。
- 改快捷键：`chrome://extensions/shortcuts`。

## 站点收藏同步

在设置页启用站点，浏览器会请求该站点的访问权限；不启用的站点，扩展不会在上面运行任何脚本。

| 站点 | 读取方式 |
|---|---|
| 小红书 | 截获网页自己发出的收藏、专辑接口响应，节制滚动翻页；截获不到时读页面卡片 |
| B 站 | 在页面里调用收藏夹接口（不需要签名），逐个收藏夹分页读取 |
| 抖音 | 截获网页自己发出的收藏、收藏夹接口响应，滚动翻页、逐个点开收藏夹 |
| 知乎 | 在页面里调用收藏夹接口，失败时读收藏夹页面 |

- **入口**：在站点的「我的收藏」页面点右下角「同步到笔记」，或在弹窗「站点同步」里点「立即同步」，或打开「打开网站时自动同步」（6 小时内最多一次，只做增量）。
- **只存元数据**：标题、链接、封面、作者、所在专辑（B 站还有时长、简介），不抓正文、不下载图片。
- **只增不删**：取消收藏不会删除笔记。你改过的标题、正文、标签、所在目录都会保留。原平台库里的历史收藏可从「搜索 → 待整理素材」统一查找。
- **节奏**：滚动与请求之间随机间隔 0.8–2 秒，单次最多 1000 条，可随时停止，已读到的照常保存。增量同步遇到上次已同步的条目就停；专辑每天最多完整读取一次。
- **小红书旧数据**：之前从清单导入、没有链接的笔记，第一次同步时按标题（完全一致）对上，补上链接、封面和作者，正文换成新模板（你改过的正文不动）。标题重复对不上的会建新条目，并在结果里列出。网页版看不到的条目可用服务端命令 `note-server xhs-links <csv|json> --user <邮箱>` 按标题补链接（见 `docs/API.md`）。

## 界面语言

界面支持中文和英文（扩展的英文名为 Note Clipper）。

- 选择顺序：设置页「语言」里的显式选择 > 浏览器界面语言 > 中文。显式选择存在本机扩展存储（`chrome.storage.local` 的 `uiLang`），选「跟随浏览器」即清除。
- 切换后，设置页立即换语言；弹窗、右键菜单、工具栏按钮提示、站点页面上的同步面板与提示都跟着换。扩展管理页里的名称和描述来自 `_locales`，只跟随浏览器语言。
- 请求笔记服务时带 `Accept-Language`（`zh-CN` 或 `en`）。错误说明优先按错误码换成语言包里的说法，服务端原文与界面语言不一致时不直接显示。
- 收藏时生成的笔记标题与正文模板（如「截图：…」）按收藏时的界面语言写入；来源设备、知识库名、收藏夹目录名等存到服务端的数据不随语言变。上次同步结果里的说明按同步时的语言保存。

文案都在 `lib/i18n/zh.js`、`lib/i18n/en.js`，代码只用键，缺键回退中文；`lib/i18n/core.js` 负责语言选择、查找与日期数字格式化。新增文案时两个语言包都要加，`node --test apps/clipper/tests/` 会检查两边键与占位符一致、代码里用到的键都存在、语言包以外没有写死的中文（与网页解析相关、存到服务端的中文在行尾标 `// i18n-ok`）。

## 隐私

- 扩展只在你启用的站点和你主动点击的页面上运行。随手收藏用的是 `activeTab`：点击工具栏、右键菜单或快捷键时，才临时获得当前页面的访问权限。
- 读取到的内容只发往你填写的笔记服务。不经过任何第三方，不收集统计。
- 扩展不读取、不保存、不上传任何站点的 Cookie。B 站、知乎接口请求由浏览器在页面里自动带上你的登录状态发出；小红书、抖音只读取网页自己已经收到的响应。

## 已知限制

- **小红书网页版收藏不全**：网页版「收藏」最多加载约 300 条，App 里显示 351 条，有约 51 条网页上看不到，扩展也读不到。这些可以用 `xhs-links` 命令按标题补链接。
- **站点改版会失效**：数据来自站点网页的接口结构与页面结构，改版后可能读不到或读不全。扩展会明确提示「没有读到收藏」，而不是静默写入空结果。
- **抖音收藏夹**是尽力而为：要逐个点开收藏夹，页面结构变化时只能同步「全部收藏」，并在结果里提示。
- **公众号不支持同步**：微信公众号的收藏在微信客户端里，网页没有入口；只支持在文章页随手收藏。
- **后台标签页会被浏览器降速**：自动同步或在弹窗里同步需要打开站点页时，后台标签页的滚动与定时器会变慢，耗时比前台长。
- **图片转存**：不允许跨域读取、页面上也没有已加载的图片，就转存不了（例如公众号的 mmbiz 图床）。转存不了会保留原链接并提示。服务端只收 jpeg、png、gif、webp、avif、heic，不收 SVG，单张 10 MB。
- 区域截图还没做（见 TODO）。

## 新增适配器

一个站点 = `adapters/<id>.js` 里一次 `NoteClipper.register({...})`。同一个文件会被 service worker（`importScripts`）、页面脚本和弹窗共同加载，所以只能用 `NoteClipper` 与 `NoteClipperI18n` 提供的工具，不能依赖 DOM 以外的环境。给用户看的提示（`ctx.progress`、`ctx.warn`、抛出的错误）用 `NoteClipperI18n.t('键', {参数})`，文案写进两个语言包。

```js
NoteClipper.register({
  id: 'example',               // 唯一 id；显示名取语言包里的 site.<id>（中英都要加）
  name: '示例站',               // 语言包缺 site.<id> 时的回退
  app: 'web',                  // 服务端的来源 app（types.rs 的 APPS），没有就用 web
  hosts: ['example.com'],      // 按域名层级匹配，决定哪个适配器处理当前页面
  permissions: [],             // 启用「同步」时要请求的主机权限，如 ['https://www.example.com/*']
  capabilities: { clip: true, extract: 'article' /* 或 video、auto */, images: false, sync: false },
  clip: {
    // 返回能读到的字段，缺的交给通用规则（og/meta/JSON-LD/Readability）
    extract(doc, loc) {
      return { url, title, author, published_at, image, description, site, kind, contentRoot, images };
    },
  },
  // 有收藏同步时：
  sync: {
    startUrl: 'https://www.example.com/me/favorites',
    tabMatch: 'https://www.example.com/*',
    navigates: false,          // collect 会不会让页面跳转（会的话自动同步改用后台新标签页）
    hook: false,               // 需要截获网页自己的接口响应时为 true，并在 content/hook.js 的 PATTERNS 里加路径
    buttonOn(loc) { return /favorites/.test(loc.pathname); },  // 哪些页面显示「同步到笔记」按钮
    async collect(ctx) {
      // ctx.job {mode, incremental, limit, readAlbums, knownIds:Set}，ctx.state 跨跳转保留
      // ctx.fetchJson / ctx.captured(re) / ctx.scrollToBottom / ctx.clickText / ctx.navigate / ctx.jitter / ctx.stopped / ctx.progress / ctx.warn
      return { items: [{ item_id, title, url, cover_url, author, albums }], albums: { 专辑名: [item_id] }, done: true, albumsComplete: true };
    },
  },
});
```

接入步骤：

1. 在 `background.js` 的 `NoteClipperFiles.adapters` 列表里加上文件。
2. 有同步能力的，还要在 `ui/popup.html`、`ui/options.html` 的 `<script>` 里加上。`manifest.json` 的 `optional_host_permissions` 里加上站点域名。
3. 需要截获接口的，在 `content/hook.js` 的 `PATTERNS` 里加一行。MAIN world 脚本无法加载适配器文件，所以路径只能写在这里。
4. 服务端：随手收藏不需要改服务端。需要收藏同步的站点，要在 `apps/server/src/collection.rs` 的 `SITES` 里加上作品链接与封面域名白名单，在 `types.rs` 的 `APPS`、`share.rs` 的 `DOMAIN_APPS` 里加来源 app，并更新 `docs/API.md`。
5. 在 `tests/fixtures.mjs` 里加贴近真实结构的样例页、接口 JSON，在 `tests/e2e.mjs` 里加一段流程。

## 定时同步的接口边界

现在已有「打开网站时自动同步」。以后由服务端下发定时任务时，扩展不需要再写一套同步逻辑：手动、自动、定时都走同一个函数。

```js
// service worker 内
const r = await NoteClipperSW.runSync('xhs', {
  trigger: 'manual' | 'auto' | 'schedule',
  mode: 'incremental' | 'full',
  background: true,     // 没有可复用的站点标签页时，在后台新开一个，用完关掉
  tabId,                // 可选：指定在哪个标签页执行
  limit,                // 可选：单次最多条数，默认 1000
});
// r：{ok, read, created, updated, matched_legacy, unchanged, conflicts, errors, legacy_remaining, warnings, stopped, at, trigger, mode}
// 失败：{ok:false, error:'可以直接展示给用户的原因（按当前界面语言）'}
```

- 同一站点同一时间只有一个任务，重复调用会拿到「正在同步」。
- 结果写进 `chrome.storage.local` 的 `lastSync[站点]`，弹窗据此显示。
- 预留的后续协议（未实现）：扩展定时（`chrome.alarms`，创建前先 `alarms.get`）向服务端拉取任务 → 领取（租约）→ 调用 `runSync` → 回报结果。服务端只下发「同步哪个站点、增量还是全量」，不下发任何站点的请求内容。
- 浏览器关闭、站点未登录、遇到验证码时无法无人值守完成，会返回明确的失败原因，由用户下次打开时处理。

## 开发注意

参考了之前做过的浏览器扩展项目 `livecode-browser-manage` 踩过的坑。每条的出处是那个仓库的提交或文件：

1. **正式版 Chrome 不认 `--load-extension`**（`scripts/e2e-chrome.mjs`）。自动化测试用 Playwright 自带的 Chromium（支持 `--load-extension`）。正式版 Chrome 要用 CDP `Extensions.loadUnpacked`，并加 `--enable-unsafe-extension-debugging`。
2. **用 CDP 加载的扩展，「重新加载」会把它移除**（`docs/HANDOFF.md`）。调试时改完代码重新运行测试，不要在扩展管理页点「重新加载」。
3. **扩展 id 要固定**（提交 `d4fa794`）。`manifest.json` 里有 `key`，id 恒为 `niofcpnikdohhfaajgecaicfcffhmjkg`。重新解压、换目录也不会变，设置与权限都保留。私钥不在仓库里，也不需要。
4. **已解压扩展升级后，旧代码会继续运行到重新加载为止**（提交 `9831ea1`）。安装说明里写明了覆盖文件夹后要点「重新加载」。
5. **扩展安装或更新之前就打开的标签页里没有页面脚本**（提交 `9831ea1`）。同步前先 ping 页面脚本，5 秒没有回应就刷新一次那个标签页。随手收藏每次点击时用 `chrome.scripting` 现注入，不受影响。
6. **service worker 随时会被浏览器结束**（提交 `c218f2f`）。
   - 设置放 `storage.local`，运行中的任务状态放 `storage.session`（弹窗与设置页从这里读）。内存里只有正在执行的那一轮循环；worker 被结束时这一轮中断，已提交的批次照常保存，下次启动会清掉残留的「运行中」标记。
   - 所有监听在顶层同步注册。
   - 页面脚本用 `registerContentScripts` 持久注册，启动时按已授权的站点重新对齐。
7. **`onMessage` 异步回复要 `return true`，同步处理要 `return false`**（`docs/HANDOFF.md`）。否则回复会丢失或通道一直不关。
8. **`permissions.request` 必须在点击事件里同步调用**（与 `sidePanel.open` 同理，`docs/HANDOFF.md`）。中间不能有 `await`，否则会报「需要用户手势」。设置页的启用开关先请求权限，再做其他事。
9. **校验消息来源**（`docs/HANDOFF.md`）。
   - 设置、令牌、同步控制类消息只接受来自扩展自己页面的消息：`sender.url` 以 `chrome.runtime.getURL('')` 开头。
   - 网页里的页面脚本只能操作与其域名对应的站点。
   - 截获响应的 `postMessage` 只信 `event.source === window` 且带约定标记的消息。
10. **注入网页的界面用 Shadow DOM，脚本用 IIFE**（`docs/HANDOFF.md`）。避免与站点样式、全局变量互相干扰。
11. **端到端测试绝不连接真实服务和真实站点**（`scripts/e2e-chrome.mjs`）。
    - 测试复制一份扩展到临时目录，改 manifest 授予样例域名权限。
    - 服务端是临时数据目录里的本地实例。
    - 所有站点域名用路由返回样例页，同时把 DNS 解析到不存在、走不可达代理，漏网的请求也出不去。
12. **headless 下读不到剪贴板**（`docs/HANDOFF.md`）。扩展不依赖剪贴板。
13. **用户需要一直开着开发者模式**（`site/release/guide.html`）。已写进安装说明。
14. **打包**（`site/release/guide.html`）。zip 里是一个文件夹，文件时间固定、按名称排序，同一份源码打出的 zip 字节相同；打包前扫一遍，有疑似密钥、令牌就停止。

不适用的：音频相关与 offscreen document 的坑（本扩展不录音、不用 offscreen）、service worker 保活（同步任务的状态都在 `storage.session` 里，被结束后再次触发即可）、`identity` 登录（本扩展用个人 API 令牌）。

## 开发与测试

- **语言包检查**：`node --test apps/clipper/tests/`（不需要浏览器）。
- **端到端测试**：Playwright 加载扩展的测试副本，对本地临时 note-server（端口 18978）走完整流程。
  - 先 `cargo build -p note-server`，再在装有 playwright 的目录运行：
    ```sh
    PLAYWRIGHT_DIR=<含 node_modules/playwright 的目录> node apps/clipper/tests/e2e.mjs [--shots <截图目录>] [--headed]
    ```
  - 没有 Playwright 自带的 Chromium 时，可用本机正式版 Chrome：加 `NOTE_E2E_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`，测试改用 CDP `Extensions.loadUnpacked` 装入扩展（见上面「开发注意」第 1 条）。`PLAYWRIGHT_DIR` 里装 `playwright-core` 即可（在 `node_modules/playwright` 放一个指向它的链接）。
  - 权限弹窗、工具栏点击、右键菜单、快捷键无法由 Playwright 触发。测试副本直接授予主机权限，入口改为调用它们共用的函数：`NoteClipperSW.handleMenu`、`clip.clipPage`、`runSync`；弹窗页用 `?tabId=` 指定目标标签页。
- **打包**：`apps/clipper/pack.sh` 生成 `apps/clipper/dist/note-clipper-<版本>.zip`。版本取插件清单与仓库根目录 `release.json` 中较新的版本；`dist/` 不进 git。
- **发布**：`scripts/release-clients.sh` 会调用 `pack.sh`（`--skip-build` 时直接用已有 zip），核对 zip 内版本与 `release.json` 一致、带 `key`，再和 APK、Windows 安装包一起写进 SHA256SUMS、发布页、`manifest.json` 的 `extension` 字段和 GitHub release。zip 发布后，`apps/clipper` 里任何改动（包括本 README，它也打进了 zip）都要在 `release.json` 升版本，否则上传会因同版本内容不同被拒绝。

## 第三方代码

`vendor/` 里的文件原样复制，许可证文件放在同一目录：

- `Readability.js`、`Readability-readerable.js`：@mozilla/readability 0.6.0，Apache License 2.0（`LICENSE-readability.md`）。
- `turndown.js`：turndown 7.2.5，MIT（`LICENSE-turndown.txt`）。
- `turndown-plugin-gfm.js`：turndown-plugin-gfm 1.0.2，MIT（`LICENSE-turndown-plugin-gfm.txt`）。

## TODO

- 区域截图：拖选区域在不同缩放、滚动容器、跨 iframe 时不稳定，暂不提供，只有「截取可见区域」。
- 掘金、CSDN、少数派：已有单页收藏规则，只用样例页验证过字段，还要在真实页面核对。
- 微博、YouTube、知乎回答：同上，规则按公开页面结构写成，需要真实页面复核（微博类名带哈希后缀，改版频繁）。
- 公众号 `/s/<token>` 短链接与 `__biz` 长链接指向同一篇时，不抓取页面无法对应，目前算两条。
- 所有站点的收藏同步都只用样例数据测过，需要真实账号验证（见下）。
- 真实账号验证清单：
  - 小红书：收藏分页与专辑接口字段，`xsec_token` 是否可用。
  - B 站：-352、-412 风控出现的频率。
  - 抖音：收藏夹的点击路径。
  - 知乎：`/api/v4/collections/<id>/items` 是否要求登录态以外的签名。
