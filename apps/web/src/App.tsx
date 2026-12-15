import { useEffect, useState } from 'react';
import { ArrowUpCircle, BookOpen, CloudOff, Hash, Inbox, PenLine, Pencil, Plus, RefreshCw, Search, Settings, Share2, Smartphone, Trash2, FolderOpen } from 'lucide-react';
import { api, setUnauthorizedHandler } from './api/client';
import { Menu } from './components/Menu';
import { ToastProvider } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { startAppUpdate } from './lib/appUpdate';
import { startShareBridge, useDropState, useReceiving, useShares } from './lib/bridge';
import { bumpNotes, refreshAll, useData } from './lib/data';
import { flush, setOnSynced, startOutbox, useOutbox } from './lib/outbox';
import { href, navigate, useRoute, type Route } from './lib/router';
import { clearToken, displayName, getToken, getUser, initialOf, setUser, useUser } from './lib/settings';
import { clearPersonalTheme, refreshPrefs, startTheme } from './lib/theme';
import { InboxPage } from './pages/InboxPage';
import { LoginPage } from './pages/LoginPage';
import { ForgotPage, PUBLIC_SECTIONS, RegisterPage, ResetPage, VerifyPage } from './pages/auth/AccountPages';
import { MemoPage } from './pages/MemoPage';
import { NotePage } from './pages/NotePage';
import { SearchPage } from './pages/SearchPage';
import { SettingsPage } from './pages/SettingsPage';
import { FilesPage } from './pages/FilesPage';
import { SharePage } from './pages/SharePage';
import { SpacePage } from './pages/SpacePage';
import { SpacesPage } from './pages/SpacesPage';
import { TagPage } from './pages/TagPage';
import { inShell, shouldOpenLanding, siteHref } from './lib/update';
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
            setExpired(false);
            setAuthed(true);
            if (route.path === '/' || route.path === '/login') navigate(isPhone() ? '/memo' : '/inbox', true);
          }}
        />
      </>
    );
  }
  return (
    <ToastProvider>
      <UpdateBanner />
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
  const shares = useShares();
  useEffect(() => {
    if (section === '' || section === 'login') navigate(shares.length ? '/share' : isPhone() ? '/memo' : '/inbox', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);
  useEffect(() => {
    if (shares.length && section !== 'share') navigate('/share');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shares.length]);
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
    case 'inbox':
      page = <InboxPage route={route} />;
      break;
    case 'memo':
      page = <MemoPage />;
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
      <a className="skip-link" href="#main">
        跳到主要内容
      </a>
      <Sidebar section={section} route={route} />
      <main className="main" id="main" tabIndex={-1}>
        {page}
      </main>
      <BottomNav section={section} />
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
        <p className="drop-t">{over ? '松手保存到笔记' : '拖到这里保存到笔记'}</p>
        <p className="drop-d">文字、链接、图片都可以，保存前还能改标题和位置</p>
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
      {n > 1 ? `正在接收 ${n} 个文件…` : '正在接收文件…'}
    </div>
  );
}

function SyncBadge() {
  const { items, syncing } = useOutbox();
  if (!items.length) return null;
  const rejected = items.filter((i) => i.error).length;
  return (
    <a className={`sync-badge ${rejected ? 'is-error' : ''}`} href="#/memo" title={`${items.length} 条速记待同步`}>
      {syncing ? <RefreshCw size={15} aria-hidden className="spin" /> : <CloudOff size={15} aria-hidden />}
      <span className="side-label">{syncing ? `正在同步 ${items.length} 条` : rejected ? `${rejected} 条同步失败` : `${items.length} 条待同步`}</span>
    </a>
  );
}

const countText = (n: number, more = false) => (more || n > 99 ? '99+' : String(n));

function Sidebar({ section, route }: { section: string; route: Route }) {
  const { spaces, tags, inbox } = useData();
  const shares = useShares();
  const actions = useSpaceActions();
  const [allTags, setAllTags] = useState(false);
  const outbox = useOutbox();
  const nav: { key: string; label: string; icon: React.ReactNode; to: string; count?: string; badge?: number; kbd?: string }[] = [
    { key: 'inbox', label: '收件箱', icon: <Inbox size={16} aria-hidden />, to: '/inbox', count: inbox && inbox.count ? countText(inbox.count, inbox.more) : undefined },
    { key: 'memo', label: '速记', icon: <PenLine size={16} aria-hidden />, to: '/memo', badge: outbox.items.length || undefined },
    { key: 'search', label: '搜索', icon: <Search size={16} aria-hidden />, to: '/search', kbd: isMac ? '⌘K' : 'Ctrl K' },
    { key: 'files', label: '文件', icon: <FolderOpen size={16} aria-hidden />, to: '/files' },
    { key: 'share', label: '保存分享', icon: <Share2 size={16} aria-hidden />, to: '/share', badge: shares.length || undefined },
  ];
  const shownTags = allTags ? tags ?? [] : (tags ?? []).slice(0, 12);
  return (
    <nav className="sidebar" aria-label="主导航">
      <a className="brand" href="#/inbox" aria-label="笔记，回到收件箱">
        <span className="logo" aria-hidden>
          笔
        </span>
        <span className="rail-hide">笔记</span>
      </a>
      <ul className="side-nav">
        {nav.map((n) => (
          <li key={n.key}>
            <a className={`nav ${section === n.key ? 'is-on' : ''}`} href={href(n.to)} aria-current={section === n.key ? 'page' : undefined} title={n.label}>
              {n.icon}
              <span className="side-label">{n.label}</span>
              {n.count && <span className="count">{n.count}</span>}
              {n.badge && <span className="nav-badge">{n.badge}</span>}
              {n.kbd && (
                <kbd className="kbd" aria-label={`快捷键 ${n.kbd}`}>
                  {n.kbd}
                </kbd>
              )}
            </a>
          </li>
        ))}
        <li className="rail-only">
          <a className={`nav ${section === 'spaces' || section === 'space' || section === 'tag' ? 'is-on' : ''}`} href="#/spaces" title="知识库">
            <BookOpen size={16} aria-hidden />
            <span className="side-label">知识库</span>
          </a>
        </li>
      </ul>

      <div className="side-scroll rail-hide">
        <div className="side-h">
          <a href="#/spaces">知识库</a>
          <button className="icon-btn icon-btn-xs" aria-label="新建知识库" title="新建知识库" onClick={actions.create}>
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
                <span className="side-label">新建第一个知识库</span>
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
                <span className="count">{s.note_count}</span>
              </a>
              <Menu
                className="row-menu"
                small
                label={`「${s.name}」的操作`}
                items={[
                  { label: '改名', icon: <Pencil size={16} />, run: () => actions.rename(s) },
                  { label: '删除知识库', icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(s) },
                ]}
              />
            </li>
          ))}
        </ul>

        {tags && tags.length > 0 && (
          <>
            <div className="side-h">
              <span>标签</span>
            </div>
            <ul className="side-nav">
              {shownTags.map((t) => (
                <li key={t.name}>
                  <a
                    className={`nav ${section === 'tag' && route.parts[1] === t.name ? 'is-on' : ''}`}
                    href={href(`/tag/${encodeURIComponent(t.name)}`)}
                    title={t.name}
                    aria-current={section === 'tag' && route.parts[1] === t.name ? 'page' : undefined}
                  >
                    <Hash size={16} aria-hidden />
                    <span className="side-label">{t.name}</span>
                    <span className="count">{t.count}</span>
                  </a>
                </li>
              ))}
            </ul>
            {tags.length > 12 && (
              <button className="nav nav-more" onClick={() => setAllTags((v) => !v)} aria-expanded={allTags}>
                <span className="side-label">{allTags ? '收起' : `全部 ${tags.length} 个标签`}</span>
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
  const label = shell ? '检查更新' : '下载客户端';
  return (
    <a className={`nav side-client ${active ? 'is-on' : ''}`} href="#/settings/clients" title={shell ? label : '下载客户端：安卓、Windows，以及 iPhone、Mac 的用法'} aria-current={active ? 'page' : undefined}>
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
      <a className={`user-chip ${active ? 'is-on' : ''}`} href="#/settings/account" title={user ? `${name}（${user.email}）` : '账号'} aria-label={user ? `账号：${name}` : '账号'}>
        <span className="avatar" aria-hidden>
          {initialOf(user)}
        </span>
        <span className="user-text side-label">
          <span className="user-name">{name || '正在读取…'}</span>
          {user && <span className="user-mail">{user.email}</span>}
        </span>
      </a>
      <a className={`icon-btn user-gear rail-hide ${active ? 'is-on' : ''}`} href="#/settings" title="设置" aria-label="设置" aria-current={active ? 'page' : undefined}>
        <Settings size={17} />
      </a>
    </div>
  );
}

function BottomNav({ section }: { section: string }) {
  const outbox = useOutbox();
  const { inbox } = useData();
  const items = [
    { key: ['inbox'], label: '收件箱', icon: <Inbox size={22} aria-hidden />, to: '/inbox', badge: inbox?.count ? countText(inbox.count, inbox.more) : undefined },
    { key: ['memo'], label: '速记', icon: <PenLine size={22} aria-hidden />, to: '/memo', badge: outbox.items.length ? String(outbox.items.length) : undefined, warn: true },
    { key: ['spaces', 'space', 'tag', 'settings', 'files'], label: '知识库', icon: <BookOpen size={22} aria-hidden />, to: '/spaces' },
    { key: ['search'], label: '搜索', icon: <Search size={22} aria-hidden />, to: '/search' },
  ];
  return (
    <nav className="tabbar" aria-label="主导航">
      {items.map((n) => {
        const on = n.key.includes(section);
        return (
          <a key={n.label} className={`tab ${on ? 'is-on' : ''}`} href={href(n.to)} aria-current={on ? 'page' : undefined}>
            <span className="tab-ic">
              {n.icon}
              {n.badge && (
                <span className={`badge ${n.warn ? 'badge-warn' : ''}`} aria-label={n.warn ? `${n.badge} 条待同步` : `${n.badge} 条`}>
                  {n.badge}
                </span>
              )}
            </span>
            <span>{n.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
