import { useEffect, useState } from 'react';
import { House, MessageCircle, LayoutGrid, ArrowUpCircle, BookOpen, CloudOff, Hash, Inbox, NotebookText, PenLine, Pencil, Plus, RefreshCw, Search, Settings, Share2, Smartphone, Trash2, UserRound, FolderOpen, ClipboardList, KeyRound, Users } from 'lucide-react';
import { api, setUnauthorizedHandler } from './api/client';
import { Menu } from './components/Menu';
import { ToastProvider } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { startAppUpdate } from './lib/appUpdate';
import { startShareBridge, useDropState, useReceiving, useShares } from './lib/bridge';
import { bumpNotes, refreshAll, useData } from './lib/data';
import { flush, setOnSynced, startOutbox, useOutbox } from './lib/outbox';
import { href, navigate, useRoute, type Route } from './lib/router';
import { startPath } from './lib/startPage';
import { clearToken, displayName, getToken, getUser, initialOf, setUser, useUser } from './lib/settings';
import { clearPersonalTheme, refreshPrefs, refreshSiteTheme, startTheme } from './lib/theme';
import { MeetingsPage } from './pages/MeetingsPage';
import { im, type Connection } from './lib/messages';
import { MessagesPage } from './pages/MessagesPage';
import { JobsPage } from './pages/JobsPage';
import { DevicesPage } from './components/TransferDialog';
import { HomePage } from './pages/HomePage';
import { InboxPage } from './pages/InboxPage';
import { LoginPage } from './pages/LoginPage';
import { ForgotPage, PUBLIC_SECTIONS, RegisterPage, ResetPage, VerifyPage } from './pages/auth/AccountPages';
import { MemoPage, focusMemo } from './pages/MemoPage';
import { NotePage } from './pages/NotePage';
import { RecentPage } from './pages/RecentPage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { FilesPage } from './pages/FilesPage';
import { SharePage } from './pages/SharePage';
import { RequirementsPage } from './pages/RequirementsPage';
import { TeamsPage } from './pages/TeamsPage';
import { VaultPage } from './pages/VaultPage';
import { SharedPage } from './pages/SharedPage';
import { PublicSharePage } from './pages/PublicSharePage';
import { SpacePage } from './pages/SpacePage';
import { SpacesPage } from './pages/SpacesPage';
import { TagPage } from './pages/TagPage';
import { inShell, shellKind, shouldOpenLanding, siteHref } from './lib/update';
import { t } from './i18n';
import { useSpaceActions } from './pages/spaceActions';

const isPhone = () => window.matchMedia('(max-width: 699px)').matches;
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function App() {
  const route = useRoute();
  const [authed, setAuthed] = useState(!!getToken());
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    startTheme();
    setUnauthorizedHandler(() => {
      setAuthed(false);
      setExpired(true);
    });
    // 分享桥接在根部注册：冷启动取待处理分享，运行中监听；未登录时先存着，登录后再进分享页。
    void startShareBridge(() => navigate('/share'));
    // 首屏已渲染：告诉安卓壳这个界面启动成功（新界面包试用期内没确认会自动回滚），并开始监听界面更新
    void startAppUpdate();
  }, []);

  useEffect(() => {
    if (!authed) return;
    // 旧会话（单人版）或换了设备：本地没有用户信息时补取；顺带刷新昵称和角色
    api.me().then(setUser, () => {
      /* 401 由统一处理退出；断网时沿用缓存 */
    });
    refreshAll();
    void refreshPrefs();
    setOnSynced(() => bumpNotes());
    startOutbox();
    void flush();
  }, [authed]);

  const signOut = () => {
    clearToken();
    clearPersonalTheme();
    setExpired(false);
    setAuthed(false);
  };

  // 注册、验证邮箱、找回、重置：登录与否都能打开，用同一套登录页外观
  const pub = route.parts[0];
  // 公网分享链接：不需要登录，也不显示应用导航
  if (pub === 's') return <PublicSharePage key={route.parts[1] ?? ''} route={route} />;
  if (pub && PUBLIC_SECTIONS.includes(pub)) {
    return (
      <>
        <UpdateBanner />
        {pub === 'register' && <RegisterPage route={route} />}
        {pub === 'verify' && <VerifyPage route={route} />}
        {pub === 'forgot' && <ForgotPage />}
        {pub === 'reset' && <ResetPage route={route} onSignedOut={signOut} />}
      </>
    );
  }

  if (!authed) {
    if (shouldOpenLanding()) {
      window.location.replace(siteHref());
      return null;
    }
    return (
      <>
        <UpdateBanner />
        <LoginPage
          expired={expired}
          onLogin={() => {
            void refreshSiteTheme();
            setExpired(false);
            setAuthed(true);
            if (route.path === '/' || route.path === '/login') navigate(startPath(isPhone()), true);
          }}
        />
      </>
    );
  }
  return (
    <ToastProvider>
      <UpdateBanner hideAndroid={route.path === '/settings/clients' && shellKind() === 'android'} />
      <Shell
        route={route}
        onLogout={() => {
          // 先让服务端吊销本次会话；断网或失败也照样在本机退出
          void api.logout().catch(() => {});
          signOut();
          // 主动退出后，本标签页不再自动跳统一登录，免得刚退出又被登回去
          sessionStorage.setItem('note.sso.manual', '1');
          navigate('/login', true);
        }}
      />
    </ToastProvider>
  );
}

function Shell({ route, onLogout }: { route: Route; onLogout: () => void }) {
  const section = route.parts[0] ?? '';
  // 未启用个人消息时保留原来的「应用」入口。
  const [unread, setUnread] = useState<number>();
  const inMessages = section === 'messages';
  useEffect(() => {
    if (inMessages) return;
    const controller = new AbortController();
    let timer = 0;
    async function poll() {
      try {
        if (document.hidden) return;
        const status = await im<Connection>('status', {}, controller.signal);
        if (status.state !== 'connected') {
          setUnread(status.state === 'disabled' ? undefined : 0);
          return;
        }
        const data = await im<{ unread: { messages: number } }>('notifications', { limit: 1, unread: true }, controller.signal);
        setUnread(data.unread.messages);
      } catch {
        if (!controller.signal.aborted) setUnread(undefined);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 60000);
      }
    }
    void poll();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [inMessages]);
  // 没处理完的分享不再在每次打开时强制跳转：新分享到达时由 startShareBridge 打开保存页，
  // 留下的旧分享在「笔记」顶部常驻入口（PendingSharesBar），想处理时再进。
  useEffect(() => {
    if (section === '' || section === 'login') navigate(startPath(isPhone()), true);
  }, [section]);
  // ⌘K / Ctrl+K：去搜索并聚焦输入框
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (route.parts[0] !== 'search') navigate('/search');
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#search-input')?.focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route.parts]);

  let page: React.ReactNode = null;
  switch (section) {
    case 'messages':
      page = <MessagesPage onUnread={setUnread} target={route.parts[1]} />;
      break;
    case 'jobs':
      page = <JobsPage />;
      break;
    case 'devices':
      page = <DevicesPage />;
      break;
    case 'meetings':
      page = <MeetingsPage />;
      break;
    case 'home':
    case 'apps':
      page = <HomePage key={section} apps={section === 'apps'} />;
      break;
    case 'inbox':
      page = <InboxPage route={route} />;
      break;
    case 'recent':
      page = <RecentPage route={route} />;
      break;
    case 'spaces':
      page = <SpacesPage />;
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
    case 'settings':
      page = <SettingsPage route={route} onLogout={onLogout} />;
      break;
    case 'files':
      page = <FilesPage key={route.parts[1] ?? ''} route={route} />;
      break;
    case 'reqs':
      page = <RequirementsPage route={route} />;
      break;
    case 'teams':
      page = <TeamsPage route={route} />;
      break;
    case 'vault':
      page = <VaultPage route={route} />;
      break;
    case 'shared':
      page = <SharedPage route={route} />;
      break;
    default:
      page = null;
  }
  const inDetail = !!(
    ((section === 'inbox' || section === 'recent') && route.parts[1]) ||
    (section === 'messages' && route.parts[1]) ||
    (section === 'space' && route.parts[2]) ||
    (section === 'tag' && route.parts[2]) ||
    (section === 'search' && route.parts[1]) ||
    (section === 'reqs' && route.parts[1]) ||
    (section === 'vault' && route.parts[1]) ||
    (section === 'shared' && route.parts[2]) ||
    section === 'note' ||
    // 保存分享是一个任务流程：底栏收起，页面自带「稍后处理」返回
    section === 'share'
  );

  return (
    <div className={`app ${inDetail ? 'in-detail' : ''}`}>
      <a className="skip-link" href="#main" onClick={(event) => {
        event.preventDefault();
        document.getElementById('main')?.focus();
      }}>
        {t('shell.skipToMain')}
      </a>
      <Sidebar unread={unread} section={section} route={route} />
      <main className="main" id="main" tabIndex={-1}>
        <MemoPage section={section} />
        {page}
      </main>
      <BottomNav unread={unread} section={section} />
      <DropOverlay />
      <ReceivingPill />
    </div>
  );
}

/** 安卓壳里从其他应用拖内容过来时覆盖整个窗口，提示松手即可保存。 */
function DropOverlay() {
  const { active, over } = useDropState();
  if (!active) return null;
  return (
    <div className={`drop-overlay ${over ? 'is-over' : ''}`} aria-live="polite">
      <div className="drop-card">
        <Inbox size={28} aria-hidden />
        <p className="drop-t">{over ? t('shell.drop.release') : t('shell.drop.drag')}</p>
        <p className="drop-d">{t('shell.drop.desc')}</p>
      </div>
    </div>
  );
}

/** 从其他应用分享大文件进来时，壳要先复制一会儿，期间提示正在接收。 */
function ReceivingPill() {
  const n = useReceiving();
  if (!n) return null;
  return (
    <div className="receiving-pill" role="status">
      <span className="spinner spinner-xs" aria-hidden />
      {n > 1 ? t('shell.receivingMany', { count: n }) : t('shell.receiving')}
    </div>
  );
}

function SyncBadge() {
  const { items, syncing } = useOutbox();
  if (!items.length) return null;
  const rejected = items.filter((i) => i.error).length;
  return (
    <a className={`sync-badge ${rejected ? 'is-error' : ''}`} href="#/memo" title={t('shell.sync.title', { count: items.length })}>
      {syncing ? <RefreshCw size={15} aria-hidden className="spin" /> : <CloudOff size={15} aria-hidden />}
      <span className="side-label">{syncing ? t('shell.sync.syncing', { count: items.length }) : rejected ? t('shell.sync.failed', { count: rejected }) : t('shell.sync.pending', { count: items.length })}</span>
    </a>
  );
}

const countText = (n: number, more = false) => (more || n > 99 ? '99+' : String(n));

function Sidebar({ section, route, unread }: { unread?: number; section: string; route: Route }) {
  const { spaces, tags, inbox } = useData();
  const shares = useShares();
  const actions = useSpaceActions();
  const [allTags, setAllTags] = useState(false);
  const outbox = useOutbox();
  const nav: { key: string; label: string; icon: React.ReactNode; to: string; count?: string; badge?: number; kbd?: string }[] = [
    { key: 'home', label: t('home.title'), icon: <House size={16} aria-hidden />, to: '/home' },
    ...(unread === undefined ? [] : [
      { key: 'messages', badge: unread || undefined, label: t('im.title'), icon: <MessageCircle size={16} aria-hidden />, to: '/messages' },
    ]),
    { key: 'apps', label: t('home.apps'), icon: <LayoutGrid size={16} aria-hidden />, to: '/apps' },
    { key: 'recent', label: t('nav.recent'), icon: <NotebookText size={16} aria-hidden />, to: '/recent', count: inbox && inbox.count ? countText(inbox.count, inbox.more) : undefined },
    { key: 'memo', label: t('nav.memo'), icon: <PenLine size={16} aria-hidden />, to: '/memo', badge: outbox.items.length || undefined },
    { key: 'search', label: t('common.search'), icon: <Search size={16} aria-hidden />, to: '/search', kbd: isMac ? '⌘K' : 'Ctrl K' },
    { key: 'files', label: t('nav.files'), icon: <FolderOpen size={16} aria-hidden />, to: '/files' },
    { key: 'reqs', label: t('nav.reqs'), icon: <ClipboardList size={16} aria-hidden />, to: '/reqs' },
    { key: 'vault', label: t('nav.vault'), icon: <KeyRound size={16} aria-hidden />, to: '/vault' },
    { key: 'shared', label: t('nav.shared'), icon: <Users size={16} aria-hidden />, to: '/shared' },
    { key: 'share', label: t('nav.share'), icon: <Share2 size={16} aria-hidden />, to: '/share', badge: shares.length || undefined },
  ];
  // 团队页从「共享」进入，侧栏高亮「共享」
  const isOn = (k: string) => section === k || (k === 'shared' && section === 'teams') || (k === 'recent' && section === 'inbox');
  const shownTags = allTags ? tags ?? [] : (tags ?? []).slice(0, 12);
  return (
    <nav className="sidebar" aria-label={t('nav.main')}>
      <a className="brand" href="#/recent" aria-label={t('nav.brand')}>
        <span className="logo" aria-hidden>
          {t('shell.logo')}
        </span>
        <span className="rail-hide">{t('app.name')}</span>
      </a>
      <ul className="side-nav">
        {nav.map((n) => (
          <li key={n.key}>
            <a className={`nav ${isOn(n.key) ? 'is-on' : ''}`} href={href(n.to)} aria-current={isOn(n.key) ? 'page' : undefined} title={n.label}
              onClick={n.key === 'memo' && section === 'memo' ? focusMemo : undefined}>
              {n.icon}
              <span className="side-label">{n.label}</span>
              {n.count && <span className="count">{n.count}</span>}
              {n.badge && <span className="nav-badge">{n.badge}</span>}
              {n.kbd && (
                <kbd className="kbd" aria-label={t('nav.shortcut', { keys: n.kbd })}>
                  {n.kbd}
                </kbd>
              )}
            </a>
          </li>
        ))}
        <li className="rail-only">
          <a className={`nav ${section === 'spaces' || section === 'space' || section === 'tag' ? 'is-on' : ''}`} href="#/spaces" title={t('nav.spaces')}>
            <BookOpen size={16} aria-hidden />
            <span className="side-label">{t('nav.spaces')}</span>
          </a>
        </li>
      </ul>

      <div className="side-scroll rail-hide">
        <div className="side-h">
          <a href="#/spaces">{t('nav.spaces')}</a>
          <button className="icon-btn icon-btn-xs" aria-label={t('nav.newSpace')} title={t('nav.newSpace')} onClick={actions.create}>
            <Plus size={15} />
          </button>
        </div>
        <ul className="side-nav">
          {spaces === null &&
            [0, 1, 2].map((i) => (
              <li key={i} className="nav nav-skeleton" aria-hidden>
                <span className="skeleton" style={{ width: 16, height: 16 }} />
                <span className="skeleton" style={{ width: `${60 - i * 12}%`, height: 10 }} />
              </li>
            ))}
          {spaces?.length === 0 && (
            <li>
              <button className="nav nav-add" onClick={actions.create}>
                <Plus size={16} aria-hidden />
                <span className="side-label">{t('nav.firstSpace')}</span>
              </button>
            </li>
          )}
          {spaces?.map((s) => (
            <li key={s.id} className="side-item">
              <a
                className={`nav ${section === 'space' && route.parts[1] === s.id ? 'is-on' : ''}`}
                href={href(`/space/${s.id}`)}
                title={s.name}
                aria-current={section === 'space' && route.parts[1] === s.id ? 'page' : undefined}
              >
                <BookOpen size={16} aria-hidden />
                <span className="side-label">{s.name}</span>
                <span className="count">{s.document_count ?? s.note_count}</span>
              </a>
              <Menu
                className="row-menu"
                small
                label={t('nav.spaceActions', { name: s.name })}
                items={[
                  { label: t('common.rename'), icon: <Pencil size={16} />, run: () => actions.rename(s) },
                  { label: t('nav.deleteSpace'), icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(s) },
                ]}
              />
            </li>
          ))}
        </ul>

        {tags && tags.length > 0 && (
          <>
            <div className="side-h">
              <span>{t('nav.tags')}</span>
            </div>
            <ul className="side-nav">
              {shownTags.map((tg) => (
                <li key={tg.name}>
                  <a
                    className={`nav ${section === 'tag' && route.parts[1] === tg.name ? 'is-on' : ''}`}
                    href={href(`/tag/${encodeURIComponent(tg.name)}`)}
                    title={tg.name}
                    aria-current={section === 'tag' && route.parts[1] === tg.name ? 'page' : undefined}
                  >
                    <Hash size={16} aria-hidden />
                    <span className="side-label">{tg.name}</span>
                    <span className="count">{tg.count}</span>
                  </a>
                </li>
              ))}
            </ul>
            {tags.length > 12 && (
              <button className="nav nav-more" onClick={() => setAllTags((v) => !v)} aria-expanded={allTags}>
                <span className="side-label">{allTags ? t('nav.showLess') : t('nav.allTags', { count: tags.length })}</span>
              </button>
            )}
          </>
        )}
      </div>

      <div className="side-foot">
        <SyncBadge />
        <ClientLink active={section === 'settings' && route.parts[1] === 'clients'} />
        <UserFoot active={section === 'settings'} />
      </div>
      {actions.dialogs}
    </nav>
  );
}

/** 侧栏底部的客户端入口：浏览器里是「下载客户端」，原生壳里改成「检查更新」。都进「设置 → 客户端」。 */
function ClientLink({ active }: { active: boolean }) {
  const shell = inShell();
  const label = shell ? t('nav.checkUpdates') : t('nav.getApps');
  return (
    <a className={`nav side-client ${active ? 'is-on' : ''}`} href="#/settings/clients" title={shell ? label : t('nav.getAppsTitle')} aria-current={active ? 'page' : undefined}>
      {shell ? <ArrowUpCircle size={16} aria-hidden /> : <Smartphone size={16} aria-hidden />}
      <span className="side-label">{label}</span>
    </a>
  );
}

/** 侧栏底部：当前用户（头像为昵称首字）+ 设置入口。图标栏模式下只留头像，点开进设置。 */
function UserFoot({ active }: { active: boolean }) {
  const user = useUser() ?? getUser();
  const name = displayName(user);
  return (
    <div className="user-foot">
      <a className={`user-chip ${active ? 'is-on' : ''}`} href="#/settings" title={user ? t('nav.userTitle', { name, email: user.email }) : t('nav.account')} aria-label={user ? t('nav.accountOf', { name }) : t('nav.account')}>
        <span className="avatar" aria-hidden>
          {initialOf(user)}
        </span>
        <span className="user-text side-label">
          <span className="user-name">{name || t('common.loading')}</span>
          {user && <span className="user-mail">{user.email}</span>}
        </span>
      </a>
      <a className={`icon-btn user-gear rail-hide ${active ? 'is-on' : ''}`} href="#/settings" title={t('nav.settings')} aria-label={t('nav.settings')} aria-current={active ? 'page' : undefined}>
        <Settings size={17} />
      </a>
    </div>
  );
}

function BottomNav({ section, unread }: { unread?: number; section: string }) {
  const apps = ['apps', 'meetings', 'jobs', 'devices'];
  // 待整理的数量只在「笔记」页的筛选里显示，底栏不再常亮角标
  const outbox = useOutbox();
  const pending = outbox.items.length;
  const side = (n: { key: string[]; label: string; icon: React.ReactNode; to: string; badge?: string }) => {
    const on = n.key.includes(section);
    return (
      <a key={n.label} className={`tab ${on ? 'is-on' : ''}`} href={href(n.to)} aria-current={on ? 'page' : undefined}>
        <span className="tab-ic">
          {n.icon}
          {n.badge && <span className="badge" aria-label={t('nav.badgeCount', { count: n.badge })}>{n.badge}</span>}
        </span>
        <span>{n.label}</span>
      </a>
    );
  };
  const memoOn = section === 'memo';
  return (
    <nav className="tabbar" aria-label={t('nav.main')}>
      {side({ key: unread === undefined ? ['home'] : ['home', ...apps], label: t('home.title'), icon: <House size={22} aria-hidden />, to: '/home' })}
      {side({ key: ['recent', 'inbox', 'spaces', 'space', 'tag', 'files', 'search'], label: t('home.library'), icon: <NotebookText size={22} aria-hidden />, to: '/recent' })}
      {/* 速记是最常用的动作：放在正中做主按钮；离线待同步的条数跟着它 */}
      <a className={`tab tab-compose ${memoOn ? 'is-on' : ''}`} href={href('/memo')} aria-current={memoOn ? 'page' : undefined} aria-label={pending ? t('nav.composePending', { count: pending }) : t('nav.compose')}
        onClick={memoOn ? focusMemo : undefined}>
        <span className="tab-compose-btn">
          <Plus size={26} strokeWidth={2.2} aria-hidden />
          {pending > 0 && <span className="badge badge-warn" aria-hidden>{pending}</span>}
        </span>
      </a>
      {unread === undefined
        ? side({ key: apps, label: t('home.apps'), icon: <LayoutGrid size={22} aria-hidden />, to: '/apps' })
        : side({ key: ['messages'], badge: unread ? countText(unread) : undefined, label: t('im.title'), icon: <MessageCircle size={22} aria-hidden />, to: '/messages' })}
      {side({ key: ['settings', 'reqs', 'teams', 'vault', 'shared'], label: t('profile.me'), icon: <UserRound size={22} aria-hidden />, to: '/settings' })}
    </nav>
  );
}
