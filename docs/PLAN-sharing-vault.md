# 通用分享与密钥箱（方案，2026-12-22）

## 用户已定
- 新增「密钥箱」：保存账号密码、授权 Key 等；服务端加密（独立密钥文件，不与数据库放一起备份）。
- 分享逻辑通用：需求、密钥箱、笔记、文件都可以分享给 **个人 / 团队 / 公网**。
- 公网分享密钥箱条目：必须设有效期，可设访问码，可限查看次数。
- AI（MCP / CLI）读取密钥明文需令牌单独授权（新 scope `secrets`，默认不授予）；无此权限只能看名称、网址、用户名等元信息。

## 统一分享模型
一张表 `shares`，取代 `requirement_shares`（迁移时搬数据后删除旧表）：

| 列 | 说明 |
|---|---|
| id | 分享 id |
| owner_id | 内容所有者 |
| res_type / res_id | `req` / `vault` / `note` / `file` + 内容 id |
| target_type | `user` / `team` / `public` |
| target_id | 用户或团队 id；public 为空 |
| token_hash / token_enc | 公网链接令牌：哈希用于查找，密文（密钥箱密钥加密）用于所有者再次复制 |
| code_hash | 访问码（HMAC-SHA256，服务端密钥；未登录接口不跑 scrypt，靠 10 次错误锁定防猜），可空 |
| expires_at | 到期时间；密钥箱的公网链接必填，其余可选「永久」 |
| max_views / view_count | 查看次数上限与已用次数 |
| failed_codes | 访问码连续错误次数，超过 10 次链接锁定 |
| created_at / revoked_at | 撤销后保留记录便于审计 |

- 个人 / 团队：沿用需求的规则——只能分享给同在某个团队的人；可见性按当前团队关系在读取时计算，退队立即失效。接收方只读。
- 公网：链接形如 `<NOTE_PUBLIC_URL>#/s/<令牌>`（用服务端配置的公开地址生成，不用当前页面地址：note.niuwancheng.cn 整域要统一登录，外人打不开），令牌在 `#` 之后，不进 nginx 访问日志；`#/s/…` 页面不需要登录。
  - `POST /public/share/peek {token}`：只返回类型、标题、是否需要访问码、剩余次数与到期时间，不计数。
  - `POST /public/share/open {token, code}`：点「查看」才取内容并计一次（`UPDATE … WHERE view_count < max_views` 看影响行数）。
  - 按真实客户端 IP 限流；响应 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。
  - 附件 / 文件签名链接有效期取 1 小时与分享剩余有效期中较短者；笔记图片只给显示版，不给原图。
- 所有者可在内容的分享对话框里看到、复制、撤销所有链接；另有「我的分享」总览，一处撤销。
- 「共享给我」页：列出别人分享给我的需求、笔记、文件、密钥（按类型筛选）。

## 各类内容
- 需求：现有逻辑改为走 `shares`，接口兼容（`PUT /requirements/{id}/shares` 保留，内部转发）。公网页显示正文与附件（签名链接 1 小时）。
- 笔记：分享单条笔记（不含子笔记）；接收方/公网看正文、来源链接、图片（按作者签发签名链接）。
- 文件：分享单个文件（v1 不分享文件夹）；接收方/公网拿到短期下载链接（公网 1 小时）、文本预览。
- 密钥箱条目：`title`、`kind`（login / api_key / other）、`url`、`username` 明文存（便于列表与搜索）；`secret` 与 `notes` 用 XChaCha20-Poly1305 加密存。
  - 列表与详情默认不返回明文，点「显示 / 复制」才请求 `GET /vault/{id}/secret`；每次取明文记入访问日志（谁、何时、经网页 / 令牌 / 公网链接），所有者可查看。
  - 不进搜索、知识库、导出；不记入服务端日志。
  - 加密密钥：`NOTE_VAULT_KEY_FILE`（默认 `<数据目录>/vault-key`，600），首次启动自动生成（也可以用 `note-server vault-keygen` 预先生成）；线上用默认位置 `/var/lib/note/vault-key`。**丢失即无法解密**，需单独备份，不随数据库备份。
- 明文权限：网页登录会话（kind=session）可取明文；API 令牌必须精确带 `secrets` scope，`admin` 不隐含它。
- 密钥文件：库里已有密文而密钥文件缺失 / 不匹配时拒绝启动，绝不重新生成；部署时在服务器上生成，属主 note、600，不读不打印。密文格式：版本字节 + nonce + 密文，AAD 为「条目 id + 字段名」。
- MCP / CLI：`list_vault`、`get_vault_item`（元信息）默认可用；`reveal_secret` 需 `secrets` scope，返回内容标注为凭据、提醒不要写入文件或日志。

## 不做（v1）
文件夹分享、笔记子树分享、接收方编辑、分享通知、端到端加密、密钥自动轮换。
