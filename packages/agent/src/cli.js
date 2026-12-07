// note 命令行。默认人类可读输出，--json 输出机器可读 JSON。
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { NoteClient, NoteApiError, parseSince } from './client.js';
import { loadConfig, writeConfigFile, maskToken, checkConfigPermissions, readConfigFile, normalizeBaseUrl, DEFAULT_BASE_URL } from './config.js';
import { formatSummary, formatTree, formatSpaces, formatNoteHeader } from './format.js';
import { noteToMarkdown } from './markdown.js';
import { exportNote, ExportPathError } from './export.js';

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
