// 与 docs/API.md 对应的数据类型。

export const KINDS = ['memo', 'clip', 'doc', 'folder'] as const;
export const STATUSES = ['inbox', 'filed', 'archived', 'trash'] as const;
export const VISIBILITIES = ['private', 'blog-candidate'] as const;
export const APPS = ['wechat', 'xhs', 'bilibili', 'zhihu', 'douyin', 'weibo', 'web', 'manual', 'agent', 'import'] as const;
export const SCOPES = ['read', 'usage', 'write', 'admin'] as const;

export type Kind = (typeof KINDS)[number];
export type Status = (typeof STATUSES)[number];
export type Visibility = (typeof VISIBILITIES)[number];
export type App = (typeof APPS)[number];
export type Scope = (typeof SCOPES)[number];
export type EnrichStatus = 'none' | 'pending' | 'done' | 'failed';

export interface SourceMeta {
  title?: string;
  description?: string;
  image?: string;
  author?: string;
  site?: string;
}

export interface Source {
  app: App;
  url: string | null;
  original_url: string | null;
  raw_payload: string | null;
  meta: SourceMeta | null;
  enrich_status: EnrichStatus;
  device: string | null;
}

export interface NoteSummary {
  id: string;
  kind: Kind;
  title: string;
  excerpt: string;
  status: Status;
  visibility: Visibility;
  tags: string[];
  space_id: string | null;
  parent_id: string | null;
  sort_order: number;
  source_app: App | null;
  source_url: string | null;
  created_at: string;
  updated_at: string;
  version: number;
  snippet?: string;
}

export interface AttachmentInfo {
  id: string;
  url: string;
  mime: string;
  name: string;
  size: number;
}

export interface Usage {
  project: string;
  ref: string;
  by: string;
  at: string;
}

export interface Note extends NoteSummary {
  body_md: string;
  source: Source | null;
  attachments: AttachmentInfo[];
  usages: Usage[];
}

export interface Space {
  id: string;
  name: string;
  description: string;
  icon: string | null;
  sort_order: number;
  note_count: number;
  created_at: string;
  updated_at: string;
}

export interface TreeNode {
  id: string;
  title: string;
  kind: Kind;
  children: TreeNode[];
}

export function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === 'string' && (list as readonly string[]).includes(v);
}
