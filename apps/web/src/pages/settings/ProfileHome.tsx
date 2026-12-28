import { useState, type ReactNode } from 'react';
import {
  Archive, BookOpen, ChevronRight, ClipboardList, CloudUpload, Files, FolderOpen, House, Info, KeyRound,
  Palette, RotateCcw, ShieldCheck, Smartphone, Trash2, UserRound, Users, type LucideIcon,
} from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { NoteSummary } from '../../api/types';
import { EmptyState, ListState, PaneHeader } from '../../components/Split';
import { useToast } from '../../components/Toast';
import { fullTime, t } from '../../i18n';
import { bumpNotes, useData } from '../../lib/data';
import { useOutbox } from '../../lib/outbox';
import { displayName, initialOf, isAdmin, useUser } from '../../lib/settings';
import { saveStartPage, startPage, startPages } from '../../lib/startPage';
import { useTheme } from '../../lib/theme';
import { useNoteList } from '../../lib/useNoteList';
import { StorageMeter } from './AccountSection';
import { SectionHead } from './parts';

function LinkRow({ to, icon: Icon, children, detail }: { to: string; icon: LucideIcon; children: ReactNode; detail?: string }) {
  return (
    <a className="profile-row" href={to} target={to.startsWith('https:') ? '_blank' : undefined} rel="noopener noreferrer">
      <Icon size={18} aria-hidden />
      <span>{children}</span>
      {detail && <small>{detail}</small>}
      <ChevronRight size={16} aria-hidden />
    </a>
  );
}

function StartPicker() {
  const [page, setPage] = useState(startPage);
  const labels = {
    home: t('home.title'), apps: t('home.apps'),
    inbox: t('nav.inbox'), memo: t('nav.memo'), recent: t('nav.recent'),
    spaces: t('nav.spaces'), search: t('common.search'), settings: t('profile.me'),
  };
  return (
    <label className="profile-row">
      <House size={18} aria-hidden />
      <span>{t('profile.start')}</span>
      <select value={page} onChange={e => {
        saveStartPage(e.target.value);
        setPage(startPage());
      }}>
        <option value="">{t('profile.default')}</option>
        {startPages.map(p => <option key={p} value={p}>{labels[p]}</option>)}
      </select>
    </label>
  );
}

export function ProfileHome() {
  const user = useUser();
  const { inbox, spaces } = useData();
  const { items } = useOutbox();
  const { mode } = useTheme();
  return (
    <div className="single-page profile-home">
      <div className="page-wrap">
        <PaneHeader title={t('profile.me')} />
        <div className="profile-card">
          <a className="profile-user" href="#/settings/account">
            <span className="avatar avatar-lg" aria-hidden>{initialOf(user)}</span>
            <div className="account-main">
              <div className="profile-name">
                <strong>{displayName(user) || '—'}</strong>
                {user && <span className="chip chip-accent">{t(user.role === 'admin' ? 'settings.role.admin' : 'settings.role.member')}</span>}
              </div>
              <p className="account-mail">{user?.email ?? t('settings.account.loadingUser')}</p>
            </div>
            <ChevronRight size={20} aria-hidden />
          </a>
          <div className="profile-stats">
            <a href="#/inbox"><strong>{inbox ? inbox.more || inbox.count > 99 ? '99+' : inbox.count : '—'}</strong>{t('profile.pending')}</a>
            <a href="#/spaces"><strong>{spaces?.length ?? '—'}</strong>{t('nav.spaces')}</a>
            <a href="#/memo"><strong>{items.length}</strong>{t('profile.sync')}</a>
          </div>
        </div>
        {items.length > 0 && <LinkRow icon={CloudUpload} to="#/memo">{t('memo.outbox.count', { count: items.length })}</LinkRow>}
        <div className="profile-grid">
          <section>
            <h2>{t('profile.content')}</h2>
            <div className="profile-group profile-links">
              <LinkRow to="#/jobs" icon={ClipboardList}>{t('jobs.title')}</LinkRow>
              <LinkRow to="#/devices" icon={Smartphone}>{t('devices.title')}</LinkRow>
              <LinkRow to="#/files" icon={FolderOpen}>{t('profile.files')}</LinkRow>
              <LinkRow to="#/reqs" icon={ClipboardList}>{t('nav.reqs')}</LinkRow>
              <LinkRow to="#/vault" icon={KeyRound}>{t('nav.vault')}</LinkRow>
              <LinkRow to="#/shared" icon={Users}>{t('nav.shared')}</LinkRow>
              <LinkRow to="#/search?scope=materials" icon={Files}>{t('knowledge.raw')}</LinkRow>
              <LinkRow to="#/search?scope=knowledge" icon={BookOpen}>{t('knowledge.docs')}</LinkRow>
              <LinkRow to="#/settings/archived" icon={Archive}>{t('list.status.archived')}</LinkRow>
              <LinkRow to="#/settings/trash" icon={Trash2}>{t('list.status.trash')}</LinkRow>
            </div>
          </section>
          <section>
            <h2>{t('settings.title')}</h2>
            <div className="profile-group">
              <LinkRow to="#/settings/account" icon={UserRound}>{t('profile.security')}</LinkRow>
              <LinkRow to="https://sso.niuwancheng.cn/account" icon={UserRound}>{t('profile.unified')}</LinkRow>
              <LinkRow to="https://flow.niuwancheng.cn/" icon={KeyRound}>{t('profile.flow')}</LinkRow>
              <LinkRow to="#/settings/appearance" icon={Palette} detail={t(`settings.mode.${mode}`)}>{t('profile.appearance')}</LinkRow>
              <StartPicker />
              <LinkRow to="#/settings/clients" icon={Smartphone}>{t('profile.clients')}</LinkRow>
              <LinkRow to="#/settings/tokens" icon={KeyRound}>{t('settings.tab.tokens')}</LinkRow>
              {isAdmin() && <LinkRow to="#/settings/admin" icon={ShieldCheck}>{t('settings.tab.admin')}</LinkRow>}
              <LinkRow to="#/settings/about" icon={Info}>{t('settings.tab.about')}</LinkRow>
            </div>
          </section>
          <section className="profile-storage">
            <h2><a className="storage-heading" href="#/settings/storage">{t('profile.storage')}<ChevronRight size={16} /></a></h2>
            <div className="profile-group">
              <div>{t('settings.account.imageStorage')}<StorageMeter /></div>
              <a href="#/settings/storage">{t('profile.fileStorage')}<StorageMeter kind="files" /></a>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export function RecoverySection({ status }: { status: 'archived' | 'trash' }) {
  const list = useNoteList({ status, kind: 'memo,doc,clip' });
  const { spaces } = useData();
  const [busy, setBusy] = useState('');
  const toast = useToast();
  const trash = status === 'trash';
  const restore = async (n: NoteSummary) => {
    if (busy) return;
    setBusy(n.id);
    try {
      await api.patchNote(n.id, { version: n.version, status: n.space_id ? 'filed' : 'inbox' });
      list.setItems(xs => xs?.filter(x => x.id !== n.id) ?? null);
      bumpNotes();
      toast({ text: t(n.space_id ? 'profile.restoredSpace' : 'profile.restoredInbox') });
    } catch (e) {
      toast({ text: errorMessage(e), tone: 'error' });
      void list.reload();
    } finally {
      setBusy('');
    }
  };
  return (
    <section className="settings-section" aria-labelledby="recovery-h">
      <SectionHead id="recovery-h" title={t(trash ? 'list.status.trash' : 'list.status.archived')}>{t('profile.restoreHint')}</SectionHead>
      {!!list.items?.length && (
        <div className="data-list">
          {list.items.map(n => (
            <div key={n.id} className="data-row">
              <div className="data-main">
                <strong className="profile-note">{n.title || n.excerpt || t('list.untitled')}</strong>
                {n.title && n.excerpt && n.excerpt !== n.title && <span className="profile-excerpt">{n.excerpt}</span>}
                <div className="data-meta">
                  <span>{n.space_id ? spaces?.find(s => s.id === n.space_id)?.name ?? t('nav.spaces') : t('nav.inbox')}</span>
                  <time dateTime={n.updated_at}>{fullTime(n.updated_at)}</time>
                </div>
              </div>
              <button className="btn btn-small" disabled={!!busy} onClick={() => void restore(n)}>
                {busy === n.id ? <span className="spinner spinner-xs" /> : <RotateCcw size={15} aria-hidden />}
                {t('profile.restore')}
              </button>
            </div>
          ))}
        </div>
      )}
      <ListState error={list.error} loading={!list.items} onRetry={list.next ? list.loadMore : list.reload}
        empty={!list.items?.length && <EmptyState icon={trash ? <Trash2 /> : <Archive />} title={t(trash ? 'profile.emptyTrash' : 'profile.emptyArchive')} />} />
      {list.next && !list.error && <button className="btn" disabled={list.loadingMore} onClick={list.loadMore}>{t('list.loadMore')}</button>}
    </section>
  );
}
