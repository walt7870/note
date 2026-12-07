import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Link2, Pencil, RefreshCw } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { APP_LABELS, type Note, type Source } from '../api/types';
import { findLink } from '../lib/links';

const ENRICH_TEXT: Record<Source['enrich_status'], string> = {
  none: '未补全',
  pending: '补全中',
  done: '已补全',
  failed: '补全失败',
};

/** 小红书清单导入的旧条目，来源原文是一行 `- 标题 <!--编号-->`。 */
const LEGACY_LINE = /^-\s+.*?\s*<!--\s*(\d+)\s*-->\s*$/;

function sourceError(e: unknown): string {
  if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return '服务器暂不支持修改原链接，请升级服务端后再试';
  if (e instanceof ApiError && e.status === 400) return '链接格式不对，请填写 http:// 或 https:// 开头的完整地址';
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
      setEditError(draft.trim() ? '没有找到 http:// 或 https:// 开头的链接' : '请填写原链接');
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
        原链接
      </label>
      <input
        id={`src-url-${note.id}`}
        ref={inputRef}
        className="input"
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder="https://… 或粘贴 App 里的分享文本"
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
          {saving ? '正在保存…' : '保存并补全'}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setEditing(false)} disabled={saving}>
          取消
        </button>
      </div>
      {editError && (
        <p className="field-error" role="alert">
          {editError}
        </p>
      )}
      <p className="hint">保存后会重新获取标题、摘要和封面。</p>
    </form>
  );

  return (
    <section className="source-card" aria-label="来源">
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
          <p className="source-raw">来自小红书收藏清单（编号 {legacy[1]}），导入时没有链接。</p>
        ) : (
          s.raw_payload &&
          s.raw_payload.trim() !== link &&
          s.raw_payload.trim() !== note.body_md.trim() && (
            <p className="source-raw" title="原始分享文本">
              {s.raw_payload}
            </p>
          )
        )}

        {!link && canWrite && !editing && (
          <div className="source-missing" role="status">
            <Link2 size={15} aria-hidden />
            <span className="source-missing-text">缺少原链接。补上后可以打开原文，并自动获取标题和封面。</span>
            <button type="button" className="btn btn-primary btn-small" onClick={startEdit}>
              补充原链接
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
          {s.enrich_status === 'failed' && <span className="muted">，已保留原始分享文本</span>}
          {canWrite && link && s.enrich_status !== 'pending' && (
            <button className="btn btn-ghost btn-small" onClick={enrich} disabled={busy}>
              <RefreshCw size={14} aria-hidden />
              {busy ? '正在提交…' : '重新补全'}
            </button>
          )}
          {canWrite && link && !editing && (
            <button className="btn btn-ghost btn-small" onClick={startEdit}>
              <Pencil size={14} aria-hidden />
              编辑原链接
            </button>
          )}
        </div>
        {error && (
          <p className="field-error" role="alert">
            重新补全失败：{error}
          </p>
        )}
      </div>
    </section>
  );
}
