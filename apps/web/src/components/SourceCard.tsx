import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Link2, Pencil, RefreshCw } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { APP_LABELS, type Note, type Source } from '../api/types';
import { navigate } from '../lib/router';
import { findLink } from '../lib/links';
import { t } from '../i18n';

const ENRICH_TEXT: Record<Source['enrich_status'], string> = {
  none: t('source.enrich.none'),
  pending: t('source.enrich.pending'),
  done: t('source.enrich.done'),
  failed: t('source.enrich.failedKept'),
};

/** 小红书清单导入的旧条目，来源原文是一行 `- 标题 <!--编号-->`。 */
const LEGACY_LINE = /^-\s+.*?\s*<!--\s*(\d+)\s*-->\s*$/;

function handoffSource(source: Source) {
  if (source.app !== 'agent' || !['Work', 'DSH'].includes(source.device || '') || !source.raw_payload) return;
  try {
    const data = JSON.parse(source.raw_payload);
    if (['note', 'file'].includes(data.kind) && typeof data.id === 'string') return data;
  } catch { /* Older agents used plain text. */ }
}

function sourceError(e: unknown): string {
  if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return t('source.err.unsupported');
  if (e instanceof ApiError && e.status === 400) return t('source.err.badUrl');
  return errorMessage(e);
}

interface Props {
  note: Note;
  canWrite: boolean;
  /** 补全是异步的：发起后由父组件轮询，拿到新状态再更新。 */
  onRequested: () => void;
  /** 原链接已保存（服务端返回新的笔记，来源为补全中）。 */
  onSourceSaved: (note: Note) => void;
}

export function SourceCard({ note, canWrite, onRequested, onSourceSaved }: Props) {
  const s = note.source!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const origin = handoffSource(s);
  const link = s.url || s.original_url;
  const meta = s.meta ?? {};
  const [imgOk, setImgOk] = useState(true);
  const legacy = !link && s.raw_payload ? s.raw_payload.trim().match(LEGACY_LINE) : null;

  useEffect(() => {
    if (editing) requestAnimationFrame(() => inputRef.current?.focus());
  }, [editing]);

  const enrich = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.enrich(note.id);
      onRequested();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = () => {
    setDraft(link ?? '');
    setEditError(null);
    setEditing(true);
  };
  const saveLink = async () => {
    if (saving) return;
    // 允许直接粘贴 App 里的分享文本，取出其中的链接
    const url = findLink(draft.trim());
    if (!url) {
      setEditError(draft.trim() ? t('source.err.noLink') : t('source.err.empty'));
      return;
    }
    if (url === link) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const cur = await api.setSource(note.id, url);
      setEditing(false);
      onSourceSaved(cur);
    } catch (e) {
      setEditError(sourceError(e));
    } finally {
      setSaving(false);
    }
  };

  const editor = (
    <form
      className="source-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void saveLink();
      }}
    >
      <label className="sr-only" htmlFor={`src-url-${note.id}`}>
        {t('source.linkLabel')}
      </label>
      <input
        id={`src-url-${note.id}`}
        ref={inputRef}
        className="input"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={t('source.placeholder')}
        value={draft}
        aria-invalid={!!editError}
        onChange={(e) => {
          setDraft(e.target.value);
          setEditError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setEditing(false);
          }
        }}
      />
      <div className="source-edit-acts">
        <button type="submit" className="btn btn-primary btn-small" disabled={saving || !draft.trim()} aria-busy={saving}>
          {saving ? t('common.saving') : t('source.saveAndFetch')}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(false)} disabled={saving}>
          {t('common.cancel')}
        </button>
      </div>
      {editError && (
        <p className="field-error" role="alert">
          {editError}
        </p>
      )}
      <p className="hint">{t('source.editHint')}</p>
    </form>
  );

  if (origin && !link) {
    return <section className="source-card" aria-label={t('source.label')}>
      <span className="chip">{s.device}</span>
      {origin.kind === 'note' ?
        <a className="text-link" href={'#/recent/' + encodeURIComponent(origin.id)}>{t('work.sourceNote')}</a> :
        <button className="text-link" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            const file = await api.getFile(origin.id);
            navigate('/files?q=' + encodeURIComponent(file.name));
          } catch (e) { setError(errorMessage(e)); }
          finally { setBusy(false); }
        }}>{t('work.sourceFile')}</button>}
      {error && <span className="field-error">{error}</span>}
    </section>;
  }

  return (
    <section className="source-card" aria-label={t('source.label')}>
      {meta.image && imgOk && (
        <img className="source-cover" src={meta.image} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setImgOk(false)} />
      )}
      <div className="source-main">
        <div className="source-top">
          <span className="chip">{APP_LABELS[s.app] ?? s.app}</span>
          {meta.site && <span className="source-site">{meta.site}</span>}
          {meta.author && <span className="source-site">{meta.author}</span>}
        </div>
        {meta.title && <div className="source-title">{meta.title}</div>}
        {meta.description && <p className="source-desc">{meta.description}</p>}
        {legacy ? (
          <p className="source-raw">{t('source.legacyXhs', { id: legacy[1] })}</p>
        ) : (
          s.raw_payload &&
          s.raw_payload.trim() !== link &&
          s.raw_payload.trim() !== note.body_md.trim() && (
            <p className="source-raw" title={t('source.rawTitle')}>
              {s.raw_payload}
            </p>
          )
        )}

        {!link && canWrite && !editing && (
          <div className="source-missing" role="status">
            <Link2 size={15} aria-hidden />
            <span className="source-missing-text">{t('source.missing')}</span>
            <button type="button" className="btn btn-primary btn-small" onClick={startEdit}>
              {t('source.addLink')}
            </button>
          </div>
        )}
        {link && !editing && (
          <a className="source-link" href={link} target="_blank" rel="noopener noreferrer nofollow">
            <ExternalLink size={14} aria-hidden />
            <span>{link}</span>
          </a>
        )}
        {editing && editor}

        <div className="source-status">
          <span className={`status-dot status-${s.enrich_status}`} aria-hidden />
          <span>{ENRICH_TEXT[s.enrich_status]}</span>
          {canWrite && link && s.enrich_status !== 'pending' && (
            <button className="btn btn-ghost btn-small" onClick={enrich} disabled={busy}>
              <RefreshCw size={14} aria-hidden />
              {busy ? t('source.refetching') : t('source.refetch')}
            </button>
          )}
          {canWrite && link && !editing && (
            <button className="btn btn-ghost btn-small" onClick={startEdit}>
              <Pencil size={14} aria-hidden />
              {t('source.editLink')}
            </button>
          )}
        </div>
        {error && (
          <p className="field-error" role="alert">
            {t('source.refetchFailed', { error })}
          </p>
        )}
      </div>
    </section>
  );
}
