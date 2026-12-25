# note Web

笔记程序的 Web 前端，也是安卓、平板、电脑（浏览器 / PWA）以及以后 iOS、鸿蒙壳共用的唯一交互层。React 19 + Vite 8 + TypeScript 7，编辑器为 TipTap 3（`@tiptap/markdown`，正文以 Markdown 存取），桥接用 `@capacitor/core` 9。接口与桥接契约见 `../../docs/API.md`。

## 开发

```bash
npm ci
npm run dev          # http://127.0.0.1:5173/ ，默认挂载模拟接口，账号见下方「模拟接口」
npm run typecheck    # tsc --noEmit
npm run build        # 类型检查 + 生产构建，产物在 dist/
npm test             # 语言包键集合一致、没有写死的中文
```

### 模拟接口（mock）

- 代码在 `dev/mock/`（`plugin.ts` 路由、`seed.ts` 种子数据），以 Vite 插件形式只在 `vite`（serve）时挂载到 `/api/v1`，**不进入生产构建**（`vite.config.ts` 里按 `command === 'serve'` 判断，构建后可 `grep -r mock-token dist` 确认）。
- 数据在内存中，重启 dev 服务即恢复。种子里有长标题、无空格长串、带 `<img onerror>` 的恶意标题和正文、各来源收藏、带目录的文档树、完整 Markdown 样例文档。
- 按 API.md 实现版本号检查（409 带 `current`）、`client_id` 幂等（200/201）、`<mark>` 片段（与 FTS5 一样不转义正文）、multipart 上传、401、来源补全（2.5 秒后完成并让版本号加一；地址含 `fail` 时补全失败）。
- 调试入口（不属于 API.md）：`POST /api/v1/__mock/classify?on=1|0` 切换分类服务（默认关，返回 501）；`POST /api/v1/__mock/bump/:id` 模拟别处修改笔记，用来测冲突；`POST /api/v1/__mock/reset` 恢复种子数据。
- 账号（`dev/mock/accounts.ts`，按 API.md「多用户与账号（v1）」实现）：

  | 邮箱 | 密码 | 说明 |
  |---|---|---|
  | `admin@note.test` | `admin-pass-2026` | 管理员（林舟），能看到「设置 → 管理」和站点默认外观 |
  | `member@note.test` | `member-pass-2026` | 普通成员（周小满） |
  | `new@note.test` | `new-pass-2026` | 邮箱未验证，用来看登录页「重新发送验证邮件」 |
  | `old@note.test` | `old-pass-2026` | 已停用 |

  固定会话令牌 `mock-token`（管理员）和 `mock-token-writer`（成员）方便脚本直接写 localStorage。邀请码 `H4NC8VZ2LBQE` 有效，`P2RT6YWAXM3S` 已用完；链接令牌 `demo-verify`、`demo-reset` 可用，`expired-verify`、`expired-reset` 已过期。邮件不真正发出，`GET /api/v1/__mock/mail` 列出「已发送」的验证和重置邮件及链接。个人主题按用户分开存；笔记等业务数据在 mock 里**没有**按用户隔离（真实服务端会隔离）。
- 需求与团队（`dev/mock/requirements.ts`）按 API.md「需求与团队」的可见规则按用户区分：`mock-token` 是「产品组」所有者（邀请码 `PRODUCT123`），`mock-token-writer` 是「设计评审」所有者（邀请码 `DESIGN2026`），两人互为对方团队的成员；标题含 `fail-save` 的需求保存时返回 500，用来看保存失败的提示。
- `dev/roundtrip.html`：在 dev 服务下打开，检查 Markdown 往返（标题、嵌套列表、任务列表、代码块、引用、链接、图片、表格）是否稳定。

### 连真实服务

```bash
# 在 apps/server 用临时端口和临时数据目录启动 Rust 服务端（见 apps/server/README.md）
export NOTE_DATA_DIR=$(mktemp -d)
PORT=18977 NOTE_MAIL_LOG=1 WEB_DIST=$PWD/../web/dist cargo run --release -- serve
# 另开终端建管理员（密码从标准输入读，命令行建的账号直接算已验证）
NOTE_DATA_DIR=… cargo run --release -- user create --email admin@note.test --admin
# 方式一：直接访问服务端托管的构建产物 http://127.0.0.1:18977/note/
# 方式二：dev 服务代理到真实接口（不挂 mock）
NOTE_API_PROXY=http://127.0.0.1:18977/note/api/v1 npm run dev
```

## 部署与路径

- `vite.config.ts` 中 `base: './'`，路由用 hash（`#/inbox`、`#/space/:id/:noteId` 等），同一份 `dist/` 既能放在 `https://www.niuwancheng.cn/note/` 下，也能放进 Capacitor。manifest 的 `start_url`、`scope` 和图标都是相对路径。
- 默认接口地址：浏览器里为「当前页面所在目录 + `api/v1`」，例如 `https://www.niuwancheng.cn/note/api/v1`；原生壳（`Capacitor.isNativePlatform()`）里固定为 `https://www.niuwancheng.cn/note/api/v1`。登录页可以改，改过的地址和令牌存在 localStorage（`note.baseUrl`、`note.token`）。
- 没有 Service Worker：浏览器 PWA 断网时打不开新页面；已打开的页面断网仍可速记（进入离线队列）。安卓壳的资源在本地，不受影响。

## 桥接（安卓壳及以后的 iOS、鸿蒙壳）

- `src/lib/bridge.ts` 用 `registerPlugin('ShareReceiver')`。应用根部（`App.tsx`）启动时先 `addListener('shareReceived')`，再 `getPending()`；只有 `Capacitor.isNativePlatform()` 且插件可用时才调用，浏览器里自动降级为手动粘贴。
- 收到的分享存入 localStorage（`note.pendingShares`），经过登录页也不会丢；新分享到达时用 push 方式跳到 `#/share`，返回键能回到上一页。可一次处理多条，逐条确认，也可「全部放弃」。没处理完就离开的分享不会在下次打开时强制跳转，只在「笔记」列表顶部常驻「N 条分享还没保存」入口。
- 保存流程：`POST /share`（`client_id` 为该条分享的固定 key，重试不会重复创建）→ 需要时 `PATCH` 标题和标签（补全可能已改版本号，409 时取最新版本重试一次）→ 选了知识库则 `POST /notes/:id/move` → 图片用 `Capacitor.convertFileSrc(path)` 读取后逐张 `POST /attachments`（带 `note_id`）。任何一步失败都停在本页，保留输入，可重试；已完成的步骤不再重复。
- 只有图片、没有文字的分享：`text` 不传，`subject` 为用户填的标题，留空时用「图片 + 时间」。
- 安全区：`viewport-fit=cover`，顶部、侧栏、底部导航按 `env(safe-area-inset-*)` 留白（壳开启了 edge-to-edge）。

## 实现要点

| 主题 | 做法 |
|---|---|
| 自动保存 | 用户编辑后 1.2 秒防抖保存；同一时刻最多一个 PATCH，版本号取自上一次响应；切换文档、页面隐藏、`pagehide` 时补存（`keepalive`）。只打开文档不会保存。「已保存」只在 2xx 后显示，失败常驻提示并保留内容，联网后自动重试。 |
| 409 冲突 | 服务器只改了标题、标签或来源（例如后台补全）而正文没冲突时自动合并重试：本页改过的字段保留本页，没改的采用服务器；标签按两边增删合并。正文两边都改了才弹窗，让用户选「保留本页版本」「使用服务器版本」「两个都保留（本页另存为副本）」，不静默覆盖。 |
| 附件地址 | 附件 url 带 7 天有效签名。正文只存不带签名的路径（`/note/api/v1/attachments/<id>`），装入编辑器或渲染时按附件 id 换成本次读取到的签名地址（`src/lib/attachments.ts`）。 |
| 速记离线 | 请求没到达服务端（或 5xx）时写入 IndexedDB `note-web/outbox`，带 `client_id`；启动、`online`、页面重新可见及每 30 秒补传，单锁串行；4xx 标记为被拒，不再自动重试，界面可再试或丢弃。 |
| 安全 | 编辑器之外的 Markdown（冲突对比预览）用独立的 `marked` 实例转 HTML 后经 DOMPurify 净化；搜索片段只保留无属性的 `<mark>`；来源封面 `referrerpolicy=no-referrer`。 |
| Markdown 往返 | `@tiptap/markdown` + StarterKit + 任务列表 + 表格 + 图片；代码块内容含反引号时自动加长围栏。原始 HTML（如 `<kbd>`）不在编辑器支持范围内，编辑保存后会丢失标签只留文字。 |
| 文档树排序 | `TreeNode` 不带 `sort_order`：上移、下移、拖拽和「移动到」时，把目标层级的同级节点按序号 × 10 依次 `move`。改名前先 `GET` 取版本号。 |
| 布局 | ≥1100px：侧栏 + 列表 + 阅读编辑三栏，正文区够宽（≥880px）时右侧显示本页目录；700–1099px（平板竖屏/小横屏）：图标栏 + 列表或详情单栏；<700px：单栏 + 底部导航，进入详情时隐藏底部导航，弹窗改为底部弹出。触屏（`pointer: coarse`）下按钮、行高和输入框至少 44px，不受主题密度影响。 |
| 多选与拖动 | 鼠标悬停出现勾选框；触屏长按 480ms 进入多选，之后点按切换选中，抬起手指那次点击在捕获阶段吞掉，避免重排后误选别的行。文档树拖动时显示插入线（前/后）或「放入目录」高亮，筛选时禁用拖动。 |
| 手动添加链接 | 速记框里有链接时提示「存为链接收藏」；知识库根和目录菜单有「添加链接」（`src/components/AddLinkDialog.tsx`）。都走 `src/lib/links.ts`：`POST /share`（服务端识别来源、标题标为系统生成，补全后回填）→ 需要时 PATCH 标签 → `POST /notes/:id/move` 放进当前目录；分步失败时保留已创建的笔记，重试只补没做完的步骤。链接收藏需要联网，断网时不进离线队列，输入保留。 |
| 来源原链接 | 来源卡片可「编辑原链接」；没有链接的条目（如小红书清单导入的旧条目）醒目提示「补充原链接」。调用 `PUT /notes/:id/source {url}`，**服务端尚未实现**，约定写在 `dev/mock/plugin.ts`，mock 已按约定实现；服务端返回 404/405 时提示「服务器暂不支持修改原链接」。 |
| 代码块 | `CodeBlockLowlight` + React 节点视图：标题栏显示语言（编辑时可切换）和复制按钮，高亮只注册常用 17 种语言；高亮颜色用主题变量（关键字 = 强调文字色，数字 = `--code-num`，注释 = 辅助文字色）。 |

## 账号

- **路由**：`#/login`、`#/register?invite=`、`#/verify?token=`、`#/forgot`、`#/reset?token=` 不需要登录（`src/pages/LoginPage.tsx`、`src/pages/auth/`）。验证和重置链接分别处理成功、无效（已用过）、过期三种结果，过期时可以就地重发。验证成功过的链接记在 sessionStorage，刷新页面仍显示成功。
- **登录页**按 `GET /auth/config` 决定注册入口：`invite` 显示「用邀请码注册」，`open` 显示「注册」，`closed` 或取不到时不显示。邮箱未验证时可以直接重发验证邮件（60 秒冷却）。
- **密码规则**与服务端一致：6–128 个字符；注册、重置、修改密码时实时显示满足情况。
- **设置**：`#/settings/<分区>`，分区为账号、外观、API 令牌、管理（仅管理员会话）、客户端、关于。桌面左侧导航，平板和手机顶部横向分段。
  - 账号：昵称（头像取第一个字）、修改密码、退出登录。
  - API 令牌：新建时勾选 `read` / `usage` / `write`，值只显示一次，确认已保存后才能关闭；列表可吊销。附 note 命令行和 MCP 的配置步骤，令牌通过 `note login` 的标准输入粘贴，不写进命令参数。
  - 客户端（`#/settings/clients`，`src/pages/settings/ClientsSection.tsx`，单独分包）：用 `src/lib/update.ts` 的 `fetchManifest()` 读发布页 `manifest.json`（浏览器里是同站 `./download/manifest.json`，原生壳里是线上地址），显示最新版本、发布日期和更新说明，以及安卓（下载页二维码、APK 直链、大小、可复制的 SHA-256）、Windows（按 `windows.signed` 标「未签名」和 SmartScreen 放行方法）、iPhone/iPad/Mac（Safari「添加到主屏幕」）、浏览器扩展「笔记剪藏」几张卡片。当前设备的卡片高亮，按 UA 判断，规则与发布页一致。原生壳里另显示「当前已是客户端，版本 x」和「检查更新」（区分有新版、已最新、检查失败）。manifest 读不到时显示「打开下载页」和「重试」，不依赖 manifest 的卡片照常显示。
    - 二维码由 `src/components/QrCode.tsx` 用 `qrcode-generator` 在本地生成 SVG，内容固定为 `https://www.niuwancheng.cn/note/download/`，白底黑码带 4 格静区，深色主题下也能扫；这是界面里唯一的颜色字面量。当前设备是安卓时不显示二维码。
    - dev 服务的 `/download/manifest.json` 读仓库根 `dist-release/manifest.json`（本机发布过才有），没有时就是读取失败的退回状态。
  - 管理：注册方式（凭邀请码 / 开放 / 关闭）、站点名称；邀请码生成、复制邀请链接、作废、使用情况；用户停用、启用、设为或取消管理员、标记邮箱已验证（不能停用自己，不能去掉最后一位管理员）。
- **侧栏底部**显示「下载客户端」入口（原生壳里为「检查更新」，都进「设置 → 客户端」）、当前用户（昵称首字头像 + 邮箱）和设置入口；平板只显示图标和头像。手机在「知识库」页右上角的头像菜单里：「账号与设置」「下载客户端」（原生壳里为「检查更新」）。「设置 → 关于」的「下载客户端」也跳到客户端分区。

## 多语言（中文 / English）

- 文案只写在语言包里：`src/i18n/zh.ts`（基准）和 `src/i18n/en.ts`，代码里用 `t('键', { 占位 })`；带元素的整句用 `src/i18n/rich.tsx` 的 `rich()`，不要拼句子片段。英文复数另写 `<键>_one`。缺键时回退中文。新增语言：加一份语言包，登记到 `src/i18n/core.ts` 的 `LANGS` 和 `src/i18n/index.ts` 的 `PACKS`。
- 语言选择：显式选择 > 浏览器语言 > 中文。网页的选择写 cookie `nwc_lang`（zh/en，`Domain=.niuwancheng.cn`、Path=/、一年、SameSite=Lax，niuwancheng.cn 各站共用），同时记在 localStorage `note.lang`；安卓、Windows 壳里没有站点 cookie，只用 localStorage。切换入口在「设置 → 外观 → 语言」和登录页页脚，切换后重新加载页面（模块级的文案表随之更新）。`index.html` 的内联脚本先设好 `<html lang>` 和标题，避免闪烁。
- 日期、数字、文件大小、相对时间用 `src/i18n/index.ts` 的 `fmtDate`、`fmtNumber`、`fmtBytes`、`relTime` 等，按界面语言格式化。
- 接口请求都带 `Accept-Language`（英文界面发 `en`），服务端按它返回中文或英文的错误说明；`api/client.ts` 优先按错误码取语言包里的文案，其次用语言一致的服务端原文，最后按状态码兜底。
- 英文界面里的官网、下载页链接指向 `/note/site/en/`、`/note/download/en/`；`manifest.json` 仍从 `/note/download/` 读，更新说明有 `notes_en` 时显示英文。
- 检查：`npm test` 会核对中英键集合与占位符一致，并扫描 `src` 里语言包之外写死的中文（`scripts/check-i18n.mjs`；确需保留的行在行尾注释 `i18n-ok`）。

## 主题

界面颜色、字体、圆角、密度和阅读版心全部来自 `packages/theme` 生成的 CSS 变量，`src/styles.css` 里不写颜色字面量。模板格式、三层叠加规则和对比度规则见 `../../packages/theme/README.md`，接口见 API.md「主题模板（v1）」。

- **默认样式**：`vite.config.ts` 的 `virtual:theme-default.css` 在构建时用内置「清爽」预设生成，随首屏 CSS 一起加载。
- **运行时**：`src/lib/theme.ts` 按「预设 ← 站点模板（`GET /theme`，不需登录）← 个人偏好（`GET /prefs`）」合成主题，写入 `<style id="theme-runtime">`（选择器 `:root:root`，优先级高于默认样式），并在 `<html>` 上设置 `data-base`（预设名）和 `data-theme`（手动明暗）。站点模板在登录页就生效；退出登录时清掉个人层。
- **不闪烁**：`index.html` 里的内联脚本在首帧前读取 localStorage 缓存的主题 CSS（`note.theme.css`）、明暗模式（`note.themeMode`）和状态栏颜色，随后再向服务端取最新模板。
- **明暗模式**只存在本机（跟随系统 / 浅色 / 深色），不进模板。
- **设置 → 外观**：预设卡片、明暗模式、强调色（色板 + 自定义色值）、阅读字体、字号、行高、版心宽度、圆角、密度，右侧用同一套类名实时预览示例文档。对比度不达标时禁用保存并逐条说明（文字 < 4.5:1，或强调色与背景 < 1.5:1）。「保存为我的偏好」只保存本页改过的字段（`PUT /prefs/theme`，按账号保存），叠在站点模板之上。「设为站点默认」保存「现有站点模板 + 本页改动」，不会丢掉站点模板里本页没动过的设置；切到别的预设时从该预设重新开始。管理员会话（登录返回的 `scopes` 含 `admin`）额外有「设为站点默认」「恢复站点默认」「导出 / 导入模板 JSON」，导入用与服务端一致的校验，错误带字段路径。旧会话没有记录 scopes，需要重新登录才会出现管理员选项。
- **改样式时**：新颜色先看 `packages/theme/README.md` 的变量表里有没有合适的语义变量，没有就在 `packages/theme/src/css.ts` 里派生，而不是在页面里写死。预设专属的细节用 `html[data-base='paper']` 之类的选择器，目前只有纸感的两端对齐和三线表。

## 目录

```
src/api/        接口类型与客户端（错误码转中文说明）
src/lib/        路由、设置、离线队列、桥接、附件地址、Markdown 净化、共享数据、主题运行时
src/components/ 编辑器、笔记阅读编辑、来源卡片、对话框、菜单、标签输入、位置选择
src/pages/      登录、收件箱、速记、知识库、文档树、标签、搜索、分享接收、设置（账号、外观、API 令牌、管理、关于）；`pages/auth/` 注册、验证、找回、重置；`pages/settings/` 设置各分区
dev/            开发专用：mock 接口、Markdown 往返检查页
public/         manifest 与图标
```
