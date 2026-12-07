# note Web

笔记程序的 Web 前端，也是安卓、平板、电脑（浏览器 / PWA）以及以后 iOS、鸿蒙壳共用的唯一交互层。React 19 + Vite 8 + TypeScript 7，编辑器为 TipTap 3（`@tiptap/markdown`，正文以 Markdown 存取），桥接用 `@capacitor/core` 9。接口与桥接契约见 `../../docs/API.md`。

## 开发

```bash
npm ci
npm run dev          # http://127.0.0.1:5173/ ，默认挂载模拟接口，密码 note
npm run typecheck    # tsc --noEmit
npm run build        # 类型检查 + 生产构建，产物在 dist/
```

### 模拟接口（mock）

- 代码在 `dev/mock/`（`plugin.ts` 路由、`seed.ts` 种子数据），以 Vite 插件形式只在 `vite`（serve）时挂载到 `/api/v1`，**不进入生产构建**（`vite.config.ts` 里按 `command === 'serve'` 判断，构建后可 `grep -r mock-token dist` 确认）。
- 数据在内存中，重启 dev 服务即恢复。种子里有长标题、无空格长串、带 `<img onerror>` 的恶意标题和正文、各来源收藏、带目录的文档树、完整 Markdown 样例文档。
- 按 API.md 实现版本号检查（409 带 `current`）、`client_id` 幂等（200/201）、`<mark>` 片段（与 FTS5 一样不转义正文）、multipart 上传、401、来源补全（2.5 秒后完成并让版本号加一；地址含 `fail` 时补全失败）。
- 调试入口（不属于 API.md）：`POST /api/v1/__mock/classify?on=1|0` 切换分类服务（默认关，返回 501）；`POST /api/v1/__mock/bump/:id` 模拟别处修改笔记，用来测冲突；`POST /api/v1/__mock/reset` 恢复种子数据。
- `dev/roundtrip.html`：在 dev 服务下打开，检查 Markdown 往返（标题、嵌套列表、任务列表、代码块、引用、链接、图片、表格）是否稳定。

### 连真实服务

```bash
# 在 apps/server 用临时端口和临时数据目录启动（见 apps/server/README.md）
PORT=18977 NOTE_DATA_DIR=$(mktemp -d) NOTE_PASSWORD_HASH='…' WEB_DIST=$PWD/../web/dist node src/main.ts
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
- 收到的分享存入 localStorage（`note.pendingShares`），经过登录页也不会丢；收到后用 push 方式跳到 `#/share`，返回键能回到上一页。可一次处理多条，逐条确认。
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
| 布局 | ≥1100px：侧栏 + 列表 + 阅读编辑三栏；700–1099px（平板竖屏/小横屏）：图标栏 + 列表或详情单栏；<700px：单栏 + 底部导航，进入详情时隐藏底部导航，弹窗改为底部弹出。浅色/深色跟随系统。 |

## 目录

```
src/api/        接口类型与客户端（错误码转中文说明）
src/lib/        路由、设置、离线队列、桥接、附件地址、Markdown 净化、共享数据
src/components/ 编辑器、笔记阅读编辑、来源卡片、对话框、菜单、标签输入、位置选择
src/pages/      登录、收件箱、速记、知识库、文档树、标签、搜索、分享接收
dev/            开发专用：mock 接口、Markdown 往返检查页
public/         manifest 与图标
```
