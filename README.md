[English](README.en.md) | 中文

# 笔记（note）

类似语雀的个人笔记程序：把各 App 分享来的内容和随手速记先收进收件箱，再按知识库、目录和标签人工整理，支持全文检索；Claude Code、Codex 等 agent 可以通过 `note` 命令行和 `note-mcp` 检索、读取这些笔记。

- **当前版本**：0.5.0（以 [`release.json`](release.json) 为准）
- **服务端**：Rust（axum + SQLite FTS5），单个静态二进制，systemd 运行
- **客户端**：一套 Web 交互，各端套壳：浏览器 / PWA、安卓手机与平板（Capacitor）、Windows（Tauri）；iOS、鸿蒙在后续计划中
- **多用户**：邮箱 + 密码登录，凭邀请码注册，邮箱验证与找回密码，数据按用户隔离
- **外观**：内置 crisp（清爽）、paper（纸感）、soft（柔和）三套预设，管理员设站点模板，个人再叠加自己的偏好
- **agent 读取**：个人 API 令牌 + `note` CLI / `note-mcp`
- **线上地址**：<https://www.niuwancheng.cn/note/>；客户端下载：<https://www.niuwancheng.cn/note/download/>

## 架构

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.zh-dark.svg">
  <img alt="架构：电脑浏览器与 Windows 客户端（Tauri）、安卓手机与平板（Capacitor）、浏览器扩展「笔记剪藏」经 openresty 访问 Rust 版 note-server（axum、systemd；SQLite + FTS5 与附件目录，数据按用户隔离，邀请码注册、邮件验证）；本机 note CLI 与 note-mcp 用个人 API 令牌走同一套 HTTPS 接口，供 Claude Code 和 Codex 读取" src="docs/diagrams/architecture.zh.svg">
</picture>

- 所有端加载同一份 `apps/web` 构建产物；原生能力（如安卓的系统分享接收）只放在壳里，按 [`docs/API.md`](docs/API.md)「安卓壳与 Web 的桥接」约定调用。
- note-server 是唯一的写入口，接口在 `/note/api/v1`，同时托管 Web 页面和 `/note/download/` 发布页。
- CLI、MCP 和网页用的是同一套 REST 接口，没有旁路。
- 部件、数据模型、图片管线、自动更新、部署、安全边界与关键决定，见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 功能

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.zh-dark.svg">
  <img alt="数据流：分享、速记、create_memo 先存原文进收件箱，人工整理归入知识库与标签，agent 用 search_notes 检索、record_usage 登记用途；数据私有、按用户隔离，原文不写进公开仓库" src="docs/diagrams/capture-flow.zh.svg">
</picture>

| 功能 | 说明 |
|---|---|
| 收件箱 | 分享和速记先进收件箱，按来源分组，可批量归类 |
| 速记 | 打开即写；断网时进入离线队列（IndexedDB），联网后自动补传，不会重复 |
| 系统分享（安卓） | 从其他 App 分享文字、链接、图片，在分享页确认后存成笔记；0.5.0 起也能接收 PDF、Word、压缩包等任意文件（「分享」或「用其他应用打开」，单个最大 1 GB），选文件夹存进「文件」 |
| 来源补全 | 保存后在后台抓标题、作者、封面等元数据（B 站接口、Open Graph），失败时保留原始分享文本；带 SSRF 防护 |
| 知识库 | 知识库 → 目录树 → Markdown 文档，编辑器为 TipTap；自动保存，版本冲突时让人选，不静默覆盖 |
| 标签 | 多对多，约定命名空间，如 `topic:kv-cache`、`series:<系列 id>` |
| 首页与应用 | 固定常用工具，查看最近笔记。个人 Flow 账号关联后可按授权显示应用。在「我的」里选择本机启动页 |
| 任务中心 | 首页显示最近可接续的任务，应用页可查最近 100 条、跨端继续交接、查看结果或撤销授权。本机与云端共用 Work 入口，云端需要已开通工作区，在浏览器内选择会话并确认 |
| 设备中心 | 打开页面即可发现同账号打开快传的设备，管理本机传输限制，查看本机最近 20 条成功记录 |
| 交给 AI 处理 | 笔记或文件菜单中选择执行位置和结果保存位置。Work 客户端可在自己的电脑运行 DSH，已有 DSH 随行配对也可继续使用。服务启用云端工作区后，可直接通过浏览器打开云端会话。带入任务后由本人确认发送。任务在 30 分钟内可回传一份结果，也可手动粘贴回复 |
| 会议归档 | 「应用」中连接会声纪要，输入核对码确认只读授权，选择会议并预览。保存摘要、笔记、待办与原会议链接。也支持手动粘贴纪要 |
| 快传 | 网页和 Android 0.6.2 起，两端登录同一个账号并打开「文件 → 快传」，可命名本机，选设备发送文件、文字或链接，对方接收后本地保存。联网发现设备，优先 WebRTC 直传，双方允许时可经 Note 临时中转。勾选「仅局域网直传」可禁用中转。单文件默认 128 MB，每台设备按账号设置 1–1024 MB，以较小值为准 |
| 文件 | 文件夹 + 任意类型的文件：上传本机文件（支持拖放、显示真实进度），或粘贴链接让服务器后台转存；图片、PDF、音视频、文本可在页面内预览。存在服务器本地或 S3 兼容存储，默认每人 5 GB、单个 1 GB。安卓 0.5.0 起可「发送到…」微信等应用 |
| 需求 | 整理自己的需求说明：标题、Markdown 正文、状态、优先级、附件；可分享到团队或同团队的人，对方只读。团队凭邀请码加入。网页、`note reqs` 和 MCP 都能读取 |
| 密钥箱 | 保存账号密码和授权密钥，服务端加密；默认遮住，点「显示」才取原文，每次显示都记入访问记录。AI 工具读取原文需要令牌单独勾选「读取密码」 |
| 分享 | 需求、密钥、笔记、文件用同一套分享：给团队、同团队的人（只读），或生成公开链接（可设有效期、访问码、查看次数，随时撤销；密钥必须设有效期）。「共享」页集中查看分享给我的和我分享的 |
| 全文检索 | SQLite FTS5，中日韩文本按单字 + 二元组分词，结果按用户隔离 |
| 账号与管理 | 邀请码注册、邮箱验证、找回密码；管理员管理邀请、用户、注册方式和站点模板 |
| 外观 | 预设、强调色、阅读字体、字号、版心宽度、密度可调；对比度不达标时不允许保存；明暗模式跟随系统或手动切换 |
| agent 接入 | 个人 API 令牌（`read` / `usage` / `write`），`note` CLI 与 `note-mcp` |
| 主题整理 | 新同步的收藏进入收件箱。通过 [个人 MCP 客户端](docs/AGENTS-INTEGRATION.md#从零散素材到主题文档) 综合多份材料，写入或增补知识文档。可按知识库、文档、原始素材和待整理范围检索，双向查看引用 |
| 自动分类（预留） | `POST /notes/:id/classify`，支持 OpenAI、Anthropic、Gemini 和 OpenAI 兼容中转；默认不启用，未配置时返回 501 |

## 快速开始（本地开发）

需要 Node ≥ 22.18（安卓壳构建需要 Node ≥ 24）、Rust ≥ 1.85。

### Web + 模拟接口

不需要服务端，适合改界面：

```bash
cd apps/web
npm ci
npm run dev          # http://127.0.0.1:5173/
```

`npm run dev` 默认挂载 `dev/mock/` 里的模拟接口（只在 dev 服务里生效，不进生产构建）。测试账号、邀请码和调试入口见 [`apps/web/README.md`](apps/web/README.md)「模拟接口（mock）」。

### 服务端

```bash
cd apps/server
# 监听 127.0.0.1:18940，数据在 apps/server/.data
NOTE_MAIL_LOG=1 cargo run -- serve
```

另开一个终端，创建第一个管理员（密码在终端里输入两次、不回显；不要写进命令行参数）：

```bash
cd apps/server
cargo run -- user create --email admin@example.com --admin
curl -s http://127.0.0.1:18940/note/api/v1/health
```

- `NOTE_MAIL_LOG=1` 让验证、找回密码邮件只打印到日志，不真正发送。命令行创建的账号视为已验证。
- 先在 `apps/web` 里 `npm run build`，debug 构建的服务端会自动托管 `apps/web/dist`，打开 <http://127.0.0.1:18940/note/> 即可。
- 环境变量（`PORT`、`BASE_PATH`、`NOTE_DATA_DIR`、SMTP 等）与管理命令见 [`apps/server/README.md`](apps/server/README.md)。

### Web 连本地服务端

```bash
cd apps/web
NOTE_API_PROXY=http://127.0.0.1:18940/note/api/v1 npm run dev
```

### 测试

```bash
(cd apps/server && cargo test)
(cd packages/agent && npm test)
(cd packages/theme && npm test)
```

## 客户端

发布页：<https://www.niuwancheng.cn/note/download/>。页面按访问设备把对应的安装包放在第一位，电脑版 Chrome、Edge 访问时同时高亮浏览器扩展；每张卡片列出大小、SHA-256 和安装步骤。安装包和扩展 zip 同时发到 GitHub Releases（<https://github.com/walt7870/note/releases>）。

| 平台 | 安装包 | 系统要求 |
|---|---|---|
| Android 手机 / 平板 | `note-<版本>.apk` | Android 8.0 及以上 |
| Windows | `note-<版本>-x64-setup-unsigned.exe` | Windows 10/11 64 位；缺少 WebView2 时安装程序联网静默安装 |
| 浏览器扩展「笔记剪藏」 | `note-clipper-<版本>.zip` | 电脑版 Chrome 或 Edge 116 及以上；解压后「加载已解压的扩展程序」，需开着开发者模式 |
| 其他（Mac、iOS、鸿蒙等） | 无需安装 | 浏览器打开 <https://www.niuwancheng.cn/note/>，可安装为 PWA |

- **Windows 未签名**：安装包和 `note.exe` 都没有代码签名，文件名带 `-unsigned`。首次运行时 SmartScreen 会提示「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可；部分浏览器下载时也会提示「不常下载」。签名方案见 [`apps/desktop/README.md`](apps/desktop/README.md)「代码签名与 SmartScreen」。
- **Android 签名证书 SHA-256**：

  ```
  43:C5:BD:4F:AB:3C:31:DB:01:1B:C0:F0:CA:71:D5:74:5A:6A:46:96:4D:6D:05:7F:F4:45:59:81:6E:43:30:34
  ```

  发布页可展开查看同一指纹。安卓只允许同一签名的包覆盖安装。
- **升级**：直接安装新版即可覆盖，登录信息和尚未上传的速记都会保留。Windows 卸载时默认也保留用户数据。应用内会比对线上版本，有新版时显示可关闭的提示。
- **浏览器扩展**：随手收藏网页、文字和图片，同步小红书、B 站、知乎、抖音的收藏，用个人 API 令牌写入。升级时解压覆盖原文件夹，再在扩展页点「重新加载」；扩展 ID 由 `manifest.json` 的 `key` 固定，设置会保留。详见 [`apps/clipper/README.md`](apps/clipper/README.md)。

### 安卓系统分享

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.zh-dark.svg">
  <img alt="时序：其他 App 经安卓系统分享到 ShareReceiver 插件，冷启动排队、运行中推事件，Web #/share 页确认后 POST /share 并上传附件，服务端入收件箱后异步补全（SSRF 防护）" src="docs/diagrams/share-sequence.zh.svg">
</picture>

分享来的内容先存在本机，经过登录页也不会丢；保存时每条分享带固定的 `client_id`，重试不会重复创建。构建、桥接细节和真机测试清单见 [`apps/mobile/README.md`](apps/mobile/README.md)。

## agent 接入

`packages/agent` 提供 `note` 命令行和 `note-mcp`（stdio MCP 服务），只能读写令牌所属账号的笔记。完整说明见 [`docs/AGENTS-INTEGRATION.md`](docs/AGENTS-INTEGRATION.md)。

1. **创建令牌**：登录网页，打开「设置 → API 令牌」新建。令牌只显示这一次。

   | 用途 | scope |
   |---|---|
   | Claude Code / Codex 日常检索与登记（推荐） | `read,usage` |
   | 需要 agent 代记速记、上传或转存文件 | `read,usage,write`，注册 MCP 时另加 `NOTE_MCP_WRITE=1` |
   | 只读脚本 | `read` |

2. **安装并保存令牌**：

   ```bash
   cd packages/agent
   npm ci
   npm link             # 全局提供 note、note-mcp 两个命令
   note login           # 先问服务地址（回车用默认值），再读令牌（输入不回显）
   note status
   ```

   令牌写在 `~/.config/note/config.json`（权限 600），不能作为命令行参数传入；环境变量 `NOTE_BASE_URL`、`NOTE_TOKEN` 优先于配置文件。

3. **注册 MCP**（不在注册命令里写令牌，`note-mcp` 自己读配置文件）：

   ```bash
   claude mcp add -s user note -- note-mcp
   codex mcp add note -- note-mcp
   ```

4. **命令行用法**：

   ```bash
   note search "KV Cache" --tag topic:kv-cache --limit 10 --json
   note get <id> --md
   note usage <id> --project blog --ref docs/ai/kv-cache.md
   note files ls 资料 && note files put 报告.pdf --to 资料/2026 && note files get <id>
   ```

MCP 工具：`search_notes`、`get_note`、`list_spaces`、`list_tree`、`list_inbox`、`list_recent`、`list_tags`、`record_usage`、`export_markdown`，文件的 `list_files`、`get_file`、`download_file`，以及需要显式开启的 `create_space`、`create_knowledge_folder`、`save_knowledge`、`create_memo`、`upload_file`、`import_file_url`、`create_folder`。

## 部署

### 用容器自建（推荐给新部署）

```bash
git clone https://github.com/walt7870/note.git && cd note
mkdir -p data && sudo chown 10001:10001 data   # Linux 需要；Docker Desktop 可省略
docker compose up -d --build                 # 打开 http://127.0.0.1:18940/
docker compose exec -it note note-server user create --email you@example.com --admin
```

数据都在映射的 `./data` 目录（数据库、图片、文件、密钥箱密钥），镜像以非 root 用户、只读根文件系统运行。配置、反代、S3、备份与升级见 [`deploy/docker.md`](deploy/docker.md)。

### systemd 部署（本项目线上的方式）

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.zh-dark.svg">
  <img alt="部署：本机构建 Web 与 musl 静态二进制，上传到 /opt/note/releases 并切换 current；systemd 运行 note 服务（127.0.0.1:18940），openresty 443 /note/ 反代，经本机 PMail 发邮件；数据在 /var/lib/note（含发布页与安装包 downloads/），安装包另发 GitHub Releases；每日备份保留 14 天" src="docs/diagrams/deployment.zh.svg">
</picture>

二进制在本机用 `cargo zigbuild` 交叉编译为 musl 静态链接，服务器上不需要 Rust、Node 或 docker。完整步骤、迁移、回滚和账号管理命令见 [`deploy/README.md`](deploy/README.md)，关键步骤如下：

1. 本机准备：`brew install zig`、`cargo install cargo-zigbuild`、`rustup target add x86_64-unknown-linux-musl`。
2. 服务器上建 `/opt/note/releases`、`/etc/note`，参考 [`deploy/note.env.example`](deploy/note.env.example) 写 `/etc/note/note.env`（权限 600），在 openresty 的站点配置里 include [`deploy/openresty-location.conf`](deploy/openresty-location.conf)。
3. 本机执行部署脚本。它会构建 Web、交叉编译、上传、安装 systemd 单元、切换前在线备份数据库，健康检查失败时自动回滚：

   ```bash
   deploy/deploy.sh                                # ssh 前缀取 NOTE_SSH，可写在 deploy/local.env（参考 deploy/local.env.example）
   deploy/deploy.sh "ssh <user>@<部署主机>"         # 临时指定其他服务器
   ```

4. 创建或重置管理员。必须在**本机终端窗口**里运行（不能用管道或 Claude Code 的 `!` 前缀，脚本会拒绝），密码只经 ssh 标准输入传到服务器：

   ```bash
   deploy/set-password.sh you@example.com
   ```

5. 发信（可选）：服务器上的 PMail 提供 SMTP（127.0.0.1:587 STARTTLS 或 465 TLS）。SMTP 密码单独写进 `/etc/note/smtp-pass`（`root:note`，640），`note.env` 里用 `NOTE_SMTP_PASS_FILE` 指向它，不要把密码写进 `note.env`。不配发信也能用：管理员手动标记邮箱已验证、代为重置密码。
6. 安装每日备份：[`deploy/note-backup.cron`](deploy/note-backup.cron) 放到 `/etc/cron.d/note-backup`，备份保留 14 天。附件目录需要另行同步。

检查：`curl -s https://www.niuwancheng.cn/note/api/v1/health` 应返回 `{"ok":true,...}`。

## 发布客户端

独立插件更新可单独递增 `apps/clipper/manifest.json` 的第四段，发布时更新下载清单中的 `extension.version` 和 ZIP。整套客户端版本号在仓库根的 [`release.json`](release.json) 里改：`version` 是各端的版本号，`android_version_code` 是安卓 versionCode（每次发布都要增大），`notes` 是更新说明。安卓 `build.gradle`、Windows 构建脚本和 Web 都从这里读取，不要在别处手改版本号。

```bash
# 构建并校验，产物在 dist-release/（不上传）
scripts/release-clients.sh
# 同时交叉编译 Windows 安装包
scripts/release-clients.sh --build-windows
# 上传到发布页并原子切换，再建 GitHub release（标签 v<版本>）
scripts/release-clients.sh --upload --github
# 不重新构建，只重新上传
scripts/release-clients.sh --upload --skip-build
```

- 安卓签名密钥在仓库外的 `~/.config/note/android/`，由 `scripts/android-keystore.sh` 生成（已存在时绝不覆盖）。**这个目录必须备份**：密钥丢了，用户只能卸载重装，卸载会清掉手机里还没上传的速记。
- 脚本会打包浏览器扩展（`apps/clipper/pack.sh`，`--skip-build` 时用已有 zip，没有 zip 就警告并跳过），核对 zip 内版本；APK 的证书指纹与上次发布一致、versionCode 大于线上版本、同一版本号不换包（扩展 zip 也一样）；`--github` 要求发布相关目录没有未提交的改动。
- 发布页保留全部历史版本的安装包和扩展 zip，更新日志里逐版可下载。细节见 [`apps/download/README.md`](apps/download/README.md) 和 `scripts/release-clients.sh` 开头的注释。

## 仓库结构

| 目录 | 内容 |
|---|---|
| `apps/server` | 服务端：Rust（axum + rusqlite / FTS5），交叉编译为静态二进制 |
| `apps/web` | Web 交互层（React + Vite + TipTap），各端共用 |
| `apps/mobile` | 安卓壳（Capacitor），原生插件 `ShareReceiver`（接收分享）、`FileShare`（发送文件）、`AppUpdate`（应用内更新） |
| `apps/desktop` | Windows 客户端（Tauri 2，NSIS 安装包） |
| `apps/clipper` | 浏览器扩展「笔记剪藏」（Chrome / Edge，MV3） |
| `apps/download` | 官网（`/note/site/`）与下载页生成器 |
| `packages/agent` | 接口客户端、`note` CLI、`note-mcp` |
| `packages/theme` | 主题模板：预设、校验、三层叠加、对比度检查、CSS 变量 |
| `deploy` | 部署脚本、systemd 单元、openresty 配置、备份 |
| `scripts` | 客户端发布、安卓签名密钥 |
| `docs` | 规划、接口约定、agent 接入、界面样稿、图示 |

## 文档索引

| 文档 | 内容 |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 整体架构：部件、数据模型、内容入口、自动更新、部署、安全边界、关键决定 |
| [`docs/PLAN.md`](docs/PLAN.md) | 规划与已定事项 |
| [`docs/PLAN-requirements.md`](docs/PLAN-requirements.md) | 需求与团队分享的范围和取舍 |
| [`docs/PLAN-sharing-vault.md`](docs/PLAN-sharing-vault.md) | 通用分享、公开链接和密钥箱的范围和取舍 |
| [`docs/API.md`](docs/API.md) | 接口约定：笔记、分享、附件、桥接、主题模板、多用户与账号、文件、需求与团队、分享与密钥箱 |
| [`docs/AGENTS-INTEGRATION.md`](docs/AGENTS-INTEGRATION.md) | `note` CLI 与 `note-mcp` 的安装、令牌、注册与工具说明 |
| [`deploy/README.md`](deploy/README.md) | 部署、升级、发信、账号管理、备份与回滚 |
| [`deploy/docker.md`](deploy/docker.md) | 容器部署：数据目录、配置、反代、S3、备份与升级 |
| [`apps/server/README.md`](apps/server/README.md) | 服务端构建、环境变量、管理命令、实现说明 |
| [`apps/web/README.md`](apps/web/README.md) | Web 开发、模拟接口、实现要点、主题运行时 |
| [`apps/mobile/README.md`](apps/mobile/README.md) | 安卓壳构建、分享桥接、签名与发布、iOS 与鸿蒙规划 |
| [`apps/desktop/README.md`](apps/desktop/README.md) | Windows 客户端构建、安装器行为、签名现状 |
| [`apps/clipper/README.md`](apps/clipper/README.md) | 浏览器扩展的安装、升级、站点同步与开发 |
| [`apps/download/README.md`](apps/download/README.md) | 发布页与 `manifest.json` |
| [`packages/theme/README.md`](packages/theme/README.md) | 主题模板格式与叠加规则 |
| [`docs/design/README.md`](docs/design/README.md) | 三个界面风格方向的样稿 |
| [`docs/diagrams/README.md`](docs/diagrams/README.md) | 本页图示的来源与导出方法 |

## 安全与隐私

- **数据按用户隔离**：每个接口只能读写当前账号的数据，访问别人的资源一律返回 404；全文检索、附件签名地址同样按用户区分。
- **令牌**：API 令牌只在创建时显示一次，可随时在网页上吊销；本机只存在 `~/.config/note/config.json`（权限 600），不写进命令行参数、MCP 注册命令或任何仓库。账号停用后其令牌立即失效。
- **密码**：只经标准输入或终端提示输入，不出现在命令行参数和日志里。SMTP 密码放单独的文件，分类服务的密钥只从环境变量读取。
- **公开仓库不写入笔记原文**：笔记可能含受版权保护的原文。引用到公开仓库（如博客）时只提炼观点、改写并注明出处；`note-mcp` 初始化时会把这条规则告诉 agent。
- **导出不写进 git 仓库**：`export_markdown` 只写到 `~/.cache/note/export/` 或 `NOTE_EXPORT_DIRS` 显式允许的目录；`note export` 和 `export_markdown` 发现目标在任何 git 仓库（含子模块、worktree）里都会拒绝。
- **抓取**：来源补全不绕过登录或风控，DNS 解析后拒绝内网和回环地址，并逐跳校验重定向。

## 不可更改项

以下标识决定客户端的数据目录或安装身份，**发布后永远不能改**。改了之后，升级会读到一个新的空数据目录（丢失登录信息和尚未上传的离线速记），或者无法覆盖安装。

- **Android appId `cn.niuwancheng.note`**（`apps/mobile/capacitor.config.ts`、`apps/mobile/android/app/build.gradle`）：改了系统会当成另一个应用，无法覆盖安装，旧应用里的数据也带不过去。
- **Android 签名密钥**（仓库外的 `~/.config/note/android/release.jks`）：换了密钥，新包无法覆盖安装旧包，只能卸载重装。
- **浏览器扩展 `key`**（`apps/clipper/manifest.json`，扩展 ID `niofcpnikdohhfaajgecaicfcffhmjkg`）：删掉或换掉后扩展 ID 会变，升级时浏览器当成另一个扩展，服务地址、令牌和同步记录都要重新设置。
- **Tauri identifier `cn.niuwancheng.note`**（`apps/desktop/src-tauri/tauri.conf.json`）：决定 WebView2 数据目录，改了升级后会读到新的空目录。`build-windows.sh` 和 CI 在构建前会检查它。
- **Tauri `useHttpsScheme`**（`apps/desktop/src-tauri/src/lib.rs` 中的 `.use_https_scheme(true)`，页面来源 `https://tauri.localhost`）：改了页面来源会变，localStorage 和 IndexedDB 换到新的存储分区。
- **Windows 更新签名密钥**（仓库外的 `~/.config/note/updater/`，公钥写在 `tauri.conf.json`）：私钥丢失后无法再发布能被已安装客户端接受的更新，只能让用户手动重装；需要单独备份。

## 许可证

本项目以 [GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0-only）开源：可以自由使用、修改和分发；修改后若以网络服务的形式提供给他人使用，需要向这些用户公开修改后的源代码。

`apps/clipper/vendor/` 中的第三方库保留各自的许可证（见同目录的 `LICENSE-*.txt`）。
