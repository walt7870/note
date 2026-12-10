# apps/mobile：笔记 安卓壳（手机 / 平板）

用 Capacitor 把 `apps/web` 的构建产物打包成 APK，并在原生层实现 `ShareReceiver` 插件，接收其他 app 分享来的文字、链接、图片和文件；0.5.0 起还有 `FileShare` 插件，把「文件」里的文件发给微信等其他应用。桥接契约见 `docs/API.md`「安卓壳与 Web 的桥接」。

- appId：`cn.niuwancheng.note`，应用名：笔记
- Web 资源：`../web/dist`（Vite `base: './'`，hash 路由），WebView 内地址为 `https://localhost/#/...`

## 环境要求

| 项 | 版本 | 说明 |
|---|---|---|
| Capacitor | 9.1.0（`@capacitor/core` / `android` / `cli`） | 2026-12 npm `latest` |
| Android Gradle 插件 | 9.4.1 | Capacitor 9 模板自带 |
| Gradle | 9.8.2 | 用项目自带 `android/gradlew`，无需全局 gradle |
| JDK | 21 | 本机 Corretto 21.0.8 |
| compileSdk / targetSdk | 37 | minSdk 26（Android 8.0） |
| Android SDK | `platforms;android-37.0`、`build-tools;37.0.0` | 本机原先只有 34/35/36，已用 sdkmanager 安装 |
| Node | ≥ 24（`@capacitor/cli` 的 engines） | 本机 26.9 |

安装缺少的 SDK 组件：

```bash
yes | ~/Library/Android/sdk/cmdline-tools/latest/bin/sdkmanager "platforms;android-37.0" "build-tools;37.0.0"
```

`android/local.properties`（已被忽略）写的是本机 SDK 路径 `sdk.dir=...`；换机器时由 Android Studio 生成或手写。

## 构建

```bash
cd apps/mobile
npm install

# 正式：先构建 apps/web，再同步到安卓工程
npm run sync          # = npm --prefix ../web run build && cap sync android
npm run apk:debug     # = cd android && ./gradlew assembleDebug
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`（约 4.3 MB）。正式签名包见下文「签名与发布」。

**正式构建前必须先构建 apps/web**：`webDir` 指向 `../web/dist`，该目录不存在时 `cap sync` 会报错。apps/web 还没就绪时，可以用本目录的占位页验证壳本身：

```bash
npm run apk:placeholder   # 复制 @capacitor/core 的 capacitor.js 到 placeholder-www，CAP_WEB_DIR=placeholder-www 同步并打 debug 包
```

占位页（`placeholder-www/index.html`）会监听 `shareReceived`、调用 `getPending()`、用 `convertFileSrc` 读一遍返回的图片，并把结果打印到页面和 logcat（`Capacitor/Console`，前缀 `[ShareReceiverDemo]`）。**用占位页打的包不能发给自己日常使用**，换成正式资源要重新 `npm run sync`。

其他命令：

```bash
npm run open                                   # 用 Android Studio 打开 android/
cd android && ./gradlew connectedDebugAndroidTest   # 在已连接的设备/模拟器上跑分享仪器测试（会卸载应用）
```

## 桥接实现说明

代码：`android/app/src/main/java/cn/niuwancheng/note/ShareReceiverPlugin.java`、`MainActivity.java`。不依赖任何第三方分享插件。

### 接口（与 docs/API.md 一致）

```ts
interface SharedItem {
  text?: string; subject?: string;
  files: { path: string; mime: string; name: string; size?: number }[];
  skipped?: { name: string; reason: 'too_large' | 'unreadable' | 'too_many' }[];   // 0.5.0 起
}
interface ShareReceiverPlugin {
  getPending(): Promise<{ items: SharedItem[] }>;   // 取出即清空
  release(o: { paths: string[] }): Promise<void>;   // 0.5.0 起
  addListener(event: 'shareReceived', cb: (item: SharedItem) => void): Promise<PluginListenerHandle>;
  addListener(event: 'shareReceiving', cb: (s: { active: boolean; count: number }) => void): Promise<PluginListenerHandle>;  // 0.5.0 起
}
```

- 没有的字段不出现（不会给 `text: null`）；`files` 始终存在，可能是空数组。
- 文字和链接都在 `text` 里，壳不拆分链接，由 Web/服务端解析。
- `files[].path` 是缓存目录里的绝对路径（`/data/user/0/cn.niuwancheng.note/cache/shared/<时间戳>-<序号>.<扩展名>`），`name` 是来源提供的展示文件名（已去掉路径分隔符），`mime` 来自 ContentResolver。

### 接收什么

`MainActivity` 为 `launchMode="singleTask"`，intent-filter：

| action | mimeType |
|---|---|
| `ACTION_SEND` | `*/*`（0.4.0 及以前为 `text/*`、`image/*`） |
| `ACTION_SEND_MULTIPLE` | `*/*`（0.4.0 及以前为 `image/*`） |
| `ACTION_VIEW` | `content://` 的 `*/*`，即「用其他应用打开」（0.5.0 起） |
| `ACTION_PROCESS_TEXT` | `text/plain` |

分享菜单、以及任意应用里选中文字后的浮动菜单都显示为「存到笔记」。选中文字只读取 `EXTRA_PROCESS_TEXT`，不回写结果，来源应用的文字不会被改动；投递时带 `via: "select"`。

### 拖放（分屏 / 小窗）

`MainActivity` 给 WebView 挂 `OnDragListener`，转给插件的 `onDrag`：
- 拖动内容含 `text/*`、`image/*` 或 `text/uri-list` 时接收，整个窗口都是落点；拖动过程用 `dropState` 事件通知 Web 显示「松手保存到笔记」。
- 松手时用 `Activity.requestDragAndDropPermissions` 取得临时读取授权，文字（含 HTML 转纯文本）和图片按分享同样的规则处理，复制完释放授权；投递时带 `via: "drop"`，进入同一个确认页。
- 代价：拖进正在编辑的正文不会插在光标处，而是进确认页。
- 限制：只有两个应用同时可见（分屏、小窗）才能拖到；vivo「拖放直达」顶部的应用图标行是系统和合作方白名单，第三方应用进不去。

解析：`EXTRA_TEXT`、`EXTRA_SUBJECT`（用 `getCharSequenceExtra`，兼容传 Spanned 的 app）；`EXTRA_STREAM` 单个或列表，没有时回退读 `ClipData`。

文件复制规则（0.5.0 起；0.4.0 及以前只复制图片，单张 20 MB、最多 9 张）：
- 只接受 `content://`；`file://` 和指向本应用自己 ContentProvider 的地址一律忽略（防止把应用私有文件当分享读出）。
- 任意类型；单个超过 1 GB 的丢弃（边读边计数，不信任来源报的大小），一次最多 20 个。没收下的写进 `skipped`（`too_large` / `unreadable` / `too_many`），Web 据此提示，不再静默丢弃。
- 类型取 ContentResolver，拿不到或是 `application/octet-stream` 时依次用 intent 的类型、文件扩展名推断。
- 目标文件名由壳生成，不用来源文件名；`name` 只用于显示和上传时的文件名。
- 复制在后台单线程里做，不阻塞界面，期间推送 `shareReceiving`；`cache/shared` 里超过 24 小时的文件在插件加载时清理，Web 上传完调用 `release` 提前删除。
- 文字、标题、文件都没有、也没有被跳过的文件时直接忽略，原因只写 logcat（标签 `ShareReceiver`）。

### 发给其他应用（FileShare，0.5.0 起）

代码：`FileSharePlugin.java`。Web 在「文件」的菜单和预览里显示「发送到…」：
- 壳用文件的签名下载地址下载到 `cache/share-out/<时间戳>/<原文件名>`（对方看到的就是这个文件名，按 UTF-8 字节截断并保留扩展名），只允许 https，跟随最多 5 次 https 跳转（S3 预签名地址），最大 2 GB，先检查剩余空间。
- 用 FileProvider（`${applicationId}.fileprovider`，`cache-path`）地址发 `ACTION_SEND`，同时写 `ClipData` 和 `FLAG_GRANT_READ_URI_PERMISSION`，打开系统分享面板（标题「发送到」），用 `EXTRA_EXCLUDE_COMPONENTS` 不列出笔记自己。
- 下载进度用 `shareProgress` 事件，`cancel()` 断开连接；面板打开后 `shareFile` 即 resolve，不知道对方是否真的收到，界面不提示「已分享」。
- 缓存：下一次分享时清掉半小时前的，插件加载时清掉一天前的。
- 不接微信开放平台 SDK：发出去的是普通文件，不是带缩略图的卡片。

### 投递规则（不重复、不丢）

1. 冷启动和运行中（`onNewIntent`）都走插件的 `handleOnNewIntent`，只处理 SEND / SEND_MULTIPLE / PROCESS_TEXT（拖放不经过 intent，直接走第 2 步）。
2. 处理完后，在 Capacitor 插件线程判断：Web 已注册 `shareReceived` 监听就推送事件；否则放进待处理队列。一条分享只走其中一条路。
3. `getPending()` 会等正在复制的分享处理完再返回，返回后清空队列。
4. 同一个 intent 处理后打上标记；Activity 重建（`savedInstanceState != null`）或从最近任务重新打开（`FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`）时，不会再次投递当初的分享。
5. WebView 刷新时 Capacitor 会清空所有监听，这期间到达的分享进入队列，页面重新加载后由 `getPending()` 取到。

### Web 侧要做的事（壳不硬编码路由）

壳**不跳转路由**，由 Web 层收到分享后自行进入 `#/share`。Web 启动时按这个顺序：

```ts
import { Capacitor, registerPlugin } from '@capacitor/core';

if (Capacitor.isPluginAvailable('ShareReceiver')) {
  const ShareReceiver = registerPlugin<ShareReceiverPlugin>('ShareReceiver');
  // 先挂监听，再取队列；两者不会给出同一条
  await ShareReceiver.addListener('shareReceived', (item) => openShare([item]));
  const { items } = await ShareReceiver.getPending();
  if (items.length) openShare(items);
}
// openShare：把 items 放进状态，location.hash = '#/share'
// 读图片：fetch(Capacitor.convertFileSrc(file.path)).then(r => r.blob()) 后上传 /attachments
```

前提和注意：
- **apps/web 必须依赖 `@capacitor/core`（9.x）**，用它的 `registerPlugin` / `convertFileSrc` / `isPluginAvailable`。原生桥只注入了最基础的 `window.Capacitor`，没有 `registerPlugin`（占位页一开始就因此报 `registerPlugin is not a function`）。
- **接口地址要写绝对地址** `https://www.niuwancheng.cn/note/api/v1`：壳里页面来源是 `https://localhost`，相对路径会打到壳内置的静态资源服务器。认证用 `Authorization: Bearer`（不靠 Cookie），服务端 CORS 已按 docs/API.md 放行 `https://localhost`。壳只允许 HTTPS，本地开发的 `http://127.0.0.1:18940` 在壳里访问不了，联调用线上地址或 HTTPS 隧道。
- 页面不是用户点击触发的跳转（比如收到分享后自动 `location.hash = '#/share'`）时，在模拟器 WebView 113 上实测（壳层探针，早于 Web 接入）不会留下可后退的历史记录，返回键会直接退出应用；Web 层现已改为 push 跳转、返回键可回上一页（见 `apps/web/README.md`），真机上仍待复测。如果希望在分享页按返回键回到首页，Web 层需要在分享页里自己处理（例如在分享页提供「完成/取消」按钮，返回到 `#/` 时用 `replace`）。
- 一次可能取到多条待处理分享（冷启动前连续分享了几次），分享页要能处理数组。

### 其他壳行为

- **网络**：只允许 HTTPS。Manifest `usesCleartextTraffic="false"` + `network_security_config.xml`（全局禁止明文、只信任系统证书），Capacitor `server.androidScheme: 'https'`、`cleartext: false`、`allowMixedContent: false`。
  - 页面来源是 `https://localhost`，请求线上接口属于跨域：服务端要对该来源放行 CORS（含 `Authorization` 头和预检），或 Web 层改用 CapacitorHttp。
- **返回键**：`OnBackPressedCallback`：WebView 能后退就后退，否则 `finish()` 退出。已支持预测性返回（`enableOnBackInvokedCallback`）。
- **平板 / 分屏**：不锁方向（`screenOrientation="unspecified"`），`resizeableActivity="true"`，`configChanges` 覆盖尺寸、方向、深浅色等，旋转和分屏调整大小时不重建 Activity、不重载页面。
- **状态栏与安全区**：Capacitor 9 内置 `SystemBars`，配置 `insetsHandling: 'css'`、`initialViewportFitValueHint: 'cover'`；`MainActivity` 开启 edge-to-edge。
  - WebView（Chromium）< 140：Capacitor 给 WebView 加内边距，内容不会被状态栏和导航条挡住。
  - WebView ≥ 140：页面要在 viewport 里写 `viewport-fit=cover`，并用 `env(safe-area-inset-*)` 或壳注入的 `--safe-area-inset-*` CSS 变量给顶栏、底栏留白。apps/web 的 `index.html` 应写：`<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`。
  - 状态栏图标颜色跟随系统深浅色（`style: 'DEFAULT'`）。
- **图标**：自适应图标，墨绿底（`#2F5D50`）+ 白色「纸张 + 三行字」几何图形，带 Android 13 主题图标（monochrome）。启动页只有纯色背景（浅色 `#F7F7F5` / 深色 `#1C1C1E`），Android 12+ 由系统显示应用图标。
- **调试**：debug 包可用 `chrome://inspect` 调试 WebView；release 包自动关闭。

## 应用内更新（0.4.0 起，`AppUpdatePlugin.java`）

两条路，互不依赖：

**界面热更新**：界面（apps/web）改动不必再发 APK。
- 每次 `deploy/deploy.sh` 都会把 Web 构建打成 `app-update/bundle-<id>.zip`，连同 `app-update/bundle.json`（`id`、`built_at`、`sha256`、`size`、`min_shell_api`）随这次发布一起原子切换。
- 壳启动 5 秒后在后台读 `bundle.json`。只接受比当前界面更新（`built_at` 更大）、没被拉黑、`min_shell_api` 不超过本壳 `SHELL_API` 的包。下载后校验 sha256，解压到 `files/bundles/<id>/`（防目录穿越、限制大小和文件数），再核对包里的 `build-info.json`。
- 下次冷启动时切换（Web 横幅也提供「现在更新」）。切换用 Capacitor 自带的 serverBasePath，页面来源仍是 `https://localhost`，登录、离线速记、待确认分享都不受影响。
- **试用与回滚**：新包先是「试用」，Web 首屏渲染后调用 `ready()` 确认。20 秒内没确认，立即回到上一个确认过的包或安装包自带的界面；连续两次冷启动都没确认（比如启动就崩），下次启动时回滚。回滚的包会被拉黑，不再下载。
- 装了新 APK 后一律回到安装包自带的界面，旧下载全部删除。
- 界面开始依赖新的原生能力时，调高 `apps/web/vite.config.ts` 的 `MIN_SHELL_API`，并给壳的 `SHELL_API` 加一，旧壳就不会下载这份界面，改为提示装新 APK。

**APK 一键更新**：发布页有更高版本时，横幅和「设置 → 客户端」显示「下载并安装」。
- 第一次会跳到系统的「安装未知应用」设置，允许后再点一次。
- 下载发布页的 APK，依次核对 sha256（来自 manifest）、包名、版本号（等于 manifest 的 `version_code` 且比已装的高）、签名证书（必须包含已安装应用当前的证书），全部通过才打开系统安装界面。用户仍要在系统界面点一次「更新」，这是安卓对非商店应用的要求。
- 任何一步失败都退回「去下载」，到发布页手动下载。

**验证方式**（2026-12-08，模拟器 API 34，release 签名的 `releaseTest` 包）：
```bash
cd android && ./gradlew assembleReleaseTest -PnoteVersionName=0.2.9 -PnoteVersionCode=2
```
`releaseTest` 与 release 同签名、但可调试（`run-as` 能改数据），只用于测试，不发布。已验证：
- 0.2.9 一键更新到线上 0.3.0（首次跳设置、允许后下载、校验、系统安装、装好后为 0.3.0）。
- 放一个不会调用 `ready()` 的坏界面包：20 秒后自动回到自带界面并拉黑。
- 连续两次启动 5 秒内强制停止：第三次启动时回滚并拉黑。
- 线上部署后后台下载新界面包，「现在更新」切换、确认，冷启动后仍是新包（页面里读到的 `build-info.json` 是下载的版本）。

## 已做的验证（2026-12-06，模拟器 API 34，WebView 113）

| 场景 | 方法 | 结果 |
|---|---|---|
| intent-filter 生效 | `cmd package query-activities` 查 SEND text/plain、SEND image/png、SEND_MULTIPLE image/jpeg | 都能解析到本应用；SEND_MULTIPLE text/plain 不会解析到（符合预期） |
| 冷启动文字分享 | `am force-stop` 后 `am start -a SEND -t text/plain --es EXTRA_TEXT "测试 https://b23.tv/xxxx" --es EXTRA_SUBJECT ...` | 进入队列 → `getPending` 取到 `{"text":"测试 https://b23.tv/xxxx","subject":"B站标题","files":[]}` |
| 运行中文字分享 | 应用在前台时再发一次 | 走 `shareReceived` 事件，未进队列 |
| 重新进入不重复 | 再从启动器打开 | 不再投递 |
| 进程被杀后恢复不重复 | 冷启动分享 → HOME → `am kill` → 从最近任务点回 | Activity 重建，`getPending` 取到 0 条 |
| 相册图片（MediaStore） | 运行中 `am start -a SEND -t image/png -d <uri> --eu EXTRA_STREAM <uri> --grant-read-uri-permission` | 走事件，复制 391 字节，`name` 为 a.png，可读 |
| 冷启动单图 | 仪器测试 `sendSingleImage_copiesToCache` | 复制 4096 字节，`convertFileSrc` 可读，mime `image/png` |
| 多图上限 | 仪器测试 `sendMultiple_limitsCountAndSize`：13 张，其中 1 张 11 MB | 11 MB 那张被丢弃，只保留 9 张，全部可读 |
| `file://` 地址 | `am start ... --eu EXTRA_STREAM file:///sdcard/...` | 被拒绝，只保留文字 |
| 返回键 | 点两次页面链接后按三次返回 | 前两次后退，第三次退出 |
| 平板尺寸 | `wm size 2560x1600` 横屏 | 布局铺满，状态栏不遮挡内容 |

用 adb 模拟相册分享时，只给 `--eu EXTRA_STREAM` 加 `--grant-read-uri-permission` 会报无权限，要同时用 `-d` 传同一个 URI 才能授权；真实 app 分享时由系统处理授权。

未覆盖：WebView ≥ 140 的 edge-to-edge 分支（模拟器 WebView 是 113）；WebView 刷新期间到达的分享（逻辑见「投递规则」第 5 条，未实测）；各 app 的真实分享内容（见下方清单）。

## 真机测试清单

装 debug 包（`adb install -r app-debug.apk`），打开 `chrome://inspect` 或 `adb logcat -s ShareReceiver Capacitor/Console`，每个来源分享一次，把实际收到的内容填进表格（文本只记格式，敏感内容打码）。手机和平板各测一遍；每个来源分别测「应用未运行（冷启动）」和「应用在后台（热启动）」。

| 来源 | 操作 | 冷/热 | 实际 text | 实际 subject | 实际 files（数量 / mime / name） | 是否进入 #/share | 备注 |
|---|---|---|---|---|---|---|---|
| 微信公众号文章 | 右上角 ··· → 分享/用浏览器打开后再分享 | | | | | | 微信可能不提供系统分享，记录实际可用路径 |
| 微信聊天图片 | 长按图片 → 分享/保存后从相册分享 | | | | | | |
| 小红书笔记 | 分享 → 更多/复制链接 | | | | | | 预期：文案 + xhslink |
| 小红书图片 | 保存后从相册多选分享 | | | | | | 测 9 张以上 |
| B站视频 | 分享 → 更多 | | | | | | 预期：标题 + b23.tv |
| 知乎回答/文章 | 分享 → 更多 | | | | | | 预期：标题 + 链接 |
| 浏览器（Chrome / 系统浏览器） | 菜单 → 分享 | | | | | | 预期：URL，可能带 subject=页面标题 |
| 相册 | 单张 / 多张 / 超过 10 MB 的长截图 | | | | | | |
| 微信聊天文件 | 打开 PDF/Word → 右上角 ··· →「用其他应用打开」 | | | | | | 0.5.0 起，预期走 `ACTION_VIEW`，进入存到「文件」 |
| 文件管理器 | 选多个文件 → 分享 | | | | | | 0.5.0 起，测 20 个以上和超过 1 GB |
| 笔记 →「发送到…」 | 文件菜单 → 发送到 → 微信 → 文件传输助手 | | | | | | 0.5.0 起，核对文件名、大小、能否打开 |

另外检查：
- 分享菜单里显示「存到笔记」和正确的图标。
- 分屏状态下分享、横竖屏切换后页面不重载、不丢输入。
- 断网时分享：壳仍收到内容，Web 层提示稍后上传。
- 深色模式下状态栏图标可见。

## 签名与发布

正式包统一用 `scripts/release-clients.sh` 构建（见 `apps/download/README.md`），版本取仓库根 `release.json`：`version` → versionName，`android_version_code` → versionCode。`android/app/build.gradle` 在构建时读取它，不要再手改 gradle 里的版本号。

### 签名密钥

```
~/.config/note/android/            权限 700
  release.jks                      PKCS12，RSA 4096，别名 note，有效期 100 年（权限 600）
  keystore.properties              storeFile / storePassword / keyAlias / keyPassword（权限 600）
```

- `scripts/android-keystore.sh`：不存在时生成密钥和随机口令，口令只写入 `keystore.properties`，不出现在命令行参数和输出里。已存在时只检查，**绝不覆盖**；`release.jks` 和 `keystore.properties` 缺一个就报错停止，提示从备份恢复。`--check` 只检查不生成。
- **必须备份整个目录**（密码管理器或加密盘）。安卓只允许同一签名的包覆盖安装；密钥丢了，用户只能先卸载再装，卸载会清掉手机里还没上传的离线速记。
- 当前证书 SHA-256：`43:C5:BD:4F:AB:3C:31:DB:01:1B:C0:F0:CA:71:D5:74:5A:6A:46:96:4D:6D:05:7F:F4:45:59:81:6E:43:30:34`（2026-12-06 生成）。发布页和 manifest 的 `apk.cert_sha256` 展示的就是它。

`build.gradle` 读取签名信息的顺序：

1. 环境变量 `NOTE_ANDROID_STORE_FILE`、`NOTE_ANDROID_STORE_PASSWORD`、`NOTE_ANDROID_KEY_ALIAS`、`NOTE_ANDROID_KEY_PASSWORD`（例如 CI）；
2. `NOTE_ANDROID_KEYSTORE_PROPERTIES` 指向的 properties 文件；
3. `~/.config/note/android/keystore.properties`；
4. `android/keystore.properties`（旧位置，已被 `android/.gitignore` 忽略）。

都没有时 release 不签名，产物是 `app-release-unsigned.apk`，发布脚本会拒绝发布。

### 只构建 APK

```bash
npm run sync                                 # 构建 apps/web 并 cap sync
cd android && ./gradlew assembleRelease      # → app/build/outputs/apk/release/app-release.apk（约 1.1 MB，R8 已开启）
```

发布脚本在构建之后还会检查：

- `apksigner verify --print-certs` 必须通过，只能有一个签名者，证书指纹必须等于 `release.jks` 的指纹（防止误用 debug 签名）；
- `aapt2 dump badging` 里的 versionName、versionCode 必须与 `release.json` 一致，minSdk 换算成「Android x 及以上」写进 manifest。

### 版本规则

- 每次发布都要增大 `android_version_code`。脚本会读取线上 manifest，不大于已发布的就拒绝。
- 同一个 `version` 不能换包：线上已有该版本且 SHA-256 不同，上传会被拒绝。同一份源码重复构建，得到的 APK 字节一致（已实测），可以重复执行。
- 回退：发布页保留上一个版本的安装包。安卓不允许直接装低版本，回退需要先卸载，卸载前确认速记都已同步。

### 应用内更新提示

`@capacitor/app` 已加入依赖，Web 层用 `App.getInfo().version` 和线上 manifest 比较，有新版本时显示可关闭的横幅（每个版本关闭一次），点「去下载」用系统浏览器打开发布页。见 `apps/web/src/lib/update.ts`。

## 以后接 iOS 和鸿蒙

两端都要实现**同名插件 `ShareReceiver`、同样的 `getPending` / `shareReceived` 语义和 `SharedItem` 结构**，Web 层代码不改。

### iOS（Capacitor iOS）

- `npm i @capacitor/ios@9 && npx cap add ios`，需要 Xcode 和 CocoaPods / SPM。
- iOS 的分享入口是 **Share Extension**（独立 target），不是 intent：
  - 主应用和扩展开启同一个 App Group（如 `group.cn.niuwancheng.note`）。
  - 扩展把文字、URL、图片（同样限制 10 MB、9 张）写进 App Group 共享容器，记录一条待处理分享，然后用自定义 URL scheme（如 `cn.niuwancheng.note://share`）唤起主应用，或提示用户打开主应用。
  - 主应用的 `ShareReceiver` 插件（Swift，`CAPPlugin` + `CAPBridgedPlugin`）在启动和 `application(_:open:)` 时读取共享容器：Web 已监听就 `notifyListeners("shareReceived", ...)`，否则放进队列等 `getPending()`。
  - `files[].path` 返回主应用可读的绝对路径（从共享容器复制到主应用 caches），Web 侧同样用 `convertFileSrc`。
- ATS 默认只允许 HTTPS，与安卓一致；`server.iosScheme` 保持默认 `capacitor`，CORS 要放行 `capacitor://localhost`。
- 安全区：在 `capacitor.config.ts` 里设置 `ios.contentInset`，并配合 CSS 的 `env(safe-area-inset-*)`。

### 鸿蒙 NEXT（ArkTS + ArkWeb 壳）

Capacitor 不支持鸿蒙，需要单独写一个 ArkTS 工程（DevEco Studio），用 `Web` 组件加载同一份 `apps/web/dist`：

- 资源放进 `rawfile`，用 `resource://rawfile/index.html` 或自定义 scheme 加载；hash 路由无需改动。
- 在 Web 组件注入一个 `window.Capacitor` 兼容层（`javaScriptProxy` / `registerJavaScriptProxy`），至少提供：`isPluginAvailable('ShareReceiver')`、`getPlatform()`、`convertFileSrc(path)`，以及 `ShareReceiver.getPending()` 和 `addListener('shareReceived')`。也可以让 Web 层抽一个 `bridge` 模块，按平台选择 Capacitor 或鸿蒙实现。
- 分享入口：在 `module.json5` 的 UIAbility `skills` 里声明 `ohos.want.action.sendData`，`uris` 写 `text/*`、`image/*`；在 `onCreate` / `onNewWant` 里从 `want.parameters` 或系统分享（`@kit.ShareKit` 的 `systemShare.getSharedData`）取文本和文件 URI。
- 图片复制到应用缓存（`context.cacheDir`），同样限制 10 MB、9 张；`convertFileSrc` 返回 Web 能读的地址（例如通过 `onInterceptRequest` 拦截自定义前缀后读取文件）。
- 冷启动入队、运行中推送事件、`getPending` 取出即清空，规则与安卓完全一致。
- 网络：只用 HTTPS；返回键在 `onBackPress` 里调 `webController.accessBackward()` / `backward()`，不能后退时退出。

## 已知问题

- Capacitor 9 的 SystemBars 在 WebView 113 上，于页面早期注入安全区 CSS 时，控制台会报一次 `Error injecting safe area CSS: TypeError: Cannot read properties of null (reading 'style')`。这是 Capacitor 自身的问题，那条分支本来就用 WebView 内边距处理安全区，显示正常。等 Web 层接入后，在新版 WebView 上再确认。
- 收到分享后，Web 层自动跳到 `#/share` 不会留下可后退的历史记录，返回键会直接退出（见上文「Web 侧要做的事」）。
- 分享文本类文件（如 `.txt`，走 `text/*` + `EXTRA_STREAM`）时只取 `EXTRA_TEXT`，文件本身不复制。
- 被丢弃的图片（超过 10 MB、超过 9 张、无权限读取）只记日志，Web 层看不到原因。
- 待处理队列只在内存里：分享进来后、Web 取走之前进程被系统杀掉，这条分享会丢失（已复制的图片留在缓存里，24 小时后清理）。
- `android/app/src/main/res/xml/file_paths.xml` 沿用模板（FileProvider 未导出，本应用没有主动分享文件的功能，暂未收窄）。
