# 图示

仓库 README 与 `docs/ARCHITECTURE.md` 用的 5 张图，按 diagram-design 技能（`~/.codex/skills/diagram-design`）的版式与连线规则绘制，配色换成笔记程序的默认主题预设 crisp（清爽）。每张图有中文、英文两种语言，各分浅色、深色两版，共 20 个 SVG。

| 图 | 类型 | 讲什么 |
|---|---|---|
| `architecture` | Architecture | 各端（电脑：浏览器 / Windows 客户端（Tauri）；安卓手机与平板（Capacitor））和浏览器扩展「笔记剪藏」经 openresty `/note/` 访问 Rust 版 note-server（axum，图片在子进程里处理）。数据存在 SQLite + FTS5 和附件目录里。旁注说明多用户：数据按用户隔离、凭邀请码注册、邮件验证。本机的 `note` CLI 和 `note-mcp` 用个人 API 令牌走同一套 HTTPS 接口，Claude Code 和 Codex 通过 MCP 读取。 |
| `capture-flow` | Data flow | 一条笔记的流转：分享、速记或 `create_memo` 先把原文存进收件箱，人工整理后归入知识库与标签，agent 用 `search_notes` 检索，再用 `record_usage` 登记用途。图里标出私有、按用户隔离的边界；图例注明原文不写进公开仓库。 |
| `share-sequence` | Sequence | 安卓分享链路：其他 App → 系统分享 → `ShareReceiver` 插件（冷启动时排队，运行中推事件）→ Web `#/share` → `POST /share` 和 `/attachments` → 服务端存入收件箱，随后异步补全来源（带 SSRF 防护）。 |
| `deployment` | Deployment | 部署方式：本机构建 Web，用 `cargo zigbuild` 编出 musl 静态二进制，上传到 `/opt/note/releases/<ts>` 并切换 `current`。systemd 运行 `note` 服务，监听 `127.0.0.1:18940`，由 openresty 在 443 端口的 `/note/` 反代。服务经本机 PMail 的 SMTP（127.0.0.1:587）发验证与找回密码邮件。数据在 `/var/lib/note`，其中 `downloads/` 放发布页与安装包（`release-clients.sh` 上传），安装包也可用 `gh release` 发到 GitHub Releases；cron 每天备份，保留 14 天。 |
| `updates` | Data flow | 自动更新（0.4.0 起）：`deploy.sh` 每次部署生成界面包 `app-update/bundle.json` 与 zip；`release-clients.sh` 发版时更新 `download/` 的 `manifest.json`、APK、扩展 zip，以及带 minisign 签名的 `latest.json`（签名私钥在仓库外）。安卓 AppUpdate 热更新界面包并可一键安装 APK，扩展弹窗提示新版本，Windows 用 tauri-plugin-updater 校验签名后安装。旁注：界面包先试用、未确认就回滚，APK 与 exe 安装前校验哈希与签名。 |

## 文件

```
docs/diagrams/
  build.py                     生成源文件并导出 SVG
  src/<图>.<zh|en>.html        浅色源文件（技能 template.html）
  src/<图>.<zh|en>-dark.html   深色源文件（技能 template-dark.html）
  <图>.<zh|en>.svg             浅色导出
  <图>.<zh|en>-dark.svg        深色导出
```

同一张图的 4 个版本坐标完全一致，只换语言和配色。HTML 源文件按技能模板加载 Google Fonts（Geist / Instrument Serif）。导出的 SVG 不引用任何外部字体，只用系统字体栈：

- 西文：`-apple-system, 'Segoe UI', Helvetica, Arial`
- 中文：`'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Microsoft YaHei'`
- 等宽：`ui-monospace, SFMono-Regular, Menlo, Consolas`

这样在 GitHub 上以 `<img>` 方式加载也能正常显示。每个 SVG 自带底色，在 GitHub 的浅色和深色主题下都清晰可读。

### 配色与字号

- 颜色全部在生成时从 `packages/theme/presets/crisp.json` 读取，`build.py` 里只写键名映射，不写色值；改了预设，重新导出即可跟着变。

| 角色 | 浅色 / 深色取自 | 用途 |
|---|---|---|
| paper | `colors.panel` | 图的底色 |
| node | 浅色 `colors.bg`，深色 `tokens.surface_2` | 节点底色（比底色略亮，深色下也分得开） |
| ink / muted / soft | `colors.text` / `text_2` / `text_3` | 名称 / 副标题与标签 / 类型标记 |
| accent / accent_text | `colors.accent` / `accent_ink` | 重点节点与主路径（每张图最多 2 处）/ 强调色文字 |
| link | `colors.text` | HTTPS 与跨区连线：crisp 只有一个色相，留给重点，所以用最深的中性色加粗区分 |
| wire | `colors.text_3` | 默认连线、箭头 |

- 画布宽 960，在 GitHub 约 830px 的 README 栏宽下按 0.865 缩小。`build.py` 对每段文字检查「字号 × 830 / 画布宽 ≥ 9」，不达标直接报错。因此等宽小标签（副标题、类型标记、端口、chip 右侧值、步骤编号）和英文连线标签、分区标签、英文图例都是 11px（显示约 9.5px），中文 12px。

## 修改与导出

图的内容写在 `build.py` 里（每张图一个 `d_*` 函数），HTML 源文件由它生成，不要直接手改 `src/*.html`。

```bash
# 在仓库根目录执行
python3 docs/diagrams/build.py          # 重新生成 src/*.html，然后导出 16 个 SVG
python3 docs/diagrams/build.py html     # 只生成 HTML
python3 docs/diagrams/build.py export   # 只导出 SVG

# 自检（在技能目录下执行）
cd ~/.codex/skills/diagram-design
for f in ~/project/tools/note/docs/diagrams/src/*.html; do python3 scripts/self_check.py "$f"; done
```

`export` 分两步：

1. 调用技能的 `scripts/export_svg.py` 导出 SVG。
2. 去掉 Google Fonts 的 `@import` 和 Geist / Instrument Serif 字体名，并给根元素补上 `width` / `height`，让 GitHub 按设计尺寸显示。

技能不在默认位置时，用 `DIAGRAM_SKILL=/path/to/diagram-design` 指定。

生成时，`build.py` 会按技能的宽度预算检查文字是否放得下：中文每字按 1em 计，西文无衬线 0.60em，等宽 0.62em。它还会检查连线标签的底衬是否压到节点上、字号在 GitHub 栏宽下是否不小于 9px。改了标签之后，仍要用浏览器看一遍实际效果。

### 截图检查

用 Playwright（或任意浏览器）把 SVG 放进一个只有 `<img style="max-width:830px">` 的页面，浅色版配白底（`#ffffff`），深色版配 GitHub 深色底（`#0d1117`），按 2 倍像素截 `<img>` 元素，16 张逐张看：文字是否截断或被连线穿过、标签底衬是否贴着节点、深色下三种灰色节点是否分得开。

## 在 README 中引用

图片路径相对于仓库根目录的 `README.md`。中文 README 用 `.zh`，英文 README 用 `.en`。

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.zh-dark.svg">
  <img alt="架构：电脑浏览器与 Windows 客户端（Tauri）、安卓手机与平板（Capacitor）经 openresty 访问 Rust 版 note-server（axum、systemd；SQLite + FTS5 与附件目录，数据按用户隔离，邀请码注册、邮件验证）；本机 note CLI 与 note-mcp 用个人 API 令牌走同一套 HTTPS 接口，供 Claude Code 和 Codex 读取" src="docs/diagrams/architecture.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.zh-dark.svg">
  <img alt="数据流：分享、速记、create_memo 先存原文进收件箱，人工整理归入知识库与标签，agent 用 search_notes 检索、record_usage 登记用途；数据私有、按用户隔离，原文不写进公开仓库" src="docs/diagrams/capture-flow.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.zh-dark.svg">
  <img alt="时序：其他 App 经安卓系统分享到 ShareReceiver 插件，冷启动排队、运行中推事件，Web #/share 页确认后 POST /share 并上传附件，服务端入收件箱后异步补全（SSRF 防护）" src="docs/diagrams/share-sequence.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.zh-dark.svg">
  <img alt="部署：本机构建 Web 与 musl 静态二进制，上传到 /opt/note/releases 并切换 current；systemd 运行 note 服务（127.0.0.1:18940），openresty 443 /note/ 反代，经本机 PMail 发邮件；数据在 /var/lib/note（含发布页与安装包 downloads/），安装包另发 GitHub Releases；每日备份保留 14 天" src="docs/diagrams/deployment.zh.svg">
</picture>
```

英文版：

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.en-dark.svg">
  <img alt="Architecture: the desktop browser and Windows client (Tauri) and the Android phone and tablet app (Capacitor) reach the Rust note-server (axum, systemd; SQLite + FTS5, attachments; data isolated per user, invite sign-up, email verification) through openresty; the local note CLI and note-mcp use a personal API token on the same HTTPS API for Claude Code and Codex" src="docs/diagrams/architecture.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.en-dark.svg">
  <img alt="Data flow: shares, memos and create_memo land raw text in the inbox, manual triage files notes into spaces and tags, agents search with search_notes and log reuse with record_usage; data is private and per user, raw text stays out of public repos" src="docs/diagrams/capture-flow.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.en-dark.svg">
  <img alt="Sequence: another app shares via Android to the ShareReceiver plugin, which queues on cold start or emits an event when running; the web #/share page posts /share and uploads attachments; the server files it in the inbox and enriches asynchronously behind an SSRF guard" src="docs/diagrams/share-sequence.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.en-dark.svg">
  <img alt="Deployment: the Mac builds the web app and a static musl binary, uploads to /opt/note/releases and switches current; systemd runs the note service on 127.0.0.1:18940 behind openresty 443 /note/ and sends mail through the local PMail; data in /var/lib/note (including the downloads/ page and installers), installers also on GitHub Releases; daily backups kept 14 days" src="docs/diagrams/deployment.en.svg">
</picture>
```

## 取舍

每张图都按技能的复杂度预算删减过，没画进去的内容如下：

- `architecture`：没有画 LLM 分类服务（目前默认不启用，画上就超过 9 个节点）。SQLite + FTS5 和附件目录合成一个存储节点。iOS 和鸿蒙尚未开发，不画节点（0.4.0 起原位置换成浏览器扩展）。多用户（按用户隔离、邀请码注册、邮件验证）写成旁注，不加节点；邮件发送画在 `deployment`。浏览器和 Windows 客户端合成「电脑」一个节点。
- `capture-flow`：系统分享和速记合成一个入口节点。「来源补全尽力而为」不单独占节点，写成旁注。「原文不写进公开仓库」放大字号后放不进分区标签，挪到图例。
- `share-sequence`：一次分享最多 9 张图、单张不超过 10 MB 等细节留在 `apps/mobile/README.md`。`/attachments` 的响应没有画出。
- `deployment`：没有画健康检查、自动回滚和只保留 5 个版本的策略，`openresty-location.conf` 也没有画出。`note.env` 与服务之间的「环境变量」连线删掉了（连线预算 8 条，让给上传安装包和发信）；签名密钥、`classifier.json` 不画。基础设施节点 6 个（类型预算上限）（本机构建、openresty、note 服务、数据目录、配置与定时任务、PMail），客户端和 GitHub Releases 是外部端点。
