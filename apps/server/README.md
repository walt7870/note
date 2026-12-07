# note-server

个人笔记服务端。Node 24 + `node:sqlite`（WAL、FTS5），TypeScript 由 Node 原生类型剥离直接运行，无构建步骤。接口契约见 `../../docs/API.md`，部署见 `../../deploy/README.md`。

## 运行

```bash
npm ci
npm test                     # node --test，全部用例
npm run typecheck            # tsc --noEmit（开发依赖，可选）
NOTE_PASSWORD_HASH='...' npm start
```

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `18940` | |
| `HOST` | `127.0.0.1` | 容器内需设为 `0.0.0.0` |
| `BASE_PATH` | `/note` | 接口在 `BASE_PATH/api/v1`，Web 在 `BASE_PATH/` |
| `NOTE_DATA_DIR` | `./.data` | 数据库 `note.db`、`attachments/`、`signing-secret`、`classifier.json` |
| `NOTE_PASSWORD_HASH` | 无 | `node src/admin.ts password hash` 生成；不设时登录返回 501 |
| `NOTE_CORS_ORIGINS` | 无 | 逗号分隔，追加到默认允许列表 |
| `WEB_DIST` | `../web/dist` | 相对路径按 **apps/server 目录** 解析；存在 `index.html` 时才提供静态文件 |
| `NOTE_SIGNING_SECRET` | 自动生成 | 附件签名密钥，缺省时生成并保存到 `数据目录/signing-secret` |

## 管理命令

```bash
node src/admin.ts token create --name agent --scopes read,usage
node src/admin.ts token list
node src/admin.ts token revoke <id>
printf '%s' "$PW" | node src/admin.ts password hash
node src/admin.ts backup /path/to/note-20261206.db   # VACUUM INTO，目标文件不能已存在
node src/admin.ts reindex                             # 改分词规则后重建全文索引
node src/import-xhs.ts /path/to/xiaohongshu-favorites.md
```

## 代码结构

| 文件 | 内容 |
|---|---|
| `src/main.ts` | 入口：配置、打开数据库、启动 HTTP、恢复未完成的补全 |
| `src/app.ts` | Hono 路由、认证、CORS、错误处理、静态文件挂载 |
| `src/store.ts` | 笔记、知识库、标签、来源、使用登记的读写与 FTS 维护 |
| `src/db.ts` | 打开数据库、schema 版本表与有序迁移 |
| `src/tokenize.ts` | 分词、FTS 查询表达式、检索片段高亮 |
| `src/auth.ts` | scrypt 密码、令牌（只存 SHA-256）、登录限速 |
| `src/share.ts` | 分享文本链接提取、来源 app 识别、标题推导 |
| `src/netguard.ts` | 防 SSRF 的抓取（DNS 校验 + 连接固定到已校验地址、逐跳检查重定向、8 秒、1 MB） |
| `src/enrich.ts` | Open Graph / title 解析、B 站公开接口、进程内补全队列 |
| `src/attachments.ts` | 图片魔数校验、SHA-256 去重存储、签名地址 |
| `src/classifier.ts` | `Classifier` 接口与 openai / openai-compatible / anthropic / gemini 工厂 |
| `src/static.ts` | Web 构建产物静态服务 |
| `src/admin.ts`、`src/import-xhs.ts` | 管理命令、小红书清单导入 |

## 检索实现

- 分词函数 `tokenize()` 同时用于索引和查询：先 NFKC 规范化并小写；中日韩连续字符切成重叠二元组，拉丁字母/数字词整体保留。
- 索引时额外写入每个中日韩单字，所以单字查询（如「菜」）也能命中；查询时长度 ≥2 的中文片段只用二元组（更精确），单字片段用单字。
- 写入 FTS5（`unicode61`）的是空格分隔的词元文本，分 `title`、`body`、`extra`（标签与来源元数据：标题、摘要、作者、站点）三列，`bm25` 权重 8 : 1 : 3。
- 查询表达式为各词元加引号后用 AND 连接，拉丁词做前缀匹配（`cach` 能命中 `cache`）。只含标点的查询直接返回空结果。
- `snippet` 在原文中定位查询片段及其二元组，先 HTML 转义再加 `<mark>`；从正文、标题、来源摘要、标签中选命中最全的一段。

## 与 API.md 有出入或自行决定的地方

1. **登录限速返回 429**（带 `Retry-After`），不在 API.md 列出的状态码内。规则：同一 IP 10 分钟内失败 10 次后拒绝，成功登录不计数。直连对端是本机或内网地址（经 openresty 反代）时才信任 `X-Real-IP` / `X-Forwarded-For`。
2. **未配置密码时 `/auth/login` 返回 501**（`login_disabled`）。登录响应比约定多一个 `expires_at`。
3. **`admin` scope 包含全部权限**；`read`、`usage`、`write` 互不包含，需要组合时写 `read,usage`。Web 会话令牌是 `read,usage,write`，不能访问管理接口。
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

## 已知限制

- 补全队列和登录限速都在进程内存里，重启后限速计数清零；未完成的补全会在启动时重新排队。
- 小红书、抖音等短链大多需要登录或有风控，补全通常会失败（`enrich_status=failed`），只保留分享原文；不做任何绕过。
- 检索按二元组做 AND 匹配，长查询可能命中词语分散的文档；高亮按子串匹配，拉丁词可能标出更长单词中的一部分。
- 没有退出登录接口；会话令牌 90 天过期，可用 `admin.ts token revoke` 吊销。
- 未关联笔记的附件不会自动清理。
- 数据库备份（`VACUUM INTO`）不含附件文件。
