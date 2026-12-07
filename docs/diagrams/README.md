# 图示

仓库 README 用的 4 张图，按 diagram-design 技能（`~/.codex/skills/diagram-design`，默认皮肤）绘制。每张图有中文、英文两种语言，各分浅色、深色两版，共 16 个 SVG。

| 图 | 类型 | 讲什么 |
|---|---|---|
| `architecture` | Architecture | 各端（Web/PWA、安卓壳，iOS 与鸿蒙为后续）经 openresty `/note/` 访问 Rust 版 note-server。数据存在 SQLite + FTS5 和附件目录里。本机的 `note` CLI 和 `note-mcp` 走同一套 HTTPS 接口，Claude Code 和 Codex 通过 MCP 读取。 |
| `capture-flow` | Data flow | 一条笔记的流转：分享、速记或 `create_memo` 先把原文存进收件箱，人工整理后归入知识库与标签，agent 用 `search_notes` 检索，再用 `record_usage` 登记用途。图里标出私有边界：原文不写进公开仓库。 |
| `share-sequence` | Sequence | 安卓分享链路：其他 App → 系统分享 → `ShareReceiver` 插件（冷启动时排队，运行中推事件）→ Web `#/share` → `POST /share` 和 `/attachments` → 服务端存入收件箱，随后异步补全来源（带 SSRF 防护）。 |
| `deployment` | Deployment | 部署方式：本机构建 Web，用 `cargo zigbuild` 编出 musl 静态二进制，上传到 `/opt/note/releases/<ts>` 并切换 `current`。systemd 运行 `note` 服务，监听 `127.0.0.1:18940`，由 openresty 在 443 端口的 `/note/` 反代。数据在 `/var/lib/note`，cron 每天备份，保留 14 天。 |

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

这样在 GitHub 上以 `<img>` 方式加载也能正常显示。每个 SVG 自带底色（浅色 `#f5f5f5`，深色 `#2d3142`），在 GitHub 的浅色和深色主题下都清晰可读。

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

生成时，`build.py` 会按技能的宽度预算检查文字是否放得下：中文每字按 1em 计，西文无衬线 0.60em，等宽 0.62em。它还会检查连线标签的底衬是否压到节点上。改了标签之后，仍要用浏览器看一遍实际效果。

## 在 README 中引用

图片路径相对于仓库根目录的 `README.md`。中文 README 用 `.zh`，英文 README 用 `.en`。

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.zh-dark.svg">
  <img alt="架构：Web、安卓壳经 openresty 访问 Rust 版 note-server（SQLite + FTS5 与附件目录）；本机 note CLI 与 note-mcp 走同一套 HTTPS 接口，供 Claude Code 和 Codex 读取" src="docs/diagrams/architecture.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.zh-dark.svg">
  <img alt="数据流：分享、速记、create_memo 先存原文进收件箱，人工整理归入知识库与标签，agent 用 search_notes 检索、record_usage 登记用途；原文不写进公开仓库" src="docs/diagrams/capture-flow.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.zh-dark.svg">
  <img alt="时序：其他 App 经安卓系统分享到 ShareReceiver 插件，冷启动排队、运行中推事件，Web #/share 页确认后 POST /share 并上传附件，服务端入收件箱后异步补全（SSRF 防护）" src="docs/diagrams/share-sequence.zh.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.zh-dark.svg">
  <img alt="部署：本机构建 Web 与 musl 静态二进制，上传到 /opt/note/releases 并切换 current；systemd 运行 note 服务（127.0.0.1:18940），openresty 443 /note/ 反代；数据在 /var/lib/note，每日备份保留 14 天" src="docs/diagrams/deployment.zh.svg">
</picture>
```

英文版：

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.en-dark.svg">
  <img alt="Architecture: web and Android clients reach the Rust note-server (SQLite + FTS5, attachments) through openresty; the local note CLI and note-mcp use the same HTTPS API for Claude Code and Codex" src="docs/diagrams/architecture.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.en-dark.svg">
  <img alt="Data flow: shares, memos and create_memo land raw text in the inbox, manual triage files notes into spaces and tags, agents search with search_notes and log reuse with record_usage; raw text stays out of public repos" src="docs/diagrams/capture-flow.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.en-dark.svg">
  <img alt="Sequence: another app shares via Android to the ShareReceiver plugin, which queues on cold start or emits an event when running; the web #/share page posts /share and uploads attachments; the server files it in the inbox and enriches asynchronously behind an SSRF guard" src="docs/diagrams/share-sequence.en.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.en-dark.svg">
  <img alt="Deployment: the Mac builds the web app and a static musl binary, uploads to /opt/note/releases and switches current; systemd runs the note service on 127.0.0.1:18940 behind openresty 443 /note/; data in /var/lib/note with daily backups kept 14 days" src="docs/diagrams/deployment.en.svg">
</picture>
```

## 取舍

每张图都按技能的复杂度预算删减过，没画进去的内容如下：

- `architecture`：没有画 LLM 分类服务（目前默认不启用，画上就超过 9 个节点）。SQLite + FTS5 和附件目录合成一个存储节点。iOS 和鸿蒙合成一个虚线节点。
- `capture-flow`：系统分享和速记合成一个入口节点。「来源补全尽力而为」不单独占节点，写成旁注。
- `share-sequence`：一次分享最多 9 张图、单张不超过 10 MB 等细节留在 `apps/mobile/README.md`。`/attachments` 的响应没有画出。
- `deployment`：没有画健康检查、自动回滚和只保留 5 个版本的策略，`openresty-location.conf` 也没有画出。
