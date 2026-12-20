# apps/desktop：笔记 Windows 客户端（Tauri 壳）

用 Tauri 2 把 `apps/web` 的构建产物（`apps/web/dist`）打包成 Windows 桌面应用，界面和交互完全复用 Web。WebView 用系统自带的 WebView2，安装包约 1.5 MB。

- 应用名：笔记；主程序 `note.exe`
- 应用标识：`cn.niuwancheng.note`，**永远不能修改**（见下文「数据目录与应用标识」）
- 安装包：NSIS，**按用户安装**（`currentUser`，装到 `%LOCALAPPDATA%\笔记`，不需要管理员权限）
- 产物：`dist/note-setup-<version>-x64-unsigned.exe`、同名 `.sha256`、`dist/run.json`（打包记录）。目前没有签名，所以文件名带 `-unsigned`
- 版本号：读仓库根 `release.json` 的 `version` 字段（`scripts/version.sh`，只接受 `x.y.z`），构建时用 `--config '{"version":"…"}'` 覆盖 `tauri.conf.json`。`Cargo.toml` 里的 0.1.0 只是占位，不影响产物版本

## 功能

| 功能 | 做法 |
|---|---|
| 加载 Web | `frontendDist` 指向 `../../web/dist`，资源打进 exe。**构建前要先构建 apps/web**，壳不会自动构建它 |
| 原生环境识别 | 初始化脚本注入 `window.CapacitorCustomPlatform = { name: 'windows' }`（macOS 为 `macos`）。`@capacitor/core` 会把它当成原生平台，`Capacitor.isNativePlatform()` 为真，默认接口地址用 `https://www.niuwancheng.cn/note/api/v1`。`ShareReceiver` 没有实现，Web 会自动降级。`apps/web/src/lib/update.ts` 用 `getPlatform() === 'windows'` 判断桌面壳 |
| 单实例 | `tauri-plugin-single-instance`：再次启动时只把已有窗口调到前台 |
| 系统托盘 | 菜单项：打开笔记、速记 (Ctrl+Alt+N)、退出。左键单击托盘图标打开窗口。**关闭窗口只隐藏到托盘**，要退出得用托盘菜单的「退出」 |
| 全局快捷键 | `Ctrl+Alt+N`：显示窗口并跳到 `#/memo`（速记）。快捷键被其他程序占用时只记日志，不影响启动 |
| 窗口状态 | `tauri-plugin-window-state` 记住大小、位置、最大化。不记可见性，所以隐藏在托盘时退出，下次启动窗口仍会正常显示 |
| 外部链接 | `on_navigation`（顶层跳转）和 `on_new_window`（`target="_blank"`、`window.open`）拦截所有非应用自身的地址。http/https 交给系统浏览器打开，其他协议直接丢弃。应用内不会跳到外站 |
| 更新提示 | Web 用 `plugin:app\|version` 读版本号，再与 `https://www.niuwancheng.cn/note/download/manifest.json` 比较。打开下载页时先尝试 opener，没有权限就顶层跳转，由上面的导航拦截交给系统浏览器 |

页面来源（origin）：Windows 为 `https://tauri.localhost`（已开 `useHttpsScheme`；**以后不要改**，改了 localStorage 和 IndexedDB 会换到新的存储分区，登录信息和离线队列都会丢失），macOS 为 `tauri://localhost`。服务端默认 CORS 已经包含这几个来源（`apps/server/src/config.rs`）。

## 数据目录与应用标识（不可修改）

- WebView2 用户数据目录：`%LOCALAPPDATA%\cn.niuwancheng.note\EBWebView`。登录令牌（localStorage）和离线速记队列（IndexedDB `note-web/outbox`）都存在里面；窗口状态文件也在 `%APPDATA%\cn.niuwancheng.note`。
- 目录名由 `tauri.conf.json` 的 `identifier` 决定。**改了标识，升级后会读到一个新的空目录，等于丢了登录信息和尚未上传的速记**。JSON 不能写注释，所以有两道防护：本节说明，以及 `scripts/build-windows.sh` 和 CI 在构建前检查标识，标识不是 `cn.niuwancheng.note` 就拒绝构建。
- 同理，`useHttpsScheme`（决定页面来源）也不能改。
- 卸载时默认**保留**用户数据：卸载页的「删除应用程序数据」默认不勾选。只有用户主动勾选，或命令行带 `/DELETEAPPDATA`，才会删除上面两个目录。
- 升级（双击新版安装包覆盖）时，Tauri 模板的「已安装」页默认选「安装前卸载」，以 `uninstall.exe _?=<安装目录>` 调用旧卸载器，**不带 `/UPDATE`**。旧卸载器的确认页仍会显示「删除应用程序数据」勾选框（默认不勾）。为了防止升级途中误勾，`hooks.nsh` 让安装器在界面初始化时设置环境变量 `NOTE_INSTALLER_UPGRADE=1`，由它启动的卸载器继承这个变量，卸载钩子检测到后强制不删数据。用户从「设置 → 应用」直接卸载时没有这个变量，勾选框照常生效。
- 这道防护写在**旧版本的卸载器**里，从 0.1.0 起每个版本都带，所以以后所有升级都受保护。
- 同版本重装（默认选「添加/重新安装组件」）不调用卸载器，数据不受影响。

## 安装器行为（NSIS）

由 Tauri 2.13 的 NSIS 模板生成，加上 `src-tauri/windows/hooks.nsh`（`bundle.windows.nsis.installerHooks`）：

| 场景 | 行为 | 来源 |
|---|---|---|
| 升级时调用旧卸载器 | 安装器设置 `NOTE_INSTALLER_UPGRADE=1`，旧卸载器的钩子据此强制保留数据（见上一节） | `hooks.nsh` |
| 安装/升级/卸载时应用正在运行（包括托盘常驻） | 用 Windows Restart Manager 按完整路径检测 `note.exe`，弹窗「笔记 正在运行！点击确定以终止运行」：点确定结束进程后继续，点取消就中止安装，已装的版本不动。静默安装（`/S`）会直接结束进程；没有权限结束时提示用户手动关闭，然后中止 | Tauri 模板 `CheckIfAppIsRunning` |
| `note.exe` 被杀毒软件、索引服务或刚退出的进程短暂占用 | 安装和卸载前，用 `CreateFileW` 尝试独占打开 `note.exe`。遇到 Windows 错误 5、32、33 时自动重试，最多 10 次，每次多等 250 毫秒（合计约 13.75 秒）；重试过程写进安装详情。检测到应用正在运行时不在这里等，交给上一行的检测处理。是否在运行，看能不能打开单实例插件创建的命名互斥量 `cn.niuwancheng.note-sim`；不按进程名判断，避免把其他叫 note.exe 的程序当成本应用 | `hooks.nsh` |
| 重试用完后写入仍失败 | `AllowSkipFiles off`：NSIS 只给「重试 / 取消」，不给「忽略」，不会装出缺文件的半成品 | `hooks.nsh` |
| 降级 | 允许（Tauri 默认 `allowDowngrades: true`），数据同样保留 | 模板 |
| WebView2 | 缺少时联网静默安装（见下文） | 模板 |

安装器元数据（已核对 exe 属性）：

| 字段 | 安装包 / note.exe |
|---|---|
| 产品名（ProductName、「应用」列表 DisplayName） | `笔记`（不带版本号） |
| 版本（FileVersion / ProductVersion / DisplayVersion） | 取 `release.json` 的版本；下表实测值为 0.1.0 构建：`0.1.0`（安装包 `VIProductVersion 0.1.0.0`） |
| 发布者（CompanyName、卸载项 Publisher） | `niuwancheng.cn`（`bundle.publisher`） |
| 版权 | `© 2026 niuwancheng.cn` |
| 文件描述 | `笔记` |
| 图标 | `icons/icon.ico`（由 `apps/web/public/icon-512.png` 生成），安装包与 exe 共用 |

### 压缩方式

`bundle.windows.nsis.compression = "lzma"`：这是 NSIS 自带的 solid LZMA（`SetCompressor /SOLID lzma`），由 NSIS 自己的解码器解压，不用任何外部 7-Zip 过滤器，不会出现 NSIS 解不开的条目。载荷只有约 3.9 MB（`note.exe` 3.8 MB 加 NSIS 插件），压缩后安装包 1.5 MB，打包只需 1 秒左右，没必要为了速度换成 zlib（体积会大约翻倍），也没必要调高字典。

## 安全

- **CSP**（`tauri.conf.json` → `app.security.csp`）只允许自身资源和 `https://www.niuwancheng.cn`：
  - `default-src 'self'`，`script-src 'self'`，`object-src 'none'`，`frame-src 'none'`，`base-uri 'self'`，`form-action 'self'`
  - `connect-src 'self' https://www.niuwancheng.cn`：覆盖 API 和下载页 `manifest.json`。Tauri 会自动补上 IPC 用的 `ipc:` 和 `http://ipc.localhost`
  - `img-src 'self' data: blob: https://www.niuwancheng.cn`：`data:`、`blob:` 是页面在本地生成的图片（粘贴、预览）
  - `style-src 'self' 'unsafe-inline'`，同时设置 `dangerousDisableAssetCspModification: ["style-src"]`。原因是 Tauri 会往 style-src 注入 nonce，注入后 `'unsafe-inline'` 失效，编辑器（ProseMirror）写的行内样式就会被拦。script-src 仍由 Tauri 加 hash/nonce
- **Capabilities**（`src-tauri/capabilities/main.json`）只给主窗口一个权限 `core:app:allow-version`。托盘、快捷键、单实例、窗口状态、打开外链都在 Rust 侧完成，前端调用不到。opener 插件启动时关掉了 `open_js_links_on_click`，不注入前端脚本。实测前端调用 `plugin:opener|open_url` 会被拒绝
- `withGlobalTauri: false`，不暴露 `window.__TAURI__`。

## 界面热更新（新壳）

网页、安卓和新版桌面壳共用部署生成的界面包。桌面壳单独校验 Ed25519 签名，公钥在 `scripts/ui-public.pem`，部署机私钥在仓库外 `~/.config/note/ui-signing/private.pem`，也可通过 `NOTE_UI_SIGNING_KEY` 指定文件。私钥需要单独安全备份。缺少私钥时部署跳过桌面签名。旧版 Windows 仍需先通过原有签名安装包升级一次。

客户端只加载签名有效、时间更新且兼容的资源。新包在下次启动时试用，收到界面 ready 后才替换上一份已确认包。未确认的试用包下次冷启动时回退，原先的窗口来源和数据目录不变。

## 自动更新（0.4.0 起）

用 `tauri-plugin-updater`，代码在 `src-tauri/src/updates.rs`：
- 启动 10 秒后、之后每 6 小时读 `https://www.niuwancheng.cn/note/download/latest.json`（`scripts/release-clients.sh` 生成），有新版本就在后台下载并校验签名。
- 下载好后，Web 横幅显示「笔记 x.y.z 已下载好」，点「重启更新」立即安装。不点的话，从托盘「退出」时自动安装。安装程序以 passive 模式运行，只显示进度，不用点下一步。
- 签名密钥在仓库外：`scripts/updater-key.sh` 生成到 `~/.config/note/updater/`（私钥、口令、公钥），公钥写在 `tauri.conf.json` 的 `plugins.updater.pubkey`。`build-windows.sh` 通过环境变量把私钥交给 tauri，生成 `.exe.sig`，没有签名就构建失败。
- **私钥或口令丢了，已安装的客户端就再也收不到自动更新**，只能手动下载覆盖安装。务必和安卓签名密钥一起备份。
- 0.3.0 及更早的版本没有自动更新，需要手动装一次 0.4.0，之后自动更新。
- 只在 Windows 上检查：目前只发布 Windows 安装包。
- **未在 Windows 实机验证**：已确认构建出签名、`latest.json` 内容正确、签名能用公钥验证；下载、安装、重启的流程需要在 Windows 上跑一遍（见下方验收清单最后一项）。原有的「去下载」横幅仍保留，作为退路。

## 环境（本机 macOS arm64，2026-12-06）

| 工具 | 版本 | 安装 |
|---|---|---|
| Rust / cargo | 1.98.1 | rustup |
| Rust target | `x86_64-pc-windows-msvc` | `rustup target add x86_64-pc-windows-msvc` |
| tauri（crate） | 2.13.0 | Cargo.toml。crates.io 上的 3.0 是 alpha，不用 |
| tauri-cli | 2.13.0 | `cargo install --locked tauri-cli --version ^2.13` |
| 插件 | single-instance 2.5.5、global-shortcut 2.4.1、window-state 2.5.1、opener 2.7.3 | Cargo.toml |
| cargo-xwin | 0.24.2 | `cargo install --locked cargo-xwin` |
| LLVM（clang-cl、lld-link、llvm-rc） | Homebrew llvm（clang 23.1.7） | `brew install llvm`（keg-only，构建脚本自动加进 PATH） |
| NSIS | 3.13 | `brew install nsis` |
| Node | 26.9 | 用于 `scripts/version.sh` 和生成 `run.json` |

## 构建

```bash
# 0. 先构建 Web
cd apps/web && npm ci && npm run build && cd -

# 1. Windows 安装包（在 macOS 上交叉编译）
apps/desktop/scripts/build-windows.sh
#   → apps/desktop/dist/note-setup-<version>-x64-unsigned.exe、.sha256、run.json

# 2. macOS .app（只用于本机冒烟测试，不发布）
apps/desktop/scripts/build-macos.sh
#   → apps/desktop/src-tauri/target/release/bundle/macos/笔记.app
```

`build-windows.sh` 按 Tauri 官方文档「Build Windows apps on Linux and macOS」执行：

```bash
cargo tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --bundles nsis --config '{"version":"<version>"}'
```

- cargo-xwin 第一次构建时会下载 Windows SDK 和 MSVC CRT，缓存在 `~/.cache/cargo-xwin`（约 1.1 GB，可用 `XWIN_CACHE_DIR` 改位置）。下载这些文件即表示接受微软的许可条款。
- 官方说明交叉编译「测试得不如 Windows 上充分」，只能出 NSIS 包，不能出 MSI（WiX 只能在 Windows 上运行）。构建时出现的 `lld-link: Cannot use debug info for libcmt.lib … [LNK4099]` 和 `-OUTPUTCHARSET is disabled` 两个警告不影响产物。
- 仓库根的 `scripts/release-clients.sh --build-windows` 会调用本脚本，并从 `apps/desktop/dist/` 收录产物。

`dist/run.json`（每次打包生成）记录：版本、应用标识、目标、是否签名、产物文件名、字节数和 sha256、git 提交与工作区是否有未提交改动、嵌入的 Web 资源（`index.html` 的 sha256 和资源文件名）、NSIS 选项、各工具版本（rustc、cargo、tauri crate、tauri-cli、cargo-xwin、makensis、clang、node）、开始和结束时间。

### 备用：GitHub Actions

`ci/desktop-windows.yml` 放到仓库根的 `.github/workflows/` 后生效。它在 `windows-latest` 上先核对应用标识，再构建 Web 和 NSIS 包，上传 artifact `note-setup-<version>-x64-unsigned`。手动触发或推送 `v*` 标签时运行。本机交叉编译已经跑通，这个工作流是备用的，尚未在 GitHub 上实际运行过，也不生成 `run.json`。

## WebView2 安装方式：downloadBootstrapper

`bundle.windows.webviewInstallMode = { type: "downloadBootstrapper", silent: true }`（Tauri 默认）：

- Windows 11 和更新过的 Windows 10 都自带 WebView2 Runtime，安装时检测到已有就跳过。
- 缺少时，安装程序会联网下载微软的 bootstrapper 并静默安装。安装包不变大。
- 没选 `embedBootstrapper`：它会让安装包增加约 1.8 MB，变成原来的两倍多，但仍然要联网下载 Runtime，并不能离线安装。
- 没选 `offlineInstaller`：它约 127 MB，换来离线安装能力。但笔记本身必须联网才能用（数据在服务端），这个能力没有意义。

## 代码签名与 SmartScreen（现状：未签名）

安装包和 `note.exe` 都**没有签名**，所以文件名带 `-unsigned`，`run.json` 里 `signed: false`。在 Windows 上首次运行时，SmartScreen 会提示「Windows 已保护你的电脑」。要点「更多信息 → 仍要运行」才能继续；部分浏览器下载时也会提示「不常下载」。发布页要如实说明「未签名，会出现 SmartScreen 提示」。

以后正式签名的路径（不要用自签证书冒充，自签证书对 SmartScreen 没有作用）：

1. **Azure Trusted Signing（Artifact Signing）**：微软托管的签名服务，按月付费，个人开发者需要完成身份验证（开放地区和个人资格以微软当时的政策为准）。一般认为它比新的 OV 证书更快获得 SmartScreen 信任，但这一点以实际下载后的提示为准。签名可以在 CI 里用 `signtool` + Trusted Signing dlib，或在 Tauri 配置 `bundle.windows.signCommand` 调用 `trusted-signing-cli` 完成。
2. **OV 代码签名证书**（CA 购买，2023 年后私钥必须放在 HSM 或硬件令牌里）：需要靠下载量慢慢积累 SmartScreen 信誉。
3. macOS 上交叉编译时没有 `signtool`。签名要么用 `osslsigncode` 配合云端 HSM，要么放到 GitHub Actions 的 Windows runner 上做（见 Tauri 文档「Windows Code Signing」）。

接入签名后，`build-windows.sh` 和 CI 要去掉 `-unsigned` 后缀，`run.json` 改为 `signed: true`，并在打包后用 `signtool verify /pa` 或 `osslsigncode verify` 核对签名，核对通过才能用正式文件名。

## 验证记录（2026-12-06）

### Windows 安装包（在 macOS 上检查，**未在 Windows 实机验证**）

| 项 | 结果 |
|---|---|
| 文件 | `dist/note-setup-0.1.0-x64-unsigned.exe`：1.5 MB（1537235 字节，sha256 `1bcb2d7b…060fe`，完整值见 `.sha256` 和 `run.json`）。`file`：PE32 Nullsoft Installer self-extracting archive（NSIS-3 Unicode） |
| 内容（`7zz l`） | `note.exe`（3.8 MB，PE32+ x86-64 GUI）、`uninstall.exe`、NSIS 插件（`System.dll`、`nsis_tauri_utils.dll`、`NSISdl.dll` 等），solid LZMA |
| 安装模式 | 生成的 `installer.nsi`：`INSTALLMODE "currentUser"` → `RequestExecutionLevel user` |
| 钩子 | `installer.nsi` 已 `!include` `src-tauri/windows/hooks.nsh`，makensis 编译通过，没有「函数未被引用」警告（说明 GUI 初始化回调已经接上） |
| WebView2 | `INSTALLWEBVIEW2MODE "downloadBootstrapper"`，参数 `/silent` |
| 元数据 | `note.exe` 资源：CompanyName niuwancheng.cn、FileDescription 笔记、ProductName 笔记、FileVersion/ProductVersion 0.1.0、LegalCopyright © 2026 niuwancheng.cn；卸载项 Publisher niuwancheng.cn、DisplayVersion 0.1.0 |
| 资源 | exe 内嵌当前 `apps/web/dist` 的资源（按资源文件名核对）和平台注入脚本 |

### macOS 冒烟测试（`build-macos.sh` 构建的 release `.app`，以及一个只在临时目录构建的探针版）

| 项 | 方法 | 结果 |
|---|---|---|
| 窗口加载 | 启动 `.app` | 显示登录页，服务器地址默认 `https://www.niuwancheng.cn/note/api/v1`，说明原生环境识别生效 |
| 样式和脚本 | 截图 | 样式、图标、布局正常，没有被 CSP 拦截 |
| 关闭到托盘 | Cmd+W | 进程仍在，窗口隐藏 |
| 单实例 | 再次执行可执行文件 | 第二个进程立即退出（exit 0），原窗口重新显示，只剩一个进程 |
| 全局快捷键 | 窗口隐藏、Finder 在前台时发送 Ctrl+Option+N | 窗口出现并切到速记页（探针版预置了假令牌才能进入主界面） |
| IPC 权限 | 探针版页面里直接调用 | `plugin:app\|version` 返回 `0.1.0`；`plugin:opener\|open_url` 返回 `not allowed`；origin 为 `tauri://localhost` |
| 窗口状态 | 用 System Events 把窗口移到 (300,200)、改成 900×640，Cmd+Q 退出后重启；再在窗口隐藏时退出、重启 | 两次重启都恢复到 (300,200) 900×640，隐藏时退出后重启窗口照常显示 |
| 版本号覆盖 | `--config '{"version":"9.9.9"}'` 构建 | `Info.plist` 为 9.9.9，「关于 笔记」面板显示 Version 9.9.9（与 `plugin:app\|version` 同源）；之后已按 0.1.0 重新构建 |
| 托盘 | — | 托盘创建没有报错，但**图标是否显示、菜单项是否可用都没有验证**（辅助功能接口拿不到状态栏项），需要人工检查 |
| 登录、真实数据 | 用 curl 对 `https://www.niuwancheng.cn/note/api/v1/auth/login` 发 CORS 预检 | 包括已放行的 `https://localhost` 在内，所有来源都返回 405，原因未确认（可能还没部署）。登录和真实数据都没有测 |

截图：`/private/tmp/claude-501/s/398739081475/scratchpad/desktop-shots/`（`01-launch.png` 登录页，`02-shell-inbox-cors.png` 主界面，`03-hotkey-memo.png` 快捷键进入速记，`04-ipc-permissions.png` IPC 权限探针，`05-about-version-9.9.9.png` 版本号覆盖）。

## Windows 实机验收清单

在 Windows 10 22H2 和 Windows 11 上各做一遍，每一步记录结果和截图。数据目录指 `%LOCALAPPDATA%\cn.niuwancheng.note`。

**A. 全新安装**
1. 下载 `note-setup-<version>-x64-unsigned.exe`：SmartScreen 提示「已保护你的电脑」，点「更多信息 → 仍要运行」后能继续（未签名时的预期行为）。
2. 安装过程**不弹 UAC**；装到 `%LOCALAPPDATA%\笔记`；开始菜单出现「笔记」；「设置 → 应用」里名称是「笔记」（不带版本），版本 0.1.0，发布者 niuwancheng.cn。
3. 右键 `note.exe` → 属性 → 详细信息：文件说明、产品名称、版本、版权与上文元数据表一致；图标正确。
4. 在缺少 WebView2 的系统上（如 Windows Sandbox）安装时，会联网静默安装 WebView2。

**B. 启动、登录、离线速记**
5. 启动后显示登录页，服务器地址为线上地址；登录成功，能浏览收件箱、知识库和搜索（同时验证服务端 CORS 放行 `https://tauri.localhost`）。
6. 断网，用 Ctrl+Alt+N 打开速记，记两条；界面显示待上传。**先不要联网**，从托盘退出应用。
7. 关闭窗口后托盘仍在；托盘「打开笔记」「速记」「退出」都正常；左键单击托盘图标能打开窗口；已运行时再从开始菜单启动只会聚焦原窗口。
8. 调整窗口大小和位置、最大化后退出，再启动时状态一致；多显示器下拔掉副屏后窗口不会落在屏幕外。
9. 笔记正文和来源卡片里的外部链接用默认浏览器打开，应用内不会跳走；`javascript:` 和 `file:` 链接没有反应。

**C. 升级（数据保留）**
10. 用下一个版本的安装包（版本号更高）覆盖安装，应用此时**未运行**。「已安装」页保持默认的「安装前卸载」，旧卸载器弹出确认页时**故意勾上**「删除应用程序数据」：安装成功，启动后仍是登录状态，第 6 步的离线速记还在，联网后能补传（验证升级防护）。
11. 应用**正在运行并隐藏在托盘**时，直接运行新版安装包：弹出「笔记 正在运行！点击确定以终止运行」。点取消，安装中止，旧版仍能正常启动；再运行一次点确定，进程被结束，安装完成，数据还在。
12. 同一版本再装一次（重装）：数据还在。
13. 静默升级：`note-setup-….exe /S`，应用正在运行时会被结束，装完后数据还在。
14. 被占用重试（可选）：用 PowerShell `$f=[IO.File]::Open("$env:LOCALAPPDATA\笔记\note.exe",'Open','Read','None'); Start-Sleep 5; $f.Close()` 在安装开始前锁住文件 5 秒。安装详情里应出现「被占用（错误 32），… 重试」，然后安装成功。

**D. 卸载**
15. 从「设置 → 应用」卸载：不需要管理员权限；「删除应用程序数据」默认**不勾选**；卸载后程序目录被删除，数据目录**保留**。重新安装后仍是登录状态。
16. 再卸载一次并勾选「删除应用程序数据」：数据目录被删除，重新安装后需要重新登录。

**E. 特殊账户和路径**
17. 新建一个**中文用户名**的本地账户（如「测试用户」），登录后完成 A1–A3、B5、D15。
18. 在用户名或安装目录**带空格**的情况下重复安装和启动。安装器的目录页可以改路径，例如改成 `%LOCALAPPDATA%\Programs\My Note`。
19. 高 DPI（150%、200%）下界面清晰，托盘图标清晰。

**F. 自动更新（0.4.0 起）**
20. 装好 0.4.0 并登录，发布更高版本后重新打开应用：约 10 秒后后台下载，15 秒左右出现「笔记 x.y.z 已下载好」横幅。点「重启更新」：应用退出，安装程序只显示进度（passive，不弹「正在运行」确认），装完自动打开新版本，仍是登录状态，离线速记还在。
21. 不点横幅，从托盘「退出」：同样自动安装，下次打开就是新版本。
22. 把 latest.json 里的 signature 改坏（只在测试目录里改）：不会出现横幅，日志里是签名校验失败，旧版照常使用。

## 已知限制

- **未在 Windows 实机验证**。上面的结果都是在 macOS 上通过文件检查和 macOS 版冒烟测试得到的；安装器钩子（占用重试）只做了编译检查。
- 未签名，会触发 SmartScreen（见上文）。
- 应用正在运行时，安装器的做法是「提示后结束进程」（Restart Manager 强制关闭），不是「等它自己退出」。被结束前一刻正在写入的数据可能没写完；已经进入离线队列（IndexedDB）的速记不受影响。
- 占用重试只覆盖 `note.exe`（安装包里唯一的程序文件）。卸载器 `uninstall.exe` 和 WebView2 数据目录没有重试；卸载时数据目录默认保留，不会去删它。重试用完后写入失败，由用户在「重试 / 取消」弹窗里选择。旧文件没有备份和回滚机制，取消后需要重新运行安装包。
- 杀毒软件长时间（超过约 14 秒）锁定文件、或把 `note.exe` 隔离的情况，安装器无能为力，只能提示重试。
- 升级防护依赖环境变量从安装器传给它启动的卸载器。如果用户先单独运行旧卸载器、并勾选「删除应用程序数据」，数据会按用户的选择删除。
- 安装器钩子（占用重试、升级防护、互斥量检测）只经过 makensis 编译检查，没有在 Windows 上实际跑过。
- GitHub Actions 工作流不生成 `run.json`，也没有实际运行过。
- 平台识别依赖 `@capacitor/core` 读取 `window.CapacitorCustomPlatform` 的内部行为（9.1.0 已核对）。升级 Capacitor 主版本后要复查：登录页默认地址应仍是线上地址。
- CSP 只放行 `https://www.niuwancheng.cn`，带来三个影响：
  - 来源卡片的封面图大多来自第三方 CDN（小红书、B 站等），会被 `img-src` 拦截。Web 端对加载失败的封面会直接隐藏。
  - 笔记正文里直接引用的外站图片（Markdown `![](https://外站/…)`）同样显示不出来；上传到服务端的附件不受影响。
  - 登录页可以改服务器地址，但改成其他域名（或本地 `http://127.0.0.1`）会被 `connect-src` 拦截，桌面端只能连线上服务。
  如果需要，可以放宽 `img-src https:`，或由服务端代理外站图片。
- 没有系统分享接收（Windows 没有对应的分享入口），「保存分享」页只能手动粘贴。
- 没有自动更新（没有接入 Tauri updater）。现在由 Web 层比较 manifest 后提示用户去下载页。
- 快捷键固定为 Ctrl+Alt+N，不能修改。被占用时快捷键失效，但不会报错给用户（只写日志）。
- 安装目录默认是中文名 `%LOCALAPPDATA%\笔记`（来自产品名）。NSIS 是 Unicode 版，理论上没有问题，但还没有在中文用户名账户下实测。
- macOS 版只用于开发冒烟，没有签名和公证，不发布。
