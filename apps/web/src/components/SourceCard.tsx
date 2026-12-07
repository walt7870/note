import { useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import { APP_LABELS, type Note, type Source } from '../api/types';

const ENRICH_TEXT: Record<Source['enrich_status'], string> = {
  none: '未补全',
  pending: '补全中',
  done: '已补全',
  failed: '补全失败',
};

interface Props {
  note: Note;
  canWrite: boolean;
  /** 补全是异步的：发起后由父组件轮询，拿到新状态再更新。 */
  onRequested: () => void;
}

export function SourceCard({ note, canWrite, onRequested }: Props) {
  const s = note.source!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = s.url || s.original_url;
  const meta = s.meta ?? {};
  const [imgOk, setImgOk] = useState(true);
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
        {s.raw_payload && s.raw_payload.trim() !== link && s.raw_payload.trim() !== note.body_md.trim() && (
          <p className="source-raw" title="原始分享文本">
            {s.raw_payload}
          </p>
        )}
        {link && (
          <a className="source-link" href={link} target="_blank" rel="noopener noreferrer nofollow">
            <ExternalLink size={14} aria-hidden />
            <span>{link}</span>
          </a>
        )}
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
