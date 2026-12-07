# note-server（Rust 版）

个人笔记服务端的 Rust 实现，接口与行为与早期 Node 版（已删除）兼容（Rust 版新增与改动见「Rust 版新增」）：同一数据库文件（v1 迁移 SQL 逐字一致；Rust 版另加 v2 `settings` 表，见「主题模板」）、同一密码哈希格式（`scrypt$N$r$p$盐$哈希`，两边互相可校验）、同一组环境变量、同一套管理命令输出。接口契约见 `../../docs/API.md`，部署见 `../../deploy/README.md`。

单个静态二进制 `note-server`，空闲常驻内存约 10 MB（Node 版约 90 MB）。

## 构建与运行

```bash
cargo build --release                 # 本机
cargo test                            # 单元测试 + 随机端口的 HTTP 集成测试
cargo clippy --all-targets -- -D warnings
cargo fmt

# 交叉编译到服务器（Ubuntu 22.04 x86_64，静态链接 musl）
cargo zigbuild --release --target x86_64-unknown-linux-musl
# 产物：target/x86_64-unknown-linux-musl/release/note-server

NOTE_PASSWORD_HASH='...' ./target/release/note-server        # 等同于 note-server serve
```

交叉编译需要 `zig`、`cargo-zigbuild` 和 `rustup target add x86_64-unknown-linux-musl`。TLS 使用 rustls（aws-lc-rs 后端），不依赖系统 OpenSSL；SQLite 随 rusqlite 静态编入（bundled，含 FTS5）。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `18940` | |
| `HOST` | `127.0.0.1` | systemd 部署时保持 `127.0.0.1`，由 openresty 反代 |
| `BASE_PATH` | `/note` | 接口在 `BASE_PATH/api/v1`，Web 在 `BASE_PATH/`，下载目录在 `BASE_PATH/download/`；设为空字符串表示挂在根路径 |
| `NOTE_DATA_DIR` | `./.data` | 数据库 `note.db`、`attachments/`、`downloads/`、`signing-secret`、`classifier.json`；相对路径按当前工作目录解析 |
| `NOTE_PASSWORD_HASH` | 无 | `note-server password hash` 生成；不设时登录返回 501 |
| `NOTE_CORS_ORIGINS` | 无 | 逗号分隔，追加到默认允许列表 |
| `WEB_DIST` | 见下 | 存在 `index.html` 时才提供 Web 静态文件 |
| `NOTE_SIGNING_SECRET` | 自动生成 | 附件签名密钥，缺省时生成并保存到 `数据目录/signing-secret`（权限 600） |
| `NOTE_LOG` | `info` | 日志级别（tracing 过滤语法，如 `debug`、`note_server=debug`），Rust 版新增 |

`WEB_DIST` 未设置时依次尝试：二进制所在目录的 `../web/dist`（部署布局 `/opt/note/current/bin/note-server` → `/opt/note/current/web/dist`），开发构建（debug）再试源码目录的 `../web/dist`（即 `apps/web/dist`）；release 构建不含这一步，不嵌入本机路径。

分类服务的密钥只从环境变量读（变量名由 `classifier.json` 的 `api_key_env` 指定），配置文件里不放密钥。

## 管理命令

```bash
note-server                                   # 启动服务（同 serve）
note-server serve
note-server token create --name agent --scopes read,usage   # 令牌只显示一次
note-server token list
note-server token revoke <id>
printf '%s' "$PW" | note-server password hash  # 终端里直接运行会提示输入（不回显）
note-server backup /path/to/note-20261207.db   # VACUUM INTO，目标文件不能已存在
note-server reindex                            # 改分词规则后重建全文索引
note-server import-xhs /path/to/xiaohongshu-favorites.md    # 可重复执行，已导入的跳过
note-server theme get                          # 输出站点模板 JSON（未设置为 null），可重定向到文件
note-server theme set /path/to/theme.json      # 与 PUT /theme/site 同一套校验，规范化后写入；- 表示读标准输入
note-server theme reset                        # 清除站点模板，恢复内置默认
note-server version
```

管理命令直接打开 `NOTE_DATA_DIR` 下的数据库（WAL 模式，可与运行中的服务并发）。在服务器上必须以服务同一用户执行（`runuser -u note -- …`），否则 root 创建的 `-wal`/`-shm` 文件会让服务写入失败。

## 代码结构

| 文件 | 内容 |
|---|---|
| `src/main.rs` | 入口：子命令分发、tokio 运行时、优雅退出（SIGTERM/SIGINT） |
| `src/server.rs` | 监听、启动时恢复补全队列、测试用的随机端口服务 |
| `src/app.rs` | 路由、认证、CORS、请求体上限、参数校验、各接口处理函数 |
| `src/store.rs` | 笔记、知识库、文档树、排序、标签、来源、使用登记、全文索引 |
| `src/db.rs` | SQLite 连接池（WAL、busy_timeout）、迁移、IMMEDIATE 事务 |
| `src/auth.rs` | scrypt 密码、令牌、scope、登录限速 |
| `src/tokenize.rs` | 中日韩单字 + 二元组分词、FTS 查询、命中片段 |
| `src/text.rs`、`src/jsutil.rs` | Markdown 转纯文本、摘要、标题推导；JS 语义（UTF-16 长度、`Number()`、`Date` 解析、时间格式） |
| `src/share.rs` | 分享文本取链接、识别来源 app、推导标题 |
| `src/netguard.rs` | SSRF 防护：DNS 解析后校验地址、逐跳校验重定向、连接固定到已校验 IP、超时与大小上限 |
| `src/enrich.rs` | 来源补全：B 站接口、OG/meta 解析、字符集解码、后台队列（并发 2） |
| `src/attachments.rs` | 图片魔数识别、SHA-256 去重存储、HMAC 签名 URL |
| `src/classifier.rs` | 分类服务：openai / openai-compatible / anthropic / gemini |
| `src/static_files.rs` | Web 静态文件、缓存策略、SPA 回退 |
| `src/downloads.rs` | 公开下载目录：index、缓存、MIME、Content-Disposition、Range |
| `src/import_xhs.rs` | 小红书收藏清单导入 |
| `src/theme.rs` | 主题模板：白名单校验、规范化、`settings` 表读写 |
| `src/admin.rs` | 管理命令 |
| `tests/*.rs` | 集成测试（随机端口真实 HTTP），覆盖 Node 版全部测试用例 |

## 检索实现

与 Node 版相同：SQLite FTS5（`unicode61 remove_diacritics 2`），写入索引前把中日韩文字切成单字和二元组，拉丁词按 NFKC 小写保留；查询时同样切分后做 AND 匹配，按 bm25（标题 8、正文 1、标签 3）排序；命中片段在原文上按子串定位并用 `<mark>` 标记。用真实的 300 条收藏清单对比 416 个查询，两版的结果、顺序和片段完全一致。

## 与 API.md 有出入或自行决定的地方（沿用 Node 版，逐条一致）

1. **登录限速返回 429**（带 `Retry-After`），不在 API.md 列出的状态码内。规则：同一 IP 10 分钟内失败 10 次后拒绝，成功登录不计数。直连对端是本机或内网地址（经 openresty 反代）时才信任 `X-Real-IP` / `X-Forwarded-For`。
2. **未配置密码时 `/auth/login` 返回 501**（`login_disabled`）。登录响应比约定多一个 `expires_at`。
3. **`admin` scope 包含全部权限**；`read`、`usage`、`write` 互不包含，需要组合时写 `read,usage`。Web 密码登录的会话令牌是 `read,usage,write,admin`（2026-12-07 起，见「主题模板」）；之前签发的会话仍是 `read,usage,write`，不会被自动升级，需要重新登录才能改站点模板。
4. **分类服务上游失败返回 502**（`classifier_failed`）。`/classify` 可带可选请求体 `{provider}` 指定 provider（不存在则 404），响应为 `{provider, suggestions}`，比约定多一个 `provider` 字段。配置文件缺失或密钥环境变量未设置都返回 501。
5. `/classifier/providers` 返回 `{default, providers: [{id, type, model, base_url, api_key_env, key_present}]}`，不含密钥。
6. `GET /notes`：
   - 目录节点（`folder`）和普通笔记一样出现在列表里，需要排除时传 `kind=memo,clip,doc`；`kind`、`status` 可用逗号传多个值；
   - `parent_id=none` 表示顶层节点（与 `space_id=none` 对称）；
   - `limit` 超过 100 按 100 处理；`cursor` 为不透明字符串，有 `q` 时按偏移分页。
7. `POST /notes`：
   - `status` 默认 `inbox`（即使指定了 `space_id`，与 API.md 一致；自动改 filed 只发生在 move 时）；唯一例外是 `kind=folder` 默认 `filed`，避免目录出现在收件箱；
   - 只给 `parent_id` 时从父节点推断知识库；`parent_id` 必须在同一知识库；
   - 可带 `sort_order`，缺省排在同级末尾；
   - `source.url` 同时写入 `url` 和 `original_url`，`app` 不是 `import` 时自动排队补全；
   - `folder` 没有标题时默认为「未命名目录」。
8. `PATCH /notes/:id`：缺 `version` 返回 400（`version_required`）；`title` 传空字符串表示改回「取正文首行」；未手工设标题且标题正是旧正文首行时，改正文会同步更新标题（分享、补全得到的标题不会被正文覆盖）。
9. **来源补全会改动笔记**：补全成功时写入 `source.url`（展开后地址）和 `source.meta`，并且如果标题是系统推导的（未手工设置过），用 `meta.title` 替换标题。这会使 `version` 加一、`updated_at` 更新，客户端随后用旧版本号 PATCH 会得到 409，属于预期行为。
10. `DELETE /notes/:id` 移入回收站返回 200 和 `Note`；`?purge=1` 彻底删除返回 **204**，其子节点挂到被删节点的父节点下，不再被引用的附件文件一并删除。
11. `POST /notes/:id/move`：请求体必须包含 `space_id` 键（可为 null）；指定 `parent_id` 时必须指定 `space_id`；成环返回 **400**（`move_cycle`）；跨知识库移动时子孙节点随之迁移（各自 `version` 加一）；移到知识库外（`space_id: null`）不会把状态改回 inbox。
12. `POST /notes/:id/usage`：`project` 必填，`by` 缺省为令牌名称，返回 201 和 `{project, ref, by, at}`。
13. `POST /notes/:id/enrich`：笔记没有来源链接时返回 400（`no_source_url`）；成功返回 202 `{id, enrich_status: 'pending'}`。
14. 知识库：`note_count` 不计回收站和目录节点；`DELETE` 只要还有回收站以外的节点（含目录）就返回 409，删除时回收站里的笔记移出该知识库；`DELETE` 成功返回 204。
15. 文档树：不含回收站节点；父节点在回收站时，子节点提升到顶层显示。
16. `POST /share`：
    - 链接优先取 `url` 字段，其次 `text`、`subject` 中的第一个链接；`app` 字段合法时覆盖按域名识别的结果；
    - 有链接时 `kind=clip`、正文为空、标题取 `subject` 或去掉链接和各 app 分享套话后的文本（最多 60 字）；无链接时 `kind=memo`、`source.app=manual`、正文为分享文本；
    - `raw_payload` 保存 `text`（为空时保存 `subject` 或 `url`）原文；
    - `text`、`subject`、`url` 都为空时返回 400。
17. 附件：
    - 接受 JPEG、PNG、GIF、WebP、AVIF、HEIC/HEIF、BMP，类型以文件头魔数为准，客户端声明的类型忽略；不接受 SVG；
    - 去重规则：同一内容、同一 `note_id`（或都未关联）时返回已有记录；不同笔记复用同一份文件、各自一条记录；
    - `url` 形如 `/note/api/v1/attachments/<id>?exp=<秒>&sig=<HMAC>`，有效期 7 天（按小时取整，便于缓存），每次读取 `Note` 都会重新签发。正文里若要长期引用图片，建议存附件 id，由前端渲染时换成 `attachments[].url`；
    - `note_id` 不存在返回 404。
18. CORS：不在允许列表的来源不报错，只是不返回 `Access-Control-Allow-Origin`；允许的来源在错误响应（401/409/429 等）上同样带该头。
19. 未知的 `/note/api/*` 路径返回 JSON 404；`/note` 301 到 `/note/`；`BASE_PATH` 下无扩展名的未知路径回退到 `index.html`。
20. 请求体上限约 10.25 MB（超出返回 413）。

## Rust 版新增

1. `TreeNode` 带 `sort_order`；新增 `POST /spaces/:id/reorder {parent_id, ids}`（write）：只改这些节点的 sort_order（依次为 1、2、3…），不改 version、updated_at、status；ids 必须都是该父节点的直接子节点且不重复，否则 400 `invalid_reorder`；父节点不在该知识库 400 `invalid_parent`；知识库不存在 404。
2. 附件：不带签名、带 read 令牌的 `GET /attachments/:id` 可访问（正文里保存的是不带签名的路径，`GET /notes/:id` 原样返回正文）。签名 URL 只用于 `<img>` 直接加载。
3. 公开下载目录 `GET/HEAD {BASE_PATH}/download/*`，文件在 `$NOTE_DATA_DIR/downloads/`，规则见 `docs/API.md`「实现补充（Rust 服务端）」。
4. CORS 默认白名单增加 Tauri 桌面端：`http://tauri.localhost`、`https://tauri.localhost`、`tauri://localhost`。
5. 管理命令合并进同一个二进制；新增 `version` 子命令和 `NOTE_LOG` 日志级别。
6. 主题模板接口（契约见 `docs/API.md`「主题模板（v1）」），细节见下一节。

## 主题模板

数据存在数据库 v2 迁移新增的 `settings` 表（`key` 主键、`value` 为 JSON 文本、`updated_at`）：`theme.site` 为站点模板，`prefs.theme` 为个人模板（单用户部署，只有一份）。

| 方法与路径 | scope | 行为 |
|---|---|---|
| `GET /theme` | 无 | `{site, updated_at}`；不读 `Authorization`（带错误令牌也返回 200）；`Cache-Control: no-cache`；CORS 与其他接口一致 |
| `PUT /theme/site` | admin | 校验后保存，返回规范化后的 Theme |
| `DELETE /theme/site` | admin | 204；可重复调用 |
| `GET /prefs` | read | `{theme, updated_at}` |
| `PUT /prefs/theme` | write | 请求体为 Theme 时校验保存并返回规范化后的 Theme；为 `null` 时清除并返回 `null`（200） |

校验（`src/theme.rs`，HTTP 与 `note-server theme set` 共用）：

- 请求体超过 16384 字节返回 413 `payload_too_large`（先于 JSON 解析；认证仍在读请求体之前，所以无令牌是 401）。
- 其余错误一律 400 `invalid_theme`，`message` 指明字段路径，如 `未知字段 colors.light.accent2`、`typography.reading_size 必须是 14–20 之间的整数`。
- `schema` 必须为 1；`id` 匹配 `^[a-z0-9][a-z0-9-]{0,39}$`；`name` 去掉首尾空白后 1–40 个 Unicode 字符（按码点计，emoji 算 1 个），不能含控制字符；`base` 为 `crisp`/`paper`/`soft`。这四项必填。
- `colors` 只允许 `light`/`dark`，内部只允许 12 个颜色键，值为 `#` 加 6 位十六进制。
- `typography`：`ui_font`、`reading_font` 为枚举；`reading_size`（14–20）与 `reading_width`（560–860）必须是整数；`reading_line_height` 为 1.5–2.0 的数字。`shape.radius`、`density` 为枚举。
- 任何未知字段（含顶层、`colors`、`colors.light`/`dark`、`typography`、`shape` 内）都是 400；字段值为 `null` 也算类型错误。

规范化：校验时按固定键顺序重新构造对象，再序列化存储，不保存原始字节——去掉多余空白、颜色转小写、`name` 去首尾空白、`16.0` 存为 `16`、空的可选对象（如 `colors.light: {}`、`shape: {}`）省略。

清除（`DELETE /theme/site`、`PUT /prefs/theme null`、`theme reset`）写入值 `null` 而不删行，所以清除后 `updated_at` 仍是清除时间；从未设置过时 `updated_at` 为 `null`。

### admin 能调用的全部接口

`admin` 包含其余全部 scope，因此密码登录会话（`read,usage,write,admin`）可以调用：

- 公开：`GET /health`、`POST /auth/login`、`GET /theme`；
- read：`GET /notes`、`GET /notes/:id`、`GET /spaces`、`GET /spaces/:id/tree`、`GET /tags`、`GET /attachments/:id`、`GET /prefs`；
- usage：`POST /notes/:id/usage`；
- write：`POST /notes`、`PATCH /notes/:id`、`DELETE /notes/:id`、`POST /notes/:id/move`、`POST /notes/:id/enrich`、`POST /notes/:id/classify`、`POST /spaces`、`PATCH /spaces/:id`、`DELETE /spaces/:id`、`POST /spaces/:id/reorder`、`POST /share`、`POST /attachments`、`PUT /prefs/theme`；
- 仅 admin：`GET /classifier/providers`（返回 provider 的 id、类型、模型、base_url、密钥环境变量名及是否已设置，不返回密钥本身）、`PUT /theme/site`、`DELETE /theme/site`。

相对原来的 `read,usage,write` 会话，新增的只有上面三个「仅 admin」接口：一个只读、不含密钥，两个只改界面样式。HTTP 接口里**没有**令牌管理（创建、列出、吊销都只能用服务器上的 `note-server token` 命令）、没有修改分类配置、密码或任何文件系统路径的接口，所以会话拿到 admin 不会获得新的危险能力。需要注意的一点：`PUT /theme/site` 是第一个会改变未登录访客所见内容（`GET /theme`、登录页）的写接口；内容只能是枚举、`#rrggbb` 颜色和数值范围，唯一的自由文本是 `name`（最多 40 字，可能含 `<`、`>`），客户端必须按纯文本渲染。给 agent 的令牌仍建议只开 `read,usage`。

## 与 Node 版的细微差别

1. `WEB_DIST` 相对路径按当前工作目录解析（早期 Node 版按其包目录解析）；未设置时的默认查找顺序见上文。
2. 分类服务连不上上游（DNS 失败、连接被拒、超时）时返回 502 `classifier_failed`；Node 版这种情况会落到 500。上游返回非 2xx 或内容无法解析时两版都是 502。
3. 命中片段宽度按 Unicode 码点计，Node 版按 UTF-16 码元计，只在片段附近有 emoji 等补充平面字符时截取位置差一两个字符。
4. 关闭时最多等待 5 秒让进行中的请求结束。

以上之外，同一请求序列（53 个请求，覆盖登录、CORS、CRUD、409、幂等、检索、移动成环、知识库、标签、使用登记、分享、附件、分类、令牌、回收站、未知路径）对两版逐字节比较响应，除 Rust 版新增的 `sort_order` 与 reorder 外没有差异（这次比较早于主题模板；之后登录响应的 `scopes` 多了 `admin`，CORS 预检的 `Access-Control-Allow-Methods` 多了 `PUT`）。

## 已知限制

- 补全队列和登录限速都在进程内存里，重启后限速计数清零；未完成的补全会在启动时重新排队。
- 小红书、抖音等短链大多需要登录或有风控，补全通常会失败（`enrich_status=failed`），只保留分享原文；不做任何绕过。
- 检索按二元组做 AND 匹配，长查询可能命中词语分散的文档；高亮按子串匹配，拉丁词可能标出更长单词中的一部分。
- 没有退出登录接口；会话令牌 90 天过期，可用 `note-server token revoke` 吊销。
- 未关联笔记的附件不会自动清理。
- 数据库备份（`VACUUM INTO`）不含附件文件。
- 数据库升级到 v2（`settings` 表）后，只认识 v1 的旧版程序会因「schema 版本高于程序支持」拒绝启动；回滚旧版本前先恢复升级前的备份，或用 `sqlite3` 删除 `settings` 表并把 `schema_version` 改回 1。
- 下载目录只支持单段 Range；多段 Range 按整个文件返回 200。
- scrypt 校验限制为同时 2 个（每个约 32 MB 内存），防止低内存服务器被并发登录拖垮；超出的请求排队等待。
