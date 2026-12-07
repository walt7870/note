// 分类建议服务（默认不启用）。配置文件 $NOTE_DATA_DIR/classifier.json，密钥只从环境变量读取。
// 支持 openai、openai-compatible、anthropic、gemini，统一用标准 fetch 调用 HTTP 接口。
// 分类结果只作为建议返回，不修改笔记。
import fs from 'node:fs';
import path from 'node:path';
import type { Note, Space } from './types.ts';
import { truncate } from './text.ts';

export const PROVIDER_TYPES = ['openai', 'openai-compatible', 'anthropic', 'gemini'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export interface ProviderConfig {
  id: string;
  type: ProviderType;
  base_url?: string;
  api_key_env: string;
  model: string;
}

export interface ClassifierConfig {
  default?: string;
  providers: ProviderConfig[];
}

export interface Suggestion {
  space_id?: string;
  tags: string[];
  title?: string;
  reason: string;
}

export interface ClassifyInput {
  note: Note;
  spaces: Pick<Space, 'id' | 'name' | 'description'>[];
  tags: string[];
}

export interface Classifier {
  id: string;
  type: ProviderType;
  classify(input: ClassifyInput): Promise<Suggestion[]>;
}

export class ClassifierError extends Error {}

type FetchLike = typeof fetch;

/** 读取配置文件；不存在时返回 null（视为未配置）。格式错误抛出。 */
export function loadClassifierConfig(dataDir: string): ClassifierConfig | null {
  const file = path.join(dataDir, 'classifier.json');
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const cfg = JSON.parse(raw) as ClassifierConfig;
  if (!cfg || !Array.isArray(cfg.providers)) throw new ClassifierError('classifier.json 缺少 providers 数组');
  for (const p of cfg.providers) {
    if (!p.id || !p.model || !p.api_key_env) throw new ClassifierError(`分类服务 ${p.id ?? '?'} 缺少 id、model 或 api_key_env`);
    if (!(PROVIDER_TYPES as readonly string[]).includes(p.type)) throw new ClassifierError(`分类服务 ${p.id} 的 type 无效：${p.type}`);
    if (p.type === 'openai-compatible' && !p.base_url) throw new ClassifierError(`分类服务 ${p.id} 需要 base_url`);
  }
  return cfg;
}

/** 对外展示的配置（不含密钥）。 */
export function describeProviders(cfg: ClassifierConfig | null, env: NodeJS.ProcessEnv = process.env) {
  if (!cfg) return { default: null, providers: [] };
  return {
    default: cfg.default ?? cfg.providers[0]?.id ?? null,
    providers: cfg.providers.map((p) => ({
      id: p.id,
      type: p.type,
      model: p.model,
      base_url: p.base_url ?? null,
      api_key_env: p.api_key_env,
      key_present: Boolean(env[p.api_key_env]),
    })),
  };
}

export const SYSTEM_PROMPT = `你是个人笔记的整理助手。根据笔记内容，从已有知识库中挑选最合适的归类位置，并建议标签和更清楚的标题。
要求：
1. 只输出一个 JSON 对象，不要输出任何其他文字或 Markdown 代码块。
2. 格式：{"suggestions":[{"space_id":"已有知识库的 id，没有合适的就省略","tags":["标签"],"title":"建议标题，可省略","reason":"一句话说明理由"}]}
3. 给出 1 到 3 条建议，按把握从高到低排列。
4. 优先复用已有标签；新标签简短，可用命名空间写法，例如 topic:kv-cache。
5. space_id 只能取给出的知识库 id。`;

export function buildUserPrompt(input: ClassifyInput): string {
  const n = input.note;
  const lines = [
    '## 已有知识库',
    input.spaces.length ? input.spaces.map((s) => `- id=${s.id} 名称=${s.name}${s.description ? ' 说明=' + s.description : ''}`).join('\n') : '（无）',
    '',
    '## 已有标签',
    input.tags.length ? input.tags.slice(0, 200).join('、') : '（无）',
    '',
    '## 待整理的笔记',
    `类型：${n.kind}`,
    `标题：${n.title}`,
    `当前标签：${n.tags.join('、') || '（无）'}`,
  ];
  if (n.source) {
    lines.push(`来源：${n.source.app} ${n.source.url ?? n.source.original_url ?? ''}`);
    if (n.source.meta?.title) lines.push(`来源标题：${n.source.meta.title}`);
    if (n.source.meta?.description) lines.push(`来源摘要：${n.source.meta.description}`);
  }
  lines.push('正文：', truncate(n.body_md, 4000) || '（空）');
  return lines.join('\n');
}

/** 从模型输出中取出 JSON 并规范化建议。 */
export function parseSuggestions(text: string, validSpaceIds: Set<string>): Suggestion[] {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new ClassifierError('分类服务没有返回 JSON');
  let data: unknown;
  try {
    data = JSON.parse(s.slice(start, end + 1));
  } catch {
    throw new ClassifierError('分类服务返回的 JSON 无法解析');
  }
  const list = (data as { suggestions?: unknown })?.suggestions;
  if (!Array.isArray(list)) throw new ClassifierError('分类服务返回缺少 suggestions');
  const out: Suggestion[] = [];
  for (const item of list.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const sug: Suggestion = {
      tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => truncate(t.trim(), 64)) : [],
      reason: typeof o.reason === 'string' ? truncate(o.reason, 500) : '',
    };
    if (typeof o.space_id === 'string' && validSpaceIds.has(o.space_id)) sug.space_id = o.space_id;
    if (typeof o.title === 'string' && o.title.trim()) sug.title = truncate(o.title.trim(), 200);
    out.push(sug);
  }
  return out;
}

async function postJson(fetchImpl: FetchLike, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new ClassifierError(`分类服务返回 HTTP ${res.status}：${truncate(text, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new ClassifierError('分类服务响应不是 JSON');
  }
}

function trimSlash(s: string): string {
  return s.replace(/\/+$/, '');
}

/** provider 工厂。apiKey 缺失时抛错。 */
export function createClassifier(p: ProviderConfig, deps: { fetch?: FetchLike; env?: NodeJS.ProcessEnv } = {}): Classifier {
  const fetchImpl = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  const key = env[p.api_key_env];
  if (!key) throw new ClassifierError(`环境变量 ${p.api_key_env} 未设置`);

  const run = async (input: ClassifyInput): Promise<string> => {
    const user = buildUserPrompt(input);
    switch (p.type) {
      case 'openai':
      case 'openai-compatible': {
        const base = trimSlash(p.base_url ?? 'https://api.openai.com/v1');
        const body: Record<string, unknown> = {
          model: p.model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: user },
          ],
          temperature: 0.2,
        };
        // 官方接口支持 JSON 模式；兼容接口不一定支持，靠提示词约束
        if (p.type === 'openai') body.response_format = { type: 'json_object' };
        const data = (await postJson(fetchImpl, `${base}/chat/completions`, { Authorization: `Bearer ${key}` }, body)) as {
          choices?: { message?: { content?: string } }[];
        };
        return data.choices?.[0]?.message?.content ?? '';
      }
      case 'anthropic': {
        const base = trimSlash(p.base_url ?? 'https://api.anthropic.com');
        const data = (await postJson(
          fetchImpl,
          `${base}/v1/messages`,
          { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          { model: p.model, max_tokens: 1024, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: user }] },
        )) as { content?: { type: string; text?: string }[] };
        return (data.content ?? [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('');
      }
      case 'gemini': {
        const base = trimSlash(p.base_url ?? 'https://generativelanguage.googleapis.com/v1beta');
        const data = (await postJson(
          fetchImpl,
          `${base}/models/${encodeURIComponent(p.model)}:generateContent`,
          { 'x-goog-api-key': key },
          {
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
          },
        )) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return (data.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? '').join('');
      }
    }
  };

  return {
    id: p.id,
    type: p.type,
    async classify(input) {
      const text = await run(input);
      return parseSuggestions(text, new Set(input.spaces.map((s) => s.id)));
    },
  };
}

/** 按配置选取 provider：优先请求指定的 id，其次 default，再次第一个。未配置返回 null。 */
export function pickProvider(cfg: ClassifierConfig | null, wanted?: string): ProviderConfig | null {
  if (!cfg || !cfg.providers.length) return null;
  if (wanted) return cfg.providers.find((p) => p.id === wanted) ?? null;
  return cfg.providers.find((p) => p.id === cfg.default) ?? cfg.providers[0];
}
