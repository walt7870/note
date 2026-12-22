// note 命令行。默认人类可读输出，--json 输出机器可读 JSON。
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { NoteClient, NoteApiError, parseSince } from './client.js';
import { loadConfig, writeConfigFile, maskToken, checkConfigPermissions, readConfigFile, normalizeBaseUrl, DEFAULT_BASE_URL } from './config.js';
import { formatSummary, formatTree, formatSpaces, formatNoteHeader, formatFile, formatBytes, formatRequirementSummary, formatRequirementHeader, formatVaultSummary, formatVaultHeader, formatSharedItem, formatVia, shortTime, SHARE_TYPE } from './format.js';
import { noteToMarkdown } from './markdown.js';
import { exportNote, ExportPathError, resolveDownloadTarget } from './export.js';

export const VERSION = '0.1.0';

const HELP = `note —— 个人笔记命令行（API 客户端）

用法：
  note login [--base-url <url>] [--no-verify]   交互式写入 ~/.config/note/config.json；令牌从标准输入读取，不回显。
                                                 令牌在网页「设置 → API 令牌」创建（建议只勾 read、usage），只显示一次
  note status [--json]                           显示服务地址、令牌（掩码）、当前用户邮箱与连通性
  note search <关键词> [--tag <t>]... [--kind memo|clip|doc] [--space <名称或id|none>] [--limit N] [--json]
  note get <id> [--json | --md]                  读取一条笔记
  note add <文本|-> [--tag <t>]... [--title <标题>] [--json]
                                                 新建速记（memo），进入收件箱；文本为 - 时从标准输入读取
  note inbox [--limit N] [--json]                收件箱
  note recent [--since 7d|24h|ISO日期] [--limit N] [--json]
  note spaces [--json]                           知识库列表
  note tree <知识库名称或id> [--json]            知识库文档树
  note tags [--json]                             标签与计数
  note usage <id> --project blog|creation --ref <文章路径或系列id> [--by <名称>] [--json]
                                                 登记笔记被哪个项目用过
  note export <id> --out <路径> [--json]         导出为 Markdown（含 front matter）；拒绝写进 git 仓库目录

  文件（网页「文件」页）：<文件夹> 可写 id 或「资料/合同」这样的路径
  note files ls [<文件夹>] [--search <名称>] [--json]  列出文件夹内容，或按名称搜索
  note files info <id> [--json]                   元信息与下载链接（7 天内有效）
  note files cat <id>                             输出文本文件内容
  note files get <id> [--out <文件或目录>]        下载到本地（默认当前目录）；拒绝写进 git 仓库目录
  note files put <本地文件>... [--to <文件夹>] [--json]
                                                 上传；文件夹不存在时自动创建
  note files import <链接> [--to <文件夹>] [--name <文件名>] [--wait] [--json]
                                                 让服务器从链接转存；--wait 等到完成
  note files mkdir <名称> [--to <父文件夹>]       新建文件夹
  note files mv <id> [--to <文件夹>|--root] [--name <新名称>]
                                                 移动或改名
  note files rm <id>                              删除（文件夹连同里面的文件）

  需求（网页「需求」页；可读到自己写的、以及别人分享给自己或所在团队的）：
  note reqs ls [--scope mine|shared|all] [--team <团队名称或id>] [--status draft|open|doing|done|closed] [--search <关键词>] [--limit N] [--json]
  note reqs get <id> [--json]                    读取正文、分享情况与附件列表
  note reqs att <需求id> <附件id> [--out <文件或目录>]
                                                 下载附件（默认当前目录）；拒绝写进 git 仓库目录
  note reqs add <标题> [--body <正文|->] [--json]  新建需求（草稿，只有自己可见）
  note reqs teams [--json]                       我所在的团队

  密钥箱（网页「密钥箱」页；自己的，以及别人分享给自己或所在团队的）：
  note vault ls [--mine|--shared] [--kind login|api_key|other] [-q <关键词>] [--json]
                                                 列出条目（只有名称、网址、用户名等元信息，不含密码）
  note vault get <id> [--json]                   条目元信息与分享情况（不含密码）
  note vault reveal <id> [--json]                把密码明文打印到标准输出（备注只在 --json 里给出）；每次都记访问日志。
                                                 令牌必须单独带 secrets 权限（默认没有，admin 也不包含），在网页「设置 → API 令牌」勾选
  note vault add --title <标题> [--kind login|api_key|other] [--url <网址>] [--username <用户名>] [--secret-stdin] [--json]
                                                 新建条目（需要 write）；密码只能用 --secret-stdin 从标准输入读取（终端里不回显），
                                                 不接受命令行参数，免得留在 shell 历史里
  note vault log <id> [--json]                   访问日志（谁在什么时候读过明文；仅所有者）

  分享给我的（需求、密钥、笔记、文件）：
  note shared [--type req|vault|note|file] [--json]
                                                 列出别人分享给我或所在团队的内容
  note shared view <note|file> <id> [--json]     只读查看分享来的笔记正文，或文件信息与下载链接（24 小时内有效）

环境变量：NOTE_BASE_URL、NOTE_TOKEN（优先于配置文件）、NOTE_EXPORT_DIRS（冒号分隔，额外允许的导出目录）、
          NOTE_CONFIG_DIR（改配置目录，默认 ~/.config/note）
`;

class UsageError extends Error {}

/**
 * @typedef {{ stdout: NodeJS.WritableStream, stderr: NodeJS.WritableStream, stdin: NodeJS.ReadableStream & { isTTY?: boolean, setRawMode?: (b: boolean) => any }, env: NodeJS.ProcessEnv, cwd: string, fetch?: typeof fetch }} Io
 */

/**
 * @param {string[]} argv 不含 node 与脚本路径
 * @param {Partial<Io>} [ioIn]
 * @returns {Promise<number>} 退出码
 */
export async function main(argv, ioIn = {}) {
  /** @type {Io} */
  const io = {
    stdout: ioIn.stdout ?? process.stdout,
    stderr: ioIn.stderr ?? process.stderr,
    stdin: ioIn.stdin ?? process.stdin,
    env: ioIn.env ?? process.env,
    cwd: ioIn.cwd ?? process.cwd(),
    fetch: ioIn.fetch,
  };
  const out = (s) => io.stdout.write(s.endsWith('\n') ? s : s + '\n');
  const err = (s) => io.stderr.write(s.endsWith('\n') ? s : s + '\n');
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    out(HELP);
    return 0;
  }
  if (cmd === '-v' || cmd === '--version') {
    out(VERSION);
    return 0;
  }
  const handler = COMMANDS[cmd];
  if (!handler) {
    err(`未知命令：${cmd}\n\n${HELP}`);
    return 2;
  }
  try {
    const { values, positionals } = parseArgs({ args: rest, options: { ...handler.options, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } }, allowPositionals: true, strict: true });
    if (values.help) {
      out(HELP);
      return 0;
    }
    const ctx = {
      io,
      out,
      err,
      values,
      positionals,
      json: (data) => out(JSON.stringify(data, null, 2)),
      client: () => NoteClient.fromEnv(io.env, { userAgent: `note-cli/${VERSION}`, ...(io.fetch ? { fetch: io.fetch } : {}) }),
    };
    await handler.run(ctx);
    return 0;
  } catch (e) {
    if (e instanceof UsageError || /** @type {any} */ (e)?.code?.startsWith?.('ERR_PARSE_ARGS')) {
      err(`用法错误：${/** @type {Error} */ (e).message}\n运行 note --help 查看用法`);
      return 2;
    }
    if (e instanceof NoteApiError || e instanceof ExportPathError) {
      err(`错误：${e.message}`);
      return 1;
    }
    err(`错误：${/** @type {Error} */ (e)?.message ?? String(e)}`);
    return 1;
  }
}

/** @param {any} ctx @param {number} n @param {string} what */
function need(ctx, n, what) {
  if (ctx.positionals.length < n) throw new UsageError(`缺少参数：${what}`);
}

/** @param {string|undefined} v @param {number} def @param {number} max */
function intOpt(v, def, max) {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--limit 必须是正整数：${v}`);
  return Math.min(n, max);
}

/** 当前令牌所属用户的邮箱；旧版服务端没有 /me 时返回 null。 */
async function whoami(client) {
  try {
    const me = await client.me();
    return me?.email ?? null;
  } catch {
    return null;
  }
}

async function spaceNameMap(client) {
  try {
    const spaces = await client.listSpaces();
    return new Map(spaces.map((s) => [s.id, s.name]));
  } catch {
    return new Map();
  }
}

function printList(ctx, data, spaceNames, empty) {
  if (ctx.values.json) return ctx.json(data);
  if (!data.items.length) return ctx.out(empty);
  ctx.out(data.items.map((n) => formatSummary(n, { spaceNames })).join('\n'));
  if (data.next_cursor) ctx.out(`\n（还有更多结果，可加大 --limit）`);
}

/** 从 TTY 读取一行；echo=false 时不回显。 */
function readTtyLine(stdin, stderr, prompt, echo) {
  return new Promise((resolve, reject) => {
    stderr.write(prompt);
    let buf = '';
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const done = (fn) => {
      stdin.setRawMode(wasRaw ?? false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stderr.write('\n');
      fn();
    };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(buf));
        if (ch === '\u0003') return done(() => reject(new UsageError('已取消')));
        if (ch === '\u007f' || ch === '\b') {
          if (buf.length) {
            buf = [...buf].slice(0, -1).join('');
            if (echo) stderr.write('\b \b');
          }
          continue;
        }
        if (ch < ' ') continue;
        buf += ch;
        if (echo) stderr.write(ch);
      }
    };
    stdin.on('data', onData);
  });
}

async function readAllStdin(stdin) {
  let s = '';
  stdin.setEncoding?.('utf8');
  for await (const chunk of stdin) s += chunk;
  return s;
}

const COMMANDS = {
  login: {
    options: { 'base-url': { type: 'string' }, 'no-verify': { type: 'boolean' } },
    async run(ctx) {
      const { io } = ctx;
      if (ctx.positionals.length) throw new UsageError('令牌不能作为命令行参数传入（会留在 shell 历史里），请按提示输入或通过管道传入');
      const current = readConfigFile(io.env);
      let baseUrl = ctx.values['base-url'] || io.env.NOTE_BASE_URL || current.base_url || DEFAULT_BASE_URL;
      let token;
      if (io.stdin.isTTY && io.stdin.setRawMode) {
        io.stderr.write('令牌在网页「设置 → API 令牌」创建（每个账号各自的令牌，只能访问自己的笔记）。\n');
        if (!ctx.values['base-url']) {
          const input = await readTtyLine(io.stdin, io.stderr, `服务地址（回车使用 ${baseUrl}）：`, true);
          if (input.trim()) baseUrl = input.trim();
        }
        token = (await readTtyLine(io.stdin, io.stderr, '令牌（输入不回显）：', false)).trim();
      } else {
        token = (await readAllStdin(io.stdin)).split(/\r?\n/)[0].trim();
      }
      if (!token) throw new UsageError('没有读到令牌');
      baseUrl = normalizeBaseUrl(baseUrl);
      if (!/^https?:\/\//.test(baseUrl)) throw new UsageError(`服务地址必须以 http:// 或 https:// 开头：${baseUrl}`);
      let verifyNote = '未校验（--no-verify）';
      /** @type {string|null} */
      let email = null;
      if (!ctx.values['no-verify']) {
        const client = new NoteClient({ baseUrl, token, userAgent: `note-cli/${VERSION}`, ...(io.fetch ? { fetch: io.fetch } : {}) });
        try {
          await client.listNotes({ limit: 1 });
          email = await whoami(client);
          verifyNote = email ? `令牌有效（read 可用，用户 ${email}）` : '令牌有效（read 可用）';
        } catch (e) {
          if (e instanceof NoteApiError && e.status === 401) throw new NoteApiError('令牌被服务端拒绝（401），未保存。请确认令牌和服务地址', { status: 401 });
          if (e instanceof NoteApiError && e.status === 403) verifyNote = '令牌可用但没有 read scope';
          else verifyNote = `未能校验：${/** @type {Error} */ (e).message}`;
        }
      }
      const p = writeConfigFile({ base_url: baseUrl, token }, io.env);
      const result = { config_path: p, base_url: baseUrl, token: maskToken(token), user: email, verify: verifyNote };
      if (ctx.values.json) return ctx.json(result);
      ctx.out(`已保存到 ${p}（权限 600）\n服务地址：${baseUrl}\n令牌：${result.token}\n校验：${verifyNote}`);
      if (io.env.NOTE_TOKEN || io.env.NOTE_BASE_URL) ctx.out('提示：当前设置了环境变量 NOTE_TOKEN/NOTE_BASE_URL，它们优先于配置文件');
    },
  },

  status: {
    options: {},
    async run(ctx) {
      const cfg = loadConfig(ctx.io.env);
      const client = ctx.client();
      const result = {
        base_url: cfg.base_url,
        base_url_source: cfg.base_url_source,
        token: cfg.token ? maskToken(cfg.token) : null,
        token_source: cfg.token_source,
        config_path: cfg.config_path,
        config_permission_warning: checkConfigPermissions(ctx.io.env),
        server: /** @type {any} */ (null),
        auth: /** @type {string} */ ('未检查'),
        user: /** @type {string|null} */ (null),
      };
      try {
        result.server = await client.health();
      } catch (e) {
        result.server = { ok: false, error: /** @type {Error} */ (e).message };
      }
      if (cfg.token && result.server?.ok) {
        try {
          await client.listNotes({ limit: 1 });
          result.auth = '令牌有效（read 可用）';
          result.user = await whoami(client);
        } catch (e) {
          result.auth = /** @type {Error} */ (e).message;
        }
      } else if (!cfg.token) {
        result.auth = '未配置令牌：在网页「设置 → API 令牌」创建后运行 note login';
      }
      if (ctx.values.json) return ctx.json(result);
      const src = { env: '环境变量', config: '配置文件', default: '默认值' };
      ctx.out(
        [
          `服务地址：${result.base_url}（来自${src[result.base_url_source]}）`,
          `令牌：${result.token ?? '（未设置）'}${result.token_source ? `（来自${src[result.token_source]}）` : ''}`,
          `配置文件：${result.config_path}`,
          ...(result.config_permission_warning ? [`警告：${result.config_permission_warning}`] : []),
          `服务端：${result.server?.ok ? `正常（版本 ${result.server.version ?? '未知'}）` : `不可用：${result.server?.error ?? '未知'}`}`,
          `认证：${result.auth}`,
          ...(result.user ? [`当前用户：${result.user}`] : []),
        ].join('\n')
      );
    },
  },

  search: {
    options: { tag: { type: 'string', multiple: true }, kind: { type: 'string' }, space: { type: 'string' }, limit: { type: 'string' }, status: { type: 'string' } },
    async run(ctx) {
      need(ctx, 1, '<关键词>');
      const client = ctx.client();
      const q = ctx.positionals.join(' ');
      const space_id = ctx.values.space ? await client.resolveSpaceId(ctx.values.space) : undefined;
      const data = await client.listNotes({ q, tag: ctx.values.tag, kind: ctx.values.kind, status: ctx.values.status, space_id, limit: intOpt(ctx.values.limit, 20, 100) });
      printList(ctx, data, ctx.values.json ? null : await spaceNameMap(client), `没有找到与「${q}」相关的笔记`);
    },
  },

  get: {
    options: { md: { type: 'boolean' } },
    async run(ctx) {
      need(ctx, 1, '<id>');
      const client = ctx.client();
      const note = await client.getNote(ctx.positionals[0]);
      if (ctx.values.json) return ctx.json(note);
      const names = note.space_id ? await spaceNameMap(client) : new Map();
      const spaceName = note.space_id ? names.get(note.space_id) : null;
      if (ctx.values.md) return ctx.out(noteToMarkdown(note, { spaceName }));
      ctx.out(formatNoteHeader(note, { spaceName }) + '\n\n' + (note.body_md || '（正文为空）'));
    },
  },

  add: {
    options: { tag: { type: 'string', multiple: true }, title: { type: 'string' } },
    async run(ctx) {
      need(ctx, 1, '<文本>（或 - 表示从标准输入读取）');
      let text = ctx.positionals.join(' ');
      if (text === '-') text = await readAllStdin(ctx.io.stdin);
      if (!text.trim()) throw new UsageError('文本为空');
      const note = await ctx.client().createNote({
        kind: 'memo',
        title: ctx.values.title,
        body_md: text,
        tags: ctx.values.tag,
        status: 'inbox',
        source: { app: 'manual', device: 'note-cli' },
        client_id: randomUUID(),
      });
      if (ctx.values.json) return ctx.json(note);
      ctx.out(`已记入收件箱：${note.title}  [${note.id}]`);
    },
  },

  inbox: {
    options: { limit: { type: 'string' } },
    async run(ctx) {
      const data = await ctx.client().listNotes({ status: 'inbox', limit: intOpt(ctx.values.limit, 30, 100) });
      printList(ctx, data, null, '收件箱是空的');
    },
  },

  recent: {
    options: { since: { type: 'string' }, limit: { type: 'string' } },
    async run(ctx) {
      const client = ctx.client();
      const data = await client.listNotes({ since: parseSince(ctx.values.since), limit: intOpt(ctx.values.limit, 20, 100) });
      printList(ctx, data, ctx.values.json ? null : await spaceNameMap(client), '这段时间没有更新的笔记');
    },
  },

  spaces: {
    options: {},
    async run(ctx) {
      const spaces = await ctx.client().listSpaces();
      if (ctx.values.json) return ctx.json(spaces);
      ctx.out(formatSpaces(spaces));
    },
  },

  tree: {
    options: {},
    async run(ctx) {
      need(ctx, 1, '<知识库名称或id>');
      const client = ctx.client();
      const id = await client.resolveSpaceId(ctx.positionals.join(' '));
      const tree = await client.getTree(id);
      if (ctx.values.json) return ctx.json(tree);
      ctx.out(tree.length ? formatTree(tree) : '（知识库是空的）');
    },
  },

  tags: {
    options: {},
    async run(ctx) {
      const tags = await ctx.client().listTags();
      if (ctx.values.json) return ctx.json(tags);
      ctx.out(tags.length ? tags.map((t) => `${t.name}\t${t.count}`).join('\n') : '（还没有标签）');
    },
  },

  usage: {
    options: { project: { type: 'string' }, ref: { type: 'string' }, by: { type: 'string' } },
    async run(ctx) {
      need(ctx, 1, '<id>');
      if (!ctx.values.project || !ctx.values.ref) throw new UsageError('需要 --project 和 --ref');
      const res = await ctx.client().recordUsage(ctx.positionals[0], { project: ctx.values.project, ref: ctx.values.ref, by: ctx.values.by || 'note-cli' });
      if (ctx.values.json) return ctx.json(res ?? { ok: true });
      ctx.out(`已登记：${ctx.positionals[0]} → ${ctx.values.project} · ${ctx.values.ref}`);
    },
  },

  files: {
    options: {
      out: { type: 'string', short: 'o' },
      to: { type: 'string' },
      root: { type: 'boolean' },
      name: { type: 'string' },
      search: { type: 'string' },
      wait: { type: 'boolean' },
    },
    async run(ctx) {
      need(ctx, 1, 'ls|info|cat|get|put|import|mkdir|mv|rm');
      const [sub, ...args] = ctx.positionals;
      const v = ctx.values;
      const client = ctx.client();
      const arg = (what) => {
        if (!args[0]) throw new UsageError(`缺少参数：${what}`);
        return args[0];
      };
      switch (sub) {
        case 'ls': {
          const r = await client.listFiles({ folder: args[0], q: v.search });
          if (v.json) return ctx.json(r);
          const where = v.search ? `搜索「${v.search}」` : r.path.length ? `/${r.path.map((p) => p.name).join('/')}` : '/';
          ctx.out(`${where}  （${r.items.length} 项，已用 ${formatBytes(r.usage.used_bytes)} / ${formatBytes(r.usage.quota_bytes)}）`);
          if (!r.items.length) return ctx.out(v.search ? '没有名称匹配的文件' : '（空）');
          return ctx.out(r.items.map(formatFile).join('\n'));
        }
        case 'info': {
          const f = await client.getFile(arg('<id>'));
          if (v.json) return ctx.json({ ...f, download_url: f.download_url ? client.absoluteUrl(f.download_url) : undefined });
          ctx.out(formatFile(f));
          if (f.path?.length) ctx.out(`位置：/${f.path.map((p) => p.name).join('/')}`);
          if (f.download_url) ctx.out(`下载链接（7 天内有效）：${client.absoluteUrl(f.download_url)}`);
          return;
        }
        case 'cat': {
          const t = await client.fileText(arg('<id>'), 1024 * 1024);
          ctx.io.stdout.write(t.text);
          if (t.truncated) ctx.err('\n（只输出了开头 1 MB，完整内容请用 note files get 下载）');
          return;
        }
        case 'get': {
          const f = await client.getFile(arg('<id>'));
          if (f.kind === 'folder') throw new UsageError('这是文件夹，不能下载');
          const target = resolveDownloadTarget(f.name, v.out, { env: ctx.io.env, mode: 'cli', cwd: ctx.io.cwd });
          const res = await client.downloadTo(f, target);
          if (v.json) return ctx.json({ id: f.id, ...res });
          return ctx.out(`已保存：${res.path}（${formatBytes(res.bytes)}）`);
        }
        case 'put': {
          if (!args.length) throw new UsageError('缺少参数：<本地文件>');
          const done = [];
          for (const a of args) {
            const p = a.startsWith('/') ? a : `${ctx.io.cwd}/${a}`;
            const f = await client.uploadFile(p, { folder: v.to, name: args.length === 1 ? v.name : undefined });
            done.push(f);
            if (!v.json) ctx.out(`已上传：${formatFile(f)}`);
          }
          if (v.json) ctx.json(done);
          return;
        }
        case 'import': {
          let f = await client.importFile(arg('<链接>'), { folder: v.to, name: v.name });
          if (v.wait) {
            while (f.status === 'importing') {
              await new Promise((r) => setTimeout(r, 1500));
              f = await client.getFile(f.id);
            }
          }
          if (v.json) return ctx.json(f);
          if (f.status === 'failed') throw new NoteApiError(`转存失败：${f.error ?? '未知原因'}`, { code: 'import_failed' });
          return ctx.out(f.status === 'ready' ? `已转存：${formatFile(f)}` : `已开始转存：${formatFile(f)}\n用 note files info ${f.id} 查看进度`);
        }
        case 'mkdir': {
          const f = await client.createFolder(arg('<名称>'), v.to);
          if (v.json) return ctx.json(f);
          return ctx.out(`已新建：${formatFile(f)}`);
        }
        case 'mv': {
          const id = arg('<id>');
          /** @type {{ name?: string, parent_id?: string|null }} */
          const body = {};
          if (v.name) body.name = v.name;
          if (v.root) body.parent_id = null;
          else if (v.to) body.parent_id = await client.resolveFolderId(v.to);
          if (!Object.keys(body).length) throw new UsageError('需要 --to <文件夹>、--root 或 --name <新名称>');
          const f = await client.patchFile(id, body);
          if (v.json) return ctx.json(f);
          return ctx.out(`已更新：${formatFile(f)}`);
        }
        case 'rm': {
          await client.deleteFile(arg('<id>'));
          if (v.json) return ctx.json({ ok: true });
          return ctx.out('已删除');
        }
        default:
          throw new UsageError(`未知的 files 子命令：${sub}`);
      }
    },
  },
  reqs: {
    options: {
      scope: { type: 'string' },
      team: { type: 'string' },
      status: { type: 'string' },
      search: { type: 'string' },
      limit: { type: 'string' },
      out: { type: 'string', short: 'o' },
      body: { type: 'string' },
    },
    async run(ctx) {
      need(ctx, 1, 'ls|get|att|add|teams');
      const [sub, ...args] = ctx.positionals;
      const v = ctx.values;
      const client = ctx.client();
      switch (sub) {
        case 'ls': {
          if (v.scope && !['mine', 'shared', 'all'].includes(v.scope)) throw new UsageError('--scope 只能是 mine、shared 或 all');
          const team_id = v.team ? await client.resolveTeamId(v.team) : undefined;
          const r = await client.listRequirements({ scope: v.scope, team_id, status: v.status, q: v.search, limit: v.limit ? Number(v.limit) : undefined });
          if (v.json) return ctx.json(r);
          if (!r.items.length) return ctx.out('（没有符合条件的需求）');
          ctx.out(r.items.map(formatRequirementSummary).join('\n'));
          if (r.next_offset != null) ctx.out('\n（还有更多，加大 --limit 查看）');
          return;
        }
        case 'get': {
          if (!args[0]) throw new UsageError('缺少参数：<id>');
          const r = await client.getRequirement(args[0]);
          if (v.json) return ctx.json({ ...r, attachments: r.attachments.map((a) => ({ ...a, download_url: a.download_url ? client.absoluteUrl(a.download_url) : undefined })) });
          return ctx.out(`${formatRequirementHeader(r)}\n\n${r.body || '（正文为空）'}`);
        }
        case 'att': {
          if (args.length < 2) throw new UsageError('缺少参数：<需求id> <附件id>');
          const r = await client.getRequirement(args[0]);
          const f = r.attachments.find((x) => x.id === args[1]);
          if (!f) throw new NoteApiError(`需求「${r.title}」里没有这个附件：${args[1]}`, { code: 'not_found' });
          const target = resolveDownloadTarget(f.name, v.out, { env: ctx.io.env, mode: 'cli', cwd: ctx.io.cwd });
          const res = await client.downloadTo(f, target);
          if (v.json) return ctx.json({ id: f.id, ...res });
          return ctx.out(`已保存：${res.path}（${formatBytes(res.bytes)}）`);
        }
        case 'add': {
          if (!args[0]) throw new UsageError('缺少参数：<标题>');
          const body = v.body === '-' ? await readAllStdin(ctx.io.stdin) : v.body;
          const r = await client.createRequirement({ title: args[0], body });
          if (v.json) return ctx.json(r);
          return ctx.out(`已新建需求：${r.title}  [${r.id}]（草稿，只有自己可见；在网页里设置分享）`);
        }
        case 'teams': {
          const { items } = await client.listTeams();
          if (v.json) return ctx.json(items);
          if (!items.length) return ctx.out('（还没有加入任何团队）');
          return ctx.out(items.map((t) => `${t.name}  [${t.id}]  ${t.role === 'owner' ? '所有者' : '成员'} · ${t.member_count} 人`).join('\n'));
        }
        default:
          throw new UsageError(`未知的 reqs 子命令：${sub}`);
      }
    },
  },
  vault: {
    options: {
      mine: { type: 'boolean' },
      shared: { type: 'boolean' },
      kind: { type: 'string' },
      query: { type: 'string', short: 'q' },
      title: { type: 'string' },
      url: { type: 'string' },
      username: { type: 'string' },
      'secret-stdin': { type: 'boolean' },
    },
    async run(ctx) {
      need(ctx, 1, 'ls|get|reveal|add|log');
      const [sub, ...args] = ctx.positionals;
      const v = ctx.values;
      const client = ctx.client();
      const kinds = ['login', 'api_key', 'other'];
      if (v.kind && !kinds.includes(v.kind)) throw new UsageError('--kind 只能是 login、api_key 或 other');
      const id = () => {
        if (!args[0]) throw new UsageError('缺少参数：<id>');
        return args[0];
      };
      switch (sub) {
        case 'ls': {
          if (v.mine && v.shared) throw new UsageError('--mine 和 --shared 只能选一个');
          const scope = v.mine ? 'mine' : v.shared ? 'shared' : 'all';
          const r = await client.listVault({ scope, kind: v.kind, q: v.query });
          if (v.json) return ctx.json(r);
          if (!r.items.length) return ctx.out('（没有符合条件的条目）');
          return ctx.out(r.items.map(formatVaultSummary).join('\n'));
        }
        case 'get': {
          const item = await client.getVaultItem(id());
          if (v.json) return ctx.json(item);
          return ctx.out(`${formatVaultHeader(item)}\n\n读取密码：note vault reveal ${item.id}（令牌需要 secrets 权限）`);
        }
        case 'reveal': {
          const r = await client.revealVaultItem(id());
          // 明文只写标准输出；提醒写标准错误，方便 `note vault reveal <id> | pbcopy`
          ctx.err('提示：以下是明文凭据，本次读取已记入访问日志。只用于这一次操作，不要粘贴到聊天、提交、日志或文件里。');
          if (v.json) return ctx.json(r);
          if (r.notes) ctx.err('（这个条目有备注，加 --json 一起读取）');
          if (r.secret == null || r.secret === '') return ctx.err('（这个条目没有保存密码）');
          ctx.io.stdout.write(r.secret.endsWith('\n') ? r.secret : `${r.secret}\n`);
          return;
        }
        case 'add': {
          if (args.length) throw new UsageError('note vault add 不接受位置参数；密码请用 --secret-stdin 从标准输入读取，不要写在命令行里');
          if (!v.title) throw new UsageError('需要 --title <标题>');
          /** @type {Record<string, any>} */
          const body = { title: v.title, kind: v.kind, url: v.url, username: v.username };
          if (v['secret-stdin']) {
            const { io } = ctx;
            let secret;
            if (io.stdin.isTTY && io.stdin.setRawMode) secret = await readTtyLine(io.stdin, io.stderr, '密码（输入不回显）：', false);
            else secret = (await readAllStdin(io.stdin)).replace(/\r?\n$/, '');
            if (!secret) throw new UsageError('没有从标准输入读到密码');
            body.secret = secret;
          }
          const item = await client.createVaultItem(body);
          if (v.json) return ctx.json(item);
          return ctx.out(`已新建：${item.title}  [${item.id}]（${item.has_secret ? '密码已加密保存' : '未保存密码'}；只有自己可见，分享请在网页里设置）`);
        }
        case 'log': {
          const r = await client.vaultAccessLog(id());
          if (v.json) return ctx.json(r);
          if (!r.items.length) return ctx.out('（还没有人读取过明文）');
          const via = { web: '网页', token: 'API 令牌', public: '公开链接' };
          return ctx.out(r.items.map((x) => `- ${shortTime(x.at)}  ${x.viewer?.name ?? '匿名'} · ${via[x.via] ?? x.via}`).join('\n'));
        }
        default:
          throw new UsageError(`未知的 vault 子命令：${sub}`);
      }
    },
  },
  shared: {
    options: { type: { type: 'string' } },
    async run(ctx) {
      const v = ctx.values;
      const client = ctx.client();
      const types = ['req', 'vault', 'note', 'file'];
      if (ctx.positionals[0] === 'view') {
        const [, type, id] = ctx.positionals;
        if (type !== 'note' && type !== 'file') throw new UsageError('用法：note shared view <note|file> <id>（需求用 note reqs get，密钥用 note vault get）');
        if (!id) throw new UsageError('缺少参数：<id>');
        const r = await client.viewShared(type, id);
        if (type === 'file') {
          const out = { ...r, download_url: r.download_url ? client.absoluteUrl(r.download_url) : undefined };
          if (v.json) return ctx.json(out);
          ctx.out(`${r.name}  [${r.id}]  ${r.mime || '未知类型'} · ${formatBytes(r.size ?? 0)} · 来自:${r.owner?.name ?? '?'} · ${formatVia(r)}`);
          if (out.download_url) ctx.out(`下载链接（短期有效，不要公开）：${out.download_url}`);
          return;
        }
        if (v.json) return ctx.json(r);
        const head = [`# ${r.title || '（无标题）'}`, '', `- id：${r.id}`, `- 作者：${r.owner?.name ?? '?'} · 可见原因：${formatVia(r)}`];
        if (r.source?.url) head.push(`- 来源：${[r.source.app, r.source.url].filter(Boolean).join(' ')}`);
        head.push(`- 更新：${shortTime(r.updated_at)}`);
        return ctx.out(`${head.join('\n')}\n\n${r.body_md || '（正文为空）'}`);
      }
      if (ctx.positionals.length) throw new UsageError(`未知的 shared 子命令：${ctx.positionals[0]}`);
      if (v.type && !types.includes(v.type)) throw new UsageError('--type 只能是 req、vault、note 或 file');
      const r = await client.sharedWithMe({ type: v.type });
      if (v.json) return ctx.json(r);
      if (!r.items.length) return ctx.out(v.type ? `（没有别人分享给我的${SHARE_TYPE[v.type]}）` : '（还没有别人分享给我的内容）');
      return ctx.out(r.items.map(formatSharedItem).join('\n'));
    },
  },
  export: {
    options: { out: { type: 'string', short: 'o' } },
    async run(ctx) {
      need(ctx, 1, '<id>');
      if (!ctx.values.out) throw new UsageError('需要 --out <路径>（文件或目录）');
      const client = ctx.client();
      const note = await client.getNote(ctx.positionals[0]);
      const names = note.space_id ? await spaceNameMap(client) : new Map();
      const res = exportNote(note, ctx.values.out, { env: ctx.io.env, mode: 'cli', cwd: ctx.io.cwd, spaceName: note.space_id ? names.get(note.space_id) : null });
      if (ctx.values.json) return ctx.json({ id: note.id, ...res });
      ctx.out(`已导出：${res.path}（${res.bytes} 字节）`);
    },
  },
};
