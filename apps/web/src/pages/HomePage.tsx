import { useEffect, useState } from 'react';
import {
  ArrowRightLeft, ArrowUpRight, BookOpen, BriefcaseBusiness, CalendarDays, Monitor, Check, ChevronRight, ClipboardList, FolderOpen,
  Globe, House, Inbox, KeyRound, LayoutGrid, Link2, NotebookText, PenLine, Pin, RefreshCw, Search, Users,
  type LucideIcon,
} from 'lucide-react';
import { Tasks } from './JobsPage';
import { request } from '../api/client';
import { PaneHeader } from '../components/Split';
import { TransferDialog } from '../components/TransferDialog';
import { PendingSharesBar } from '../components/PendingSharesBar';
import { t, relTime } from '../i18n';
import { getBaseUrl, useUser } from '../lib/settings';
import { useNoteList } from '../lib/useNoteList';
import { useData } from '../lib/data';

interface Entry {
  id: string;
  name: string;
  url: string;
  description?: string;
  icon?: LucideIcon;
}
interface Directory {
  state: 'ready' | 'unlinked' | 'disabled' | 'error';
  apps: Entry[];
}
const defaults = ['transfer', 'files', 'spaces', 'inbox'];


function readPins(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || 'null');
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return ids;
  } catch { /* invalid preferences */ }
  return defaults;
}

function Recent() {
  const list = useNoteList({ sort: 'recent', kind: 'memo,doc,clip', limit: 6 });
  return (
    <section>
      <div className="hub-heading">
        <h2>{t('home.recent')}</h2>
        <a href="#/recent">{t('recent.all')} <ChevronRight size={15} /></a>
      </div>
      <PendingSharesBar />
      {list.error && <button className="btn" onClick={list.reload}>{t('common.retry')}</button>}
      {!list.items && !list.error && <span className="spinner" />}
      {list.items?.length === 0 && <a className="hub-empty" href="#/memo"><PenLine size={18} />{t('home.empty')}</a>}
      {list.items?.map(item => (
        <a className="hub-row hub-note" href={'#/recent/' + item.id} key={item.id}>
          {item.kind === 'clip' ? <Link2 size={18} /> : <NotebookText size={18} />}
          <span><strong>{item.title || item.excerpt || t('list.untitled')}</strong>
            {item.title && item.excerpt !== item.title && <small>{item.excerpt}</small>}
          </span>
          <time>{relTime(item.recent_at || item.updated_at)}</time>
        </a>
      ))}
    </section>
  );
}

export function HomePage({ apps = false }: { apps?: boolean }) {
  const user = useUser();
  const key = 'note.home.' + getBaseUrl() + '.' + user?.id;
  const [pins, setPins] = useState(() => readPins(key));
  const [directory, setDirectory] = useState<Directory>();
  const [version, setVersion] = useState(0);
  const [filter, setFilter] = useState('');
  const [transfer, setTransfer] = useState(false);
  const { inbox } = useData();
  useEffect(() => setPins(readPins(key)), [key]);
  useEffect(() => {
    const controller = new AbortController();
    setDirectory(undefined);
    void request<Directory>('/me/apps', { signal: controller.signal }).then(({ data }) => {
      if (!controller.signal.aborted) setDirectory(data);
    }).catch(() => {
      if (!controller.signal.aborted) setDirectory({ state: 'error', apps: [] });
    });
    const reload = () => { if (!document.hidden) setVersion(v => v + 1); };
    document.addEventListener('visibilitychange', reload);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', reload);
    };
  }, [key, version, apps]);

  function toggle(id: string) {
    const next = pins.includes(id) ? pins.filter(value => value !== id) : [...pins, id];
    setPins(next);
    localStorage.setItem(key, JSON.stringify(next));
  }

  const local: Entry[] = [
    { id: 'transfer', name: t('transfer.title'), url: '', icon: ArrowRightLeft },
    { id: 'files', name: t('files.title'), url: '#/files', icon: FolderOpen },
    { id: 'jobs', name: t('jobs.title'), url: '#/jobs', icon: BriefcaseBusiness },
    { id: 'devices', name: t('devices.title'), url: '#/devices', icon: Monitor },
    { id: 'meetings', name: t('meeting.title'), url: '#/meetings', icon: CalendarDays },
    { id: 'spaces', name: t('nav.spaces'), url: '#/spaces', icon: BookOpen },
    { id: 'inbox', name: t('nav.inbox'), url: '#/inbox', icon: Inbox },
    { id: 'recent', name: t('nav.recent'), url: '#/recent', icon: NotebookText },
    { id: 'memo', name: t('nav.memo'), url: '#/memo', icon: PenLine },
    { id: 'share', name: t('nav.share'), url: '#/share', icon: Link2 },
    { id: 'search', name: t('common.search'), url: '#/search', icon: Search },
    { id: 'reqs', name: t('nav.reqs'), url: '#/reqs', icon: ClipboardList },
    { id: 'vault', name: t('nav.vault'), url: '#/vault', icon: KeyRound },
    { id: 'shared', name: t('nav.shared'), url: '#/shared', icon: Users },
  ];
  const external: Entry[] = (directory?.apps || []).filter(entry => /^https:\/\//i.test(entry.url))
    .map(entry => ({ ...entry, id: 'flow.' + entry.id, icon: entry.id === 'work' ? BriefcaseBusiness : Globe }));
  if (directory?.state === 'ready') {
    if (!external.some(entry => entry.id === 'flow.work' || new URL(entry.url).hostname === 'work.niuwancheng.cn')) {
      local.push({ id: 'work', name: 'Work', url: 'https://work.niuwancheng.cn/amphion-work/#/work', icon: BriefcaseBusiness });
    }
    // Keep existing DSH shortcuts accessible without listing a second workbench by default.
    if ((pins.includes('dsh') || (filter.trim() && t('jobs.paired').toLowerCase().includes(filter.trim().toLowerCase()))) &&
        !external.some(entry => entry.url.startsWith('https://www.niuwancheng.cn/dsh/'))) {
      local.push({ id: 'dsh', name: t('jobs.paired'), url: 'https://www.niuwancheng.cn/dsh/', icon: BriefcaseBusiness });
    }
    if (!external.some(entry => new URL(entry.url).hostname === 'desk.niuwancheng.cn')) {
      local.push({ id: 'desk', name: 'NewDesk', url: 'https://desk.niuwancheng.cn/', icon: Monitor });
    }
    external.unshift({ id: 'flow', name: 'Flow', url: 'https://flow.niuwancheng.cn/', icon: LayoutGrid });
  }
  const entries = [...local, ...external];
  const matches = (item: Entry) => [item.name, item.description, item.id].join(' ').toLowerCase().includes(filter.trim().toLowerCase());
  const tools = local.filter(matches);
  const appsFound = external.filter(matches);
  const pinned = pins.map(id => entries.find(item => item.id === id)).filter((item): item is Entry => !!item);

  function shortcut(item: Entry) {
    const Icon = item.icon || Globe;
    const remote = item.url.startsWith('https:');
    const content = <>
      <span className="hub-symbol"><Icon size={20} aria-hidden /></span>
      <span className="hub-label">{item.name}{apps && item.description && <small>{item.description}</small>}</span>
      {item.id === 'inbox' && !!inbox?.count && <span className="hub-count">{inbox.count > 99 ? '99+' : inbox.count + (inbox.more ? '+' : '')}</span>}
      {remote && <ArrowUpRight size={14} className="hub-arrow" aria-hidden />}
    </>;
    return (
      <div key={item.id} className={apps ? 'hub-row' : 'hub-tile'} data-tool={item.id}>
        {item.id === 'transfer'
          ? <button className="hub-link" onClick={() => setTransfer(true)}>{content}</button>
          : <a className="hub-link" href={item.url} target={remote ? '_blank' : undefined} rel="noopener noreferrer">{content}</a>}
        {apps && <button className="icon-btn hub-pin" aria-label={t('home.pin', { name: item.name })}
          aria-pressed={pins.includes(item.id)} onClick={() => toggle(item.id)}>
          {pins.includes(item.id) ? <Check size={18} /> : <Pin size={17} />}
        </button>}
      </div>
    );
  }
  return (
    <div className="single-page">
      <div className="page-wrap hub">
        <PaneHeader title={t(apps ? 'home.apps' : 'home.title')}>
          {apps ? <a href="#/home" className="btn hub-nav"><House size={16} aria-hidden />{t('home.view')}</a> : <>
            <a href="#/apps" className="btn hub-nav"><LayoutGrid size={16} aria-hidden />{t('home.apps')}</a>
            <a href="#/memo" className="btn btn-primary hub-nav">
              <PenLine size={16} aria-hidden />
              <span className="hide-xs">{t('nav.memo')}</span>
              <span className="show-compact">{t('nav.memoShort')}</span>
            </a>
          </>}
        </PaneHeader>
        {apps ? <>
          <label className="hub-search">
            <Search size={18} />
            <input type="search" placeholder={t('home.find')} aria-label={t('home.find')} value={filter} onChange={e => setFilter(e.target.value)} />
          </label>
          {!tools.length && !appsFound.length && directory && <p className="hub-empty">{t('home.noMatches')}</p>}
          {!!tools.length && <section>
            <div className="hub-heading"><h2>{t('home.tools')}</h2><small>{t('home.pick')}</small></div>
            <div className="hub-catalog">{tools.map(shortcut)}</div>
          </section>}
          {(!filter.trim() || !!appsFound.length) && <section>
            <div className="hub-heading"><h2>{t('home.flow')}</h2>
              <button className="icon-btn" aria-label={t('recent.refresh')} disabled={!directory} onClick={() => setVersion(v => v + 1)}>
                <RefreshCw size={17} className={directory ? '' : 'spin'} />
              </button>
            </div>
            {directory && directory.state !== 'ready' && <p className="hint" role="status">{t(`home.${directory.state}`)}</p>}
            <div className="hub-catalog">{appsFound.map(shortcut)}</div>
          </section>}
        </> : <>
          <a className="hub-search" href="#/search"><Search size={18} />{t('common.search')}</a>
          <section>
            <div className="hub-heading"><h2>{t('home.pinned')}</h2><a href="#/apps">{t('common.edit')} <ChevronRight size={15} /></a></div>
            <div className="hub-grid">
              {pinned.map(shortcut)}
              {!pinned.length && <a className="hub-empty" href="#/apps"><Pin size={17} />{t('home.pick')}</a>}
            </div>
          </section>
          <Tasks compact />
          <Recent />
        </>}
      </div>
      {transfer && <TransferDialog onClose={() => setTransfer(false)} />}
    </div>
  );
}
