// 与 docs/API.md「数据类型」一节一一对应，改接口先改文档。
import { t } from '../i18n';
export type Kind = 'memo' | 'clip' | 'doc' | 'folder';
export type Status = 'inbox' | 'filed' | 'archived' | 'trash';
export type Visibility = 'private' | 'blog-candidate';
export type App =
  | 'wechat' | 'xhs' | 'bilibili' | 'zhihu' | 'douyin' | 'weibo' | 'youtube' | 'github' | 'juejin' | 'csdn' | 'sspai' | 'web' | 'manual' | 'agent' | 'import';

export interface SourceMeta {
  title?: string;
  description?: string;
  image?: string;
  author?: string;
  site?: string;
}

export interface Source {
  app: App;
  url?: string | null;
  original_url?: string | null;
  raw_payload?: string | null;
  meta?: SourceMeta | null;
  enrich_status: 'none' | 'pending' | 'done' | 'failed';
  device?: string | null;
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
  recent_at?: string;
  created_at: string;
  updated_at: string;
  version: number;
  snippet?: string;
  /** 图片总数（含无法预览的）；列表接口才有 */
  image_count?: number;
  /** 最多 3 张可显示的缩略图；列表接口才有 */
  images?: ListImage[];
}

export interface ListImage {
  id: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
}

/**
 * 图片附件。state：ready 可显示；original_only 只有原图（如服务器无法转换的 HEIC），只能下载原图；
 * pending 是升级前上传、正在后台补处理的旧图。thumb_url/preview_url 只在 ready 时有值，没有单独生成时等于 url。
 */
export interface Attachment {
  id: string;
  url: string;
  mime: string;
  name: string;
  /** 原图大小 */
  size: number;
  width?: number | null;
  height?: number | null;
  state?: 'ready' | 'original_only' | 'pending';
  thumb_url?: string | null;
  preview_url?: string | null;
  original_mime?: string;
}

/** 知识库图库里的一张图 */
export interface GalleryImage extends Attachment {
  note_id: string;
  note_title: string;
  created_at: string;
}

export interface Storage {
  used_bytes: number;
  count: number;
  quota_bytes: number;
  /** 管理员单独设置过上限 */
  custom: boolean;
}

export interface Usage {
  project: string;
  ref: string;
  by: string;
  at: string;
}

export interface KnowledgeLink {
  id: string;
  title: string;
  version: number;
  material_version: number;
  outdated: boolean;
}

export interface Note extends NoteSummary {
  materials?: KnowledgeLink[];
  used_in?: KnowledgeLink[];
  body_md: string;
  source: Source | null;
  attachments: Attachment[];
  usages: Usage[];
}

export interface Space {
  id: string;
  name: string;
  description: string;
  icon: string | null;
  sort_order: number;
  note_count: number;
  document_count?: number;
  created_at: string;
  updated_at: string;
}

export interface TreeNode {
  status?: Status;
  excerpt?: string;
  id: string;
  title: string;
  kind: Kind;
  children: TreeNode[];
}

export interface TagCount {
  name: string;
  count: number;
}

export interface NoteList {
  items: NoteSummary[];
  next_cursor: string | null;
}

export interface ClassifySuggestion {
  space_id?: string;
  tags: string[];
  title?: string;
  reason: string;
}

export interface NewNote {
  kind: Kind;
  title?: string;
  body_md?: string;
  tags?: string[];
  status?: Status;
  visibility?: Visibility;
  space_id?: string | null;
  parent_id?: string | null;
  source?: { app: App; url?: string; raw_payload?: string; device?: string };
  client_id?: string;
}

export interface SharePayload {
  text?: string;
  subject?: string;
  url?: string;
  app?: App;
  device?: string;
  client_id?: string;
}

export const APP_LABELS: Record<App, string> = {
  wechat: t('srcApp.wechat'),
  xhs: t('srcApp.xhs'),
  bilibili: t('srcApp.bilibili'),
  zhihu: t('srcApp.zhihu'),
  douyin: t('srcApp.douyin'),
  weibo: t('srcApp.weibo'),
  youtube: t('srcApp.youtube'),
  github: t('srcApp.github'),
  juejin: t('srcApp.juejin'),
  csdn: t('srcApp.csdn'),
  sspai: t('srcApp.sspai'),
  web: t('srcApp.web'),
  manual: t('srcApp.manual'),
  agent: t('srcApp.agent'),
  import: t('srcApp.import'),
};

export const KIND_LABELS: Record<Kind, string> = {
  memo: t('kind.memo'),
  clip: t('kind.clip'),
  doc: t('kind.doc'),
  folder: t('kind.folder'),
};

export const STATUS_LABELS: Record<Status, string> = {
  inbox: t('list.status.inbox'),
  filed: t('list.status.filed'),
  archived: t('list.status.archived'),
  trash: t('list.status.trash'),
};

// ---- 多用户与账号（v1） ----
export type Role = 'admin' | 'member';
export type Registration = 'invite' | 'open' | 'closed';

export interface User {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  created_at: string;
}

export interface AdminUser extends User {
  status: 'active' | 'disabled';
  email_verified?: boolean;
  email_verified_at: string | null;
  last_login_at: string | null;
  storage?: Storage;
  /** 文件空间 */
  files_storage?: Storage;
}

export interface AuthConfig {
  registration: Registration;
  site_name: string;
  mail_enabled: boolean;
  /** 统一账号登录入口（服务端配置了 NOTE_SSO_URL 才有） */
  sso_url?: string;
}

export interface LoginResult {
  token: string;
  scopes: string;
  expires_at: string;
  user: User;
}

export type TokenScope = 'read' | 'usage' | 'write' | 'secrets';

export interface ApiTokenInfo {
  id: string;
  name: string;
  scopes: TokenScope[] | string;
  created_at: string;
  last_used_at: string | null;
}

export interface Invite {
  id: string;
  code: string;
  invite_url: string;
  max_uses: number;
  /** 使用次数。用已存在的邮箱注册也计一次，所以可能多于 used_by 的条数。 */
  used_count: number;
  status?: 'active' | 'used_up' | 'expired' | 'revoked';
  note?: string | null;
  created_at: string;
  expires_at: string;
  revoked_at?: string | null;
  used_by?: { email: string; at: string }[];
}

export interface SiteSettings {
  registration: Registration;
  site_name: string;
}

// ---- 文件（docs/API.md「文件」） ----
export type FilePreview = 'image' | 'pdf' | 'text' | 'audio' | 'video';

export interface FileItem {
  id: string;
  kind: 'folder' | 'file';
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
  size?: number;
  mime?: string | null;
  status?: 'ready' | 'importing' | 'failed';
  backend?: 'local' | 's3' | null;
  node?: string | null;
  node_name?: string | null;
  source_url?: string | null;
  error?: string;
  /** 转存中：已接收字节与总大小（对方没给大小时为 null） */
  progress?: { received: number; total: number | null };
  download_url?: string;
  inline_url?: string;
  preview?: FilePreview | null;
  text?: boolean;
  /** 只在 GET /files/:id 返回 */
  path?: { id: string; name: string }[];
}

export const fileViews = ['recent', 'image', 'video', 'audio', 'document', 'other', 'largest'] as const;
export type FileView = typeof fileViews[number];

export interface BackupReport {
  passed: boolean;
  at: number;
  samples: number | null;
  locations: number | null;
}

export interface StorageOverview {
  snapshot?: BackupReport | null;
  drill?: BackupReport | null;
  stores: { backend: string | null; name?: string; bytes: number; count: number }[];
  default_backend: 'local' | 's3';
  default_quota: number;
  max_file_bytes: number;
  free_bytes: number | null;
  min_free_bytes: number;
}

export interface NodeStatus {
  id: string;
  status: 'online' | 'offline' | 'unconfirmed' | 'full' | 'error';
  used_bytes: number;
  free_bytes: number | null;
}

export interface FilesUsage extends Storage {
  destinations?: { id: string; name?: string }[];
  categories?: { category: Exclude<FileView, 'recent' | 'largest'> | 'attachments'; bytes: number; count: number }[];
  max_file_bytes: number;
  backend: 'local' | 's3';
}

export interface FileList {
  more?: boolean;
  folder: string | null;
  path: { id: string; name: string }[];
  items: FileItem[];
  usage: FilesUsage;
}

export interface FileText {
  id: string;
  name: string;
  mime: string;
  size: number;
  text: string;
  truncated: boolean;
}

// ---- 需求与团队（docs/API.md「需求」「团队」） ----
export type ReqStatus = 'draft' | 'open' | 'doing' | 'done' | 'closed';
export type ReqPriority = 'low' | 'normal' | 'high' | 'urgent';
export const REQ_STATUSES: ReqStatus[] = ['draft', 'open', 'doing', 'done', 'closed'];
export const REQ_PRIORITIES: ReqPriority[] = ['low', 'normal', 'high', 'urgent'];

export interface RequirementSummary {
  id: string;
  title: string;
  status: ReqStatus;
  priority: ReqPriority;
  version: number;
  owner: { id: string; name: string };
  mine: boolean;
  excerpt: string;
  attachment_count: number;
  /** 只有作者能看到：分享给了几个团队、几个人、几个有效的公开链接 */
  shared?: ShareCounts;
  created_at: string;
  updated_at: string;
}

export interface Requirement extends Omit<RequirementSummary, 'excerpt' | 'attachment_count' | 'shared'> {
  body: string;
  attachments: FileItem[];
  /** 作者视角：分享目标（active=false 表示对方已不在团队里，暂不可见） */
  shares?: { teams: { id: string; name: string; active: boolean }[]; users: { id: string; name: string; active: boolean }[] };
  /** 读者视角：经由哪些团队可见、是否直接分享给了自己 */
  via?: { teams: { id: string; name: string }[]; direct: boolean };
}

export interface Team {
  id: string;
  name: string;
  role: 'owner' | 'member';
  member_count: number;
  /** 只有所有者能看到 */
  invite_code?: string;
  created_at: string;
  updated_at: string;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'member';
  joined_at: string;
  active: boolean;
}

export interface TeamDetail extends Team {
  members: TeamMember[];
}

export interface ShareTargets {
  teams: { id: string; name: string }[];
  users: { id: string; name: string; email: string }[];
}

// ---- 通用分享与密钥箱（docs/PLAN-sharing-vault.md、docs/API.md「分享」「密钥箱」） ----
export type ShareResType = 'req' | 'vault' | 'note' | 'file';
export interface ShareCounts {
  teams: number;
  users: number;
  links?: number;
}
export type LinkState = 'active' | 'revoked' | 'expired' | 'used_up' | 'locked';
export interface ShareLink {
  id: string;
  /** 所有者可再次复制；解不开时为 null */
  token: string | null;
  /** 服务端配置了分享地址时给出完整链接，否则由前端用当前地址拼 */
  url: string | null;
  has_code: boolean;
  expires_at: string | null;
  max_views: number | null;
  view_count: number;
  state: LinkState;
  created_at: string;
}
export interface ShareTarget {
  id: string;
  name: string;
  active: boolean;
}
export interface ShareInfo {
  teams: ShareTarget[];
  users: ShareTarget[];
  links: ShareLink[];
  public_url_configured: boolean;
}
export interface MyShareItem extends ShareInfo {
  type: ShareResType;
  id: string;
  title: string;
}
export interface SharedWithMeItem {
  type: ShareResType;
  id: string;
  title: string;
  updated_at: string;
  owner: { id: string; name: string };
}
export interface ShareVia {
  teams: { id: string; name: string }[];
  direct: boolean;
}

export type VaultKind = 'login' | 'api_key' | 'other';
export const VAULT_KINDS: VaultKind[] = ['login', 'api_key', 'other'];
export interface VaultItem {
  id: string;
  kind: VaultKind;
  title: string;
  url: string;
  username: string;
  has_secret: boolean;
  has_notes: boolean;
  version: number;
  owner: { id: string; name: string };
  mine: boolean;
  shared?: ShareCounts;
  shares?: { teams: ShareTarget[]; users: ShareTarget[] };
  via?: ShareVia;
  created_at: string;
  updated_at: string;
}
export interface VaultPlain {
  secret: string | null;
  notes: string | null;
}
export interface VaultAccess {
  via: 'web' | 'token' | 'public';
  at: string;
  viewer: { id: string; name: string } | null;
}

/** 分享来的只读笔记 */
export interface SharedNote {
  id: string;
  kind: string;
  title: string;
  body_md: string;
  created_at: string;
  updated_at: string;
  owner: { id: string; name: string };
  source: { app: string | null; url: string | null } | null;
  attachments: Attachment[];
  mine?: boolean;
  via?: ShareVia;
}
export interface SharedFile extends FileItem {
  owner: { id: string; name: string };
  mine?: boolean;
  via?: ShareVia;
}

export interface PublicPeek {
  type: ShareResType;
  title: string | null;
  owner_name: string;
  needs_code: boolean;
  expires_at: string | null;
  views_left: number | null;
}
export interface PublicOpen {
  type: ShareResType;
  expires_at: string | null;
  views_left: number | null;
  content: Record<string, unknown>;
}
