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
- 语言：`message` 按请求头 `Accept-Language` 返回中文或英文（按 q 值取第一个 `zh*` / `en*`，都没有时为中文）；`code`、状态码与其余字段不随语言变化，客户端应按 `code` 判断。注册验证、重置密码等邮件按触发请求的语言发送。浏览器直接打开的服务端页面（如 `GET /auth/sso` 的失败页）先看 cookie `nwc_lang`（`zh` / `en`），再看 `Accept-Language`。服务端存库的文字（如文件转存失败原因 `error`）读出时按语言翻译。

## 数据类型

```ts
type Kind = 'memo' | 'clip' | 'doc' | 'folder';      // folder 只用作文档树目录
type Status = 'inbox' | 'filed' | 'archived' | 'trash';
type Visibility = 'private' | 'blog-candidate';
type App = 'wechat' | 'xhs' | 'bilibili' | 'zhihu' | 'douyin' | 'weibo' | 'youtube' | 'github' | 'juejin' | 'csdn' | 'sspai' | 'web' | 'manual' | 'agent' | 'import';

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
  recent_at: string; // 速记、文档的最近编写时间，或剪藏的收藏时间
  image_count: number;        // 附件总数（含无法预览的）
  images: { id: string; thumb_url: string; width: number | null; height: number | null }[];  // 前 3 张可显示的缩略图
}

interface Note extends NoteSummary {
  body_md: string;
  source: Source | null;
  attachments: Attachment[];  // 见下方「附件」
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
| `GET /notes` | read | 查询参数：`scope`（pending / materials / knowledge），`q`（全文）、`kind`（多个用逗号分隔）、`status`（默认排除 trash）、`tag`（可重复，取交集）、`space_id`（`none` 表示未归入知识库）、`parent_id`、`app`、`since`（按 updated_at）、`sort`、`limit`（默认 30，最大 100）、`cursor`。有 `q` 时按相关度排序，否则默认按 updated_at 倒序，`sort=recent` 按 recent_at、id 倒序。返回 `{items: NoteSummary[], next_cursor: string \| null}`；有 `q` 时每项多一个 `snippet`（命中片段，用 `<mark>` 标记） |
| `POST /knowledge` | read + write | 创建或增补主题文档，原子登记素材版本，见下文 |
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
| `GET /spaces/:id/images?cursor=&limit=` | read | 图库：该库未删除笔记里可显示的图片，新的在前。`{items: (Attachment & {note_id, note_title, created_at})[], next_cursor}`，limit 默认 60、最大 200 |
| `POST /spaces/:id/reorder` | write | `{parent_id: string\|null, ids: string[]}`：把 ids 依次设为该父节点（null 为根）下的第 1、2、3… 位，返回新的 `TreeNode[]`。只改 sort_order，不改 version、updated_at、status；ids 必须都是该父节点的直接子节点且不重复，否则 400 `invalid_reorder`；父节点不在该知识库 400 `invalid_parent`；知识库不存在 404。未列出的兄弟节点保持原 sort_order |
| `GET /tags` | read | `{name, count}[]` |
| `POST /share` | write | 分享接收入口：`{text?, subject?, url?, app?, device?, client_id?}`。服务端从文本中提取第一个链接，按域名识别来源 app（`mp.weixin.qq.com`→wechat，`xhslink.com`/`xiaohongshu.com`→xhs，`b23.tv`/`bilibili.com`→bilibili，`zhihu.com`→zhihu，`douyin.com`→douyin，`weibo.com`/`weibo.cn`→weibo，其他→web，无链接→manual），以 kind=clip（无链接时为 memo）进入收件箱，原文存入 raw_payload，异步补全。返回 201 `Note` |
| `POST /attachments` | write | multipart，字段 `file`，可带 `note_id`；只接受图片，单张最大 20 MB，每条笔记最多 50 张（409 `too_many_attachments`），超出图片空间 413 `quota_exceeded`；同一用户同一原图挂在同一笔记时返回已有记录。返回附件对象（见下） |
| `GET /attachments/:id` | read 或签名 | 返回对外显示的文件（已去掉定位）；`?v=thumb` 缩略图、`?v=preview` 预览图（没有时退回显示文件）；`?v=orig` 原图，只认令牌、不认签名，以附件形式下载。`url` 字段自带短期签名参数 `?sig=`，方便 `<img>` 直接引用。正文里保存不带签名的路径 `/note/api/v1/attachments/<id>`（`GET /notes/:id` 原样返回），这种请求带 read 令牌即可访问；签名错误或过期且无令牌时 401；`state` 不是 `ready` 的附件签名访问返回 404 |
| `GET /me/apps` | 登录会话 | 通过唯一的统一身份映射返回授权目录 `{state, apps}`。未配置返回 disabled，映射缺失或有歧义返回 unlinked |
| `GET /me/knowledge` | read | 仅本人笔记、关联附件和就绪文件。每页最多 200 项，按末项 id 传 after 取下一页。传 id 核对版本，加 content=1 读取正文及相对链接，文本文件取前 512 KiB。已删除或无权访问的条目返回空列表 |
| `GET /work/capabilities` | 登录会话 | `cloud` 取自服务端配置的 `NOTE_WORK_CONFIG_URL`（个人 Work 的 `/amphion-work/api/config`）。未配置或未启用为 false，读取失败为 null。仅 true 时可新建云端任务，用户权限及在线工作区由 Work 校验 |
| `POST /files/:id/work` | 登录会话 | 传 `{space_id?, task?, target?, note?}`，target 为 work、cloud 或 dsh（已配对的电脑），note 为 true 时以笔记正文（最多 128 KiB）代替文件。返回 `{job, download, content, receipt, expires}`，传 task 时另含一次性 code。下载与回传限 30 分钟，expires 为 Unix 秒 |
| `GET /work/jobs` | 登录会话 | 返回本人最近 100 条任务的来源、请求的执行位置、状态、结果 ID 和有效期。已领取只代表工作台取得任务。artifacts 从首轮结果笔记和后续完成轮次的正文提取，最多 12 条。配置 NOTE_FLOW_ARTIFACT_ORIGIN 或沿用 NOTE_FLOW_IM_ORIGIN 后识别该来源的 /#artifacts?id=art_… 详情链接，由 Flow 校验打开权限 |
| `POST /work/jobs/:id/resume` | 登录会话 | 本人恢复未领取的任务，核实原始会话、时限和资料版本 |
| `POST /work/jobs/:id/revoke` | 登录会话 | 撤销领取、下载与回传权限，保留已保存的结果 |
| `POST /work/claim` | 个人工作台 | 纯文本提交 code，校验 Origin、原登录会话及有效期，领取后失效。服务重启后可在有效期内接续，实际执行位置需在 Work 会话中确认 |
| `GET /work/state/:job` | 登录会话 | 返回本人的结果笔记 ID 或 null |
| `POST /me/meetings` | 登录会话 | action 为 start、exchange、list 或 read，代理会声纪要只读授权与纪要查询。令牌仅在页面内存保存 |
| `POST /work/result` | Bearer receipt | UTF-8 纯文本 Markdown，最多 512 KiB。服务端检查原会话与文件或笔记，按 job 幂等写入所选知识库或待整理。返回 `{saved:true}` |
| `GET /me/storage` | read | 自己的图片空间 `{used_bytes, count, quota_bytes, custom}`：按原图去重计算，缩略图、预览图不计 |
| `GET /classifier/providers` | admin | 已配置的分类服务（不返回密钥） |

### 个人应用目录部署

在与个人统一身份服务同机的 Linux 主机，将 `deploy/note-directory.py` 安装到 `/usr/local/lib/note/note-directory.py`，把同目录的 `note-directory.socket` 与 `note-directory@.service` 安装到 systemd 并启用 socket。Note 服务配置 `NOTE_DIRECTORY_SOCKET=/run/note-directory.sock`。套接字仅允许 note 用户访问。独立进程从身份服务配置读取内部授权，按统一身份查询获准访问的应用。客户端只收到目录数据。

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
interface SharedItem {
  text?: string; subject?: string;
  files: { path: string; mime: string; name: string; size?: number }[];   // size 0.5.0 起
  skipped?: { name: string; reason: 'too_large' | 'unreadable' | 'too_many' }[];   // 0.5.0 起：没收下的文件
  via?: 'drop' | 'select';   // 缺省为系统分享；drop = 分屏/小窗拖放进来；select = 选中文字后的「存到笔记」
}
interface ShareReceiverPlugin {
  getPending(): Promise<{ items: SharedItem[] }>;   // 冷启动时取出待处理分享，取出即清空
  release(o: { paths: string[] }): Promise<void>;   // 0.5.0 起：上传完后删掉缓存里的副本（只删 cache/shared 下的）
  addListener(event: 'shareReceived', cb: (item: SharedItem) => void): Promise<PluginListenerHandle>;
  addListener(event: 'shareReceiving', cb: (s: { active: boolean; count: number }) => void): Promise<PluginListenerHandle>;  // 0.5.0 起
  addListener(event: 'dropState', cb: (s: { active: boolean; over: boolean }) => void): Promise<PluginListenerHandle>;  // 0.3.0 起
}
```

- 三个入口走同一条投递路径：系统分享（`ACTION_SEND`/`SEND_MULTIPLE`）、选中文字菜单（`ACTION_PROCESS_TEXT`，只读，不回写来源应用）、拖放（WebView 的 `OnDragListener`，整个窗口都是落点，用 `Activity.requestDragAndDropPermissions` 读来源应用的 `content://`，复制完即释放）。
- 拖放只在两个应用同时可见（分屏、小窗）时可用；vivo「拖放直达」顶部的应用图标行是系统与合作方白名单，第三方应用无法加入。
- 0.4.0 及以前只收图片：单张 20 MB，最多 9 张，其他文件静默丢弃。
- 0.5.0 起收任意类型的文件，入口多了「用其他应用打开」（`ACTION_VIEW`，只接 `content://`）：单个最多 1 GB，一次最多 20 个，收不下的写进 `skipped`。复制大文件期间推送 `shareReceiving`，界面显示「正在接收文件…」。
- Web 的处理：有非图片文件时存进「文件」（选文件夹，交给上传队列，上传完调用 `release`）；只有图片时默认存成笔记，可切换为存到文件。
- `dropState` 用于显示「松手保存到笔记」覆盖层。

0.4.0 起还有 `AppUpdate` 插件（界面热更新 + APK 一键更新，实现与规则见 `apps/mobile/README.md`「应用内更新」）：

```ts
interface AppUpdateInfo { shell_api: number; apk_version_code: number; builtin_id: string | null; bundle_id: string | null; pending_id: string | null; trial: boolean }
interface AppUpdatePlugin {
  ready(): Promise<AppUpdateInfo>;    // 首屏渲染后必须调用；试用中的新界面包 20 秒内没确认会回滚
  info(): Promise<AppUpdateInfo>;
  checkBundle(): Promise<{ status: 'ready' | 'latest' | 'failed'; id?: string }>;
  applyNow(): Promise<void>;          // 立即切换到已下载的界面包（页面重新加载）
  installApk(o: { file: string; sha256: string; version_code: number }): Promise<void>;  // 失败 code：need_permission / not_newer / bad_package / network
  addListener(event: 'bundleReady', cb: (e: { id: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'apkProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
}
```

0.5.0 起（`shell_api` 3）还有 `FileShare` 插件，把「文件」里的文件发给微信等其他应用：

```ts
interface FileSharePlugin {
  shareFile(o: { url: string; name: string; mime: string }): Promise<void>;   // url 为下载地址的绝对 https 地址
  cancel(): Promise<void>;
  addListener(event: 'shareProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
}
```

- 壳下载到 `cache/share-out/<时间戳>/<原文件名>`（接收方显示磁盘上的文件名），用 FileProvider 地址发 `ACTION_SEND` 并打开系统分享面板，面板里不列出笔记自己。最大 2 GB，下载前检查手机剩余空间。
- `shareFile` resolve 只表示面板已打开，不代表对方已收到；用户取消时以 code `cancelled` 拒绝，其他失败为 `too_large` / `download_failed`，message 是可以直接显示的中文。
- 缓存不在打开面板后立即删除（接收方可能还在读）：下一次分享时清掉半小时前的，插件加载时清掉一天前的。
- Web 以 `Capacitor.isPluginAvailable('FileShare')` 判断是否显示「发送到…」，旧壳和浏览器里不显示，界面包的 `min_shell_api` 仍为 2。

- 界面包清单：`GET /note/app-update/bundle.json` → `{id, built_at, version, min_shell_api, file, size, sha256}`，zip 在同目录。每次部署生成。
- Windows 桌面壳（0.4.0 起）：Web 可调用 `invoke('update_status')`（已下载好的新版本号或 null）与 `invoke('install_update')`；版本信息来自 `/note/download/latest.json`（tauri-plugin-updater 格式）。

- `files[].path` 为应用缓存目录中的文件路径，Web 层用 `Capacitor.convertFileSrc(path)` 读取后上传到 `/attachments`。
- Web 收到分享后进入「分享接收」页 `#/share`，用户确认后调用 `POST /share`（图片随后上传并关联）。
- 浏览器（PWA）中没有该插件时，Web 层退化为手动粘贴。

## 实现补充（服务端 v1 实际行为，2026-12-06）

以下为早期 Node 版的实际行为，Rust 版完全沿用，这里只列各客户端需要知道的：

- 登录按 IP 限速，超出返回 429 并带 `Retry-After`；服务端未配置密码返回 501；登录响应多一个 `expires_at`。
- `admin` scope 包含其余全部权限。
- `/notes/:id/classify` 可带 `{provider}`，返回 `{provider, suggestions}`；上游失败返回 502。
- 附件 URL 形如 `?exp=…&sig=…`，有效期 7 天，每次读取笔记时重新签名，客户端不要长期缓存。
- 附件对象：`{id, url, mime, name, size, width, height, state, thumb_url, preview_url, original_mime}`。
  - `state`：`ready` 可显示；`original_only` 只有原图（HEIC/AVIF 而服务器没有转换器，或图片无法解析），签名地址不可用，界面显示「无法预览」并提供原图下载；`pending` 是升级前上传、正在后台补处理的旧图。
  - `mime`、`name` 指对外显示的文件（HEIC 转成 JPEG 后为 `image/jpeg`、扩展名 `.jpg`）；`original_mime` 是原图类型；`size` 是原图大小。
  - `width`、`height` 是按 EXIF 方向转正后的尺寸，无法解码时为 null。`thumb_url`（短边 360）与 `preview_url`（长边 1600）只在 `ready` 时有值，没有单独生成时等于 `url`。
- 上传的图片在服务端子进程里处理：对外显示的文件去掉 EXIF 里的 GPS 与 XMP（拍摄时间、方向等保留，像素数据不重新编码），原图另存且只有作者本人能下载。
- `DELETE ?purge=1` 与 `DELETE /spaces/:id` 成功返回 204。
- 移动成环返回 400 `move_cycle`；move 请求体必须带 `space_id`。
- folder 默认 `filed`；`GET /notes` 会返回 folder，列表需要按 `kind` 过滤。
- 「最近」使用 `sort=recent&kind=memo,doc,clip`。速记和文档从创建开始计时，标题或正文实际修改时更新，历史笔记用升级前的 updated_at 初始化。剪藏优先用同步的 collected_at，缺失时用创建时间。改标签、移动、归档和自动补全不改变排序。翻页时保持筛选和排序参数一致。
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

密码规则：至少 6 个字符，最多 128 个（2026-12-07 按用户要求从 10 位放宽，并取消「不能与邮箱相同」）。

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
| `GET /admin/users` | 用户列表（不含密码哈希），每项带 `storage` 图片空间 |
| `PATCH /admin/users/:id` | `{status?, role?, email_verified?, storage_quota_mb?}`；不能停用或降级最后一个管理员，也不能停用自己 |
| `GET /admin/settings` / `PUT /admin/settings` | `{registration: "invite" \| "open" \| "closed", site_name}` |

### 邮件

- SMTP 配置来自环境变量：`NOTE_SMTP_HOST`、`NOTE_SMTP_PORT`、`NOTE_SMTP_USER`、`NOTE_SMTP_PASS_FILE`（密码文件路径）、`NOTE_SMTP_FROM`、`NOTE_PUBLIC_URL`（邮件中链接的前缀，如 `https://www.niuwancheng.cn/note/`）。
- 链接形如 `<NOTE_PUBLIC_URL>#/verify?token=…`、`#/reset?token=…`、`#/register?invite=…`。
- 未配置 SMTP 时 `mail_enabled=false`：注册后由管理员在用户列表里手动标记已验证；找回密码不可用。开发环境可设 `NOTE_MAIL_LOG=1`，把邮件内容打印到日志而不发送。
- 邮件正文中文、纯文本加简单 HTML，不带追踪像素。

### 实现补充（Rust 服务端 apps/server，2026-12-07）

以下是约定之外的实现细节，以及与上面约定有出入的地方。

**数据与迁移**

- 数据库结构 v3：新增 `users`、`invites`、`email_tokens`（只存 SHA-256）、`user_settings`（个人模板 `prefs.*` 改存这里，按用户）；`spaces`、`notes`、`note_tags`、`usages`、`attachments`、`tokens` 加 `user_id`。`notes` 重建一次以把 `client_id` 的唯一约束改为 `(user_id, client_id)`，`seq` 原样保留，全文索引不用重建。升级后旧数据全部无主（`user_id` 为空），旧令牌在被认领前无效。
- 第一个管理员（数据库里还没有任何管理员时用 `user create --admin` 创建的那个）认领全部无主数据、令牌和个人模板，并打印各类数量；之后再建管理员不会认领。旧二进制拒绝打开 v3 数据库，回滚需要恢复升级前的备份（`deploy.sh` 切换前自动备份）。

**隔离**

- 每条 SQL 都带 `user_id` 条件：列表与全文检索、详情、修改、移动（成环检查与子树更新）、回收站、彻底删除、知识库与树、排序、标签、使用登记、分享的 `client_id` 幂等、附件上传/去重/下载、来源补全与分类触发、个人模板、小红书导入。
- 与约定的一处差别：资源 id 出现在**路径**里时，别人的资源返回 404；出现在**请求体**里时（`space_id`、`parent_id`、reorder 的 `ids`），别人的 id 与不存在的 id 一样返回 400（`invalid_space`、`invalid_parent`、`invalid_reorder`），同样不暴露是否存在。
- 附件签名改为对 `用户 id.附件 id.过期时间` 做 HMAC，升级前签发的附件 URL 失效（每次读笔记都会重新签名，客户端不受影响）。磁盘文件按内容哈希跨用户共用；彻底删除时只在没有任何用户的记录引用该哈希时才删文件。
- 管理员的会话只多 `admin` 接口，读不到其他用户的笔记。

**账号与安全**

- 限速（进程内存，重启清零）：登录按 IP 10 分钟 10 次失败、按邮箱 15 分钟 10 次失败（不存在的邮箱同样计数），超出返回 429 与 `Retry-After`；注册、验证、重发、找回、重置这些公开接口按 IP 每小时 30 次；每个收件人每小时最多 5 封邮件（超出的静默丢弃，接口照常返回）。
- 账号不存在时登录也做一次同参数的 scrypt（与真实校验共用同一个并发闸门），响应时间与密码错误一致。密码错误（含账号不存在）一律 401 `invalid_credentials`；只有密码正确后才返回 403 `account_disabled`（已停用）或 403 `email_not_verified`（未验证），所以这两个错误码不能用来探测账号是否存在。
- 注册时邀请码在事务里用条件 UPDATE 原子计数；**邮箱已存在时邀请码同样计一次**，避免用剩余次数探测账号。`open` 模式忽略邀请码；`closed` 模式返回 403 `registration_closed`。邀请码输入不区分大小写，忽略空格和连字符。
- 邮箱一律 trim + 小写后存储和比较，格式不对返回 400 `invalid_email`；密码不合规返回 400 `invalid_password`。
- 验证与重置令牌：32 字节随机数，库里只存 SHA-256，一次性；重发验证、再次申请重置时，同类旧令牌作废。验证 24 小时、重置 30 分钟有效；过期返回 400 `token_expired`，不存在、已使用、已被新令牌取代返回 400 `invalid_token`（令牌是 32 字节随机数，区分两者不泄露账号信息）。重置成功同时把邮箱标记为已验证（能收到重置邮件即证明邮箱有效）。
- 吊销规则：重置密码吊销该用户全部会话；`POST /me/password` 吊销除当前会话外的全部会话；当前密码错误返回 403 `wrong_password`。API 令牌在这两种情况下都保留。
- 停用用户：其全部令牌（含 API 令牌）立即失效，会话同时被吊销；重新启用后 API 令牌恢复，需要重新登录网页。降级为 member 后，旧会话里的 `admin` scope 立即不再生效（令牌校验时按当前角色裁剪）。
- `POST /auth/logout` 吊销请求所带的令牌（无论会话还是 API 令牌），204；`GET /me` 需要 `read`，所以只有 `usage` 的令牌读不到 `/me`。
- 个人 API 令牌每人最多 50 个（409 `too_many_tokens`），scope 越界返回 400 `invalid_scope`；新令牌的 scope 也不能超过发起请求的令牌（网页会话有 read、usage、write，不受影响）。会话令牌不出现在 `GET /me/tokens`。
- `display_name` 最多 50 字，`site_name` 1–40 字。
- 个人偏好（`GET /prefs`、`PUT /prefs/theme`）按用户存储，互不可见；站点模板（`/theme/site`）全站共用，仅管理员可改。

**错误码**（响应体 `{error: {code, message}}`）

| code | HTTP | 场景 |
|---|---|---|
| `invalid_credentials` | 401 | 登录邮箱或密码错误（含账号不存在） |
| `account_disabled` | 403 | 登录密码正确但账号已停用 |
| `email_not_verified` | 403 | 登录密码正确但邮箱未验证 |
| `rate_limited` | 429 | 登录、公开接口限速，带 `Retry-After` |
| `registration_closed` | 403 | 注册方式为 `closed` |
| `invalid_invite` | 400 | 邀请码缺失、错误、过期、已作废或已用完 |
| `invalid_email` | 400 | 邮箱格式不对 |
| `invalid_password` | 400 | 新密码不符合规则（注册、重置、修改） |
| `wrong_password` | 403 | `POST /me/password` 当前密码错误 |
| `token_expired` | 400 | 验证或重置链接已过期 |
| `invalid_token` | 400 | 验证或重置链接无效、已使用或已被取代 |
| `mail_disabled` | 501 | 未启用发信时找回密码 |
| `invalid_scope`、`too_many_tokens` | 400、409 | 个人令牌 scope 越界、超过 50 个 |
| `last_admin` | 409 | 降级或停用最后一个可用管理员 |
| `cannot_disable_self` | 400 | 管理员停用自己 |
| `unauthorized` | 401 | 缺少、无效、过期、已吊销的访问令牌，或令牌所属账号已停用（不区分原因） |

**管理员接口**

- `GET /admin/users` 每项：`id, email, display_name, role, status, email_verified, email_verified_at, created_at, last_login_at, storage`；`storage` 为 `{used_bytes, count, quota_bytes, custom}`。
- `PATCH /admin/users/:id` 另接受 `email_verified: true|false`（未配发信时手动验证），以及 `storage_quota_mb`：1–1048576 的整数为单独设置该用户的图片空间，`null` 恢复默认（`NOTE_STORAGE_QUOTA_MB`，默认 2048）。错误码：停用自己 400 `cannot_disable_self`，降级或停用最后一个可用管理员 409 `last_admin`。
- 邀请：`{id, code, invite_url, max_uses, used_count, expires_at, note, created_by, created_at, revoked_at, status, used_by}`，`status` 为 `active | used_up | expired | revoked`，`used_by` 为 `[{email, at}]`（按时间先后，只记录实际新建的账号；用已存在的邮箱注册时 `used_count` 照样加一但不出现在 `used_by` 里，所以两者可能不相等）；参数越界 400。
- 令牌列表（`GET /me/tokens`）每项：`{id, name, scopes, kind, created_at, expires_at, last_used_at}`；`last_used_at` 最多每分钟更新一次，从未使用为 `null`。

**邮件**

- 额外的环境变量：`NOTE_SMTP_TLS`（`starttls` | `tls` | `none`，465 端口默认 `tls`，其余默认 `starttls`；`none` 只用于本机回环）、`NOTE_SMTP_TLS_NAME`（用 IP 连接时校验证书的域名）、`NOTE_SMTP_TLS_INSECURE=1`（不校验证书）。密码文件读不到时服务拒绝启动。
- 后台异步发送，失败只写日志，不影响接口响应。`NOTE_MAIL_LOG=1` 时 `mail_enabled` 也为 `true`（邮件打印到日志）。
- 未启用发信时 `POST /auth/forgot-password` 返回 501 `mail_disabled`（其余情况总是 200）；注册照常，用户由管理员验证。
- 未设置 `NOTE_PUBLIC_URL` 时，链接退化为 `BASE_PATH/#/verify?...` 这样的相对路径，启动日志会提示。

**命令行**（`note-server <命令>`，以服务用户运行，数据目录取 `NOTE_DATA_DIR`）

- `user create --email <邮箱> [--admin] [--name <显示名>]`（密码从标准输入读取，终端里提示输入两次；命令行建的账号直接视为已验证）、`user set-password <邮箱>`（账号不存在退出码 3）、`user list`、`user set-role <邮箱> admin|member`、`user disable|enable|verify <邮箱>`；
- `invite create [--max-uses N] [--days N] [--note 文字]`、`invite list`、`invite revoke <id>`；
- `settings get`、`settings set registration invite|open|closed`、`settings set site-name <名称>`；
- `token create --user <邮箱> --name <名称> --scopes <...>`（`admin` 只能发给管理员）、`import-xhs <文件> --user <邮箱>`；
- `password hash` 已移除。

## 浏览器扩展「笔记剪藏」与站点收藏同步（v1，2026-12-07）

扩展在 `apps/clipper/`，说明见该目录的 README。服务端只接收扩展整理好的字段：**不经手任何站点的 Cookie，也不去小红书等站点抓取**。

### 来源 app 新取值

`App` 增加 `youtube`、`github`、`juejin`、`csdn`、`sspai`（`douyin`、`weibo` 原已存在）。`/share` 与 `PUT /notes/:id/source` 按域名识别：`youtube.com`/`youtu.be`→youtube，`github.com`→github，`juejin.cn`→juejin，`csdn.net`→csdn，`sspai.com`→sspai，`iesdouyin.com`→douyin。补全照常按链接抓取 Open Graph。Web 端如果没有这些值的显示名，会直接显示英文取值。

### 主题知识与素材

`GET /notes` 可把 `scope` 和 `q`、`space_id`、`tag` 等组合使用，沿用原分页与排序。

- `knowledge` 只查已归入知识库的 filed 文档，含手写文档。
- `materials` 查剪藏、速记和处于收件箱的文档。原来的平台知识库中的剪藏也可查。
- `pending` 查上述素材中处于 inbox 或 filed 且当前版本未被任何有效知识文档采用的条目。网页收件箱额外限定 `status=inbox`。素材的版本因任何编辑改变时会重新出现。已归档素材仍可检索。
- `GET /notes/:id` 有关联时附 `materials`（引用的素材）或 `used_in`（采用该素材的文档）。每项包括 `id, title, version, material_version, outdated`，其中 version 是关联项当前版本，material_version 是采用时的素材版本。隐藏回收站条目，彻底删除时级联移除对应关系。

`POST /knowledge` 要求 `title`（1–200 字符）、非空 `body_md`（全文）、`materials: [{id, version}]`（本次采用的 1–100 个不同素材），可选 `tags`。新建还需 `space_id`、`key`（同一用户下的幂等键，最多 120 字符），可选 `parent_id`。修订已有知识库文档时改传 `id` 与 `version`，保留旧引用，更新本次采用的素材版本，省略 tags 则保留标签。返回完整 Note，新建 201，重复提交相同新建请求或修订 200。文档或素材版本过期、同一 key 内容冲突返回 409。引用和文档在同一事务中写入，原始素材内容和状态不变。

### `POST /import/collection`（write）

扩展读出用户在某个站点的收藏后分批提交。

```jsonc
{
  "app": "xhs",                       // xhs | bilibili | zhihu | douyin
  "items": [{                         // 单次最多 200 条，超出 400
    "item_id": "64a1…",               // 站点内的作品 id；1–64 位字母、数字、_、-（xhs 也接受 note_id）
    "title": "…",                     // ≤ 500 字，可空
    "url": "https://www.xiaohongshu.com/explore/64a1…?xsec_token=…",
    "cover_url": "https://sns-webpic-qc.xhscdn.com/…",   // 可选
    "author": "…", "author_id": "…",  // 可选，≤ 100 字
    "albums": ["专辑名"],             // 可选：缺省表示这次没读专辑；[] 表示确认不在任何专辑
    "collected_at": "2026-12-01T08:00:00Z",  // 可选
    "description": "…",               // 可选，≤ 2000 字
    "duration": 125                   // 可选，秒
  }],
  "albums": [{"name": "专辑名", "item_ids": ["64a1…"]}]  // 可选，与 items[].albums 合并
}
```

返回 200：`{app, space_id, created, updated, matched_legacy, unchanged, legacy_remaining, conflicts: [{item_id, title, reason, message, note_id, candidates}], errors: [{index, item_id, code, message}]}`。

- 新素材统一进入收件箱，返回的 `space_id` 为 null。保留原始专辑信息，不再创建平台知识库、专辑目录和平台标签。
- **幂等键**：`client_id = <app>:n:<item_id>`，按用户唯一。只新增和更新，不删除。
- 再次同步保留已有条目的位置与标签。
- **来源**：`app`、`url`、`original_url` 为作品链接，`meta` 放 `title`、`image`（封面）、`author`、`author_id`、`site`、`description`、`duration`、`collected_at`、`item_id`、`albums`；`enrich_status` 直接是 `done`，不排队补全。
- **已有条目**：链接只补空（小红书链接里的 `xsec_token` 每次不同，不算更新）；meta 按站点更新；笔记标题为空时才补；正文为空、仍是导入模板、或仍是按旧 meta 生成的同步模板时才改写。没有任何变化时计入 `unchanged`，`version` 与 `updated_at` 不变。
- **正文模板**：`[在<站点>查看原文](<链接>)`，下面列作者（B 站为「UP 主」）、时长、专辑或收藏夹，简介作为引用。
- **校验**（单条不合格放进 `errors`，其余照常处理）：链接必须是 https、白名单域名，路径必须是作品页且路径里的 id 等于 `item_id`，保留查询参数、去掉 `#`；封面必须是 https 且域名属于该站点图床（按域名层级匹配）。

| app | 作品链接 | item_id | 封面域名 |
|---|---|---|---|
| xhs | `www.xiaohongshu.com/explore/<id>`、`/discovery/item/<id>` | 笔记 id | `xhscdn.com` |
| bilibili | `www.bilibili.com` 或 `m.bilibili.com` 的 `/video/<BV…/av…>`、`/audio/au<n>`、`/bangumi/play/<ep/ss…>` | 同路径里的 id | `hdslb.com`、`biliimg.com` |
| zhihu | `www.zhihu.com/question/<q>/answer/<a>`、`/answer/<a>`、`/zvideo/<n>`、`/pin/<n>`、`/question/<q>`；`zhuanlan.zhihu.com/p/<n>` | `answer_<a>`、`zvideo_<n>`、`pin_<n>`、`question_<q>`、`article_<n>` | `zhimg.com` |
| douyin | `www.douyin.com/video/<id>`、`/note/<id>` | aweme_id | `douyinpic.com`、`douyincdn.com`、`douyinstatic.com` |

- **errors 的 code**：`invalid_item`、`invalid_item_id`、`invalid_url`、`invalid_cover`、`invalid_field`、`duplicate_item`（同一批重复，忽略后一条）。
- **结构错误返回 400**：请求体不是对象、`app` 不支持、`items` 不是数组或超过 200 条、`albums` 格式不对。

#### 小红书旧数据（`import-xhs` 导入的条目）

第一次遇到某条收藏（还没有 `xhs:n:<id>`）时，按「同一用户、来源为小红书的剪藏、`client_id` 为 `xhs:<数字>`、标题 trim 后完全一致」查找旧条目：

- **对上一条**：在原笔记上补链接、封面、作者，`client_id` 改成 `xhs:n:<笔记 id>`，旧编号记进 `meta.legacy_id`。清掉 `raw_payload`（md 原始行），让卡片显示成链接卡片。正文如果和导入模板逐字一致（按生成函数重算比对，编号须与旧 `client_id` 相同），改写成新模板，否则不动。目录和原有标签保留，`matched_legacy` 加一。
- **对上多条，或同一批里有多条收藏标题相同**：按新条目建，`conflicts` 里记 `reason: ambiguous_title`，`candidates` 为候选笔记 id。
- **没对上**：按新条目建；只要该知识库还有没对上的旧条目，就在 `conflicts` 里记一条 `reason: no_legacy_match`（属于正常情况，扩展里单独显示）。`legacy_remaining` 为还没对上的旧条目数。
- 改 `client_id` 而不另建映射表，理由是 `client_id` 本来就是幂等键，改成新格式后，以后的同步直接按它找到同一条笔记，不需要新表，也不涉及数据库迁移（旧版本程序仍能打开数据库）。代价是 `import-xhs` 原来靠 `xhs:<编号>` 判断是否已导入，现在它同时检查 `meta.legacy_id`，重跑同样跳过。

#### `note-server xhs-links <csv|json> --user <邮箱>`

按「标题 → 链接」给网页版看不到的收藏手动补链接。CSV 第一行是表头，必须有 `title`、`url`，可选 `cover_url`、`author`；JSON 为 `[{title, url, cover_url?, author?}]`。笔记 id 从链接里取，规则与上面相同，但**只更新已有条目，不新建**：对上多条或没有对上的列为「未处理」，格式不对的列为「格式错误」。

### `PUT /notes/:id/source`（write）

`{url}`：手动填写或修改笔记的来源链接，返回 `Note`。

- `url` 去掉首尾空白，只接受 http(s)，最多 4096 字符，否则 400 `invalid_url`。别人的笔记返回 404。不需要带 `version`。
- 同时覆盖 `url` 和 `original_url`；`app` 按 `/share` 的域名表重新识别（原来是 `import` 的也一样）；没有来源的笔记新建来源。
- 清掉旧 `meta`，只留 `url_by_user: true`；`enrich_status` 改为 `pending` 并排队补全；`version` 加 1，`updated_at` 更新。
- **用户填的链接优先**：之后的站点同步不改这条笔记的链接，meta 只补空字段（封面、作者等），专辑信息照常更新。
- **小红书旧导入条目**（`client_id` 为 `xhs:<数字>`）：正文仍与导入模板逐字一致时，改写成上面的新模板并清掉 `raw_payload`；`meta.legacy_id` 记下旧编号。链接是小红书笔记页时，`client_id` 同时改成 `xhs:n:<笔记 id>`（该键已被别的条目占用时不改），以后同步直接对上它。

### `POST /notes` 的来源元数据，与链接去重

- `source.meta` 可选，只收 `title`（≤ 500）、`description`（≤ 2000）、`image`（http(s)，≤ 2048）、`author`（≤ 200）、`site`（≤ 100）、`published_at`（时间，存为 ISO UTC），其他字段 400。带了 meta 的来源记 `meta.provided_by = "clipper"`，之后的补全只补缺的键，不覆盖扩展提交的值。
- **微信公众号文章链接规范化**：`mp.weixin.qq.com/s?…` 只保留 `__biz`、`mid`、`idx`、`sn`（兼容 `appmsgid`、`itemidx`、`sign`），按此顺序重排，去掉 `chksm`、`scene`、`sessionid` 等跟踪参数和 `#rd`；`/s/<token>` 短形式去掉全部参数。`/share` 与 `POST /notes` 把规范化后的链接存进 `source.url`（`original_url` 保留原样），补全得到的跳转地址同样规范化。
- **跨入口去重**：`/share` 与 `POST /notes` 新建前，若同一用户已有 `source.url` 等于该规范化链接、且不在回收站的笔记，直接返回它（200）。这样安卓分享进来的文章与扩展收藏的同一篇只有一条。两种形式（`__biz` 长链接与 `/s/<token>`）指向同一篇时，不抓取页面无法对应，仍算两条。其他网站的链接行为不变（扩展用规范化链接的哈希作 `client_id` 去重）。

### 附件

扩展转存图片、截图走现有的 `POST /attachments`（只收图片：jpeg、png、gif、webp、avif、heic、bmp；单张 20 MB；按 SHA-256 去重），先建笔记、再带 `note_id` 上传，最后把正文里的图片链接换成不带签名的 `/note/api/v1/attachments/<id>`。


## 文件（v1，2026-12-10）

「文件」是和笔记分开的网盘式存储：文件夹 + 任意类型的文件，支持上传本机文件和从链接转存。图片附件（`/attachments`）不受影响。

### 存储

- 存放位置由服务端配置决定：服务器本地（`<数据目录>/files/`，默认）或 S3 兼容存储（`NOTE_FILES_BACKEND=s3`）。每个文件记下自己存在哪里，切换配置后旧文件照常可读。
- 对象名由服务端生成（`u/<用户 id>/<文件 id>`），与用户填的文件名无关。
- 单个文件默认最大 1 GB（`NOTE_FILES_MAX_MB`），每人默认 5 GB（`NOTE_FILES_QUOTA_MB`，管理员可单独设置）；本地存储时磁盘空闲低于 `NOTE_FILES_MIN_FREE_MB`（默认 2048）就拒绝新文件。
- 同一文件夹内名称唯一；重名时自动改为 `名称 (2).ext`。

### 数据类型

```jsonc
// FileItem
{
  "id": "01M9…", "kind": "folder" | "file", "name": "报告.pdf", "parent_id": null,
  "created_at": "…", "updated_at": "…",
  // 以下只有文件才有
  "size": 1843200, "mime": "application/pdf", "status": "ready" | "importing" | "failed",
  "backend": "local" | "s3", "node": "home", "node_name": "家庭电脑", "source_url": "https://…" | null,
  "error": "对方返回 HTTP 404",                 // 仅 failed
  "progress": { "received": 1048576, "total": 3145728 | null },  // 仅 importing
  "download_url": "/note/api/v1/files/<id>/download?exp=…&sig=…", // 仅 ready，7 天有效，不需要令牌
  "inline_url": "…&inline=1",                    // 仅可在页面内预览的类型
  "preview": "image" | "pdf" | "text" | "audio" | "video" | null,
  "text": true                                   // 可用 /text 读取内容
}
// FilesUsage
{ "used_bytes": 0, "count": 0, "quota_bytes": 5368709120, "custom": false, "max_file_bytes": 1073741824, "backend": "local",
  "destinations": [{"id":"local"}, {"id":"home", "name":"家庭电脑"}] }
```

上传用查询参数 `node`，转存用 JSON 字段 `node`，值取当前账号 `destinations` 中的 ID。省略时写入第一项（服务端默认）。未知或无权限的位置返回 400。节点离线时写入失败，客户端重试时沿用原位置。文件夹与物理存储相互独立，移动和改名保留文件 ID 和存储位置。删除立即撤销文件访问，服务端在原节点重试清理对象。

### 接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /files?parent_id=` / `?path=资料/合同` / `?q=` | read | 列出文件夹内容（文件夹在前，按名称排序），或按名称搜索全部。返回 `{folder, path:[{id,name}], items, usage}`；路径不存在时 404 |
| `GET /files?view=&offset=&q=` | read | 跨文件夹浏览本人已就绪文件，排除需求附件。view 支持 recent（最近更新）、largest（大文件优先）、image、video、audio、document、other。可按名称过滤，offset 从 0 起，每页 100 条，more 表示有下一页 |
| `GET /files/usage` | read | 用量 `FilesUsage`，另含已就绪文件的 categories（category、count、bytes），需求附件单列 attachments |
| `GET /admin/storage` | admin | 已保存文件按后端统计数量与大小，返回默认存储、配额、文件上限、服务器数据盘可用空间和预留值 |
| `POST /files/folders {name, parent_id?}` | write | 新建文件夹，201 |
| `POST /files/upload?name=&parent_id=&node=` 或 `&folder=路径` | write | 请求体就是文件内容（不是 multipart），必须带 Content-Length（否则 411）。`folder` 路径不存在时逐级创建。201 返回 FileItem |
| `POST /files/import {url, node?, parent_id? \| folder?, name?}` | write | 服务器后台从链接下载，立即返回 202 和 `status: importing` 的记录；之后轮询 `GET /files/:id` 看 `progress`，完成变 `ready`，失败变 `failed` 并带 `error` |
| `GET /files/:id` | read | FileItem，另带 `path`（所在文件夹的路径） |
| `PATCH /files/:id {name?, parent_id?}` | write | 改名或移动（`parent_id: null` 移到根目录）；不能移进自己或子文件夹 |
| `DELETE /files/:id` | write | 删除；文件夹连同里面的全部内容。转存中的记录会先停止转存。204 |
| `GET /files/:id/download?exp=&sig=[&inline=1]` | 签名或 read | 下载。默认 `attachment`；`inline=1` 只对图片、PDF、音视频、文本生效（文本按 `text/plain` 返回）。HTML、SVG、JS、XML 一律按 `application/octet-stream` 下载。带 `nosniff`、`Referrer-Policy: no-referrer` 和 `sandbox` 的 CSP。本地存储支持单段 Range；S3 存储默认 302 到 10 分钟有效的预签名地址（`NOTE_S3_DOWNLOAD=proxy` 时由服务转发） |
| `GET /files/:id/text?max=` | read | 文本类文件的内容开头（`max` 字节，默认 200000，最多 1 MB），返回 `{id, name, mime, size, text, truncated}`；不是文本时 415 `not_text` |

类型按文件头判断，其次是扩展名，再次检查是否为 UTF-8 文本；不采用客户端声明的类型。

### 从链接转存

- 只允许 http/https 公网地址；每一跳重定向都重新检查，内网与保留地址返回 400 `blocked_url`。
- 文件名优先用 `name`，其次是对方的 Content-Disposition，再次是链接路径的最后一段。
- 全站同时最多 2 个转存，每人每小时最多 30 次；单个转存超时 `NOTE_FILES_IMPORT_TIMEOUT_MIN`（默认 30 分钟）。
- 服务重启时，还在进行中的转存记为失败（「服务重启，转存中断」），可在网页上重新转存。

### 错误码

| HTTP | code | 含义 |
|---|---|---|
| 400 | `blocked_url` | 链接指向内网或保留地址 |
| 409 | `not_ready` | 文件还在转存或已失败，不能下载 |
| 411 | `length_required` | 上传没有 Content-Length |
| 413 | `file_too_large` / `quota_exceeded` | 超过单个上限 / 超过空间 |
| 415 | `not_text` | `/text` 只支持文本 |
| 429 | `too_many_transfers` / `rate_limited` | 每人同时最多 4 个上传或转存 / 转存次数超限 |
| 502 | `storage_failed` | 写入存储失败 |
| 503 | `storage_unavailable` | 存储未配置好（例如 S3 缺少密钥） |
| 507 | `insufficient_storage` | 服务器磁盘空闲不足 |

### 管理员

`GET /admin/users` 的每个用户多一个 `files_storage`（与 `FilesUsage` 前四个字段相同）；`PATCH /admin/users/:id {files_quota_mb}` 设置单独的文件空间（1–16777216，`null` 恢复默认）。命令行 `note-server files check-s3` 按当前环境变量检查 S3 配置（写入、读取、删除一个探测对象）。

## 需求与团队（v1，2026-12-21）

「需求」是用户整理自己需求说明的地方：标题、Markdown 正文、状态、优先级和附件。作者可以把需求分享到自己所在的团队，或分享给同一团队里的某个人；读者只读，不能修改、删除或改分享。团队由用户自己创建，凭邀请码加入，与公司侧的组织架构无关。

### 可见规则

一条需求对某个用户可见，当且仅当满足其一：

1. 他是作者；
2. 需求分享到了某个团队，而**作者和他当前都在这个团队里**；
3. 需求直接分享给了他，而**作者和他当前至少同在一个团队**。

成员关系按读取时计算：作者或读者退出、被移出团队、团队解散后，对应的分享立即失效（作者视角里标为 `active: false`）；重新加入后恢复。看不到的需求一律返回 404。

### 数据类型

```jsonc
// RequirementSummary（列表）
{
  "id": "01M…", "title": "笔记批量导出为 PDF", "status": "draft" | "open" | "doing" | "done" | "closed",
  "priority": "low" | "normal" | "high" | "urgent", "version": 3,
  "owner": { "id": "…", "name": "林舟" }, "mine": true,
  "excerpt": "正文开头的纯文本", "attachment_count": 2,
  "shared": { "teams": 1, "users": 0, "links": 0 },  // 只有作者能看到；links 是有效的公开链接数
  "created_at": "…", "updated_at": "…"
}
// Requirement（详情）= 上面去掉 excerpt / attachment_count / shared，另加：
{
  "body": "Markdown 正文",
  "attachments": [FileItem…],                     // 见「文件」；没有 parent_id 和 backend
  "shares": { "teams": [{ "id", "name", "active" }], "users": [{ "id", "name", "active" }] },  // 只给作者
  "via": { "teams": [{ "id", "name" }], "direct": true }                                       // 只给读者：经由哪些团队、是否直接分享给自己
}
// Team
{ "id": "…", "name": "产品组", "role": "owner" | "member", "member_count": 3, "invite_code": "K7P2M9QXRT", "created_at": "…", "updated_at": "…" }
// invite_code 只有所有者能看到；GET /teams/:id 另带 members: [{ id, name, email, role, joined_at, active }]
```

附件的下载地址：作者 7 天有效，读者 24 小时有效（签名按作者身份生成，读者不需要访问作者的「文件」）。

### 需求接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /requirements?scope=mine\|shared\|all&team_id=&status=&q=&limit=&offset=` | read | 列表，按更新时间倒序。`team_id` 只看分享到该团队的（必须是成员）；`q` 在标题和正文里查找；`limit` 默认 50、最多 200。返回 `{items, next_offset}` |
| `POST /requirements {title, body?, status?, priority?}` | write | 新建，默认 `draft` / `normal`，只有自己可见。201 |
| `GET /requirements/:id` | read | 详情 |
| `PATCH /requirements/:id {title?, body?, status?, priority?, version?}` | write | 只有作者可以改（读者 403）。带 `version` 时做乐观并发：不一致返回 409 `version_conflict`，`current` 为最新内容 |
| `DELETE /requirements/:id` | write | 只有作者；连同附件一起删除。204 |
| `PUT /requirements/:id/shares {teams: [id], users: [id]}` | write | 整体替换分享目标。团队必须是自己所在的；个人必须和自己同在某个团队。返回 Requirement |
| `GET /requirements/share-targets` | read | 可分享的目标：`{teams: [{id,name}], users: [{id,name,email}]}`（只列同团队的人，不能借此查找全站用户）。与 `GET /shares/targets` 相同，保留给旧客户端 |
| `POST /files/upload?name=&req_id=` | write | 上传附件：同「文件」的上传，只是归到需求下（不出现在「文件」列表和搜索里，计入作者的文件空间）。每条需求最多 50 个附件，只能给自己的需求上传 |
| `GET /requirements/:id/attachments/:fid/text?max=` | read | 文本附件的内容开头，读者也可以用；不是文本时 415 |
| `DELETE /requirements/:id/attachments/:fid` | write | 只有作者。204 |

上限：标题 200 字、正文 200000 字、每条需求分享目标 100 个。

### 团队接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /teams` | read | 我所在的团队 |
| `POST /teams {name}` | write | 新建，创建者为所有者；每人最多加入 50 个团队。201 返回 TeamDetail |
| `GET /teams/:id` | read | 详情与成员；不是成员 404 |
| `PATCH /teams/:id {name}` | write | 改名，只有所有者 |
| `DELETE /teams/:id` | write | 解散，只有所有者；分享到该团队的记录一并删除，需求本身保留 |
| `POST /teams/:id/invite-code` | write | 重置邀请码，只有所有者；旧码立即失效 |
| `POST /teams/join {code}` | write | 凭邀请码加入（不区分大小写，忽略空格和连字符）。错码 404 `invalid_code`；每人一小时内输错 30 次后限流 429。每个团队最多 200 人 |
| `DELETE /teams/:id/members/:uid` | write | 所有者移出成员；成员传自己的 id 即退出。所有者不能退出，只能解散 |

## 分享与密钥箱（v1，2026-12-22）

范围和取舍见 [`PLAN-sharing-vault.md`](PLAN-sharing-vault.md)。分享逻辑对四类内容通用：需求 `req`、密钥条目 `vault`、笔记 `note`、文件 `file`。目标有三种：团队、同团队的人、公开链接。团队和个人的可见规则与「需求与团队」相同（按读取时的成员关系计算）；读者一律只读。

### 分享接口

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /shares/targets` | read | 可分享的团队和同团队的人，格式同 `/requirements/share-targets` |
| `GET /shares/:type/:id` | read | 只有作者。`{teams: [{id,name,active}], users: [...], links: [ShareLink], public_url_configured}` |
| `PUT /shares/:type/:id {teams: [id], users: [id]}` | write | 整体替换团队和个人目标，不影响公开链接 |
| `POST /shares/:type/:id/links {expires_in_hours?, max_views?, code?}` | write | 新建公开链接，201 返回 ShareLink（含完整地址）。`vault` 必须设有效期（1–720 小时）；其他类型可以不设或最长 365 天。`max_views` 1–10000；`code` 4–64 字符。每条内容最多 20 个链接 |
| `DELETE /shares/links/:id` | write | 撤销链接，立即失效 |
| `GET /shares/mine` | read | 我分享出去的内容：`{items: [{type,id,title,teams,users,links}]}` |
| `GET /shares/with-me?type=` | read | 别人分享给我的：`{items: [{type,id,title,owner,updated_at,via}]}` |
| `GET /shares/view/note/:id`、`GET /shares/view/file/:id` | read | 读者查看分享来的笔记或文件（只读字段；附件和下载地址为短期签名） |

```jsonc
// ShareLink
{ "id": "…", "token": "<令牌>", "url": "https://…/#/s/<令牌>", "state": "active" | "revoked" | "expired" | "used_up" | "locked",
  "expires_at": "…" | null, "max_views": 3 | null, "view_count": 1, "has_code": true, "created_at": "…" }
```

### 公开链接（无需登录）

链接地址为 `<NOTE_SHARE_URL>#/s/<令牌>`，令牌只出现在 `#` 后面，不进访问日志。服务端只存令牌的哈希，访问码用签名密钥做 HMAC 后保存。

| 方法与路径 | 说明 |
|---|---|
| `POST /public/share/peek {token}` | 概况，不计查看次数：`{type, owner_name, title, needs_code, expires_at, views_left}`；设了访问码时 `title` 为 null |
| `POST /public/share/open {token, code?}` | 取内容并计一次查看：`{type, content, expires_at, views_left}`。`vault` 的 `content` 含明文，并记入条目的访问记录 |

错误：缺访问码 401 `code_required`；访问码错 403 `code_wrong`（响应顶层带 `attempts_left`），错满 10 次后 410 `link_locked`；过期、次数用完、已撤销分别为 410 `link_expired` / `link_used_up` / `link_revoked`；令牌不存在 404。每个 IP 每小时最多 120 次。响应带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex`。

### 密钥箱

密码和备注用服务端密钥加密保存（XChaCha20-Poly1305，密钥文件见部署说明）；列表和详情只返回元信息，明文要单独调用 reveal。

```jsonc
// VaultItem
{ "id": "…", "kind": "login" | "api_key" | "other", "title": "…", "url": "…", "username": "…",
  "has_secret": true, "has_notes": false, "version": 2, "owner": { "id", "name" }, "mine": true,
  "shared": { "teams": 1, "users": 0, "links": 1 },  // 只给作者
  "via": { "teams": [...], "direct": false },          // 只给读者
  "created_at": "…", "updated_at": "…" }
```

| 方法与路径 | scope | 说明 |
|---|---|---|
| `GET /vault?scope=mine\|shared\|all&kind=&q=` | read | 列表，不含明文 |
| `POST /vault {kind, title, url?, username?, secret?, notes?}` | write | 新建。201 |
| `GET /vault/:id` | read | 详情，不含明文 |
| `PATCH /vault/:id {…, version?}` | write | 只有作者。`secret` / `notes` 不传表示不变，传 null 或空串表示清空；版本不一致 409 |
| `DELETE /vault/:id` | write | 只有作者；分享、公开链接和访问记录一并删除。204 |
| `POST /vault/:id/reveal` | secrets | 取明文 `{secret, notes}`，记入访问记录。网页会话可以直接调用；API 令牌必须单独勾选 `secrets`（`admin` 不包含它），否则 403 |
| `GET /vault/:id/access-log` | read | 只有作者：`{items: [{viewer: {id,name} \| null, via: "web" \| "token" \| "public", at}]}` |

`secrets` 令牌只能由网页会话或本身带 `secrets` 的令牌签发。上限：名称 200 字、网址 2000、用户名 500、密码 10000、备注 20000。
