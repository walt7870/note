# 接口约定（v1）

各端（服务端、Web、安卓壳、CLI/MCP）共同遵守本文件。改接口先改这里。

## 基本约定

- 线上地址：`https://www.niuwancheng.cn/note/`，接口前缀 `/note/api/v1`。服务端通过环境变量 `BASE_PATH=/note` 挂载，本地开发默认 `http://127.0.0.1:18940/note/api/v1`。
- 认证：`Authorization: Bearer <token>`。令牌分级（scope，逗号分隔，可组合）：
  - `read`：读取笔记、知识库、标签；
  - `usage`：登记「被哪个项目用过」；
  - `write`：新建、修改、删除、上传、分享接收；
  - `admin`：管理令牌和分类服务配置。
- Web 登录：`POST /auth/login {password}` → `{token, scopes}`，返回 `read,usage,write,admin` 级会话令牌（密码登录代表部署者本人；2026-12-07 起含 admin）（有效期 90 天）。密码在服务端以 scrypt 哈希保存在环境变量 `NOTE_PASSWORD_HASH`。
- 长期令牌：服务端命令 `note-server token create --name <名称> --scopes read,usage`生成，只显示一次；数据库只存 SHA-256。
- CORS：允许 `https://localhost`、`capacitor://localhost`、`http://localhost`、`http://localhost:5173`、`http://127.0.0.1:5173`、Tauri 桌面端的 `http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`，以及 `NOTE_CORS_ORIGINS` 中追加的来源。
- 时间统一为 ISO 8601 UTC 字符串；id 为 ULID 字符串。
- 错误：`{error: {code, message}}`，HTTP 状态码 400/401/403/404/409/413/501。

## 数据类型

```ts
type Kind = 'memo' | 'clip' | 'doc' | 'folder';      // folder 只用作文档树目录
type Status = 'inbox' | 'filed' | 'archived' | 'trash';
type Visibility = 'private' | 'blog-candidate';
type App = 'wechat' | 'xhs' | 'bilibili' | 'zhihu' | 'douyin' | 'weibo' | 'web' | 'manual' | 'agent' | 'import';

interface Source {
  app: App;
  url?: string | null;          // 展开短链后的最终地址
  original_url?: string | null; // 分享文本里的原始地址（短链）
  raw_payload?: string | null;  // 分享原文，原样保存
  meta?: { title?: string; description?: string; image?: string; author?: string; site?: string } | null;
  enrich_status: 'none' | 'pending' | 'done' | 'failed';
  device?: string | null;
}

interface NoteSummary {
  id: string; kind: Kind; title: string; excerpt: string;   // excerpt：正文前 160 字纯文本
  status: Status; visibility: Visibility; tags: string[];
  space_id: string | null; parent_id: string | null; sort_order: number;
  source_app: App | null; source_url: string | null;
  created_at: string; updated_at: string; version: number;
}

interface Note extends NoteSummary {
  body_md: string;
  source: Source | null;
  attachments: { id: string; url: string; mime: string; name: string; size: number }[];
  usages: { project: string; ref: string; by: string; at: string }[];
}

interface Space { id: string; name: string; description: string; icon: string | null; sort_order: number; note_count: number; created_at: string; updated_at: string }
interface TreeNode { id: string; title: string; kind: Kind; sort_order: number; children: TreeNode[] }
```

## 接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /health` | 无 | `{ok:true, version}` |
| `POST /auth/login` | 无 | `{password}` → `{token, scopes}`；失败 401，按 IP 限速 |
| `GET /notes` | read | 查询参数：`q`（全文）、`kind`、`status`（默认排除 trash）、`tag`（可重复，取交集）、`space_id`（`none` 表示未归入知识库）、`parent_id`、`app`、`since`（按 updated_at）、`limit`（默认 30，最大 100）、`cursor`。有 `q` 时按相关度排序，否则按 updated_at 倒序。返回 `{items: NoteSummary[], next_cursor: string \| null}`；有 `q` 时每项多一个 `snippet`（命中片段，用 `<mark>` 标记） |
| `POST /notes` | write | `{kind, title?, body_md?, tags?, status?（默认 inbox）, visibility?, space_id?, parent_id?, source?: {app, url?, raw_payload?, device?}, client_id?}`。`client_id` 用于离线补传幂等：同一 client_id 重复提交返回已有笔记（200），新建返回 201。title 为空时取正文首行（最多 60 字） |
| `GET /notes/:id` | read | `Note` |
| `PATCH /notes/:id` | write | 可改 `title, body_md, tags, status, visibility, kind`，必须带 `version`；版本不符返回 409 并带 `{error, current: Note}` |
| `DELETE /notes/:id` | write | 移到回收站（status=trash）；`?purge=1` 彻底删除 |
| `POST /notes/:id/move` | write | `{space_id: string\|null, parent_id: string\|null, sort_order?: number}`；有 space_id 且状态为 inbox 时自动改为 filed；禁止成环 |
| `POST /notes/:id/usage` | usage | `{project, ref, by}` → 201 |
| `POST /notes/:id/enrich` | write | 重新补全来源元数据（异步），返回 202 |
| `POST /notes/:id/classify` | write | 返回分类建议 `{suggestions: {space_id?, tags: string[], title?, reason}[]}`；未配置分类服务时返回 501 |
| `GET /spaces` | read | `Space[]` |
| `POST /spaces` | write | `{name, description?, icon?}` |
| `PATCH /spaces/:id` | write | `{name?, description?, icon?, sort_order?}` |
| `DELETE /spaces/:id` | write | 只能删除空知识库，否则 409 |
| `GET /spaces/:id/tree` | read | `TreeNode[]`，按 sort_order 排序 |
| `POST /spaces/:id/reorder` | write | `{parent_id: string\|null, ids: string[]}`：把 ids 依次设为该父节点（null 为根）下的第 1、2、3… 位，返回新的 `TreeNode[]`。只改 sort_order，不改 version、updated_at、status；ids 必须都是该父节点的直接子节点且不重复，否则 400 `invalid_reorder`；父节点不在该知识库 400 `invalid_parent`；知识库不存在 404。未列出的兄弟节点保持原 sort_order |
| `GET /tags` | read | `{name, count}[]` |
| `POST /share` | write | 分享接收入口：`{text?, subject?, url?, app?, device?, client_id?}`。服务端从文本中提取第一个链接，按域名识别来源 app（`mp.weixin.qq.com`→wechat，`xhslink.com`/`xiaohongshu.com`→xhs，`b23.tv`/`bilibili.com`→bilibili，`zhihu.com`→zhihu，`douyin.com`→douyin，`weibo.com`/`weibo.cn`→weibo，其他→web，无链接→manual），以 kind=clip（无链接时为 memo）进入收件箱，原文存入 raw_payload，异步补全。返回 201 `Note` |
| `POST /attachments` | write | multipart，字段 `file`，可带 `note_id`；只接受图片，单个最大 10 MB；按 SHA-256 去重。返回 `{id, url, mime, name, size}` |
| `GET /attachments/:id` | read 或签名 | 返回文件；`url` 字段自带短期签名参数 `?sig=`，方便 `<img>` 直接引用。正文里保存不带签名的路径 `/note/api/v1/attachments/<id>`（`GET /notes/:id` 原样返回），这种请求带 read 令牌即可访问；签名错误或过期且无令牌时 401 |
| `GET /classifier/providers` | admin | 已配置的分类服务（不返回密钥） |

## 分类服务接口（预留）

服务端定义 `Classifier` 接口，默认不启用。配置文件 `$NOTE_DATA_DIR/classifier.json`：

```json
{
  "default": "relay",
  "providers": [
    { "id": "relay", "type": "openai-compatible", "base_url": "https://example.com/v1", "api_key_env": "NOTE_LLM_RELAY_KEY", "model": "..." },
    { "id": "claude", "type": "anthropic", "api_key_env": "ANTHROPIC_API_KEY", "model": "..." },
    { "id": "gemini", "type": "gemini", "api_key_env": "GEMINI_API_KEY", "model": "..." }
  ]
}
```

`type` 支持 `openai`、`openai-compatible`（各类三方中转、DeepSeek、通义以外的兼容接口）、`anthropic`、`gemini`。密钥只从环境变量读取，不写进配置文件。分类结果只作为建议，不自动修改笔记。

## 安卓壳与 Web 的桥接

安卓壳注册 Capacitor 插件 `ShareReceiver`：

```ts
interface SharedItem { text?: string; subject?: string; files: { path: string; mime: string; name: string }[] }
interface ShareReceiverPlugin {
  getPending(): Promise<{ items: SharedItem[] }>;   // 冷启动时取出待处理分享，取出即清空
  addListener(event: 'shareReceived', cb: (item: SharedItem) => void): Promise<PluginListenerHandle>;
}
```

- `files[].path` 为应用缓存目录中的文件路径，Web 层用 `Capacitor.convertFileSrc(path)` 读取后上传到 `/attachments`。
- Web 收到分享后进入「分享接收」页 `#/share`，用户确认后调用 `POST /share`（图片随后上传并关联）。
- 浏览器（PWA）中没有该插件时，Web 层退化为手动粘贴。

## 实现补充（服务端 v1 实际行为，2026-12-06）

以下为早期 Node 版的实际行为，Rust 版完全沿用，这里只列各客户端需要知道的：

- 登录按 IP 限速，超出返回 429 并带 `Retry-After`；服务端未配置密码返回 501；登录响应多一个 `expires_at`。
- `admin` scope 包含其余全部权限。
- `/notes/:id/classify` 可带 `{provider}`，返回 `{provider, suggestions}`；上游失败返回 502。
- 附件 URL 形如 `?exp=…&sig=…`，有效期 7 天，每次读取笔记时重新签名，客户端不要长期缓存。
- `DELETE ?purge=1` 与 `DELETE /spaces/:id` 成功返回 204。
- 移动成环返回 400 `move_cycle`；move 请求体必须带 `space_id`。
- folder 默认 `filed`；`GET /notes` 会返回 folder，列表需要按 `kind` 过滤。
- 来源补全会覆盖系统生成的标题并让 `version` 加 1，客户端随后的 PATCH 可能收到 409，需要按字段合并重试。
- 检索同时索引中日韩单字和二元组，单字查询也能命中。

## 实现补充（Rust 服务端 apps/server，2026-12-07）

Rust 版与上面的行为完全兼容（同一数据库、同一密码哈希格式、同一环境变量），另外新增：

- `TreeNode` 带 `sort_order`；新增 `POST /spaces/:id/reorder`（见接口表）。
- 不带签名、带 Bearer 令牌（read）的附件请求可直接访问；签名 URL 只用于 `<img>` 直接加载。
- Web 新建笔记带 `space_id` 时显式传 `status=filed`；服务端不自动改状态（与 Node 版一致）。
- CORS 默认白名单增加 Tauri 桌面端来源（见基本约定）。
- 公开下载目录（客户端发布页）：`GET/HEAD {BASE_PATH}/download/*`，无需认证，文件来自 `$NOTE_DATA_DIR/downloads/`（不在 releases 里，重新部署不会冲掉）。
  - `/download` 301 到 `/download/`；`/download/` 与子目录 `.../` 返回该目录的 `index.html`；不列目录，目录不带结尾 `/` 时 404。
  - 缓存：`index.html`、`manifest.json` 及其他 `.html` 为 `no-cache`；文件名含版本号（如 `note-1.2.0.apk`）的安装包为 `public, max-age=31536000, immutable`；其余 `public, max-age=300`。
  - MIME：`.apk` → `application/vnd.android.package-archive`，`.exe` → `application/vnd.microsoft.portable-executable`，`.msi` → `application/x-msi`（另有 dmg/deb/rpm/AppImage/zip）。
  - 安装包带 `Content-Disposition: attachment; filename="<实际文件名>"; filename*=UTF-8''<中文名 URL 编码>`；中文名取同目录 `manifest.json` 里该文件的 `display_name`，读不到只发 ASCII 名。manifest 写法：`{"files":[{"file":"note-1.2.0.apk","display_name":"笔记 1.2.0.apk"}]}`（元素也可用 `filename`/`name`/`path`/`url` 匹配文件名，或以文件名为键的对象）。
  - 支持单段 Range：206 + `Content-Range`，超出范围 416；带 `Accept-Ranges: bytes`、`ETag`、`Last-Modified`，支持 `If-Range`。多段 Range 按整个文件返回 200。
  - 安全：拒绝 `..`、反斜杠、NUL、以 `.` 开头的隐藏文件；解析符号链接后必须仍在下载目录内；所有响应带 `X-Content-Type-Options: nosniff`。

## 主题模板（v1，2026-12-07）

界面样式由「主题模板」决定，三层叠加，后者覆盖前者：

1. **内置预设**（随 Web 发布，定义在 `packages/theme/presets/*.json`）：`crisp` 清爽（默认，A 方向 + 纸感阅读版心）、`paper` 纸感阅读、`soft` 柔和层次。
2. **站点模板**：部署方为整个站点设置，所有用户默认使用，登录页也会套用。
3. **个人模板**：用户自己的偏好，跨设备同步。

### 模板格式

只接受白名单字段，未知字段一律拒绝（400）。JSON 不超过 16 KB。

```jsonc
{
  "schema": 1,
  "id": "my-brand",                 // 小写字母、数字、连字符，1–40 字符
  "name": "我的品牌",                // 1–40 字
  "base": "crisp",                  // 继承的内置预设：crisp | paper | soft
  "colors": {                       // 只能覆盖下列键，值为 #rrggbb
    "light": { "accent": "#0b7363", "bg": "#ffffff", "panel": "#f7f8f9", "text": "#17191c" },
    "dark":  { "accent": "#3cc0a5" }
    // 允许的键：accent, accent_ink, on_accent, bg, panel, surface, line, text, text_2, text_3, selected, mark
  },
  "typography": {
    "ui_font": "system-sans",       // system-sans | system-serif | rounded
    "reading_font": "sans",         // sans | serif
    "reading_size": 16,             // 14–20（px）
    "reading_line_height": 1.8,     // 1.5–2.0
    "reading_width": 680            // 560–860（px）
  },
  "shape": { "radius": "default" }, // sharp | default | round
  "density": "comfortable"          // compact | comfortable
}
```

没有给出的值从 `base` 预设继承。客户端会从 `accent` 推导悬停色、浅底色；正文与强调色上文字的对比度低于 4.5:1 时，界面提示并拒绝保存。服务端只校验格式和范围，不计算对比度。

### 接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /theme` | 无 | `{site: Theme \| null, updated_at}`，公开，供登录页使用；不含任何个人信息 |
| `PUT /theme/site` | admin | 请求体为 Theme，校验后保存，返回保存后的 Theme |
| `DELETE /theme/site` | admin | 恢复为内置默认，返回 204 |
| `GET /prefs` | read | `{theme: Theme \| null, updated_at}`，个人偏好 |
| `PUT /prefs/theme` | write | 保存个人模板；请求体为 `null` 时清除 |

- 用密码登录的会话代表部署者本人，scope 为 `read,usage,write,admin`。给 agent 用的令牌仍然只开 `read,usage`。
- 运维命令：`note-server theme get`、`note-server theme set <文件>`（校验后写入站点模板）、`note-server theme reset`，用于批量部署或统一调整多个站点。

## 多用户与账号（v1，2026-12-07）

取代早期的「单人 + 部署密码」模式。用户已确认：**邮箱 + 密码登录，凭邀请码注册**，邮箱需验证，支持找回密码。

### 模型

- `users`：`id`、`email`（唯一，存小写）、`password_hash`（scrypt，格式同前）、`display_name`、`role`（`admin` | `member`）、`status`（`active` | `disabled`）、`email_verified_at`、`created_at`、`last_login_at`。
- 所有数据都归属用户：笔记、知识库、标签、附件、用途登记、个人模板、API 令牌，都有 `user_id`。**每个接口只能读写当前令牌所属用户的数据**，访问别人的资源一律返回 404（不暴露是否存在）。全文检索同样按用户隔离。
- 附件文件按内容哈希存放可以跨用户复用磁盘，但附件记录与签名 URL 按用户区分，用户只能拿到自己上传过的附件。
- 站点设置（注册方式、站点模板）由管理员管理，存在 settings 表。
- **从单人版迁移**：创建第一个管理员（`note-server user create --email <邮箱> --admin`，密码从标准输入读）时，把已有的、尚未归属任何人的数据和令牌全部归给他。`NOTE_PASSWORD_HASH` 不再使用，存在时启动日志提示已废弃。

### 公开接口（无需令牌）

| 方法与路径 | 说明 |
|---|---|
| `GET /auth/config` | `{registration: "invite" \| "open" \| "closed", site_name, mail_enabled}`，登录页据此显示注册入口 |
| `POST /auth/register` | `{email, password, invite_code, display_name?}`。邀请码有效、邮箱未被占用时建立未验证账号并发送验证邮件，返回 201 `{status: "verification_sent"}`。邮箱已被占用时同样返回 201 并给该邮箱发一封「有人尝试用你的邮箱注册」的提醒，不暴露账号是否存在。邀请码无效返回 400 `invalid_invite` |
| `POST /auth/verify-email` | `{token}` → 200；令牌一次性，24 小时有效 |
| `POST /auth/resend-verification` | `{email}` → 总是 200 |
| `POST /auth/login` | `{email, password}` → `{token, scopes, expires_at, user}`；邮箱未验证返回 403 `email_not_verified`；错误统一返回 401 `invalid_credentials`；按 IP 与按账号双重限速（429） |
| `POST /auth/forgot-password` | `{email}` → 总是 200；账号存在时发送重置链接（30 分钟有效、一次性） |
| `POST /auth/reset-password` | `{token, password}` → 200；成功后吊销该用户全部会话令牌 |

密码规则：至少 10 个字符，最多 128 个；不能与邮箱相同。

### 当前用户（会话或令牌）

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /me` | read | `{id, email, display_name, role, created_at}` |
| `PATCH /me` | write | `{display_name}` |
| `POST /me/password` | write | `{current_password, new_password}`；成功后吊销其他会话 |
| `POST /auth/logout` | 任意 | 吊销当前会话令牌，204 |
| `GET /me/tokens` | write | 自己的 API 令牌列表（不含令牌值） |
| `POST /me/tokens` | write | `{name, scopes}`，scopes 只能是 `read`、`usage`、`write` 的子集；令牌值只返回这一次 |
| `DELETE /me/tokens/:id` | write | 吊销 |

会话令牌的 scope：普通用户 `read,usage,write`，管理员另加 `admin`。

### 管理员

| 方法与路径 | 说明 |
|---|---|
| `GET /admin/invites` / `POST /admin/invites` | 创建 `{max_uses (1–100，默认 1), expires_in_days (1–90，默认 7), note?}` → `{id, code, invite_url, ...}`；邀请码 12 位，去掉易混字符 |
| `DELETE /admin/invites/:id` | 作废 |
| `GET /admin/users` | 用户列表（不含密码哈希） |
| `PATCH /admin/users/:id` | `{status?, role?}`；不能停用或降级最后一个管理员，也不能停用自己 |
| `GET /admin/settings` / `PUT /admin/settings` | `{registration: "invite" \| "open" \| "closed", site_name}` |

### 邮件

- SMTP 配置来自环境变量：`NOTE_SMTP_HOST`、`NOTE_SMTP_PORT`、`NOTE_SMTP_USER`、`NOTE_SMTP_PASS_FILE`（密码文件路径）、`NOTE_SMTP_FROM`、`NOTE_PUBLIC_URL`（邮件中链接的前缀，如 `https://www.niuwancheng.cn/note/`）。
- 链接形如 `<NOTE_PUBLIC_URL>#/verify?token=…`、`#/reset?token=…`、`#/register?invite=…`。
- 未配置 SMTP 时 `mail_enabled=false`：注册后由管理员在用户列表里手动标记已验证；找回密码不可用。开发环境可设 `NOTE_MAIL_LOG=1`，把邮件内容打印到日志而不发送。
- 邮件正文中文、纯文本加简单 HTML，不带追踪像素。
