# 接口约定（v1）

各端（服务端、Web、安卓壳、CLI/MCP）共同遵守本文件。改接口先改这里。

## 基本约定

- 线上地址：`https://www.niuwancheng.cn/note/`，接口前缀 `/note/api/v1`。服务端通过环境变量 `BASE_PATH=/note` 挂载，本地开发默认 `http://127.0.0.1:18940/note/api/v1`。
- 认证：`Authorization: Bearer <token>`。令牌分级（scope，逗号分隔，可组合）：
  - `read`：读取笔记、知识库、标签；
  - `usage`：登记「被哪个项目用过」；
  - `write`：新建、修改、删除、上传、分享接收；
  - `admin`：管理令牌和分类服务配置。
- Web 登录：`POST /auth/login {password}` → `{token, scopes}`，返回 `read,usage,write` 级会话令牌（有效期 90 天）。密码在服务端以 scrypt 哈希保存在环境变量 `NOTE_PASSWORD_HASH`。
- 长期令牌：服务端命令 `node src/admin.ts token create --name <名称> --scopes read,usage` 生成，只显示一次；数据库只存 SHA-256。
- CORS：允许 `https://localhost`、`capacitor://localhost`、`http://localhost`、`http://localhost:5173`、`http://127.0.0.1:5173` 以及 `NOTE_CORS_ORIGINS` 中追加的来源。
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
interface TreeNode { id: string; title: string; kind: Kind; children: TreeNode[] }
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
| `GET /tags` | read | `{name, count}[]` |
| `POST /share` | write | 分享接收入口：`{text?, subject?, url?, app?, device?, client_id?}`。服务端从文本中提取第一个链接，按域名识别来源 app（`mp.weixin.qq.com`→wechat，`xhslink.com`/`xiaohongshu.com`→xhs，`b23.tv`/`bilibili.com`→bilibili，`zhihu.com`→zhihu，`douyin.com`→douyin，`weibo.com`/`weibo.cn`→weibo，其他→web，无链接→manual），以 kind=clip（无链接时为 memo）进入收件箱，原文存入 raw_payload，异步补全。返回 201 `Note` |
| `POST /attachments` | write | multipart，字段 `file`，可带 `note_id`；只接受图片，单个最大 10 MB；按 SHA-256 去重。返回 `{id, url, mime, name, size}` |
| `GET /attachments/:id` | read 或签名 | 返回文件；`url` 字段自带短期签名参数 `?sig=`，方便 `<img>` 直接引用 |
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

完整差异清单见 `apps/server/README.md`，这里只列各客户端需要知道的：

- 登录按 IP 限速，超出返回 429 并带 `Retry-After`；服务端未配置密码返回 501；登录响应多一个 `expires_at`。
- `admin` scope 包含其余全部权限。
- `/notes/:id/classify` 可带 `{provider}`，返回 `{provider, suggestions}`；上游失败返回 502。
- 附件 URL 形如 `?exp=…&sig=…`，有效期 7 天，每次读取笔记时重新签名，客户端不要长期缓存。
- `DELETE ?purge=1` 与 `DELETE /spaces/:id` 成功返回 204。
- 移动成环返回 400 `move_cycle`；move 请求体必须带 `space_id`。
- folder 默认 `filed`；`GET /notes` 会返回 folder，列表需要按 `kind` 过滤。
- 来源补全会覆盖系统生成的标题并让 `version` 加 1，客户端随后的 PATCH 可能收到 409，需要按字段合并重试。
- 检索同时索引中日韩单字和二元组，单字查询也能命中。
