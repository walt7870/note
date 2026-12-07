// note-mcp：stdio MCP 服务，是 REST 接口的薄封装。
// 注意：stdout 只能输出协议帧，日志一律写 stderr。
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NoteClient, NoteApiError, parseSince } from './client.js';
import { formatSummary, formatTree, formatSpaces, formatNoteHeader } from './format.js';
import { exportNote, ExportPathError, defaultExportDir } from './export.js';
import { noteToMarkdown } from './markdown.js';
import { VERSION } from './cli.js';

export const INSTRUCTIONS = `note 是用户的个人笔记库（收藏的文章/小红书/B站/知乎链接、速记、长文档），通过本服务只读检索，并可登记使用记录。

使用规则：
1. 笔记是私人素材，可能含他人有版权的原文。引用到公开仓库（博客 blog、technology-skill 等）时，只提炼观点、改写表述并注明原始出处链接，不照搬原文，也不要把笔记全文写进这些仓库。
2. 某条笔记被用作素材后，调用 record_usage 登记：project 用 "blog" 或 "creation"；ref 用文章路径（如 docs/ai/kv-cache.md）或视频系列 id（与 series:<id> 标签对齐）。
3. 先用 search_notes 找候选（返回摘要和 id），再用 get_note 读全文；长正文会分页，按提示的 offset 继续读。
4. 需要人审阅原文时用 export_markdown，它只能写到 ~/.cache/note/export/ 或 NOTE_EXPORT_DIRS 允许的目录，不能写进 git 仓库。
5. 标签有命名空间约定：topic:xxx、series:<系列id>、blog:<分类>。
6. 写操作还会被服务端按令牌 scope 拦截；遇到 401/403 时把提示告诉用户，不要反复重试。
7. 令牌属于某个账号：检索、读取、登记都只涉及该账号自己的笔记，看不到其他人的数据。`;

const SEARCH_MAX = 50;
const BODY_PAGE_DEFAULT = 6000;
const BODY_PAGE_MAX = 20000;

/** @param {string} text */
const ok = (text) => ({ content: [{ type: /** @type {const} */ ('text'), text }] });
/** @param {string} text */
const fail = (text) => ({ content: [{ type: /** @type {const} */ ('text'), text }], isError: true });

/** 把异常转成工具错误结果；不会包含令牌。 */
function toToolError(e) {
  if (e instanceof NoteApiError || e instanceof ExportPathError) return fail(e.message);
  return fail(`内部错误：${/** @type {Error} */ (e)?.message ?? String(e)}`);
}

/** @param {(args: any, extra: any) => Promise<any>} fn */
function guarded(fn) {
  return async (args, extra) => {
    try {
      return await fn(args, extra);
    } catch (e) {
      return toToolError(e);
    }
  };
}

/**
 * 按 Unicode 码点切片正文（不切断代理对）。offset/limit/总长都按码点计。
 * @param {string} body @param {number} offset @param {number} limit
 */
export function sliceBody(body, offset, limit) {
  const chars = [...(body || '')];
  const total = chars.length;
  const start = Math.min(Math.max(0, offset), total);
  const end = Math.min(total, start + limit);
  return { text: chars.slice(start, end).join(''), start, end, total };
}

/**
 * @param {{ client?: NoteClient, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createServer(opts = {}) {
  const env = opts.env ?? process.env;
  const client = opts.client ?? NoteClient.fromEnv(env, { userAgent: `note-mcp/${VERSION}` });
  const writeEnabled = env.NOTE_MCP_WRITE === '1';

  const server = new McpServer({ name: 'note', version: VERSION }, { instructions: INSTRUCTIONS });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  let spaceCache = /** @type {{at:number, map: Map<string,string>}|null} */ (null);
  async function spaceNames() {
    if (spaceCache && Date.now() - spaceCache.at < 60_000) return spaceCache.map;
    try {
      const spaces = await client.listSpaces();
      spaceCache = { at: Date.now(), map: new Map(spaces.map((s) => [s.id, s.name])) };
    } catch {
      return new Map();
    }
    return spaceCache.map;
  }

  function listText(data, names, empty) {
    if (!data.items.length) return empty;
    let t = data.items.map((n) => formatSummary(n, { spaceNames: names })).join('\n');
    if (data.next_cursor) t += '\n\n（还有更多结果；如需更多请加大 limit 或收窄条件）';
    return t;
  }

  // ---------- 只读工具 ----------
  server.registerTool(
    'search_notes',
    {
      title: '检索笔记',
      description:
        '在个人笔记库中全文检索，可按标签、类型、知识库、时间过滤。返回每条的标题、id、类型/状态、标签和命中片段（命中词用「」标出），不返回全文；读全文请用 get_note。' +
        'query 为空时按更新时间倒序列出。结果是私人素材，引用到公开仓库时只能提炼改写。',
      inputSchema: {
        query: z.string().optional().describe('检索词，支持中文；为空则不做全文检索'),
        tags: z.array(z.string()).optional().describe('标签过滤，多个取交集，如 ["topic:kv-cache"]'),
        kind: z.enum(['memo', 'clip', 'doc']).optional().describe('memo 速记 / clip 外部收藏 / doc 长文档'),
        space: z.string().optional().describe('知识库名称或 id；"none" 表示未归入知识库'),
        status: z.enum(['inbox', 'filed', 'archived']).optional().describe('状态过滤，默认全部（不含回收站）'),
        since: z.string().optional().describe('只看此后更新的，如 7d、24h、2026-11-01'),
        limit: z.number().int().min(1).max(SEARCH_MAX).optional().describe(`返回条数，默认 10，最多 ${SEARCH_MAX}`),
      },
      annotations: readOnly,
    },
    guarded(async (a) => {
      const space_id = a.space ? await client.resolveSpaceId(a.space) : undefined;
      const data = await client.listNotes({ q: a.query, tag: a.tags, kind: a.kind, status: a.status, space_id, since: parseSince(a.since), limit: a.limit ?? 10 });
      return ok(listText(data, await spaceNames(), a.query ? `没有找到与「${a.query}」相关的笔记` : '没有符合条件的笔记'));
    })
  );

  server.registerTool(
    'get_note',
    {
      title: '读取笔记',
      description:
        `读取一条笔记的元信息（来源、标签、附件、已被哪些项目使用）和 Markdown 正文。正文按字符分页：offset 起始字符（默认 0），limit 本次字符数（默认 ${BODY_PAGE_DEFAULT}，最多 ${BODY_PAGE_MAX}）；` +
        '被截断时结果末尾会给出下一页的 offset。元信息只在 offset=0 时返回。内容是私人素材，不要原样写进公开仓库。',
      inputSchema: {
        id: z.string().min(1).describe('笔记 id（search_notes 结果中方括号里的值）'),
        offset: z.number().int().min(0).optional().describe('正文起始字符位置，默认 0'),
        limit: z.number().int().min(1).max(BODY_PAGE_MAX).optional().describe(`本次返回的正文字符数，默认 ${BODY_PAGE_DEFAULT}`),
      },
      annotations: readOnly,
    },
    guarded(async (a) => {
      const note = await client.getNote(a.id);
      const offset = a.offset ?? 0;
      const page = sliceBody(note.body_md, offset, a.limit ?? BODY_PAGE_DEFAULT);
      const parts = [];
      if (offset === 0) {
        const names = note.space_id ? await spaceNames() : new Map();
        parts.push(formatNoteHeader(note, { spaceName: note.space_id ? names.get(note.space_id) : null }), '');
      } else {
        parts.push(`# ${note.title}（续，字符 ${page.start}–${page.end} / 共 ${page.total}）`, '');
      }
      parts.push(page.text || (page.total ? '（offset 超出正文长度）' : '（正文为空）'));
      if (page.end < page.total) {
        parts.push('', `……（正文共 ${page.total} 字符，本次返回 ${page.start}–${page.end}。继续读取：get_note(id="${note.id}", offset=${page.end})）`);
      }
      return ok(parts.join('\n'));
    })
  );

  server.registerTool(
    'list_spaces',
    { title: '知识库列表', description: '列出所有知识库（名称、id、笔记数、简介）。', inputSchema: {}, annotations: readOnly },
    guarded(async () => ok(formatSpaces(await client.listSpaces())))
  );

  server.registerTool(
    'list_tree',
    {
      title: '知识库文档树',
      description: '列出某个知识库的文档树（目录与文档的层级、标题、id）。用 get_note 读取具体文档。',
      inputSchema: { space: z.string().min(1).describe('知识库名称或 id') },
      annotations: readOnly,
    },
    guarded(async (a) => {
      const id = await client.resolveSpaceId(a.space);
      const tree = await client.getTree(id);
      return ok(tree.length ? formatTree(tree) : '（知识库是空的）');
    })
  );

  server.registerTool(
    'list_inbox',
    {
      title: '收件箱',
      description: '列出收件箱（新收到、尚未归类）的笔记，按更新时间倒序。',
      inputSchema: { limit: z.number().int().min(1).max(SEARCH_MAX).optional().describe('条数，默认 20') },
      annotations: readOnly,
    },
    guarded(async (a) => ok(listText(await client.listNotes({ status: 'inbox', limit: a.limit ?? 20 }), await spaceNames(), '收件箱是空的')))
  );

  server.registerTool(
    'list_recent',
    {
      title: '最近更新',
      description: '列出最近更新的笔记（不含回收站），可指定起始时间。',
      inputSchema: {
        since: z.string().optional().describe('如 7d、24h、2w 或 ISO 日期；默认不限'),
        limit: z.number().int().min(1).max(SEARCH_MAX).optional().describe('条数，默认 20'),
      },
      annotations: readOnly,
    },
    guarded(async (a) => ok(listText(await client.listNotes({ since: parseSince(a.since), limit: a.limit ?? 20 }), await spaceNames(), '这段时间没有更新的笔记')))
  );

  server.registerTool(
    'list_tags',
    {
      title: '标签列表',
      description: '列出标签及使用次数，按次数倒序。命名约定：topic:xxx、series:<系列id>、blog:<分类>。',
      inputSchema: {
        prefix: z.string().optional().describe('只看某个前缀，如 "series:"'),
        limit: z.number().int().min(1).max(500).optional().describe('最多返回条数，默认 100'),
      },
      annotations: readOnly,
    },
    guarded(async (a) => {
      let tags = await client.listTags();
      if (a.prefix) tags = tags.filter((t) => t.name.startsWith(a.prefix));
      tags = [...tags].sort((x, y) => y.count - x.count);
      const shown = tags.slice(0, a.limit ?? 100);
      if (!shown.length) return ok('（没有标签）');
      let t = shown.map((x) => `${x.name} (${x.count})`).join('\n');
      if (tags.length > shown.length) t += `\n……共 ${tags.length} 个标签，已显示前 ${shown.length} 个`;
      return ok(t);
    })
  );

  // ---------- 写工具 ----------
  server.registerTool(
    'record_usage',
    {
      title: '登记使用',
      description:
        '登记某条笔记被哪个项目用作素材，用于反向链接和避免重复选题。需要令牌带 usage scope。' +
        'project 用 "blog"（博客）或 "creation"（视频创作）；ref 用文章路径（如 docs/ai/kv-cache.md）或视频系列 id。',
      inputSchema: {
        id: z.string().min(1).describe('笔记 id'),
        project: z.string().min(1).describe('"blog" 或 "creation"'),
        ref: z.string().min(1).describe('文章路径或系列 id'),
        by: z.string().optional().describe('登记者（agent 名），默认取 MCP 客户端名称'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guarded(async (a) => {
      const by = a.by || server.server.getClientVersion()?.name || 'note-mcp';
      await client.recordUsage(a.id, { project: a.project, ref: a.ref, by });
      return ok(`已登记：${a.id} 被 ${a.project} 使用（${a.ref}，by ${by}）`);
    })
  );

  if (writeEnabled) {
    server.registerTool(
      'create_memo',
      {
        title: '新建速记',
        description: '代用户记一条速记（memo），进入收件箱等待人工整理。只在用户明确要求「记下来」时使用。需要令牌带 write scope。',
        inputSchema: {
          text: z.string().min(1).describe('速记内容（Markdown）'),
          title: z.string().optional().describe('标题，留空则取正文首行'),
          tags: z.array(z.string()).optional().describe('标签'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      guarded(async (a) => {
        const note = await client.createNote({
          kind: 'memo',
          title: a.title,
          body_md: a.text,
          tags: a.tags,
          status: 'inbox',
          source: { app: 'agent', device: server.server.getClientVersion()?.name || 'note-mcp' },
          client_id: randomUUID(),
        });
        return ok(`已记入收件箱：${note.title}  [${note.id}]`);
      })
    );
  }

  server.registerTool(
    'export_markdown',
    {
      title: '导出 Markdown',
      description:
        `把一条笔记导出为本地 Markdown 文件（含 front matter），供人审阅。dest 可为文件或目录；相对路径相对 ${defaultExportDir(env)}；省略时写到该目录。` +
        '只允许写到该目录或环境变量 NOTE_EXPORT_DIRS 显式允许的目录，任何位于 git 仓库内的位置都会被拒绝（博客等仓库是公开的）。',
      inputSchema: {
        id: z.string().min(1).describe('笔记 id'),
        dest: z.string().optional().describe('目标文件（.md）或目录，可省略'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guarded(async (a) => {
      const note = await client.getNote(a.id);
      const names = note.space_id ? await spaceNames() : new Map();
      const res = exportNote(note, a.dest, { env, mode: 'mcp', spaceName: note.space_id ? names.get(note.space_id) : null });
      return ok(`已导出：${res.path}（${res.bytes} 字节）。这是私人素材，审阅后只提炼改写，不要原样放进公开仓库。`);
    })
  );

  // ---------- resource：note://{id} ----------
  server.registerResource(
    'note',
    new ResourceTemplate('note://{id}', {
      list: async () => {
        try {
          const data = await client.listNotes({ limit: 30 });
          return {
            resources: data.items.map((n) => ({ uri: `note://${n.id}`, name: n.title || n.id, description: n.excerpt?.slice(0, 80), mimeType: 'text/markdown' })),
          };
        } catch {
          return { resources: [] };
        }
      },
    }),
    { title: '笔记', description: '以 Markdown 形式读取一条笔记（含 front matter）。私人素材，不要原样写进公开仓库。', mimeType: 'text/markdown' },
    async (uri, vars) => {
      const id = String(Array.isArray(vars.id) ? vars.id[0] : vars.id);
      const note = await client.getNote(decodeURIComponent(id));
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: noteToMarkdown(note) }] };
    }
  );

  return server;
}

/** 以 stdio 启动。 */
export async function runStdio(env = process.env) {
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  const server = createServer({ env });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`note-mcp ${VERSION} 已启动（stdio）${env.NOTE_MCP_WRITE === '1' ? '，已启用 create_memo' : ''}\n`);
}
