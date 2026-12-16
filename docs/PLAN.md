# 笔记程序规划（暂名 note）

日期：2026-12-06。状态：已实现并上线（0.2.0）。本文保留规划时的思路；§9 决策记录和 §10 结构以实际为准，与实现不一致处以 `docs/API.md`、各目录 README 为准。

## 1. 要解决的问题

1. **随手收**：在手机上看到微信文章、小红书笔记、B站视频、知乎回答、网页时，从系统「分享」菜单一步存下；自己临时想到的事，也能三秒内记一条。
2. **分得开**：收进来的东西先进「收件箱」，再按知识库和标签归类。整理方式参考语雀：知识库、文档树、Markdown 文档。
3. **用得上**：`tools/creation/video-studio`（视频选题与素材）和 `blog`（文章素材）里的 agent，可以按主题检索、读取笔记，并记下「这条被哪个项目用过」。

已有素材可作为第一批导入数据，例如 `project/tools/xiaohongshu-favorites.md`（300 条小红书收藏，已分好专辑）。

## 2. 关键决策

### 2.1 数据以服务端 SQLite 为准，另导出 Markdown 镜像

- **主存储**：部署在博客所用的服务器上（`dep.sh` 中示例主机为 `jd`，nginx 由博客部署使用，具体见第 9 节第 2 项）的一个轻量服务，使用 SQLite，全文检索用 FTS5，中文按 `Intl.Segmenter` 或 jieba 预分词后再写入索引（博客的 Pagefind 也是这么处理的）。
- **为什么不用 Markdown + git 做主存储**：手机分享会频繁、并发地写入，用 git 同步会冲突，在手机上跑 git 也麻烦。服务器资源有限，服务端加 SQLite 常驻内存很小（实现为 Rust 单二进制，空闲约 3 MB；规划时按 Node 估算为几十 MB），不需要另装数据库。
- **Markdown 镜像**：服务端定时（或按需）把笔记导出成 `知识库/文档.md` 加 front matter，放进一个**私有** git 仓库。镜像只读，agent 也可以直接 `grep`。改笔记只能走 API。
- **备份**：P0 起每天用 `sqlite3 .backup` 生成库文件快照，连同附件同步到另一台机器；Markdown 镜像（P3）作为第二份可读备份。
- **离线**：客户端本地维护一个待发送队列（IndexedDB 或 SQLite），网络恢复后上传。冲突按 `updated_at` 加版本号检测；检测到冲突时保留两个版本，交给人选，不静默覆盖。

### 2.2 客户端：一套 Web 代码，用 Capacitor 打包 APK

- **Web**（React + Vite，编辑器用 TipTap 或 Milkdown，内容以 Markdown 存储）：桌面浏览器使用，体验接近语雀；同时可安装为 PWA。
- **Android APK**：用 Capacitor 包装同一套 Web 代码。在原生层注册 `ACTION_SEND` 和 `ACTION_SEND_MULTIPLE` 的 intent-filter，接收文本、链接和图片，再交给 Web 层的「快速收藏」页面。
- **理由**：类语雀的富文本编辑器在 Web 生态里最成熟，页面本来就要做，APK 复用同一套代码，只需补少量原生分享接收代码。
- **备选**：本机装了 Flutter。如果「多端」要求包括**鸿蒙 NEXT**（它不能运行 APK，Capacitor 也不支持，待核实），或者需要更强的原生体验，就改用 Flutter（分享接收可用 `receive_sharing_intent`，鸿蒙可用 OpenHarmony 版 Flutter，待核实）。代价是编辑器能力要弱一档，Web 端也要另做。见第 9 节「待定」。
- **环境未核实**：`flutter --version` 只输出了横幅，`gradle` 不在 PATH 里（Android 项目会自带 wrapper，问题不大）。Android SDK 在 `~/Library/Android/sdk`。动手前要跑通一次空项目的 debug APK 构建。

### 2.3 Agent 读取：API → CLI → MCP，三层都是同一套接口

```
手机APK / Web ──HTTPS──▶ note-server (jd, SQLite+FTS5)
                               ▲            │ 定时导出
                     HTTPS+Token│            ▼
     ┌─────────┴─────────┐ 私有 git 镜像（Markdown，只读）
本机：note CLI      note-mcp (stdio)
       ▲                  ▲
   脚本/构建     Claude Code / Codex（在 creation、blog 中）
```

- **note-server**：提供 REST API，是唯一的写入口。
- **note CLI**（例如 `note search "KV Cache" --json`）：方便脚本调用，也是 MCP 不可用时的兜底。
- **note-mcp**：本机 stdio 进程，是 API 的薄封装，Claude Code 和 Codex 都能接。用户级注册一次，creation 和 blog 两边就都能用。参考用法 `claude mcp add -s user note -- note-mcp`；Codex 在 `~/.codex/config.toml` 中注册。两者的具体语法都要在实现时按各自的 `--help` 核对。
- 后续如果需要在服务器或云端 agent 中使用，再在 note-server 上加 Streamable HTTP 版 MCP，不必一开始就做。

## 3. 数据模型

| 对象 | 关键字段 | 说明 |
|---|---|---|
| `note` | `id`、`kind`（clip 外部收藏 / memo 临时记忆 / doc 长文档）、`title`、`body_md`、`summary`、`status`（inbox / filed / archived）、`visibility`（private / blog-candidate）、`created_at`、`updated_at`、`version` | 所有内容统一存成笔记，用 kind 区分类型 |
| `source` | `note_id`、`app`（wechat / xhs / bilibili / zhihu / web / manual / agent）、`url`、`raw_payload`（分享原文，原样保存）、`fetched_meta`（标题、封面、作者，尽力抓取）、`device` | 先存原文，补全信息是可选的 |
| `space` / `node` | 知识库 → 目录树，对应语雀的「知识库 / 文档树」 | 一条笔记在树里只挂一个位置，可以没有位置（留在收件箱） |
| `tag` | 多对多；约定命名空间，例如 `topic:kv-cache`、`series:acoustics-speech-course`、`blog:ai` | `series:` 与 video-studio 的系列 id 对齐 |
| `attachment` | 图片和文件，存在服务器磁盘，按哈希命名 | 第一期只做图片 |
| `usage` | `note_id`、`project`（creation / blog）、`ref`（系列 id、文章路径）、`by`（agent 名）、`at` | 记录「谁用过」，用于反向链接和避免重复选题 |

### 收件箱流转

1. 分享或速记进来的笔记先进 `inbox`。
2. 按规则自动给出建议分类：按来源 app、域名和关键词匹配，比如 B站和小红书的技术内容归入「技术素材」。
3. 人在收件箱里一键确认，或改到别的分类；确认后状态变为 `filed`。
4. 之后可以选择加一个 LLM 分类器，只给建议，不自动落库。

## 4. 各 app 分享能拿到什么

分享菜单一般只给「标题 + 短链接」的文本，拿不到正文。下表是预期，**每一项都要在真机上核实**：

| 来源 | 预期分享内容 | 补全方式 |
|---|---|---|
| 微信公众号文章 | 一般只能「复制链接」或用浏览器打开后再分享；分享给其他 app 的能力受限 | 服务端抓 `mp.weixin.qq.com` 的标题和摘要；抓不到就只存链接 |
| 小红书 | 文案 + `xhslink` 短链 | 展开短链取标题；正文和图片大多需要登录，不强求，可手动粘贴或截图 |
| B站 | 标题 + `b23.tv` 短链 | 展开后通过公开接口取标题、UP 主、简介 |
| 知乎、普通网页 | 标题 + 链接 | 读 Open Graph 元数据，用 Readability 提取正文 |
| 截图、图片 | 图片 | 先存附件；以后可加 OCR |

不做绕过登录或风控的抓取。抓取失败时保留原始分享文本，并标记「待补全」。

另外两个可选入口：
- **Agent Hub 和飞书**：已有的 `agent-connector` 只能把手机消息转给本机正在运行、并处于「手机待命」状态的对话。在这个条件下，可以发一句话让 agent 调用 `create_memo` 记下来。它适合临时补充，不能代替 APK 的分享入口。
- **浏览器书签脚本或扩展**：桌面端一键剪藏，放在后期。

## 5. MCP 工具设计（默认只读）

| 工具 | 读写 | 用途 |
|---|---|---|
| `search_notes(query, tags?, kind?, space?, since?, limit)` | 读 | 全文检索加过滤，返回摘要和 id |
| `get_note(id)` | 读 | 全文、来源和附件链接 |
| `list_spaces()` / `list_tree(space)` | 读 | 浏览知识库结构 |
| `list_inbox(limit)` / `list_recent(since)` | 读 | 看最近收到了什么 |
| `record_usage(id, project, ref)` | 写（低风险） | 标记被哪个项目用过 |
| `create_memo(text, tags?)` | 写 | agent 代为记一条，默认进收件箱 |
| `export_markdown(id, dest)` | 写本地 | 导出到指定路径，供人审阅后再使用 |

- 写工具按开关启用：令牌分为 `read`、`read+usage`、`write` 三级，creation 和 blog 默认只用前两级。
- MCP 也以 resource 形式暴露 `note://<id>`，方便直接引用。

## 6. 和两个项目怎么接

### blog（公开仓库，最需要注意）

- 笔记默认是私有的。**导出不会自动写入博客仓库**：`export_markdown` 只写到博客仓库以外的目录（例如 `~/.cache/note/export/`）。博客的 `.maintenance/` 也在 git 中跟踪、会随公开仓库推送，同样不能作为导出位置。正文仍按博客 AGENTS.md 的写作流程重写和审查。
- `blog-candidate` 只表示「可作为写作素材」，不表示可以原文公开。小红书、公众号的原文有版权，只用来提炼观点和找资料来源。
- 博客 AGENTS.md 可以加一句：「写新文章前，可用 note MCP 按专题检索素材；被采用的笔记用 record_usage 登记。」

### creation / video-studio（私有总仓）

- 按 `series:<id>` 标签和系列登记关联，选题时用 `search_notes` 找素材，用 `record_usage` 避免重复使用。
- `technology-skill` 子模块是公开仓库，同样不能把笔记原文写进去。
- **需要确认**：video-studio 中登记的 `workdir` 都在 `/Users/niu/...`，本机用户目录不同，可能是旧机器的路径。接入前先确认实际工作目录。

### 凭证

API 令牌放在 `~/.config/note/config.json`（权限 600，也可用环境变量 `NOTE_TOKEN`），不进任何仓库，不出现在对话里。服务端只开 HTTPS，nginx 反向代理；令牌可以吊销。

## 7. 页面范围（功能级）

1. **收件箱**：按来源分组，一键归类，批量处理。
2. **知识库**：左侧是知识库和文档树，右侧是文档阅读和编辑，与语雀的结构一致。
3. **速记**：打开即输入，回车保存；手机端放在首屏。
4. **搜索**：全文检索加标签和来源过滤。
5. **分享接收页**（APK）：预览分享内容，选择分类后保存，也可以不选、直接存进收件箱。

具体界面在实现阶段按 `product-ui-design` 技能的「底线」清单设计和验收，覆盖桌面与手机宽度、浅色与深色。

## 8. 分期

| 阶段 | 内容 | 完成标志 |
|---|---|---|
| P0 服务与 MCP | note-server（SQLite + FTS5 + 令牌认证）、CLI、note-mcp 只读工具；导入小红书收藏清单（只有标题和专辑，没有链接，链接需另行补录） | 在 blog 目录里打开 Claude Code，能用 MCP 按「KV Cache」搜到相关收藏标题及所属专辑，能读取手动新建笔记的全文；Codex 也能做到；每日库文件备份可恢复 |
| P1 Web | 收件箱、知识库树、Markdown 编辑、搜索、速记；部署到 jd | 桌面和手机浏览器都能完成「速记 → 归类 → 搜索」；断网速记在恢复后能补传 |
| P2 Android APK | Capacitor 打包、分享接收、离线队列、图片附件 | 真机从微信、小红书、B站、浏览器分享各一条，都能进收件箱，并在第 4 节表中填上实测结果 |
| P3 整理与反链 | 自动分类规则、`record_usage` 与反向链接、Markdown 私有镜像 | 收件箱中多数常见来源有正确的建议分类；笔记页能看到被哪个系列或文章用过 |
| P4 扩展（可选） | LLM 分类建议、OCR、桌面剪藏扩展、鸿蒙或 iOS、语雀导入 | 视需要逐项立项 |

## 9. 已定事项（2026-12-06）

1. **客户端采用 Web 套壳**：所有端复用同一套 Web 交互。前期覆盖安卓手机、安卓平板和电脑（浏览器 / PWA），安卓用 Capacitor 打包。后续加 iOS（Capacitor）和鸿蒙（ArkTS + ArkWeb 壳加载同一份 Web 资源，桥接接口与安卓的 `ShareReceiver` 保持一致）。原生能力只放在壳里，统一走 `docs/API.md` 中的桥接约定。
2. **部署**：放在一台通过 ssh 登录的 Linux 服务器上。服务端为 Rust 静态二进制，由 systemd 运行，只监听 `127.0.0.1:18940`；版本放 `/opt/note/releases`，`/opt/note/current` 指向当前版本；数据放 `/var/lib/note`；openresty 在 `www.niuwancheng.cn` 下 include `/etc/note/openresty-location.conf`，访问路径为 `/note/`。
3. **先人工整理，不自动分类**：服务端预留 `Classifier` 接口和 `/notes/:id/classify`，支持 OpenAI、Anthropic、Gemini 和 OpenAI 兼容的三方中转。默认不启用，拿到 API Key 后再配置。
4. **不急于上线**：质量优先，验收完成后再部署。
5. **仓库**：在 `tools/note` 建 git 仓库，托管在 GitHub（起初为私有仓库，之后以 AGPL-3.0 公开）。
6. **多用户**（2026-12-07 修正：此前「按单人使用设计」是规划时的假设，未经用户确认）：邮箱 + 密码登录，凭邀请码注册，邮箱验证与找回密码；数据按用户隔离，管理员管理邀请、用户和站点模板。接口见 `docs/API.md`「多用户与账号」。

## 10. 代码结构

| 目录 | 内容 |
|---|---|
| `apps/server` | Rust（axum + rusqlite/FTS5），交叉编译为静态二进制，systemd 运行（2026-12-06 起由 Node 改写为 Rust，Node 版已在验收后删除） |
| `apps/web` | React + Vite + TipTap，基础路径 `/note/`，同时作为安卓壳的资源 |
| `apps/mobile` | Capacitor 安卓壳和 `ShareReceiver` 原生插件 |
| `packages/agent` | 接口客户端、`note` CLI、`note-mcp` |
| `deploy` | systemd 单元、openresty、部署与备份脚本 |
