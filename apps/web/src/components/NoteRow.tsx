import { useRef } from 'react';
import { FileText, Folder, Link2, StickyNote } from 'lucide-react';
import { APP_LABELS, type NoteSummary } from '../api/types';
import { fullTime, relTime } from '../lib/format';
import { sanitizeSnippet } from '../lib/markdown';
import { href } from '../lib/router';
import { ListThumbs } from './Gallery';
import { t } from '../i18n';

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
  action?: React.ReactNode;
  spaceName?: string;
  selectable?: boolean;
  selected?: boolean;
  /** 已有选中项时为 true：触屏上显示勾选框，点按切换选中而不是打开。 */
  selectMode?: boolean;
  onSelect?: (v: boolean) => void;
  showSnippet?: boolean;
  time?: string;
  /** 分组已经写了来源时不再重复显示来源名。 */
  hideApp?: boolean;
}

const LONG_PRESS_MS = 480;

/** 长按选中后会出现勾选列、各行重排，抬起手指产生的那次点击可能落到别的行上：在捕获阶段吞掉它。 */
function swallowNextClick() {
  let timer = 0;
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  // 手指抬起后点击事件会在几十毫秒内到达；没有点击（如取消）时短暂等待后撤掉
  const lifted = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(done, 400);
  };
  const done = () => {
    document.removeEventListener('click', stop, true);
    document.removeEventListener('pointerup', lifted, true);
    document.removeEventListener('pointercancel', lifted, true);
    window.clearTimeout(timer);
  };
  document.addEventListener('click', stop, true);
  document.addEventListener('pointerup', lifted, true);
  document.addEventListener('pointercancel', lifted, true);
  timer = window.setTimeout(done, 10000);
}

export function NoteRow({ note, to, spaceName, active, selectable, selected, selectMode, onSelect, showSnippet, hideApp, action, time = note.updated_at }: Props) {
  const app = note.source_app && note.source_app !== 'manual' && !hideApp ? APP_LABELS[note.source_app] : null;
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);

  // 触屏长按进入多选：480ms 不移动即选中这一条，随后的点击不再打开详情。
  const onPointerDown = (e: React.PointerEvent) => {
    if (!selectable || e.pointerType === 'mouse') return;
    const st = { x: e.clientX, y: e.clientY, fired: false, timer: 0 };
    st.timer = window.setTimeout(() => {
      st.fired = true;
      swallowNextClick();
      onSelect?.(!selected);
      navigator.vibrate?.(12);
    }, LONG_PRESS_MS);
    press.current = st;
  };
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const st = press.current;
    if (st && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8) cancel();
  };

  return (
    <li className={`note-row ${active ? 'is-active' : ''} ${selected ? 'is-selected' : ''} ${selectMode ? 'select-mode' : ''}`}>
      {selectable && (
        <label className="row-check" title={t('list.select')}>
          <input type="checkbox" checked={!!selected} onChange={(e) => onSelect?.(e.target.checked)} aria-label={t('list.selectItem', { title: note.title || t('list.untitled') })} />
        </label>
      )}
      <a
        className="row-main"
        href={href(to)}
        aria-current={active ? 'page' : undefined}
        onPointerDown={onPointerDown}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onPointerLeave={cancel}
        onPointerMove={onPointerMove}
        onContextMenu={(e) => {
          // 触屏长按留给多选，不弹系统菜单
          if (selectable && window.matchMedia('(pointer: coarse)').matches) e.preventDefault();
        }}
        onClick={(e) => {
          if (press.current?.fired) {
            e.preventDefault();
            press.current = null;
            return;
          }
          // 多选模式下（触屏为主）点按切换选中
          if (selectable && selectMode && window.matchMedia('(pointer: coarse)').matches) {
            e.preventDefault();
            onSelect?.(!selected);
          }
        }}
      >
        <span className="row-src">
          <KindIcon kind={note.kind} size={17} />
        </span>
        <span className="row-body">
          <span className="row-title">{note.title || t('list.untitled')}</span>
          {showSnippet && note.snippet ? (
            <span className="row-excerpt" dangerouslySetInnerHTML={{ __html: sanitizeSnippet(note.snippet) }} />
          ) : (
            note.excerpt && note.excerpt !== note.title && <span className="row-excerpt">{note.excerpt}</span>
          )}
          <ListThumbs images={note.images} count={note.image_count} />
          <span className="row-meta">
            {spaceName && <span className="row-space">{spaceName}</span>}
            {app && <span className="row-app">{app}</span>}
            <time dateTime={time} title={fullTime(time)}>{relTime(time)}</time>
            {note.tags.slice(0, 3).map((tg) => (
              <span key={tg} className="chip chip-accent chip-sm">
                {tg}
              </span>
            ))}
            {note.tags.length > 3 && <span className="muted">+{note.tags.length - 3}</span>}
          </span>
        </span>
      </a>
      {action}
    </li>
  );
}
