import { FileText, Folder, Link2, StickyNote } from 'lucide-react';
import { APP_LABELS, type NoteSummary } from '../api/types';
import { relTime } from '../lib/format';
import { sanitizeSnippet } from '../lib/markdown';
import { href } from '../lib/router';

export function KindIcon({ kind, size = 16 }: { kind: NoteSummary['kind']; size?: number }) {
  if (kind === 'folder') return <Folder size={size} aria-hidden />;
  if (kind === 'clip') return <Link2 size={size} aria-hidden />;
  if (kind === 'memo') return <StickyNote size={size} aria-hidden />;
  return <FileText size={size} aria-hidden />;
}

interface Props {
  note: NoteSummary;
  to: string;
  active?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onSelect?: (v: boolean) => void;
  showSnippet?: boolean;
}

export function NoteRow({ note, to, active, selectable, selected, onSelect, showSnippet }: Props) {
  const app = note.source_app ? APP_LABELS[note.source_app] : null;
  return (
    <li className={`note-row ${active ? 'is-active' : ''} ${selected ? 'is-selected' : ''}`}>
      {selectable && (
        <label className="row-check" title="选择">
          <input type="checkbox" checked={!!selected} onChange={(e) => onSelect?.(e.target.checked)} aria-label={`选择「${note.title}」`} />
        </label>
      )}
      <a className="row-main" href={href(to)} aria-current={active ? 'page' : undefined}>
        <span className="row-title">
          <KindIcon kind={note.kind} />
          <span className="row-title-text">{note.title || '无标题'}</span>
        </span>
        {showSnippet && note.snippet ? (
          <span className="row-excerpt" dangerouslySetInnerHTML={{ __html: sanitizeSnippet(note.snippet) }} />
        ) : (
          note.excerpt && note.excerpt !== note.title && <span className="row-excerpt">{note.excerpt}</span>
        )}
        <span className="row-meta">
          {app && <span className="badge badge-quiet">{app}</span>}
          <span>{relTime(note.updated_at)}</span>
          {note.tags.slice(0, 3).map((t) => (
            <span key={t} className="tag tag-small">
              {t}
            </span>
          ))}
          {note.tags.length > 3 && <span className="muted">+{note.tags.length - 3}</span>}
        </span>
      </a>
    </li>
  );
}
