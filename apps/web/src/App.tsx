import { useEffect, useState } from 'react';
import { BookOpen, CloudOff, Hash, Inbox, LogOut, PenLine, Plus, Search, Share2, Pencil, Trash2 } from 'lucide-react';
import { setUnauthorizedHandler } from './api/client';
import { Menu } from './components/Menu';
import { ToastProvider } from './components/Toast';
import { startShareBridge, useShares } from './lib/bridge';
import { refreshAll, useData } from './lib/data';
import { flush, setOnSynced, startOutbox, useOutbox } from './lib/outbox';
import { bumpNotes } from './lib/data';
import { href, navigate, useRoute, type Route } from './lib/router';
import { clearToken, getBaseUrl, getToken } from './lib/settings';
import { InboxPage } from './pages/InboxPage';
import { LoginPage } from './pages/LoginPage';
import { MemoPage } from './pages/MemoPage';
import { NotePage } from './pages/NotePage';
import { SearchPage } from './pages/SearchPage';
import { SharePage } from './pages/SharePage';
import { SpacePage } from './pages/SpacePage';
import { SpacesPage } from './pages/SpacesPage';
import { TagPage } from './pages/TagPage';
import { useSpaceActions } from './pages/spaceActions';

const isPhone = () => window.matchMedia('(max-width: 699px)').matches;

export function App() {
  const route = useRoute();
  const [authed, setAuthed] = useState(!!getToken());
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthed(false);
      setExpired(true);
    });
    // 分享桥接在根部注册：冷启动取待处理分享，运行中监听；未登录时先存着，登录后再进分享页。
    void startShareBridge(() => navigate('/share'));
  }, []);

  useEffect(() => {
    if (!authed) return;
    refreshAll();
    setOnSynced(() => bumpNotes());
    startOutbox();
    void flush();
  }, [authed]);

  if (!authed) {
    return (
      <LoginPage
        expired={expired}
        onLogin={() => {
          setExpired(false);
          setAuthed(true);
          if (route.path === '/' || route.path === '/login') navigate(isPhone() ? '/memo' : '/inbox', true);
        }}
      />
    );
  }
  return (
    <ToastProvider>
      <Shell
        route={route}
        onLogout={() => {
          clearToken();
          setExpired(false);
          setAuthed(false);
        }}
      />
    </ToastProvider>
  );
}

function Shell({ route, onLogout }: { route: Route; onLogout: () => void }) {
  const section = route.parts[0] ?? '';
  const shares = useShares();
  useEffect(() => {
    if (section === '' || section === 'login') navigate(shares.length ? '/share' : isPhone() ? '/memo' : '/inbox', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);
  useEffect(() => {
    if (shares.length && section !== 'share') navigate('/share');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shares.length]);

  let page: React.ReactNode = null;
  switch (section) {
    case 'inbox':
      page = <InboxPage route={route} />;
      break;
    case 'memo':
      page = <MemoPage />;
      break;
    case 'spaces':
      page = <SpacesPage onLogout={onLogout} />;
      break;
    case 'space':
      page = <SpacePage key={route.parts[1]} route={route} />;
      break;
    case 'tag':
      page = <TagPage key={route.parts[1]} route={route} />;
      break;
    case 'search':
      page = <SearchPage route={route} />;
      break;
    case 'share':
      page = <SharePage />;
      break;
    case 'note':
      page = <NotePage route={route} />;
      break;
    default:
      page = null;
  }
  const inDetail = !!(
    (section === 'inbox' && route.parts[1]) ||
    (section === 'space' && route.parts[2]) ||
    (section === 'tag' && route.parts[2]) ||
    (section === 'search' && route.parts[1]) ||
    section === 'note'
  );

  return (
    <div className={`app ${inDetail ? 'in-detail' : ''}`}>
      <Sidebar section={section} route={route} onLogout={onLogout} />
      <main className="main">{page}</main>
      <BottomNav section={section} />
    </div>
  );
}

function SyncBadge({ compact }: { compact?: boolean }) {
  const { items, syncing } = useOutbox();
  if (!items.length) return null;
  return (
    <a className="sync-badge" href="#/memo" title={`${items.length} 条速记待同步`}>
      <CloudOff size={14} aria-hidden />
      {compact ? items.length : syncing ? `正在同步 ${items.length} 条` : `${items.length} 条待同步`}
    </a>
  );
}

function Sidebar({ section, route, onLogout }: { section: string; route: Route; onLogout: () => void }) {
  const { spaces, tags } = useData();
  const shares = useShares();
  const actions = useSpaceActions();
  const [allTags, setAllTags] = useState(false);
  const outbox = useOutbox();
  const nav = [
    { key: 'inbox', label: '收件箱', icon: <Inbox size={18} aria-hidden />, to: '/inbox' },
    { key: 'memo', label: '速记', icon: <PenLine size={18} aria-hidden />, to: '/memo', badge: outbox.items.length || undefined },
    { key: 'search', label: '搜索', icon: <Search size={18} aria-hidden />, to: '/search' },
    { key: 'share', label: '保存分享', icon: <Share2 size={18} aria-hidden />, to: '/share', badge: shares.length || undefined },
  ];
  const shownTags = allTags ? tags ?? [] : (tags ?? []).slice(0, 12);
  return (
    <nav className="sidebar" aria-label="主导航">
      <div className="sidebar-brand">
        <img src="./icon.svg" alt="" width={24} height={24} />
        <span className="rail-hide">笔记</span>
      </div>
      <ul className="side-nav">
        {nav.map((n) => (
          <li key={n.key}>
            <a className={`side-link ${section === n.key ? 'is-on' : ''}`} href={href(n.to)} aria-current={section === n.key ? 'page' : undefined} title={n.label}>
              {n.icon}
              <span className="side-label">{n.label}</span>
              {n.badge && <span className="nav-badge">{n.badge}</span>}
            </a>
          </li>
        ))}
        <li className="rail-only">
          <a className={`side-link ${section === 'spaces' || section === 'space' || section === 'tag' ? 'is-on' : ''}`} href="#/spaces" title="知识库">
            <BookOpen size={18} aria-hidden />
            <span className="side-label">知识库</span>
          </a>
        </li>
      </ul>

      <div className="side-section rail-hide">
        <div className="side-section-head">
          <a href="#/spaces" className="side-section-title">
            知识库
          </a>
          <button className="icon-btn" aria-label="新建知识库" title="新建知识库" onClick={actions.create}>
            <Plus size={16} />
          </button>
        </div>
        <ul className="side-nav">
          {spaces === null && <li className="muted side-note">正在加载…</li>}
          {spaces?.length === 0 && (
            <li className="side-note">
              <button className="btn btn-text btn-small" onClick={actions.create}>
                新建第一个知识库
              </button>
            </li>
          )}
          {spaces?.map((s) => (
            <li key={s.id} className="side-item">
              <a
                className={`side-link ${section === 'space' && route.parts[1] === s.id ? 'is-on' : ''}`}
                href={href(`/space/${s.id}`)}
                title={s.name}
              >
                <BookOpen size={16} aria-hidden />
                <span className="side-label">{s.name}</span>
                <span className="side-count">{s.note_count}</span>
              </a>
              <Menu
                className="side-menu"
                label={`「${s.name}」的操作`}
                items={[
                  { label: '改名', icon: <Pencil size={16} />, run: () => actions.rename(s) },
                  { label: '删除知识库', icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(s) },
                ]}
              />
            </li>
          ))}
        </ul>
      </div>

      {tags && tags.length > 0 && (
        <div className="side-section rail-hide">
          <div className="side-section-head">
            <span className="side-section-title">标签</span>
          </div>
          <ul className="side-nav">
            {shownTags.map((t) => (
              <li key={t.name}>
                <a
                  className={`side-link side-link-small ${section === 'tag' && route.parts[1] === t.name ? 'is-on' : ''}`}
                  href={href(`/tag/${encodeURIComponent(t.name)}`)}
                  title={t.name}
                >
                  <Hash size={14} aria-hidden />
                  <span className="side-label">{t.name}</span>
                  <span className="side-count">{t.count}</span>
                </a>
              </li>
            ))}
          </ul>
          {tags.length > 12 && (
            <button className="btn btn-text btn-small side-more" onClick={() => setAllTags((v) => !v)}>
              {allTags ? '收起' : `全部 ${tags.length} 个标签`}
            </button>
          )}
        </div>
      )}

      <div className="sidebar-foot">
        <SyncBadge />
        <div className="side-account rail-hide">
          <span className="muted side-server" title={getBaseUrl()}>
            {new URL(getBaseUrl()).host}
          </span>
          <button className="btn btn-text btn-small" onClick={onLogout}>
            <LogOut size={14} aria-hidden />
            退出
          </button>
        </div>
      </div>
      {actions.dialogs}
    </nav>
  );
}

function BottomNav({ section }: { section: string }) {
  const outbox = useOutbox();
  const items = [
    { key: ['inbox'], label: '收件箱', icon: <Inbox size={22} aria-hidden />, to: '/inbox' },
    { key: ['memo'], label: '速记', icon: <PenLine size={22} aria-hidden />, to: '/memo', badge: outbox.items.length || undefined },
    { key: ['spaces', 'space', 'tag'], label: '知识库', icon: <BookOpen size={22} aria-hidden />, to: '/spaces' },
    { key: ['search'], label: '搜索', icon: <Search size={22} aria-hidden />, to: '/search' },
  ];
  return (
    <nav className="bottom-nav" aria-label="主导航">
      {items.map((n) => {
        const on = n.key.includes(section);
        return (
          <a key={n.label} className={`bottom-link ${on ? 'is-on' : ''}`} href={href(n.to)} aria-current={on ? 'page' : undefined}>
            <span className="bottom-icon">
              {n.icon}
              {n.badge && <span className="nav-badge nav-badge-dot">{n.badge}</span>}
            </span>
            <span>{n.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
