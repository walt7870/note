import { useData } from '../lib/data';
import { href } from '../lib/router';
import { t, type Key } from '../i18n';

export type NotesView = 'all' | 'pending' | 'writing' | 'clips';

const tabs: { id: NotesView; label: Key; to: string }[] = [
  { id: 'all', label: 'recent.all', to: '/recent' },
  { id: 'pending', label: 'nav.inbox', to: '/inbox' },
  { id: 'writing', label: 'recent.writing', to: '/recent?view=writing' },
  { id: 'clips', label: 'recent.clips', to: '/recent?view=clips' },
];

/** 「笔记」页顶部的筛选：全部、待整理（原收件箱）、编写、收藏。待整理带数量，整理完就不再显示数字。 */
export function NotesTabs({ view }: { view: NotesView }) {
  const { inbox } = useData();
  const count = inbox?.count ? (inbox.more || inbox.count > 99 ? '99+' : String(inbox.count)) : '';
  return (
    <nav className="notes-tabs" aria-label={t('recent.filter')}>
      <a className="chip-tab" href={href('/files')}>{t('nav.files')}</a>
      {tabs.map((tab) => (
        <a key={tab.id} className={`chip-tab ${view === tab.id ? 'is-on' : ''}`} href={href(tab.to)} aria-current={view === tab.id ? 'page' : undefined}>
          {t(tab.label)}
          {tab.id === 'pending' && count && <span className="chip-count num">{count}</span>}
        </a>
      ))}
    </nav>
  );
}
