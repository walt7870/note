import { useEffect, useState } from 'react';
import { ArrowUpCircle, Download, RefreshCw, Sparkles, X } from 'lucide-react';
import { checkForUpdate, desktopPendingUpdate, dismissUpdate, downloadPage, installDesktopUpdate, openDownloadPage, shellKind, inShell, type UpdateInfo } from '../lib/update';
import { applyBundleNow, checkBundle, hasAppUpdate, installApk, usePendingBundle } from '../lib/appUpdate';
import { t } from '../i18n';

type InstallState = { state: 'idle' } | { state: 'busy'; progress: number | null } | { state: 'error'; text: string; fallback: boolean } | { state: 'launched' };

/** 安卓壳里「下载并安装」：下载、校验后打开系统安装界面。失败时说明原因，并保留去发布页下载的退路。 */
export function useApkInstall(apk: UpdateInfo['apk']) {
  const [st, setSt] = useState<InstallState>({ state: 'idle' });
  const can = !!apk && hasAppUpdate();
  const run = async () => {
    if (!apk || st.state === 'busy') return;
    setSt({ state: 'busy', progress: 0 });
    try {
      await installApk(apk, (progress) => setSt({ state: 'busy', progress }));
      setSt({ state: 'launched' });
    } catch (e) {
      const code = (e as { code?: string }).code;
      setSt(
        code === 'need_permission'
          ? { state: 'error', text: t('update.install.needPermission'), fallback: false }
          : code === 'bad_package'
            ? { state: 'error', text: t('update.install.badPackage'), fallback: true }
            : { state: 'error', text: t('update.install.failed'), fallback: true },
      );
    }
  };
  return { can, st, run };
}

export function InstallButton({ inst, className = 'btn btn-primary btn-small' }: { inst: ReturnType<typeof useApkInstall>; className?: string }) {
  const { st, run } = inst;
  const busy = st.state === 'busy';
  return (
    <button type="button" className={className} onClick={() => void run()} disabled={busy} aria-busy={busy}>
      {busy ? <RefreshCw size={16} aria-hidden className="spin" /> : <Download size={16} aria-hidden />}
      {busy
        ? st.progress !== null
          ? t('update.install.progress', { percent: Math.round(st.progress * 100) })
          : t('update.install.downloading')
        : st.state === 'launched'
          ? t('update.install.reopen')
          : t('update.install.button')}
    </button>
  );
}

/** 安卓优先应用已验证的界面包，只有当前壳无法获取新版界面时才提示安装。 */
export function UpdateBanner({ hideAndroid = false }: { hideAndroid?: boolean }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const pending = usePendingBundle();
  const inst = useApkInstall(info?.apk);

  useEffect(() => {
    let alive = true;
    // 稍晚一点检查，不和首屏数据请求抢网络
    const timer = window.setTimeout(() => {
      // 开发时可设 localStorage note.debugUpdate=1 预览横幅（生产构建里这段条件恒为假）
      if (import.meta.env.DEV && localStorage.getItem('note.debugUpdate')) {
        setInfo({ kind: 'android', current: '0.1.0', latest: '0.2.0', notes: ['Drag to reorder the doc tree; customizable appearance'] });
        return;
      }
      void checkForUpdate().then(async (update) => {
        if (!alive || !update) return;
        if (update.kind === 'android' && hasAppUpdate()) {
          // 原生后台检查比安装包检查晚启动，不能先闪出下载按钮。
          const bundle = await checkBundle();
          if (bundle.status !== 'latest') return;
        }
        if (alive) setInfo(update);
      });
    }, 1500);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  const desktop = useDesktopPending();
  if (hideAndroid && inst.st.state === 'idle') return null;
  if (desktop) return <DesktopBar version={desktop} />;
  if (!info || (pending && info.kind === 'android' && inst.st.state === 'idle')) return <BundleBar />;
  const close = () => {
    dismissUpdate(info.latest);
    setInfo(null);
  };
  const st = inst.st;
  return (
    <aside className="update-banner" role="status" aria-label={t('update.banner.label')}>
      <ArrowUpCircle size={18} aria-hidden className="update-ic" />
      <div className="update-banner-text">
        <strong>{t('update.banner.title', { version: info.latest })}</strong>
        <span className={`update-sub ${st.state === 'error' ? 'is-error' : ''}`}>
          {st.state === 'error'
            ? st.text
            : st.state === 'launched'
              ? t('update.banner.launched')
              : info.notes.length > 0
                ? t('update.banner.currentWithNote', { current: info.current, note: info.notes[0] })
                : t('update.banner.current', { current: info.current })}
        </span>
      </div>
      {inst.can && !(st.state === 'error' && st.fallback) ? (
        <InstallButton inst={inst} />
      ) : (
        <a
          className="btn btn-primary btn-small"
          href={downloadPage()}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            if (info.kind === 'tauri') {
              e.preventDefault();
              void openDownloadPage(info.kind);
            }
          }}
        >
          <Download size={16} aria-hidden />
          {t('update.goDownload')}
        </a>
      )}
      <button className="icon-btn icon-btn-sm" aria-label={t('update.banner.dismissLabel')} title={t('update.banner.dismiss')} onClick={close}>
        <X size={18} />
      </button>
    </aside>
  );
}

/** 安卓壳已在后台下载好新界面：下次打开自动生效，也可以现在就切换（页面会重新加载，内容都已保存）。 */
function BundleBar() {
  const id = usePendingBundle();
  const [hidden, setHidden] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!id || hidden === id) return null;
  return (
    <aside className="update-banner" role="status" aria-label={t('update.bundleBar.label')}>
      <Sparkles size={18} aria-hidden className="update-ic" />
      <div className="update-banner-text">
        <strong>{t('update.bundleBar.title')}</strong>
        <span className="update-sub">{error ? t('update.applyFailed') : inShell() ? t('update.bundleBar.sub') : t('update.webReady')}</span>
      </div>
      <button
        type="button"
        className="btn btn-primary btn-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void applyBundleNow().catch(() => { setBusy(false); setError(true); });
        }}
      >
        <RefreshCw size={16} aria-hidden className={busy ? 'spin' : undefined} />
        {t('update.bundleBar.now')}
      </button>
      <button className="icon-btn icon-btn-sm" aria-label={t('update.bundleBar.later')} title={t('update.bundleBar.later')} onClick={() => setHidden(id)}>
        <X size={18} />
      </button>
    </aside>
  );
}

/** Windows 桌面壳：后台下载好的新版本。启动后稍等再查，之后每 30 分钟查一次（壳本身每 6 小时检查服务器）。 */
function useDesktopPending(): string | null {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => {
    if (shellKind() !== 'tauri') return;
    let alive = true;
    const poll = () => void desktopPendingUpdate().then((x) => alive && setV(x));
    const first = window.setTimeout(poll, 15000);
    const every = window.setInterval(poll, 30 * 60 * 1000);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
  return v;
}

function DesktopBar({ version }: { version: string }) {
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  if (hidden) return null;
  return (
    <aside className="update-banner" role="status" aria-label={t('update.banner.label')}>
      <ArrowUpCircle size={18} aria-hidden className="update-ic" />
      <div className="update-banner-text">
        <strong>{t('update.desktop.title', { version })}</strong>
        <span className={`update-sub ${err ? 'is-error' : ''}`}>{err ? t('update.desktop.failed') : t('update.desktop.sub')}</span>
      </div>
      <button
        type="button"
        className="btn btn-primary btn-small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setErr(false);
          void installDesktopUpdate().catch(() => {
            setBusy(false);
            setErr(true);
          });
        }}
      >
        <RefreshCw size={16} aria-hidden className={busy ? 'spin' : undefined} />
        {t('update.desktop.restart')}
      </button>
      <button className="icon-btn icon-btn-sm" aria-label={t('update.desktop.later')} title={t('update.desktop.later')} onClick={() => setHidden(true)}>
        <X size={18} />
      </button>
    </aside>
  );
}
