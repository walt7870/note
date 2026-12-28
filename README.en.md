English | [中文](README.md)

# note

A personal note app in the spirit of Yuque. Content shared from other apps and quick memos land in an inbox first; you then file them by hand into spaces, folders and tags, and search everything with full-text search. Agents such as Claude Code and Codex can search and read the notes through the `note` CLI and `note-mcp`.

- **Current version**: 0.5.0 (the source of truth is [`release.json`](release.json))
- **Server**: Rust (axum + SQLite FTS5), a single static binary run by systemd
- **Clients**: one web UI wrapped for every platform: browser / PWA, Android phones and tablets (Capacitor), Windows (Tauri); iOS and HarmonyOS are planned
- **Multi-user**: email + password sign-in, invite-only sign-up, email verification and password reset, data isolated per user
- **Look and feel**: three built-in presets, crisp, paper and soft; admins set a site template and each user can layer personal preferences on top
- **Agent access**: personal API tokens + the `note` CLI / `note-mcp`
- **Live site**: <https://www.niuwancheng.cn/note/>; client downloads: <https://www.niuwancheng.cn/note/download/>

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture.en-dark.svg">
  <img alt="Architecture: the desktop browser and Windows client (Tauri) and the Android phone and tablet app (Capacitor) and the Clipper browser extension reach the Rust note-server (axum, systemd; SQLite + FTS5, attachments; data isolated per user, invite sign-up, email verification) through openresty; the local note CLI and note-mcp use a personal API token on the same HTTPS API for Claude Code and Codex" src="docs/diagrams/architecture.en.svg">
</picture>

- Every client loads the same `apps/web` build. Native features, such as receiving Android system shares, live only in the shells and talk to the web layer through the bridge contract in [`docs/API.md`](docs/API.md) (section 安卓壳与 Web 的桥接).
- note-server is the only write path. The API lives under `/note/api/v1`, and the same process serves the web app and the `/note/download/` page.
- The CLI, the MCP server and the web app all use the same REST API; there is no side channel.
- Components, data model, image pipeline, auto-update, deployment, security boundaries and key decisions are written up in [`docs/ARCHITECTURE.en.md`](docs/ARCHITECTURE.en.md).

## Features

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/capture-flow.en-dark.svg">
  <img alt="Data flow: shares, memos and create_memo land raw text in the inbox, manual triage files notes into spaces and tags, agents search with search_notes and log reuse with record_usage; data is private and per user, raw text stays out of public repos" src="docs/diagrams/capture-flow.en.svg">
</picture>

| Feature | What it does |
|---|---|
| Inbox | Shares and memos arrive here, grouped by source, ready for bulk filing |
| Quick memo | Open and type. Offline memos go into a queue (IndexedDB) and upload once you are back online, without duplicates |
| System share (Android) | Share text, links or images from any app and confirm on the share screen to save a note. From 0.5.0 it also takes any file, such as PDF, Word or archives (via Share or Open with, up to 1 GB each), and saves it to a folder in Files |
| Source enrichment | After saving, a background job fetches title, author and cover (Bilibili API, Open Graph). If that fails, the original shared text is kept. Guarded against SSRF |
| Spaces | Space → folder tree → Markdown document, edited with TipTap. Autosave; on a version conflict you choose, nothing is silently overwritten |
| Tags | Many-to-many, with namespaces by convention, e.g. `topic:kv-cache`, `series:<series id>` |
| Home and Apps | Pin shortcuts and see recent notes. A linked personal Flow account can display authorized apps. Choose the startup page under Me |
| Tasks | Resume pending tasks on another device, find results and revoke access. Choose a computer or an enabled cloud workspace in Work, then confirm the chat |
| Devices | Discover active transfer peers, configure local limits and review the last 20 successful transfers |
| Send to AI | Choose where Work should run DSH and where to save the result. Use your own computer, including an existing DSH pairing, or open a cloud workspace in a browser when enabled. Review the task before sending. Return one result within 30 minutes or paste a reply manually |
| Archive meetings | Connect Memo AI from Apps with read access. Preview and save summaries, notes, actions and the source link or paste minutes manually |
| Transfer | From 0.6.2 on web and Android, open Files → Transfer on both devices with the same account. Pick a device and file, then accept and save on the other device. Discovery needs connectivity. WebRTC is preferred, with temporary relay via Note if both ends allow it. LAN only disables relay. Each device sets a per-account limit of 1–1024 MB (default 128 MB). The smaller limit applies |
| Files | Folders plus files of any type: upload from your device (drag and drop, real progress) or paste a link and let the server fetch it in the background; images, PDF, audio, video and text preview in the page. Stored on the server's disk or in S3-compatible storage; 5 GB per user and 1 GB per file by default. From Android 0.5.0, Send to… hands a file to WeChat or any other app |
| Requests | Write up what you need: title, Markdown body, status, priority and attachments. Share a request with a team or a teammate, who can read it but not change it. Teams are joined with an invite code. Readable in the web app, with `note reqs` and over MCP |
| Vault | Store logins and API keys, encrypted on the server. They stay hidden until you click Show, and every reveal is recorded in an access log. AI tools need a token with the separate "Read secrets" permission to read them |
| Sharing | Requests, vault items, notes and files share the same way: with a team, with teammates (read-only), or through a public link with an expiry, access code and view limit that you can revoke at any time (vault links must expire). The Shared page lists what's shared with you and what you've shared |
| Full-text search | SQLite FTS5; CJK text is indexed as single characters plus bigrams; results are scoped to the user |
| Accounts and admin | Invite sign-up, email verification, password reset; admins manage invites, users, the sign-up mode and the site template |
| Appearance | Preset, accent color, reading font, font size, measure and density; settings that fail contrast checks can't be saved; light/dark follows the system or a manual switch |
| Agent access | Personal API tokens (`read` / `usage` / `write`), the `note` CLI and `note-mcp` |
| Auto-classification (reserved) | `POST /notes/:id/classify`, supporting OpenAI, Anthropic, Gemini and OpenAI-compatible relays. Off by default; returns 501 until configured |

## Quick start (local development)

You need Node ≥ 22.18 (Node ≥ 24 to build the Android shell) and Rust ≥ 1.85.

### Web app with the mock API

No server needed; good for UI work:

```bash
cd apps/web
npm ci
npm run dev          # http://127.0.0.1:5173/
```

`npm run dev` mounts the mock API from `dev/mock/` (dev server only; it never ships in a production build). Test accounts, invite codes and debug endpoints are listed in [`apps/web/README.md`](apps/web/README.md) (section 模拟接口（mock）).

### Server

```bash
cd apps/server
# Listens on 127.0.0.1:18940; data goes to apps/server/.data
NOTE_MAIL_LOG=1 cargo run -- serve
```

In a second terminal, create the first admin (you type the password twice at a hidden prompt; never pass it as an argument):

```bash
cd apps/server
cargo run -- user create --email admin@example.com --admin
curl -s http://127.0.0.1:18940/note/api/v1/health
```

- `NOTE_MAIL_LOG=1` prints verification and reset emails to the log instead of sending them. Accounts created from the command line count as verified.
- Run `npm run build` in `apps/web` first and the debug server will serve `apps/web/dist` on its own; open <http://127.0.0.1:18940/note/>.
- Environment variables (`PORT`, `BASE_PATH`, `NOTE_DATA_DIR`, SMTP and so on) and admin commands are documented in [`apps/server/README.md`](apps/server/README.md).

### Web app against the local server

```bash
cd apps/web
NOTE_API_PROXY=http://127.0.0.1:18940/note/api/v1 npm run dev
```

### Tests

```bash
(cd apps/server && cargo test)
(cd packages/agent && npm test)
(cd packages/theme && npm test)
```

## Clients

Download page: <https://www.niuwancheng.cn/note/download/>. It puts the installer for your device first, also highlights the browser extension for desktop Chrome and Edge visitors, and lists size, SHA-256 and install steps on every card. Installers and the extension zip are also attached to GitHub Releases (<https://github.com/walt7870/note/releases>; the repository is private, so you need access).

| Platform | Installer | Requirements |
|---|---|---|
| Android phone / tablet | `note-<version>.apk` | Android 8.0 or later |
| Windows | `note-<version>-x64-setup-unsigned.exe` | Windows 10/11 64-bit; if WebView2 is missing, the installer fetches and installs it silently |
| Browser extension "笔记剪藏" (Note Clipper) | `note-clipper-<version>.zip` | Desktop Chrome or Edge 116 or later; unzip and use "Load unpacked" with Developer mode kept on |
| Everything else (Mac, iOS, HarmonyOS, …) | Nothing to install | Open <https://www.niuwancheng.cn/note/> in a browser; it can be installed as a PWA |

- **Windows builds are unsigned.** Neither the installer nor `note.exe` carries a code signature, hence the `-unsigned` suffix. On first run SmartScreen shows "Windows protected your PC"; click "More info → Run anyway". Some browsers also warn that the file is not commonly downloaded. Signing options are covered in [`apps/desktop/README.md`](apps/desktop/README.md) (section 代码签名与 SmartScreen).
- **Android signing certificate SHA-256**:

  ```
  43:C5:BD:4F:AB:3C:31:DB:01:1B:C0:F0:CA:71:D5:74:5A:6A:46:96:4D:6D:05:7F:F4:45:59:81:6E:43:30:34
  ```

  The download page shows the same fingerprint. Android only lets a package update an installed app if both are signed with the same key.
- **Updating**: install the new version over the old one; your sign-in and any memos not yet uploaded are kept. Uninstalling on Windows also keeps user data by default. The app compares its version with the published one and shows a dismissible notice when an update is available.
- **Browser extension**: clip pages, selections and images, and sync your saved items from Xiaohongshu, Bilibili, Zhihu and Douyin, written with your personal API token. To update, unzip over the existing folder and click "Reload" on the extensions page; the `key` in `manifest.json` pins the extension ID, so settings are kept. See [`apps/clipper/README.md`](apps/clipper/README.md).

### Android system share

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/share-sequence.en-dark.svg">
  <img alt="Sequence: another app shares via Android to the ShareReceiver plugin, which queues on cold start or emits an event when running; the web #/share page posts /share and uploads attachments; the server files it in the inbox and enriches asynchronously behind an SSRF guard" src="docs/diagrams/share-sequence.en.svg">
</picture>

Incoming shares are kept on the device, so they survive a detour through the sign-in screen. Each share is saved with a fixed `client_id`, so retries never create duplicates. Build steps, bridge details and the on-device test checklist are in [`apps/mobile/README.md`](apps/mobile/README.md).

## Agent access

`packages/agent` ships the `note` CLI and `note-mcp`, a stdio MCP server. Both can only see the notes of the account that owns the token. The full guide is [`docs/AGENTS-INTEGRATION.md`](docs/AGENTS-INTEGRATION.md).

1. **Create a token**: sign in to the web app and go to Settings → API tokens (设置 → API 令牌). The token is shown only once.

   | Use | Scopes |
   |---|---|
   | Day-to-day search and usage logging from Claude Code / Codex (recommended) | `read,usage` |
   | Letting an agent write memos or upload and import files | `read,usage,write`, plus `NOTE_MCP_WRITE=1` when registering the MCP server |
   | Read-only scripts | `read` |

2. **Install and save the token**:

   ```bash
   cd packages/agent
   npm ci
   npm link       # puts note and note-mcp on your PATH
   note login     # server URL (Enter = default), then the hidden token
   note status
   ```

   The token is stored in `~/.config/note/config.json` (mode 600) and is never accepted as a command-line argument. `NOTE_BASE_URL` and `NOTE_TOKEN` override the config file.

3. **Register the MCP server** (no token in the command; `note-mcp` reads the config file itself):

   ```bash
   claude mcp add -s user note -- note-mcp
   codex mcp add note -- note-mcp
   ```

4. **Use the CLI**:

   ```bash
   note search "KV Cache" --tag topic:kv-cache --limit 10 --json
   note get <id> --md
   note usage <id> --project blog --ref docs/ai/kv-cache.md
   note files ls 资料 && note files put report.pdf --to 资料/2026 && note files get <id>
   ```

MCP tools: `search_notes`, `get_note`, `list_spaces`, `list_tree`, `list_inbox`, `list_recent`, `list_tags`, `record_usage`, `export_markdown`, the file tools `list_files`, `get_file` and `download_file`, plus `create_memo`, `upload_file`, `import_file_url` and `create_folder`, which must be enabled explicitly.

## Deployment

### Self-host with containers (recommended for new installs)

```bash
git clone https://github.com/walt7870/note.git && cd note
mkdir -p data && sudo chown 10001:10001 data   # needed on Linux; skip on Docker Desktop
docker compose up -d --build                 # then open http://127.0.0.1:18940/
docker compose exec -it note note-server user create --email you@example.com --admin
```

All state lives in the mapped `./data` directory (database, images, files, vault key). The image runs as a non-root user with a read-only root filesystem. Configuration, reverse proxy, S3, backup and upgrades: [`deploy/docker.en.md`](deploy/docker.en.md).

### systemd deployment (how this project runs in production)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/deployment.en-dark.svg">
  <img alt="Deployment: the Mac builds the web app and a static musl binary, uploads to /opt/note/releases and switches current; systemd runs the note service on 127.0.0.1:18940 behind openresty 443 /note/ and sends mail through the local PMail; data in /var/lib/note (including the downloads/ page and installers), installers also on GitHub Releases; daily backups kept 14 days" src="docs/diagrams/deployment.en.svg">
</picture>

The binary is cross-compiled locally with `cargo zigbuild` into a statically linked musl executable, so the server needs no Rust, Node or docker. Full instructions, including migration, rollback and account management, are in [`deploy/README.md`](deploy/README.md). The key steps:

1. Local toolchain: `brew install zig`, `cargo install cargo-zigbuild`, `rustup target add x86_64-unknown-linux-musl`.
2. On the server, create `/opt/note/releases` and `/etc/note`, write `/etc/note/note.env` (mode 600) from [`deploy/note.env.example`](deploy/note.env.example), and include [`deploy/openresty-location.conf`](deploy/openresty-location.conf) in the openresty site config.
3. Run the deploy script locally. It builds the web app, cross-compiles, uploads, installs the systemd unit, takes an online database backup before switching, and rolls back automatically if the health check fails:

   ```bash
   deploy/deploy.sh                          # ssh prefix from NOTE_SSH, which can live in deploy/local.env (see deploy/local.env.example)
   deploy/deploy.sh "ssh <user>@<host>"      # any other server
   ```

4. Create or reset an admin. Run this in a **real terminal window** on your machine (the script refuses pipes and Claude Code's `!` prefix); the password travels to the server only over ssh's stdin:

   ```bash
   deploy/set-password.sh you@example.com
   ```

5. Email (optional): PMail on the server provides SMTP (127.0.0.1:587 with STARTTLS, or 465 with TLS). Put the SMTP password in its own file, `/etc/note/smtp-pass` (`root:note`, 640), and point `NOTE_SMTP_PASS_FILE` at it from `note.env`; never write the password into `note.env` itself. Without email the app still works: an admin marks addresses as verified and resets passwords by hand.
6. Daily backups: copy [`deploy/note-backup.cron`](deploy/note-backup.cron) to `/etc/cron.d/note-backup`; backups are kept for 14 days. Sync the attachments directory separately.

Check: `curl -s https://www.niuwancheng.cn/note/api/v1/health` should return `{"ok":true,...}`.

## Releasing clients

Versions are changed in one place only, [`release.json`](release.json) at the repository root: `version` is the version for every client, `android_version_code` is the Android versionCode (it must go up with every release), and `notes` are the release notes. The Android `build.gradle`, the Windows build script and the web app all read from it, so don't bump versions anywhere else.

```bash
# Build and verify into dist-release/ (no upload)
scripts/release-clients.sh
# Also cross-compile the Windows installer
scripts/release-clients.sh --build-windows
# Upload and switch atomically, then create GitHub release v<version>
scripts/release-clients.sh --upload --github
# Re-upload without rebuilding
scripts/release-clients.sh --upload --skip-build
```

- The Android signing key lives outside the repository in `~/.config/note/android/` and is created by `scripts/android-keystore.sh`, which never overwrites an existing key. **Back up that directory.** Lose the key and users have to uninstall and reinstall, which wipes memos that haven't been uploaded yet.
- The script packs the browser extension (`apps/clipper/pack.sh`; with `--skip-build` it reuses the existing zip, and warns and skips it if there is none) and checks the version inside the zip. It checks that the APK certificate matches the previous release, that the versionCode is higher than the published one, and that a version number never gets a different package (the extension zip included). `--github` also requires that release-related directories have no uncommitted changes.
- The download page keeps the installers and extension zips of every released version; the changelog lists them all. Details are in [`apps/download/README.md`](apps/download/README.md) and the header comment of `scripts/release-clients.sh`.

## Repository layout

| Directory | Contents |
|---|---|
| `apps/server` | Server: Rust (axum + rusqlite / FTS5), cross-compiled to a static binary |
| `apps/web` | The web UI (React + Vite + TipTap), shared by all clients |
| `apps/mobile` | Android shell (Capacitor) with native plugins `ShareReceiver` (incoming shares), `FileShare` (sending files) and `AppUpdate` (in-app updates) |
| `apps/desktop` | Windows client (Tauri 2, NSIS installer) |
| `apps/clipper` | Browser extension "笔记剪藏" (Chrome / Edge, MV3) |
| `apps/download` | Generator for the product site (`/note/site/`) and the download page |
| `packages/agent` | API client, `note` CLI, `note-mcp` |
| `packages/theme` | Theme templates: presets, validation, three-layer merge, contrast checks, CSS variables |
| `deploy` | Deploy scripts, systemd unit, openresty config, backups |
| `scripts` | Client releases, Android signing key |
| `docs` | Plan, API contract, agent integration, UI mockups, diagrams |

## Documentation

The documents below are written in Chinese, except the architecture overview, which also has an English version.

| Document | Covers |
|---|---|
| [`docs/ARCHITECTURE.en.md`](docs/ARCHITECTURE.en.md) ([中文](docs/ARCHITECTURE.md)) | Overall architecture: components, data model, entry points, auto-update, deployment, security boundaries, key decisions |
| [`docs/PLAN.md`](docs/PLAN.md) | Plan and settled decisions |
| [`docs/PLAN-requirements.md`](docs/PLAN-requirements.md) | Scope and trade-offs of requests and team sharing (Chinese) |
| [`docs/PLAN-sharing-vault.md`](docs/PLAN-sharing-vault.md) | Scope and trade-offs of sharing, public links and the vault (Chinese) |
| [`docs/API.md`](docs/API.md) | API contract: notes, shares, attachments, bridge, theme templates, multi-user accounts, files, requests and teams |
| [`docs/AGENTS-INTEGRATION.md`](docs/AGENTS-INTEGRATION.md) | Installing the `note` CLI and `note-mcp`, tokens, registration, tool reference |
| [`deploy/README.md`](deploy/README.md) | Deployment, upgrades, email, account management, backup and rollback |
| [`deploy/docker.en.md`](deploy/docker.en.md) | Container deployment: data directory, configuration, reverse proxy, S3, backup and upgrades |
| [`apps/server/README.md`](apps/server/README.md) | Server build, environment variables, admin commands, implementation notes |
| [`apps/web/README.md`](apps/web/README.md) | Web development, mock API, implementation notes, theme runtime |
| [`apps/mobile/README.md`](apps/mobile/README.md) | Android shell build, share bridge, signing and release, iOS and HarmonyOS plans |
| [`apps/desktop/README.md`](apps/desktop/README.md) | Windows client build, installer behavior, signing status |
| [`apps/clipper/README.md`](apps/clipper/README.md) | Browser extension install, update, site sync and development |
| [`apps/download/README.md`](apps/download/README.md) | Download page and `manifest.json` |
| [`packages/theme/README.md`](packages/theme/README.md) | Theme template format and merge rules |
| [`docs/design/README.md`](docs/design/README.md) | Mockups of the three visual directions |
| [`docs/diagrams/README.md`](docs/diagrams/README.md) | Sources and export steps for the diagrams on this page |

## Security and privacy

- **Per-user isolation**: every endpoint reads and writes only the current account's data; anything belonging to someone else returns 404. Full-text search and signed attachment URLs are scoped per user as well.
- **Tokens**: an API token is shown once, at creation, and can be revoked from the web app at any time. Locally it lives only in `~/.config/note/config.json` (mode 600), never in command-line arguments, MCP registration commands or any repository. Disabling an account invalidates its tokens immediately.
- **Passwords** are entered only via stdin or a terminal prompt and never appear in arguments or logs. The SMTP password sits in its own file; classifier API keys are read from environment variables only.
- **No raw note text in public repositories**: notes may contain copyrighted material. When citing them in a public repo such as the blog, distill the ideas, rewrite them and credit the source. `note-mcp` tells agents this rule when it initializes.
- **Exports never go into a git repository**: `export_markdown` writes only to `~/.cache/note/export/` or directories explicitly allowed in `NOTE_EXPORT_DIRS`, and both `note export` and `export_markdown` refuse any target inside a git repository, submodules and worktrees included.
- **Fetching**: source enrichment never bypasses logins or anti-bot measures; it rejects private and loopback addresses after DNS resolution and validates every redirect hop.

## Do not change

These identifiers determine where clients keep their data or who they are to the OS. **Once released, they must never change.** Changing one means an update opens a fresh, empty data directory (losing the sign-in and any offline memos not yet uploaded), or the new build can't install over the old one.

- **Android appId `cn.niuwancheng.note`** (`apps/mobile/capacitor.config.ts`, `apps/mobile/android/app/build.gradle`): Android would treat the build as a different app, so it can't update in place and the old app's data stays behind.
- **Android signing key** (`~/.config/note/android/release.jks`, outside the repository): with a different key, new builds can't update the installed app; users must uninstall and reinstall.
- **Browser extension `key`** (`apps/clipper/manifest.json`, extension ID `niofcpnikdohhfaajgecaicfcffhmjkg`): removing or replacing it changes the extension ID, so the browser treats an update as a different extension and the server address, token and sync history must be set up again.
- **Tauri identifier `cn.niuwancheng.note`** (`apps/desktop/src-tauri/tauri.conf.json`): it names the WebView2 data directory, so changing it makes an update start from a new, empty one. `build-windows.sh` and CI check it before building.
- **Tauri `useHttpsScheme`** (`.use_https_scheme(true)` in `apps/desktop/src-tauri/src/lib.rs`, page origin `https://tauri.localhost`): changing it changes the page origin, which moves localStorage and IndexedDB to a new storage partition.
- **Windows updater signing key** (outside the repo in `~/.config/note/updater/`; the public key is in `tauri.conf.json`): if the private key is lost, installed clients can no longer accept updates and users must reinstall by hand. Back it up separately.

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). You may use, modify and redistribute it; if you run a modified version as a network service, you must offer its users the modified source code.

Third-party libraries in `apps/clipper/vendor/` keep their own licenses (see the `LICENSE-*.txt` files there).
