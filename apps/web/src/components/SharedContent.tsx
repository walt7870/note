import { useEffect, useMemo, useState } from 'react';
import { Copy, Download, Lock, Eye, EyeOff, ExternalLink, File as FileIcon, KeyRound, Paperclip, StickyNote, UserRound } from 'lucide-react';
import { resolveAssetUrl } from '../api/client';
import type { Attachment, FileItem, ReqPriority, ReqStatus, ShareVia, VaultKind } from '../api/types';
import { attachmentMap, displayUrl, referencedIds, toDisplay } from '../lib/attachments';
import { renderMarkdownSafe } from '../lib/markdown';
import { fmtBytes, t } from '../i18n';
import { PriorityChip, StatusChip } from '../pages/RequirementsPage';

// 只读展示：分享给我的内容、公网链接打开后的内容。各类型只用服务端给出的只读字段。

function Prose({ md, atts }: { md: string; atts?: Attachment[] }) {
  const html = useMemo(() => renderMarkdownSafe(toDisplay(md, attachmentMap(atts ?? []))), [md, atts]);
  return <div className="prose shared-prose" dangerouslySetInnerHTML={{ __html: html }} />;
}

function CopyText({ text, label }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className="btn btn-small"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => {
            setState('ok');
            window.setTimeout(() => setState('idle'), 1600);
          },
          () => setState('fail'),
        )
      }
    >
      <Copy size={14} aria-hidden />
      <span aria-live="polite">{state === 'ok' ? t('common.copied') : state === 'fail' ? t('settings.copyFailed') : (label ?? t('common.copy'))}</span>
    </button>
  );
}

export interface ReadonlyNoteData {
  title: string;
  body_md: string;
  source?: { app: string | null; url: string | null } | null;
  attachments: Attachment[];
}

export function ReadonlyNote({ note }: { note: ReadonlyNoteData }) {
  const used = useMemo(() => referencedIds(note.body_md), [note.body_md]);
  const extra = note.attachments.filter((a) => !used.has(a.id) && a.state === 'ready');
  return (
    <div className="shared-body">
      {note.source?.url && (
        <p className="shared-source">
          <ExternalLink size={14} aria-hidden />
          <a href={note.source.url} target="_blank" rel="noopener noreferrer nofollow">
            {note.source.url}
          </a>
        </p>
      )}
      {note.body_md.trim() ? <Prose md={note.body_md} atts={note.attachments} /> : <p className="muted">{t('shared.emptyBody')}</p>}
      {extra.length > 0 && (
        <div className="shared-images">
          {extra.map((a) => (
            <a key={a.id} href={resolveAssetUrl(a.url)} target="_blank" rel="noopener noreferrer">
              <img src={resolveAssetUrl(a.thumb_url || displayUrl(a))} alt={a.name ?? ''} loading="lazy" referrerPolicy="no-referrer" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function FileCard({ file }: { file: Pick<FileItem, 'name' | 'size' | 'mime' | 'download_url' | 'inline_url' | 'preview'> }) {
  const url = file.download_url ? resolveAssetUrl(file.download_url) : null;
  const inline = file.inline_url ? resolveAssetUrl(file.inline_url) : null;
  return (
    <div className="shared-file">
      <span className="shared-file-ic">
        <FileIcon size={22} aria-hidden />
      </span>
      <div className="shared-file-main">
        <div className="shared-file-name">{file.name}</div>
        <div className="muted shared-file-meta">
          {file.size != null ? fmtBytes(file.size) : ''}
          {file.mime ? ` · ${file.mime}` : ''}
        </div>
      </div>
      <div className="shared-file-acts">
        {inline && file.preview && (
          <a className="btn" href={inline} target="_blank" rel="noopener noreferrer">
            <Eye size={15} aria-hidden />
            {t('shared.file.open')}
          </a>
        )}
        {url && (
          <a className="btn btn-primary" href={url} download={file.name}>
            <Download size={15} aria-hidden />
            {t('shared.file.download')}
          </a>
        )}
      </div>
      {inline && file.preview === 'image' && <img className="shared-file-img" src={inline} alt={file.name} referrerPolicy="no-referrer" />}
    </div>
  );
}

export interface ReadonlyReqData {
  title: string;
  status: ReqStatus;
  priority: ReqPriority;
  body: string;
  attachments: FileItem[];
}

export function ReadonlyReq({ req }: { req: ReadonlyReqData }) {
  return (
    <div className="shared-body">
      <p className="shared-chips row-meta">
        <StatusChip status={req.status} />
        <PriorityChip p={req.priority} />
      </p>
      {req.body.trim() ? <Prose md={req.body} /> : <p className="muted">{t('req.bodyEmpty')}</p>}
      {req.attachments.length > 0 && (
        <section className="shared-atts" aria-label={t('req.att.title')}>
          <h2 className="shared-sub">
            <Paperclip size={15} aria-hidden />
            {t('req.att.title')}
          </h2>
          {req.attachments.map((f) => (
            <FileCard key={f.id} file={f} />
          ))}
        </section>
      )}
    </div>
  );
}

export interface ReadonlyVaultData {
  kind: VaultKind;
  title: string;
  url: string;
  username: string;
  secret: string | null;
  notes: string | null;
}

/** 公网链接打开后的密钥条目：明文已经取到，默认仍遮住，点「显示」再看。 */
export function ReadonlyVault({ item }: { item: ReadonlyVaultData }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const h = window.setTimeout(() => setShown(false), 60_000);
    return () => window.clearTimeout(h);
  }, [shown]);
  const Icon = item.kind === 'api_key' ? KeyRound : item.kind === 'other' ? StickyNote : UserRound;
  return (
    <div className="shared-body">
      <p className="shared-chips">
        <span className="chip">
          <Icon size={12} aria-hidden /> {t(`vault.kind.${item.kind}` as const)}
        </span>
      </p>
      <div className="vault-fields">
        {item.url && (
          <div className="vault-field">
            <span className="vault-k">{t('vault.field.url')}</span>
            <span className="vault-v">{item.url}</span>
            <span className="vault-acts">
              <CopyText text={item.url} />
            </span>
          </div>
        )}
        {item.username && (
          <div className="vault-field">
            <span className="vault-k">{t('vault.field.username')}</span>
            <span className="vault-v">{item.username}</span>
            <span className="vault-acts">
              <CopyText text={item.username} />
            </span>
          </div>
        )}
        {item.secret != null && (
          <div className="vault-field">
            <span className="vault-k">{t(item.kind === 'api_key' ? 'vault.field.key' : 'vault.field.secret')}</span>
            <span className="vault-v vault-secret">{shown ? <span className="vault-plain">{item.secret}</span> : <span className="vault-mask">••••••••••</span>}</span>
            <span className="vault-acts">
              <button className="btn btn-small" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
                {shown ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                {shown ? t('vault.hide') : t('vault.show')}
              </button>
              <CopyText text={item.secret} />
            </span>
          </div>
        )}
        {item.notes != null && (
          <div className="vault-field">
            <span className="vault-k">{t('vault.field.notes')}</span>
            <span className="vault-v vault-secret is-multi">{shown ? <span className="vault-plain">{item.notes}</span> : <span className="vault-mask">••••••••••</span>}</span>
            <span className="vault-acts">
              <button className="btn btn-small" aria-pressed={shown} onClick={() => setShown((s) => !s)}>
                {shown ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                {shown ? t('vault.hide') : t('vault.show')}
              </button>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** 读者看到的「X 分享给你，只读 · 通过团队「A」· 直接分享给你」。 */
export function ReadonlyBanner({ owner, via }: { owner: string; via?: ShareVia }) {
  const parts = via
    ? [
        via.teams.length
          ? t('req.readonly.via', {
              teams: via.teams.map((x) => x.name).join(t('req.listSep')),
            })
          : null,
        via.direct ? t('req.readonly.direct') : null,
      ].filter(Boolean)
    : [];
  return (
    <p className="req-readonly">
      <Lock size={14} aria-hidden />
      <span>
        {t('req.readonly', { name: owner })}
        {parts.length > 0 && (
          <span className="muted">
            {' · '}
            {parts.join(' · ')}
          </span>
        )}
      </span>
    </p>
  );
}
