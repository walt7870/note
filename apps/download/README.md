# apps/download：客户端发布页

公开地址 `https://www.niuwancheng.cn/note/download/`，由服务端从服务器 `/var/lib/note/downloads/` 直接提供，不需要登录。页面是纯 HTML/CSS 和少量原生 JS，不引框架，不加统计和第三方资源。样式按「A 清爽」样稿（`docs/design/a-crisp/download.html`）还原，颜色、字体、圆角全部来自主题包 `packages/theme` 的默认预设 crisp。

| 文件 | 作用 |
|---|---|
| `template.html` | 页面骨架：页面样式（只引用主题变量）、常见安装问题、内联脚本。占位符 `{{THEME_CSS}}`、`{{THEME_COLOR_LIGHT}}`、`{{THEME_COLOR_DARK}}`、`{{FAVICON}}`、`{{MAIN}}`、`{{RELEASED_AT}}`、`{{RENDER_FN}}` |
| `render.mjs` | `renderMain(manifest, qrSvg)`：把 manifest 渲染成 `<main>` 内容。生成时由 Node 调用，同一个函数也原样内联进页面 |
| `build.mjs` | `node apps/download/build.mjs <manifest.json> <index.html>`，由 `scripts/release-clients.sh` 调用 |

## 主题

- `build.mjs` 把 crisp 主题的 CSS 变量整段内联进 `index.html`（浅色、`prefers-color-scheme` 深色、`data-theme` 手动切换三段），页面仍是单文件、无外部请求。主题 CSS 优先用 `packages/theme/src` 现场生成（Node ≥ 22.18 能直接运行 `.ts`），失败时读 `packages/theme/dist/theme-crisp.css`；两者都没有就报错，提示先在 `packages/theme` 里 `npm run build`。`dist/` 在 `.gitignore` 里，新检出的仓库没有它。
- `theme-color` 和 favicon 的颜色由 `build.mjs` 从 `packages/theme/presets/crisp.json` 读出。
- 页面样式只定义尺寸（`--tap: 44px`、`--page`），不写颜色字面量。`build.mjs` 会检查 `template.html` 和 `render.mjs` 里用到的每个 `var(--x)` 都已定义，并拒绝出现预期外的外部地址。
- 安卓卡片上有本页地址（`https://www.niuwancheng.cn/note/download/`）的二维码，标注「用手机扫码下载」。`build.mjs` 生成时用 `qrcode-generator` 画成内联 SVG 传给 `renderMain`，页面仍无 JS 依赖、无外部请求。二维码固定白底黑码、带 4 格静区（不跟随主题，深色下也能扫），是页面里唯一的颜色字面量。宽度小于 720px 或脚本识别为安卓时隐藏。浏览器里按新 manifest 重新渲染时，脚本从现有 DOM 取出同一段 SVG 传回去。
- `apps/download` 没有自己的依赖：`build.mjs` 通过 `createRequire` 借用 `apps/web/node_modules` 里的 `qrcode-generator`，找不到时报错并提示先 `(cd apps/web && npm ci)`。`scripts/release-clients.sh` 先构建 Web，满足这个前提。
- 图标是 Lucide（与 Web 端 `lucide-react` 同一套），以内联 SVG 写在 `render.mjs` 里。

## 页面行为

- **不依赖 JS**：版本、下载链接、大小、最低系统、SHA-256、签名证书指纹、更新说明和上一版本，生成时都已写进 `index.html`。
- **卡片**：Android、Windows、网页版、浏览器扩展「笔记剪藏」各一张，含文件名、大小、系统要求、下载按钮、SHA-256 和安装步骤（Android 在电脑上另有扫码下载的二维码）；Android 另有可展开的「签名证书指纹」。
- **浏览器扩展卡片**：manifest 有 `extension` 时显示（旧 manifest 没有就不显示）。写明能力（随手收藏；同步小红书、B 站、知乎、抖音收藏）、支持的浏览器（电脑版 Chrome 或 Edge，`min_chrome` 及以上）、安装步骤（解压 → `chrome://extensions` / `edge://extensions` → 开发者模式 → 加载已解压的扩展程序 → 在扩展设置里填服务地址和 API 令牌），以及可展开的「升级到新版本」：解压覆盖原文件夹后在扩展页点「重新加载」。`apps/clipper/manifest.json` 带固定 `key`，扩展 ID 恒为 `niofcpnikdohhfaajgecaicfcffhmjkg`，设置会保留。`chrome://` 地址只写成 `<code>`，不做链接（网页打不开这类地址）。常见问题里有「扩展提示无法加载或清单错误」。卡片下方是次要链接「GitHub Releases」（`https://github.com/walt7870/note/releases`，注明需要仓库访问权限）。
- **Windows 签名**：按 manifest 的 `windows.signed`。`false` 时标题旁显示「未签名」标记，第一步写明 SmartScreen 会拦、点「更多信息 → 仍要运行」；`true` 时都不显示，只写「运行安装程序，按提示完成安装」；字段缺失（旧 manifest）时不显示标记，只给一句「如果出现……」的条件式提示。上一版本的 Windows 包同样按它自己的 `signed` 显示标记。
- **有 JS 时**：
  - 按 UA 把对应平台的卡片挪到第一位，描边改为强调色并标「适合这台设备」，只保留它的主按钮。Android → 安卓卡片；Windows → Windows 卡片（没有 Windows 包时用网页版）；其他平台（包括 iOS、Mac、鸿蒙 NEXT）→ 网页版。
  - 浏览器扩展单独判断：电脑版 Chrome / Edge（UA 含 `Chrome/`、`Chromium/` 或 `Edg/`，且不是 Android、iPhone、iPad、`Mobile`、Opera、应用内浏览器）时，扩展卡片同样高亮、标「适合这个浏览器」、保留主按钮，排在设备卡片后面。Web 端「设置 → 客户端」用同一规则（`isDesktopChromium`）。
  - 微信、QQ、飞书、钉钉、微博、支付宝、抖音、头条的内置浏览器会在顶部提示「右上角 … → 在浏览器中打开」。
  - 校验值右上角有「复制」按钮（无 JS 时隐藏），不支持剪贴板时改为选中文本。
  - 用 `fetch('manifest.json')` 读一次 manifest，`released_at` 和页面里的不一致时重新渲染。这样发布切换的一瞬间，页面也以 manifest 为准。
  - 地址没有结尾斜杠（`/note/download`）时补上，因为下载链接都是相对路径。
- 浅色和深色跟随系统；390、820、1440 宽度下都没有横向滚动，64 位哈希会自动换行。

## manifest.json

由 `scripts/release-manifest.mjs` 生成，`schema: 1`：

```jsonc
{
  "schema": 1,
  "name": "笔记",
  "version": "0.1.0",                       // 与 release.json 一致
  "released_at": "2026-12-07T10:44:46+08:00",
  "notes": ["…"],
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
  "previous": {                             // 上一个版本，可回退；首次发布时没有
    "version": "…", "released_at": "…", "notes": [],
    "apk": { /* 同上 */ }, "windows": { /* 同上，可选 */ }, "extension": { /* 同上，可选 */ }
  },
  "files": [                                // 当前和上一版本全部安装包与扩展 zip 的扁平列表
    { "file": "note-0.1.0.apk", "display_name": "笔记-0.1.0.apk", "bytes": 1162059, "sha256": "…" }
  ]
}
```

服务端（`apps/server/src/downloads.rs`）只在数组元素里按 `file` 查 `display_name`，嵌套对象 `apk` / `windows` / `extension` 查不到，所以另写一份 `files` 数组，下载时才有中文文件名。服务端的安装包后缀表已含 `zip`（`application/zip`、带 `Content-Disposition`），不需要改服务端。

旧 manifest 没有 `extension` 字段：发布页不显示扩展卡片，「设置 → 客户端」的扩展卡片退回「打开下载页」，`release-manifest.mjs` 生成 previous 时也照常处理。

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

- 发布前在仓库根 `release.json` 里改 `version`、`android_version_code`（必须比已发布的大）和 `notes`。
- 浏览器扩展：脚本调用 `apps/clipper/pack.sh` 打包（`--skip-build` 时直接用 `apps/clipper/dist/note-clipper-<version>.zip`），核对 zip 内 `note-clipper/manifest.json` 的版本与 `release.json` 一致、`manifest_version` 为 3、带 `key`。没有 zip 时警告并跳过，这一版就不发布扩展。zip 与安装包一样进 SHA256SUMS、远端校验、GitHub release 附件和「只保留当前与上一版本」的清理。
- 签名连续性：本机密钥的证书必须与上次发布的 `apk.cert_sha256` 一致，否则拒绝（防止换机器后误用新生成的密钥）。
- 同一个版本号不能换包：线上已有该版本且 SHA-256 不同时，上传会被拒绝；扩展 zip 同样适用，所以 zip 发布后改了 `apps/clipper`（包括它的 README）要升版本。
- `released_at`：同一版本重复执行时，APK、Windows 包、扩展 zip 都没变才保留原发布时间，任何一个变了都记为重新发布。
- 上传先进 `/var/lib/note/downloads/.staging-<时间>`，远端逐个核对 SHA-256 后，先放安装包，最后替换 `manifest.json` 和 `index.html`。只保留当前和上一版本的安装包，更早的删除。
- 远端前缀和目录可以覆盖：`NOTE_SSH`（默认 `s jd`）、`NOTE_DOWNLOAD_DIR`、`REMOTE_SUDO=sudo`。在本机演练：`NOTE_SSH="bash -c" NOTE_DOWNLOAD_DIR=/某个临时目录 scripts/release-clients.sh --upload --skip-build`。
- `--upload` 以远端的 manifest 判断上一版本，并把结果同步写回本地 `dist-release/`。本地可能没有远端那份旧安装包，所以本地预览里「上一个版本」的链接可能打不开，线上不受影响。

## 本地预览

```bash
cd dist-release && python3 -m http.server 8000 --bind 127.0.0.1
# 打开 http://127.0.0.1:8000/
```

只改页面样式或文案时，不必重新构建 APK：

```bash
node apps/download/build.mjs dist-release/manifest.json dist-release/index.html
```

## 对服务端的要求

- `/note/download` 301 到 `/note/download/`；目录请求返回 `index.html`。
- `index.html`、`manifest.json` 设为 `Cache-Control: no-cache`；安装包文件名带版本号，可以长缓存。
- 安装包带 `Content-Disposition: attachment; filename="<file>"; filename*=UTF-8''<display_name 的百分号编码>`，`display_name` 从 manifest 的 `files` 数组里取；支持 Range。
- 不对外提供以 `.` 开头的路径（上传用的 `.staging-*` 目录）。
- 页面使用内联 `<style>`（主题变量与页面样式两段）和 `<script>`。如果加 CSP，需要允许 `'unsafe-inline'` 或按内容加 hash。

截至 2026-12-06，`apps/server/src/downloads.rs` 已满足以上各条：301 补斜杠、no-cache、`files` 数组查 `display_name`、Range、拒绝隐藏文件，HTML 也没有 CSP。`manifest.json` 带 `Access-Control-Allow-Origin: *`（已实现，见 `tests/downloads.rs`）：Windows 桌面端的页面来源是 `https://tauri.localhost`，缺这个头就读不到 manifest，也就不会提示更新。安卓壳用原生 HTTP，不受影响。

上传脚本以 root（或 `REMOTE_SUDO=sudo`）执行时，会把文件属主设为 `note:note`，与 `deploy/README.md` 一致。
