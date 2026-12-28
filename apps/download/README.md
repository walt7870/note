# apps/download：官网与下载页

两组页面由同一个生成器从发布数据 `manifest.json` 生成，服务端从服务器 `/var/lib/note/downloads/` 直接提供，不需要登录：

| 地址 | 页面 | 文件 |
|---|---|---|
| `https://www.niuwancheng.cn/note/site/` | 官网首页：产品定位、真实截图、支持的来源、平台下载、进入工作台 | `pages/home.mjs` |
| `/note/site/features/` | 产品介绍：收藏、浏览器扩展、整理、写作、搜索、更多细节 | `pages/features.mjs` |
| `/note/site/guide/` | 使用指南：从注册到 API 令牌，左侧目录随滚动高亮 | `pages/guide.mjs` |
| `/note/site/changelog/` | 更新日志：每一版的说明、安装包、扩展和 SHA-256 | `pages/changelog.mjs` |
| `/note/download/` | 下载页：平台卡片、分平台安装步骤（标签切换）、文件校验、常见问题 | `pages/download.mjs` |

下载页地址不能改：客户端的「检查更新」、设置页「客户端」和二维码都指向它。

英文版地址（同一套页面，文案换成英文）：官网 `/note/site/en/`（`features/`、`guide/`、`changelog/` 同上），下载页 `/note/download/en/`。中文地址保持不变。安装包和截图两种语言共用（`/note/download/<file>`、`/note/site/assets/`）。

| 文件 | 作用 |
|---|---|
| `lib.mjs` | 站点地址（`urlsFor(lang)`）、页面上下文（`context(lang)`）、图标（Lucide）、顶栏（含语言切换）与页脚、共用样式、共用脚本（复制、菜单、语言 cookie）、头部语言跳转脚本 |
| `i18n/zh.mjs`、`i18n/en.mjs` | 全部文案，每种语言一份；`en.mjs` 另有 `releaseNotes`（manifest 里没有 `notes_en` 的旧版本的英文更新说明） |
| `i18n/index.mjs` | 翻译函数 `t(key, vars)` / `t.list(key)`、键集合检查、日期与文件大小格式化、更新说明取哪种语言 |
| `pages/*.mjs` | 各页正文结构与该页专用样式、脚本；页面函数收到 `L`（语言上下文），文案只用键 |
| `build.mjs` | `node apps/download/build.mjs <manifest.json> <输出目录>`：写出 `index.html`（下载页）、`en/index.html`（英文下载页）和 `site/`（官网、英文官网 `site/en/` 与截图），由 `scripts/release-clients.sh` 调用 |
| `assets/` | 官网截图，浅色、深色各一套（`*-light.jpg` / `*-dark.jpg`），页面按系统配色切换；英文界面截图为 `*-en-light.jpg` / `*-en-dark.jpg`（可选） |
| `capture-shots.mjs` | 重新截图：用 Web 端开发服务器的展示数据（`NOTE_MOCK_SEED=showcase`）截图并转成 JPEG；`--lang en` 截英文界面 |

## 设计约定

- 版式：不用「全部居中」的落地页模板，每一屏按一屏构图。首页首屏左文右图（文字左对齐，桌面截图向右出血、手机截图叠放，来源条落在第一屏底边）；各节用同一套 4/8 分栏（`.split`：左栏标题随滚动停留，右栏内容），内页页头、指南目录、更新日志版本栏也对齐这条分栏线；功能介绍左文右图交替；要点用细线分隔的条目（`.rows`/`.point`），不用一排同样的卡片；结尾是靠左的一行引导（`.closing`），不做居中色带。不加装饰性渐变、发光和持续动画。
- 页面是纯 HTML/CSS 和少量原生 JS，不引框架，不加统计、广告和第三方资源。没有脚本时内容、下载链接和安装步骤都能看到（标签页退化为依次显示）。
- 颜色、字体、圆角全部来自主题包 `packages/theme` 的 crisp 预设：`build.mjs` 把主题 CSS 变量整段内联进每个页面，页面样式只写尺寸和布局。`build.mjs` 会检查每个 `var(--x)` 都有定义、每张引用的截图都存在，并拒绝本站和仓库以外的外部地址。主题 CSS 优先用 `packages/theme/src` 现场生成（Node ≥ 22.18），失败时读 `packages/theme/dist/theme-crisp.css`。
- 截图必须来自真实界面（`capture-shots.mjs`），不画假界面；展示数据在 `apps/web/dev/mock/seed.ts` 的 `showcaseSeed()`，不含测试用的恶意标题和超长文本。
- 文案只写已经实现的功能。新增或删减功能时同步改 `i18n/zh.mjs` 和 `i18n/en.mjs` 里产品介绍（`feat.*`）与使用指南（`guide.*`）的文案。
- 源代码入口：`lib.mjs` 的 `REPO_URL`，顶栏和页脚显示「源代码」；留空则不显示。
- 「进入工作台」指向 `/note/`。未登录访客在浏览器里直接打开 `/note/`（没有 `#` 路由）时，Web 端会跳到官网首页（`apps/web/src/lib/update.ts` 的 `shouldOpenLanding`）；安卓、Windows 客户端和带 `#/login` 的链接照常显示登录页。登录页底部有「了解笔记」回到官网。
- 下载页 Android 卡片的二维码直接指向当前 manifest 中的 APK，固定白底黑码（深色下也能扫），由 `build.mjs` 用 `apps/web/node_modules` 里的 `qrcode-generator` 画成内联 SVG，所以先要 `(cd apps/web && npm ci)`。

## 多语言

- **文案**：每种语言一份语言文件 `i18n/zh.mjs`、`i18n/en.mjs`，页面代码只用键。值是可信的 HTML 片段（可带 `<b>`、`<kbd>`、`<a href="{guide}">`），`{name}` 占位由页面传入；整句放在一个键里，不拼接。值可以是字符串或字符串数组（步骤、列表）。英文缺键时回退中文。
- **一致性检查**：`build.mjs` 构建前检查两份文件的键集合、值类型、数组长度和占位符完全一致，不一致直接失败。新增文案时两份一起加。
- **英文文风**：地道、简洁、产品官网语气，术语与 Web 端一致（Inbox、Quick note、Space、Folder、Tag、Files、Archive、API token、Note Clipper、Open Note），只写已实现的功能。
- **语言切换**：顶栏「中文 / English」链到同一页的另一语言版本（窄屏只显示另一种语言）。没有脚本时是普通链接；有脚本时点击写 cookie `nwc_lang=zh|en`（`Path=/`、`Max-Age=31536000`、`SameSite=Lax`，https 加 `Secure`，非 HttpOnly；仅当域名是 `niuwancheng.cn` 或其子域时带 `Domain=.niuwancheng.cn`，与 Web 端共用），并保留 `?query` 和 `#hash`（例如 `#install-android`）。两种语言的锚点 id 相同。
- **自动跳转**（`<head>` 里极小的内联脚本，先于样式和正文执行）：规则是「显式选择 > 浏览器语言 > 中文」。有 cookie `nwc_lang` 且与本页语言不同时跳到对应语言页；没有 cookie 时只有中文页按 `navigator.languages` 里第一个 zh/en 判断，是英文就跳英文页；英文页不会自动跳回中文（访客可能就是从英文链接来的）；没有支持的语言时留在中文页。爬虫不跳。
- **SEO**：`<html lang>` 为 `zh-CN` / `en`；每页 canonical 指向自己，`hreflang="zh-CN"`、`hreflang="en"`、`hreflang="x-default"`（指向中文）用绝对地址。
- **格式**：日期中文 `2026-12-10`、英文 `Dec 10, 2026`（按 manifest 里的北京时间日期，不受构建机时区影响）；文件大小 `1.1 MB`。
- **更新说明**：英文页某版本有 `notes_en` 就用；没有就用 `i18n/en.mjs` 的 `releaseNotes[版本]`；都没有才显示中文（列表标 `lang="zh-CN"`）。从 0.5.0 起在 `release.json` 写 `notes_en`（与 `notes` 逐条对应），不用再改 `releaseNotes`。
- **截图**：英文页优先用 `assets/<name>-en-<light|dark>.jpg`，没有就回退中文截图；只引用真实存在的文件，`build.mjs` 的截图存在性检查照常生效。
- **服务端**：`/note/site/en`、`/note/site/en/guide` 等不带斜杠时会 301 补斜杠；但 `/note/download/en` 不带斜杠会 404（服务端只对 `/note/download` 本身补斜杠），所以页面里的链接一律写 `/note/download/en/`。

## 页面行为

- **平台识别**（首页和下载页）：按 UA 给对应平台卡片描边并标「推荐」。Android → 安卓；Windows → Windows；iPhone、iPad、Mac、鸿蒙 → 网页版；电脑版 Chrome / Edge 另外推荐浏览器扩展。下载页「安装步骤」默认打开对应平台的标签，地址带 `#install-android` 等时打开指定标签。
- **应用内浏览器**：微信、QQ、飞书、钉钉、微博等打开下载页时，顶部提示「在浏览器中打开」。
- **Windows 签名**：`windows.signed === false` 时卡片写「未做代码签名」，安装步骤写明 SmartScreen 的处理方法。
- **复制**：校验值旁的「复制」按钮，不支持剪贴板时改为选中文本。
- 浅色和深色跟随系统；390 与 1440 宽度下没有横向滚动，手机上首屏显示手机截图。

## manifest.json

由 `scripts/release-manifest.mjs` 生成，`schema: 1`：

```jsonc
{
  "schema": 1,
  "name": "笔记",
  "version": "0.1.0",                       // 与 release.json 一致
  "released_at": "2026-12-07T10:44:46+08:00",
  "notes": ["…"],
  "notes_en": ["…"],                        // 可选：英文更新说明（release.json 的 notes_en，与 notes 逐条对应）；history/previous 里已有的照样保留
  "web_url": "https://www.niuwancheng.cn/note/",
  "apk": {
    "file": "note-0.1.0.apk",               // 公开目录里的文件名（ASCII，带版本号）
    "display_name": "笔记-0.1.0.apk",       // 下载保存时的中文名，服务端用于 Content-Disposition 的 filename*
    "bytes": 1162027,
    "sha256": "…",
    "version_code": 1,
    "min_sdk": 26,
    "min_android": "8.0",
    "cert_sha256": "43:C5:…"                // 签名证书指纹，用户可用 apksigner 核对
  },
  "windows": {                              // 没有 Windows 包时整个字段不出现，页面也不显示 Windows 卡片
    "file": "note-0.1.0-x64-setup.exe",
    "signed": true,                         // false：页面显示「未签名」和 SmartScreen 说明
    "display_name": "笔记-0.1.0-Windows-x64-安装程序.exe",
    "bytes": 0, "sha256": "…",
    "min_os": "Windows 10/11 64 位",
    "requires": ["WebView2"]
  },
  "extension": {                            // 浏览器扩展「笔记剪藏」（apps/clipper/pack.sh 打包）；没有 zip 时整个字段不出现
    "file": "note-clipper-0.2.0.zip",
    "display_name": "笔记剪藏-0.2.0-浏览器扩展.zip",
    "bytes": 116432, "sha256": "…",
    "browsers": ["chrome", "edge"],
    "min_chrome": "116"                     // apps/clipper/manifest.json 的 minimum_chrome_version；没有就不写
  },
  "history": [ { … } ],                      // 全部旧版本（新到旧，结构同 previous），更新日志逐版列出
  "previous": {                             // 上一个版本（= history[0]，兼容旧客户端）；首次发布时没有
    "version": "…", "released_at": "…", "notes": [],
    "apk": { /* 同上 */ }, "windows": { /* 同上，可选 */ }, "extension": { /* 同上，可选 */ }
  },
  "files": [                                // 当前和全部旧版本的安装包与扩展 zip 的扁平列表
    { "file": "note-0.1.0.apk", "display_name": "笔记-0.1.0.apk", "bytes": 1162059, "sha256": "…" }
  ]
}
```

服务端（`apps/server/src/downloads.rs`）只在数组元素里按 `file` 查 `display_name`，嵌套对象 `apk` / `windows` / `extension` 查不到，所以另写一份 `files` 数组，下载时才有中文文件名。服务端的安装包后缀表已含 `zip`（`application/zip`、带 `Content-Disposition`），不需要改服务端。

旧 manifest 没有 `extension` 字段：发布页不显示扩展卡片，「设置 → 客户端」的扩展卡片退回「打开下载页」，`release-manifest.mjs` 生成 history 时也照常处理。

`file` 只能是 `[A-Za-z0-9._-]`，页面会忽略不符合的值。

应用内更新提示和「设置 → 客户端」（`apps/web/src/lib/update.ts`、`src/pages/settings/ClientsSection.tsx`）读的就是这个文件，用到 `version`、`released_at`、`notes`、`web_url`，以及 `apk`、`windows`、`extension` 的 `file`、`display_name`、`bytes`、`sha256`、`min_android`/`min_os`/`min_chrome`、`signed`。dev 模拟接口可用 `NOTE_MOCK_MANIFEST=sample|legacy|none` 切换内置样例、无扩展的旧样例和 404（见 `apps/web/dev/mock/plugin.ts`）。

## 发布

```bash
scripts/release-clients.sh            # 构建并生成 dist-release/（不上传）
scripts/release-clients.sh --upload   # 再上传到服务器并切换
scripts/release-clients.sh --upload --skip-build   # 不重新构建，只上传上次的产物
scripts/release-clients.sh --upload --skip-build --github   # 上传并在 GitHub 建同版本 release（标签 v<version>）
scripts/release-clients.sh --build-windows          # 先调用 apps/desktop/scripts/build-windows.sh 交叉编译 Windows 包（默认只纳入已有产物）
```

流程、签名和回退规则见 `scripts/release-clients.sh` 开头的注释和 `apps/mobile/README.md`「签名与发布」。要点：

- 发布前在仓库根 `release.json` 里改 `version`、`android_version_code`（必须比已发布的大）、`notes` 和 `notes_en`（英文，与 `notes` 逐条对应；暂时没有可以删掉，英文页显示中文）。
- 浏览器扩展：脚本调用 `apps/clipper/pack.sh` 打包（`--skip-build` 时直接用 `apps/clipper/dist/note-clipper-<version>.zip`），核对 zip 内 `manifest.json` 的版本与 `release.json` 一致、`manifest_version` 为 3、带 `key`。没有 zip 时警告并跳过，这一版就不发布扩展。zip 与安装包一样进 SHA256SUMS、远端校验和 GitHub release 附件。
- 签名连续性：本机密钥的证书必须与上次发布的 `apk.cert_sha256` 一致，否则拒绝（防止换机器后误用新生成的密钥）。
- 同一个版本号不能换包：线上已有该版本且 SHA-256 不同时，上传会被拒绝；扩展 zip 同样适用，所以 zip 发布后改了 `apps/clipper`（包括它的 README）要升版本。
- `released_at`：同一版本重复执行时，APK、Windows 包、扩展 zip 都没变才保留原发布时间，任何一个变了都记为重新发布。
- 上传先进 `/var/lib/note/downloads/.staging-<时间>`，远端逐个核对 SHA-256 后，先放安装包，再整目录替换 `en/`（英文下载页；新的中文页会把英文浏览器跳过去，所以先就位），然后替换 `manifest.json`、`index.html`，最后整目录替换 `site/`（含英文官网 `site/en/`）。上传前本地和远端都检查 `en/index.html`、`site/en/index.html` 存在，缺少即失败且线上不变。全部历史版本的安装包都保留（manifest 的 `history`），更新日志里逐版可下载。
- 远端前缀和目录可以覆盖：`NOTE_SSH`（ssh 命令前缀，可写在被忽略的 `deploy/local.env`）、`NOTE_DOWNLOAD_DIR`、`REMOTE_SUDO=sudo`。在本机演练：`NOTE_SSH="bash -c" NOTE_DOWNLOAD_DIR=/某个临时目录 scripts/release-clients.sh --upload --skip-build`。
- `--upload` 以远端的 manifest 判断历史版本，并把结果同步写回本地 `dist-release/`。本地可能没有远端那份旧安装包，所以本地预览里旧版本的链接可能打不开，线上不受影响。
- 只改官网或下载页（包括中英文案、`notes_en`；不换安装包）时，同一版本号重复执行 `scripts/release-clients.sh --upload --skip-build` 即可，发布时间保持不变。

## 本地预览

页面里的链接是站内绝对路径（`/note/site/…`、`/note/download/…`），预览时要还原这个目录结构：

```bash
node apps/download/build.mjs dist-release/manifest.json /tmp/note-site
mkdir -p /tmp/note-root/note && ln -sfn /tmp/note-site /tmp/note-root/note/download && ln -sfn /tmp/note-site/site /tmp/note-root/note/site
cd /tmp/note-root && python3 -m http.server 8000 --bind 127.0.0.1
# 打开 http://127.0.0.1:8000/note/site/ 和 http://127.0.0.1:8000/note/download/
# 英文：http://127.0.0.1:8000/note/site/en/ 和 http://127.0.0.1:8000/note/download/en/
```

预览时注意自动跳转：浏览器首选英文且没有 cookie `nwc_lang` 时，中文页会跳到英文页；点一次顶栏「中文」写入 cookie 后就不再跳。

重新截英文界面（Web 端 i18n 完成后）：开发服务器同上，运行 `node apps/download/capture-shots.mjs http://127.0.0.1:5391/ --lang en`，输出 `assets/*-en-light.jpg`、`*-en-dark.jpg`。界面语言不是英文时脚本报错退出。

## 对服务端的要求

- `/note/download` 301 到 `/note/download/`；目录请求返回 `index.html`（英文下载页 `/note/download/en/` 即 `en/index.html`；`/note/download/en` 不带斜杠目前 404）。
- `/note/site/*` 由同一目录的 `site/` 子目录提供；页面目录不带结尾斜杠时 301 补上（`/note/site/guide` → `/note/site/guide/`）。
- `index.html`、`manifest.json` 设为 `Cache-Control: no-cache`；安装包文件名带版本号，可以长缓存。
- 安装包带 `Content-Disposition: attachment; filename="<file>"; filename*=UTF-8''<display_name 的百分号编码>`，`display_name` 从 manifest 的 `files` 数组里取；支持 Range。
- 不对外提供以 `.` 开头的路径（上传用的 `.staging-*` 目录）。
- 页面使用内联 `<style>` 和 `<script>`。如果加 CSP，需要允许 `'unsafe-inline'` 或按内容加 hash。

截至 2026-12-06，`apps/server/src/downloads.rs` 已满足以上各条：301 补斜杠、no-cache、`files` 数组查 `display_name`、Range、拒绝隐藏文件，HTML 也没有 CSP。`manifest.json` 带 `Access-Control-Allow-Origin: *`（已实现，见 `tests/downloads.rs`）：Windows 桌面端的页面来源是 `https://tauri.localhost`，缺这个头就读不到 manifest，也就不会提示更新。安卓壳用原生 HTTP，不受影响。

上传脚本以 root（或 `REMOTE_SUDO=sudo`）执行时，会把文件属主设为 `note:note`，与 `deploy/README.md` 一致。
