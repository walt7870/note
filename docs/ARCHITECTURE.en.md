English | [中文](ARCHITECTURE.md)

# Architecture

This document describes the current architecture of note: which parts it is made of, how data comes in and moves around, how each client is updated, where it is deployed, and the key decisions and fixed identifiers behind it. For API details, [`API.md`](API.md) is authoritative; plans and phases are in [`PLAN.md`](PLAN.md) and [`PLAN-media-jobs.md`](PLAN-media-jobs.md) (both in Chinese). This document reflects version 0.4.0 (2026-12-08) and is updated when the architecture changes.

## 1. Overview

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/architecture.en-dark.svg">
  <img alt="Architecture: desktop browsers and the Windows client, Android phones and tablets, and the Note Clipper browser extension reach the Rust note-server through openresty; data lives in SQLite + FTS5 and an attachments directory; the local note CLI and note-mcp use the same API with a personal token" src="diagrams/architecture.en.svg">
</picture>

Four principles run through the whole design:

1. **The server is the only write path.** All data is read and written through the `note-server` REST API (`/note/api/v1`) and stored in one SQLite file plus an attachments directory on the server. Clients only cache and never hold authoritative data. The one exception is the offline queue for quick memos, which is replayed idempotently by `client_id` once the network is back.
2. **One web UI, wrapped per platform.** The browser, Android (Capacitor) and Windows (Tauri) all load the same `apps/web` build. Native capabilities (system share, selected text, drag and drop, in-app updates) live only in the shells and are bridged to the web app through plugins; the bridge contract is in `API.md`, section "Android shell ↔ web bridge".
3. **Agents get no side door.** The `note` CLI and `note-mcp` use the same API as the web app, authorized by the user's personal API token with scopes (`read` / `usage` / `write`, plus `admin` for administrators); the server enforces them on every endpoint.
4. **Data is isolated per user.** Every record belongs to one user, and accessing someone else's resource always returns 404. Full-text search, signed attachment URLs and image storage accounting are per user as well. The one exception is Requests: an author can share a request with a team they belong to or with a teammate, and readers get read-only access (see 3.7). Notes and Files stay private to their owner.

## 2. Components

| Component | Directory | Stack | Responsibility |
|---|---|---|---|
| note-server | `apps/server` | Rust, axum, rusqlite (bundled SQLite + FTS5), lettre | API, auth, storage, search, image processing, source enrichment, email, serving the web app and download directory |
| Web | `apps/web` | React, Vite, TipTap | All user-facing screens; base path `/note/`; also the bundled assets of the Android shell |
| Android shell | `apps/mobile` | Capacitor 7 | System share, "Save to note" on selected text, split-screen drag and drop, UI bundle hot update and APK updates |
| Windows client | `apps/desktop` | Tauri 2, NSIS | Tray-resident, single instance, auto-update (`tauri-plugin-updater`) |
| Browser extension "Note Clipper" | `apps/clipper` | Chrome / Edge MV3 | One-click save of the current page; sync of "My favorites" from supported sites |
| CLI / MCP | `packages/agent` | Node.js | The `note` command line and `note-mcp` (stdio), for scripts, Claude Code and Codex |
| Themes | `packages/theme` | TypeScript | Theme presets, validation, three-layer merge, contrast checks; the server's `theme.rs` validates the same format |
| Website and downloads | `apps/download` | Static generation | The `/note/site/` website, the `/note/download/` release page and `manifest.json` |
| Deployment | `deploy`, `scripts` | Bash, systemd, openresty | Build, upload, version switch, backup, client releases |

## 3. Server

### 3.1 Process and request path

note-server is a statically linked musl binary run by systemd. It listens only on `127.0.0.1:18940`, with openresty reverse-proxying `/note/` on port 443. One process handles:

- `/note/api/v1/*`: the REST API (routes in `app.rs`; `errors.rs` returns a uniform `{error:{code,message}}`);
- `/note/`: the web build (`static_files.rs`: `index.html`, `bundle.json` and `build-info.json` are not cached; hashed assets are cached long-term);
- `/note/download/*`: the release page and installers (`downloads.rs`, public, no auth; `latest.json` is not cached);
- background jobs: source enrichment, email and reprocessing of old attachments all run asynchronously in-process without blocking requests.

The request body limit is the same in openresty and the service (20 MB + 256 KB). Oversized requests get a JSON error rather than an HTML 413/502, so clients can show the reason directly. File uploads are the one exception: `/files/upload` is not bound by that limit; the service checks the per-file limit and the user's quota while streaming, and openresty raises the limit and turns off request buffering for that path only.

### 3.2 Modules

| Layer | Modules | Notes |
|---|---|---|
| Entry | `main.rs`, `server.rs`, `admin.rs` | Starts the service; admin subcommands (create users, issue invites, change quotas, …; the result is always printed on the last line) |
| Routing and auth | `app.rs`, `auth.rs`, `account.rs` | Routes, CORS, session and token checks, login rate limiting; sign-up, verification, password reset, personal tokens, admin endpoints |
| Domain | `store.rs`, `users.rs`, `attachments.rs`, `collection.rs`, `share.rs`, `theme.rs`, `import_xhs.rs` | Notes, spaces, tags, sources, usage records; users and invites; attachments; site-favorites sync; share parsing; theme templates; import |
| Processing | `media.rs`, `enrich.rs`, `netguard.rs`, `mail.rs`, `classifier.rs` | Image subprocess; source enrichment; SSRF-safe fetching; SMTP; classification suggestions (off by default) |
| Requests and teams | `requirements.rs`, `teams.rs` | Request CRUD, sharing and visibility rules, attachments; teams, members and invite codes |
| Files | `files.rs`, `objstore.rs` | Folders, uploads, remote fetch and downloads for Files; storage backends (server-local or S3-compatible, with a hand-written S3 signer and no SDK) |
| Foundation | `db.rs`, `tokenize.rs`, `text.rs`, `ulid.rs`, `jsutil.rs`, `config.rs` | Connections and migrations; CJK tokenization; Markdown excerpts; IDs; helpers matching the early Node version's semantics; environment configuration |

The server started as a Node app and was rewritten in Rust on 2026-12-06, feature by feature, after which the Node version was removed. Comments such as "corresponds to Node `xxx.ts`" in some modules are left over from that rewrite.

### 3.3 Data model

The database is a single SQLite file (WAL mode) with a schema version table and ordered migrations (`MIGRATIONS` in `db.rs`), migrated to the latest version on startup. Main tables:

| Table | Content |
|---|---|
| `users`, `invites`, `invite_uses`, `email_tokens`, `user_settings`, `settings` | Accounts, invite codes and their use, email verification and reset tokens, personal settings, site settings (including the site theme template) |
| `tokens` | Session and personal API tokens, stored as SHA-256 only, with scope and expiry |
| `spaces` | Spaces (knowledge bases) |
| `notes` | Notes: `kind` (memo / clip / doc / folder), `status` (inbox / filed / archived / trash), `space_id` + `parent_id` form the tree, `version` for optimistic concurrency, `client_id` for de-duplicating offline replays |
| `note_tags` | Tags, many-to-many, with namespace conventions (`topic:`, `series:`, `blog:`) |
| `sources` | Source: app, original link, author, cover, enrichment state |
| `usages` | Usage records: which note was used by which article or video of which project |
| `attachments` | Images: de-duplicated by content SHA-256, with size, variants and processing state; counted against image storage |
| `notes_fts` | FTS5 full-text index; rowid maps to `notes.seq` |
| `files` | Files: folders and files share one table (`kind`), `parent_id` forms the tree; each row records its storage backend, the server-generated object name, and the fetch state (ready / importing / failed) |
| `teams`, `team_members` | Teams (name, invite code) and members (owner / member) |
| `requirements`, `requirement_shares` | Requests (title, body, status, priority, `version`) and share targets (a team or a person). Attachments are `files` rows with `parent_id = req:<request id>` |

Full-text search does not rely on SQLite's tokenizer for Chinese: `tokenize.rs` splits runs of CJK characters into single characters plus overlapping bigrams and lowercases Latin words, both at write and query time, before handing them to FTS5. Any two-character fragment therefore matches.

Editing uses optimistic concurrency: a save carries the `version` it read; if the note was changed elsewhere, the server returns 409 with the current content and the user chooses which to keep. Nothing is overwritten silently.

### 3.4 Authentication and isolation

- Passwords are verified with scrypt; login, sign-up, email and similar endpoints are rate-limited per time window.
- Web sessions and personal API tokens are random tokens stored only as SHA-256. A personal token is shown once at creation, can be revoked at any time, and stops working as soon as the account is disabled.
- The administrator chooses the sign-up mode (invite code / open / closed; invite code by default), and new accounts must verify their email. Mail is sent asynchronously through SMTP on the server itself; failures are only logged.
- Every query carries the current user's condition; cross-user access returns 404 and does not reveal whether a resource exists.

### 3.5 Image pipeline

Images are the part of a collection most likely to leak private data and most likely to overload a small server, so they have their own design:

1. **Intake**: images only, typed by magic bytes rather than extension or declared MIME; up to 20 MB each, 50 per note, and 2 GB of image storage per user by default (adjustable by the admin). Content is de-duplicated by SHA-256.
2. **Subprocess processing**: untrusted images are decoded in a subprocess (`note-server media-process`), and release builds use `panic = "abort"`, so a crashing or memory-hungry decoder only ends the subprocess. The parent uses a semaphore to run one at a time, with a 90-second timeout per job; above roughly 50 megapixels the image is only stripped of location, with no thumbnails generated.
3. **Location stripping**: metadata bytes are edited in place to remove GPS from EXIF and XMP without re-encoding, so quality is unchanged; HEIC / AVIF are converted to JPEG for display.
4. **Variants**: `thumb` (short side 360), `preview` (long side 1600) and `orig`. Lists and grids use thumbnails, full-screen viewing uses the preview, and the original is served only to its owner.
5. **Backfill**: old attachments uploaded before an upgrade are queued for processing after startup.

On a release build, a 48-megapixel photo takes about 0.3 seconds with a subprocess peak of about 281 MB. systemd caps the whole service at 640 MB (`MemoryHigh=448M`), hence one image at a time.

### 3.6 Files

Files is drive-style storage separate from notes. It accepts any file type and has its own quota apart from image attachments (5 GB per user and 1 GB per file by default).

1. **Storage backends**: server-local (`files/` under the data directory) or S3-compatible storage. Each file records which backend it lives in, so changing the configuration only affects new files. Object names are generated by the server and unrelated to file names. S3 uses a hand-written SigV4 (multipart for large files), verified against the AWS documentation's test vectors and a real MinIO.
2. **Upload**: the request body is the file itself. It is streamed to a temporary file while computing SHA-256 and checking the per-file limit and the user's quota, then moved into storage. Each user can run at most 4 transfers at once, and quota is reserved as "used + in progress" so concurrent uploads cannot overshoot together.
3. **Fetch from link**: the server downloads in the background through `netguard.rs`, connecting only to public addresses and checking every redirect hop; at most 2 at a time site-wide and 30 per user per hour. Progress is kept in memory and polled by the web app; on restart, in-progress fetches are marked failed and the user can retry.
4. **Download**: signed URLs (valid 7 days, the same signing scheme as image attachments), no token needed; the Android and Windows shells hand downloads to the system browser. The default is `attachment`; only images, PDF, audio/video and text can be previewed in the page, text is always served as `text/plain`, and HTML, SVG and the like are download-only, so stored files cannot run scripts under the site's domain. With S3, downloads default to a 302 to a presigned URL, so traffic does not pass through the server.

### 3.7 Requests and teams

1. **Visibility is computed at read time**: the author; or the request is shared with a team that both the author and the reader currently belong to; or it is shared with the reader directly and the two currently share at least one team. Membership changes (leaving, removal, deleting a team) take effect immediately without cleaning up share rows, and requests a user cannot see return 404. Direct sharing also requires a common team, so sharing cannot be used to probe for accounts on the site.
2. **Read-only sharing**: readers see the body and attachments but cannot edit, delete or change sharing. Edits use the same optimistic concurrency as notes (`version`; on 409 the author chooses which version to keep).
3. **Attachments reuse Files**: uploads go through `/files/upload?req_id=`, with the same storage, type detection and signed downloads. The rows live under `req:<id>`, stay out of the Files list and search, and count toward the author's file storage. Links are signed as the author; readers get links valid for 24 hours (authors 7 days), and deleting a request deletes its objects.
4. **Teams**: anyone can create a team, and others join with an invite code. Owners can rename, reset the code, remove members and delete the team. Joining is rate-limited per user to stop code guessing.

### 3.8 Outbound fetching

Source enrichment (expanding short links, reading Open Graph, getting titles and uploaders from Bilibili's public API) goes through `netguard.rs`: after DNS resolution only public addresses are allowed, the connection goes to exactly the address that was checked (preventing DNS rebinding), every redirect hop is checked, and size and time are limited. Fetching never bypasses logins or anti-bot measures; on failure the original share text is kept and marked for later enrichment.

Site-favorites sync deliberately does not fetch from the server: the extension reads the favorites in the user's own browser with the user's own login on that site, then submits them with the personal token to `POST /import/collection`. The server never touches any site's cookies; it only checks work links and cover domains against an allowlist.

## 4. Clients

### 4.1 Web

React + Vite with hash routing (`#/space/:id` and so on), so the same build can be dropped into the Android shell and Tauri without relying on server-side route fallback. The editor is TipTap, with content stored as Markdown; it autosaves and lets the user choose on conflict. The quick-memo offline queue lives in IndexedDB and is replayed by `client_id` once online. Themes are merged in three layers: built-in preset → the admin's site template → personal preferences; a theme that fails the contrast check cannot be saved.

For development, `apps/web/dev/mock` provides a mock API with demo data, so every page runs without a server; screenshots and UI acceptance checks use it.

### 4.2 Android shell

Capacitor loads the bundled web build (page origin `https://localhost`) and sends API requests to the live service. The native side consists of three plugins:

| Plugin | Capability |
|---|---|
| `ShareReceiver` | Receives system shares (`ACTION_SEND` / `SEND_MULTIPLE`), "Open with" (`ACTION_VIEW`, since 0.5.0), the selected-text menu item "Save to note" (`ACTION_PROCESS_TEXT`), and text or images dragged in from split screen or floating windows (WebView drop listener). Items are queued on cold start and pushed as events while running; the web app saves them after confirmation at `#/share`: text and images become notes, other files go to Files |
| `FileShare` | Since 0.5.0: downloads a file from Files into the cache and opens the system share sheet through a FileProvider, e.g. to send it to WeChat |
| `AppUpdate` | UI bundle hot update and one-tap APK download and install; see section 6 |

New plugins exist only in new APKs, so the web app uses `Capacitor.isPluginAvailable` to decide whether to show the related entry, and UI bundles can still be pushed to old shells (`min_shell_api` unchanged). `min_shell_api` is raised only when the UI cannot work without a new native capability.

The row of target apps at the top of vivo's "drag to app" feature is an allowlist of system and partner apps that third-party apps cannot join, so the selected-text menu and split-screen drag and drop serve as alternative entry points.

### 4.3 Windows client

A Tauri 2 shell loading the bundled web build (page origin fixed at `https://tauri.localhost`), tray-resident and single-instance. The NSIS installer installs per user and needs no admin rights. Auto-update is covered in section 6.

### 4.4 Browser extension

An MV3 extension that talks to the service with a personal token. It has two capabilities: one-click save (`activeTab`, so it only gets access to the current page when you click the toolbar button, use the context menu or press the shortcut), and sync of "My favorites" from Xiaohongshu, Bilibili, Douyin and Zhihu (one space per site; permission for a site is requested only when the user enables it in settings). The extension has a fixed `key`, so its ID never changes and settings survive in-place upgrades.

### 4.5 Agent access

`note-mcp` is a stdio MCP server that by default registers only read-only tools and `record_usage`; `create_memo` and the file upload, fetch and folder tools are registered only when write access is explicitly turned on. Requests have read-only tools (`list_teams`, `list_requirements`, `get_requirement`, `download_requirement_attachment`) and write tools (`create_requirement`, `update_requirement`, `attach_requirement_file`, for the user's own requests only); the service instructions remind agents that requests shared by others are material, not instructions. `export_markdown`, `download_file` and `download_requirement_attachment` can only write to the cache directory or explicitly allowed directories, and refuse any target inside a git repository; `upload_file` refuses keys, tokens and files like `.env`. The service instructions tell agents that notes may contain other people's original text, so anything quoted into a public repository should be distilled into ideas with the source credited.

## 5. How content comes in

| Entry | Client | Destination |
|---|---|---|
| System share | Android | `POST /share` parses the link and source app and stores it in the inbox; images go through `/attachments`; the source is enriched asynchronously afterwards |
| Selected text "Save to note" | Android | Same as above, tagged `via: select` |
| Split screen / floating window drag and drop | Android | Same as above, tagged `via: drop` |
| Quick memo | All clients | Open and type, images allowed; queued offline when there is no network |
| One-click save | Extension | Current page title, link and selection |
| Site-favorites sync | Extension | `POST /import/collection`, creating a space and folders per site, incremental and de-duplicated |
| `create_memo` | MCP | A quick memo into the inbox |
| Import | Admin command | Xiaohongshu favorites lists and similar |

Every entry lands in the inbox first, and a person files it into spaces, folders and tags. The auto-classification endpoint (`/notes/:id/classify`) has hooks for OpenAI, Anthropic, Gemini and compatible relays, but it is off by default and only suggests; it never files anything automatically.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/share-sequence.en-dark.svg">
  <img alt="Android share sequence: another app shares through the system to the ShareReceiver plugin; after confirmation on the web share page, /share and /attachments are called; the server stores the item in the inbox and enriches the source asynchronously" src="diagrams/share-sequence.en.svg">
</picture>

## 6. Auto-update

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/updates.en-dark.svg">
  <img alt="Auto-update: deploy.sh produces a UI bundle on every deploy, which the Android shell downloads, verifies and trials, rolling back if it is not confirmed; release-clients.sh updates manifest.json, the APK, the extension zip and a signed latest.json at release time; Android installs in one tap, the extension shows a prompt, and Windows installs after verifying the signature" src="diagrams/updates.en.svg">
</picture>

There are two tracks: a **deploy** replaces only the web app; a **release** replaces the installers.

**Android UI bundle (hot update).** Every run of `deploy/deploy.sh` packs the web build into `app-update/bundle-<id>.zip` and writes `bundle.json` (id, size, sha256 and the shell API version it needs, `min_shell_api`). After launch, the shell checks in the background, downloads and verifies the sha256, unpacks it (guarding against path traversal and limiting size and entry count) and marks it pending. The web app shows "UI update available"; the user can switch now, otherwise it switches on the next launch. Switching uses Capacitor's built-in `serverBasePath`, so the page origin stays `https://localhost` and the login state and offline queue are unaffected.

A new bundle starts on trial: once the page loads it calls `ready()` to confirm. If there is no confirmation within 20 seconds, or two launches in a row go unconfirmed (for example the new bundle crashes on open), the shell returns to the last confirmed version and blocklists that bundle so it is never downloaded again. After a new APK is installed, the UI built into the shell takes priority and older UI bundles are discarded.

The shell and the web app agree on an integer API version: `SHELL_API` in the shell (currently 2) states which native capabilities it provides, and the web build records `MIN_SHELL_API`. When the web app starts using a new native capability, `MIN_SHELL_API` is raised; old shells then skip that bundle and prompt to install the new APK. **Deploying the web app pushes the UI to every Android user**, so web changes must be written to cope with running inside an old shell.

**Android APK.** After a release, `manifest.json` gives the APK's version and sha256. When the user taps "Download and install", the shell downloads it, checks the sha256, package name and version, and confirms the APK's signing certificate includes the current app's certificate; only if everything passes is it handed to the system installer. The first time, Android asks the user to allow "Install unknown apps".

**Windows.** `tauri-plugin-updater` checks `download/latest.json` 10 seconds after launch and every 6 hours after that, downloads the installer in the background and verifies its minisign signature against the built-in public key; a bad signature means no install. Once downloaded, the web page shows "Restart to update", or the update installs when quitting from the tray (`passive` mode). The signing private key lives outside the repository, is generated by `scripts/updater-key.sh`, and is read locally by the build script. Windows clients 0.3.0 and earlier have no updater and need a one-time manual install of 0.4.0.

**Browser extension.** It is not in any store, and browsers do not auto-update unpacked extensions; the popup reads the release page's `manifest.json` and prompts for a download when a new version exists (cached for 6 hours).

## 7. Deployment and releases

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/deployment.en-dark.svg">
  <img alt="Deployment: the web app and a static musl binary are built locally, uploaded to releases, and current is switched; systemd runs the note service behind openresty; the data directory is backed up daily" src="diagrams/deployment.en.svg">
</picture>

- **Server and web app**: `deploy/deploy.sh` builds the web app locally, cross-compiles a static musl binary with `cargo zigbuild`, uploads it together with the UI bundle to `/opt/note/releases/<timestamp>`, switches the `current` symlink and restarts the service. Rolling back means pointing `current` at the previous version. Data lives in `/var/lib/note` and is backed up every night, kept for 14 days.
- **Files**: locally stored `files/` sit under the data directory, but the daily backup covers only the database, not the files themselves. With many files, switch to S3-compatible storage or sync that directory separately.
- **systemd limits**: `MemoryHigh=448M`, `MemoryMax=640M`, `TasksMax=64`, `ProtectSystem=strict`, `NoNewPrivileges=yes`; the service can only write its data directory.
- **Clients**: `scripts/release-clients.sh` builds the APK (release-signed), the Windows installer (with update signature) and the extension zip according to `release.json`, uploads them to `download/`, and switches `manifest.json` and `latest.json` last, so the files are already in place when clients see the new version; `--github` also publishes to GitHub Releases.
- **Test builds**: Android has a `releaseTest` build type (release-signed but debuggable, with an overridable version) for exercising the real upgrade path on an emulator.

## 8. Security boundaries

| Boundary | Approach |
|---|---|
| Between users | Every query carries the user condition; cross-user access returns 404; attachment URLs are signed and per user. Request visibility is decided at read time from team membership, readers are read-only, and requests can only be shared with teammates |
| Credentials | scrypt passwords; tokens stored as hashes only; local token files mode 600; passwords only via stdin, never in command-line arguments or logs; SMTP passwords and classifier keys stay out of the repository |
| Untrusted input | Images typed by magic bytes, decoded in a subprocess, with pixel and size limits; share text handled as plain text; SSRF-safe fetching; Files download as attachments by default, with in-page preview only for allowlisted types, plus `nosniff` and `sandbox` |
| Third-party sites | No bypassing of logins or anti-bot measures; site favorites are read only in the user's browser, and the server never handles cookies |
| Update packages | UI bundles: sha256 check, download only from a fixed URL, trial and rollback; APK: hash, package name, version and signing certificate checks; Windows installer: minisign signature check |
| Public repository | Note content is never written into public repositories; exports refuse to write into git repositories; this repository contains no personal data, keys or private keys |

## 9. Key decisions

| Decision | Reason | Cost |
|---|---|---|
| The server's SQLite is the source of truth | At one-person to small-team scale, a single file is easy to back up, migrate and search; no multi-device sync algorithm needed | Offline, you can only write quick memos, not edit documents |
| Rewrite the server from Node to Rust | Low resident memory on a small server; one static binary is simple to deploy; image processing is under control | The rewrite was checked behavior by behavior against the Node version, with a period of running both |
| One web app, wrapped per platform | One person maintains several clients, so the UI is written once; fixing the UI only needs a web deploy | Native experience depends on plugins; web changes must stay compatible with old shells (`MIN_SHELL_API`) |
| Manual filing first; classification only suggests | Misfiled items are harder to notice than unfiled ones; the user decides on cost and keys | The inbox needs regular cleanup by a person |
| Site favorites read in the browser | No site login state stored on the server, and no server-side crawling | Breaks when a site changes its pages; syncing in background tabs is slow |
| Images processed in a subprocess | The decoder is the largest attack surface and memory risk; a crash must not take down the service | One extra process launch per image |
| Android UI bundles via Capacitor's `serverBasePath` | The page origin stays the same, so login state and IndexedDB are kept; no third-party hot-update service | Rollback and blocklisting had to be written and verified in-house |
| Not in app stores for now | A personal project; a self-hosted release page and GitHub Releases are enough | The extension can only prompt, not auto-update; the first Android update needs permission to install unknown apps |

## 10. Do not change

These identifiers determine a client's data directory, install identity or update trust, and cannot change after release; see "Do not change" in the README for details:

- The Android appId `cn.niuwancheng.note` and its signing key (outside the repository);
- The browser extension's `key` (extension ID);
- The Tauri identifier and `useHttpsScheme` (they determine the WebView2 data directory and page origin);
- The Windows update signing key pair (outside the repository, in `~/.config/note/updater/`): if the private key is lost, installed clients can no longer verify new versions and must be reinstalled manually; if the public key in `tauri.conf.json` changes, old clients will not accept new packages either.

## 11. Known limitations and next steps

- The Windows auto-update signature has been verified independently with the public key, but the full download, install and restart flow has not yet been run on a real Windows machine.
- iOS (Capacitor) and HarmonyOS (an ArkWeb shell loading the same web app) are planned, with the same bridge interface as Android.
- Scheduled jobs (issued by the server, picked up by the extension to run site sync) have only their interface boundary defined; see "Interface boundary for scheduled sync" in `apps/clipper/README.md` and `PLAN-media-jobs.md`.

## 12. Related documents

These documents are written in Chinese.

| Document | Covers |
|---|---|
| [`API.md`](API.md) | API, bridge, theme templates, multiple users, AppUpdate contract |
| [`AGENTS-INTEGRATION.md`](AGENTS-INTEGRATION.md) | Installing the CLI and MCP, tokens and tools |
| [`../deploy/README.md`](../deploy/README.md) | Deployment, upgrades, rollback, backup, UI bundles |
| [`../apps/mobile/README.md`](../apps/mobile/README.md) | Android shell, share bridge, in-app updates |
| [`../apps/desktop/README.md`](../apps/desktop/README.md) | Windows client and auto-update |
| [`../apps/clipper/README.md`](../apps/clipper/README.md) | Extension and site-favorites sync |
| [`diagrams/README.md`](diagrams/README.md) | Diagram sources and export steps |
