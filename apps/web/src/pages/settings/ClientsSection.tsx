import { useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpCircle, CheckCircle2, Download, ExternalLink, Monitor, Puzzle, RefreshCw, Smartphone, TabletSmartphone, TriangleAlert } from 'lucide-react';
import { QrCode } from '../../components/QrCode';
import { InstallButton, useApkInstall } from '../../components/UpdateBanner';
import { applyBundleNow, appUpdateInfo, bundleLabel, checkBundle, hasAppUpdate, usePendingBundle, type AppUpdateInfo } from '../../lib/appUpdate';
import {
  DOWNLOAD_PAGE, checkNow, currentVersion, devicePlatform, downloadHref, downloadPage, fetchManifest, inShell, isDesktopChromium, openDownloadPage, packageHref, releaseNotes, shellKind,
  type DevicePlatform, type Manifest, type ManualCheck,
} from '../../lib/update';
import { fmtBytes, fmtDate, lang, t } from '../../i18n';
import { rich } from '../../i18n/rich';
import { CopyButton, SectionHead } from './parts';

const WEB_URL = 'https://www.niuwancheng.cn/note/';

function size(b?: number): string {
  if (!b || b <= 0) return '';
  return fmtBytes(Math.max(b, 1024));
}
/** 发布日期：取前 10 位的年月日按本地日期格式化（不做时区换算，避免差一天）；解析不了时原样返回。 */
const day = (iso?: string) => {
  if (!iso) return '';
  const ymd = String(iso).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? fmtDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : ymd;
};
/** manifest 里写死的中文说明（如 min_os）：英文界面含中文时换成语言包里的说法，与下载页一致。 */
const localText = (v: string | undefined, fallback: string) => (!v || (lang === 'en' && /[\u3400-\u9fff]/.test(v)) ? fallback : v);

/**
 * 外部链接：浏览器和安卓壳里是普通新窗口链接（安卓壳会交给系统浏览器）；
 * Tauri 桌面壳里交给系统浏览器打开，当前页面不离开。
 */
function ExtLink({ href, className, children, download }: { href: string; className: string; children: ReactNode; download?: string }) {
  const onClick = (e: MouseEvent) => {
    const kind = shellKind();
    if (kind === 'android') return;
    if (inShell()) {
      e.preventDefault();
      const url = new URL(href, DOWNLOAD_PAGE).href;
      void openDownloadPage(kind, url).then((ok) => ok || window.open(url, '_blank', 'noopener'));
    }
  };
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer" download={download} onClick={onClick}>
      {children}
    </a>
  );
}

function Hash({ label, value }: { label: string; value?: string }) {
  if (!value) return null;
  return (
    <div className="client-hash">
      <div className="client-hash-h">
        <span>{label}</span>
        <CopyButton text={value} className="btn btn-ghost btn-small" />
      </div>
      <code>{value}</code>
    </div>
  );
}

function Card({ id, icon, title, current, currentLabel, chip, sub, children }: {
  id: string; icon: ReactNode; title: string; current?: boolean; currentLabel?: string; chip?: ReactNode; sub?: ReactNode; children: ReactNode;
}) {
  return (
    <section className={`client-card ${current ? 'is-current' : ''}`} aria-labelledby={id}>
      <div className="client-card-h">
        <span className="client-ic">{icon}</span>
        <h3 id={id}>{title}</h3>
        {chip}
        {current && <span className="chip chip-accent client-now">{currentLabel ?? (inShell() ? t('settings.clients.inUse') : t('settings.clients.thisDevice'))}</span>}
      </div>
      {sub && <p className="client-sub">{sub}</p>}
      {children}
    </section>
  );
}

type Load = { state: 'loading' } | { state: 'ok'; m: Manifest } | { state: 'error' };

/** 设置 → 客户端：最新版本、各平台安装方式；原生壳里显示当前版本和「检查更新」。 */
export function ClientsSection() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const platform: DevicePlatform = devicePlatform();
  const shell = inShell();

  const read = useCallback(() => {
    setLoad({ state: 'loading' });
    let alive = true;
    fetchManifest().then(
      (m) => alive && setLoad({ state: 'ok', m }),
      () => alive && setLoad({ state: 'error' }),
    );
    return () => {
      alive = false;
    };
  }, []);
  useEffect(read, [read]);

  const m = load.state === 'ok' ? load.m : null;
  const notes = releaseNotes(m);
  const apkHref = packageHref(m?.apk);
  const winHref = packageHref(m?.windows);
  const extHref = packageHref(m?.extension);
  const extHere = !shell && isDesktopChromium();
  const webUrl = shell ? (/^https:\/\//.test(m?.web_url ?? '') ? m!.web_url! : WEB_URL) : window.location.origin + window.location.pathname;

  const cards: { key: DevicePlatform | 'ext'; node: ReactNode; wide?: boolean }[] = [];
  if (m && apkHref && shellKind() !== 'android') {
    const apk = m.apk!;
    const showQr = platform !== 'android';
    cards.push({
      key: 'android',
      wide: showQr,
      node: (
        <Card
          id="client-android"
          icon={<TabletSmartphone size={18} aria-hidden />}
          title={t('settings.clients.android.title')}
          current={platform === 'android'}
          sub={
            size(apk.bytes)
              ? t('settings.clients.android.subSize', { version: apk.min_android || '8.0', size: size(apk.bytes) })
              : t('settings.clients.android.sub', { version: apk.min_android || '8.0' })
          }
        >
          <div className={`client-android ${showQr ? 'has-qr' : ''}`}>
            {showQr && (
              <figure className="client-qr">
                <QrCode text={downloadPage()} label={t('settings.clients.qrLabel', { url: downloadPage() })} />
                <figcaption>
                  <strong>{t('settings.clients.qrTitle')}</strong>
                  <span>{t('settings.clients.qrDesc')}</span>
                </figcaption>
              </figure>
            )}
            <div className="client-actions">
              <ExtLink className={`btn btn-lg ${platform === 'android' ? 'btn-primary' : ''}`} href={apkHref} download={apk.display_name || apk.file}>
                <Download size={16} aria-hidden />
                {t('settings.clients.android.download')}
                {size(apk.bytes) && <span className="btn-meta num">{size(apk.bytes)}</span>}
              </ExtLink>
              <p className="hint">{t('settings.clients.android.hint')}</p>
              <Hash label="SHA-256" value={apk.sha256} />
            </div>
          </div>
        </Card>
      ),
    });
  }
  if (m && winHref) {
    const w = m.windows!;
    cards.push({
      key: 'windows',
      node: (
        <Card
          id="client-windows"
          icon={<Monitor size={18} aria-hidden />}
          title="Windows"
          current={platform === 'windows'}
          chip={
            w.signed === false ? (
              <span className="chip chip-warn">
                <TriangleAlert size={13} aria-hidden />
                {t('settings.clients.windows.unsigned')}
              </span>
            ) : null
          }
          sub={
            size(w.bytes)
              ? t('settings.clients.windows.subSize', { os: localText(w.min_os, t('settings.clients.windows.defaultOs')), size: size(w.bytes) })
              : t('settings.clients.windows.sub', { os: localText(w.min_os, t('settings.clients.windows.defaultOs')) })
          }
        >
          <div className="client-actions">
            <ExtLink className={`btn btn-lg ${platform === 'windows' ? 'btn-primary' : ''}`} href={winHref} download={w.display_name || w.file}>
              <Download size={16} aria-hidden />
              {t('settings.clients.windows.download')}
            </ExtLink>
            {w.signed === true ? null : (
              <p className="hint">{w.signed === false ? t('settings.clients.windows.unsignedHint') : t('settings.clients.windows.smartScreenHint')}</p>
            )}
            <details className="client-more">
              <summary>{t('settings.clients.checksum')}</summary>
              <Hash label="SHA-256" value={w.sha256} />
            </details>
          </div>
        </Card>
      ),
    });
  }
  // iPhone、iPad、Mac 与浏览器扩展的说明不依赖 manifest，读取失败时也显示
  cards.push({
    key: 'apple',
    node: (
      <Card id="client-apple" icon={<Smartphone size={18} aria-hidden />} title={t('settings.clients.apple.title')} current={platform === 'apple' && !shell} sub={t('settings.clients.apple.sub')}>
        <ol className="client-steps">
          <li>
            {t('settings.clients.apple.step1')}
            <span className="client-url">
              <code>{webUrl.replace(/^https?:\/\//, '')}</code>
              <CopyButton text={webUrl} className="btn btn-ghost btn-small" label={t('settings.clients.apple.copyUrl')} />
            </span>
          </li>
          <li>{t('settings.clients.apple.step2')}</li>
          <li>{t('settings.clients.apple.step3')}</li>
        </ol>
      </Card>
    ),
  });
  // manifest 有 extension 时直接下载 zip；没有（旧 manifest、读取失败）时只给下载页
  const ext = extHref ? m!.extension! : null;
  const extBrowsers =
    ext && /^\d+$/.test(String(ext.min_chrome ?? '')) ? t('settings.clients.ext.browsersMin', { version: String(ext.min_chrome) }) : t('settings.clients.ext.browsers');
  const folder = <code>note-clipper</code>;
  cards.push({
    key: 'ext',
    node: (
      <Card
        id="client-ext"
        icon={<Puzzle size={18} aria-hidden />}
        title={t('settings.clients.ext.title') + (ext?.version ? ' · ' + ext.version : '')}
        current={extHere}
        currentLabel={t('settings.clients.ext.fits')}
        sub={
          ext
            ? size(ext.bytes)
              ? t('settings.clients.ext.subSize', { browsers: extBrowsers, size: size(ext.bytes), desc: t('settings.clients.ext.desc') })
              : t('settings.clients.ext.sub', { browsers: extBrowsers, desc: t('settings.clients.ext.desc') })
            : t('settings.clients.ext.desc')
        }
      >
        <ol className="client-steps">
          <li>{rich(ext ? 'settings.clients.ext.step1' : 'settings.clients.ext.step1Page', { folder })}</li>
          <li>{rich('settings.clients.ext.step2', { chrome: <code>chrome://extensions</code>, edge: <code>edge://extensions</code> })}</li>
          <li>{rich('settings.clients.ext.step3', { folder })}</li>
          <li>{t('settings.clients.ext.step4')}</li>
        </ol>
        {ext ? (
          <div className="client-actions">
            <ExtLink className={`btn btn-lg ${extHere ? 'btn-primary' : ''}`} href={extHref} download={ext.display_name || ext.file}>
              <Download size={16} aria-hidden />
              {t('settings.clients.ext.download')}
              {size(ext.bytes) && <span className="btn-meta num">{size(ext.bytes)}</span>}
            </ExtLink>
            <p className="hint">{t('settings.clients.ext.upgradeHint')}</p>
            <Hash label="SHA-256" value={ext.sha256} />
          </div>
        ) : (
          <ExtLink className="btn" href={downloadHref()}>
            <ExternalLink size={15} aria-hidden />
            {t('settings.clients.openDownloadPage')}
          </ExtLink>
        )}
      </Card>
    ),
  });
  // 当前设备的卡片排在最前（与发布页一致）；带二维码的安卓卡片占满一行，放在最前，避免前一行只剩半张卡
  const currentKey = shell ? (shellKind() === 'android' ? 'android' : shellKind() === 'tauri' ? 'windows' : null) : platform;
  // 电脑版 Chrome / Edge 上，扩展卡片紧跟在当前设备的卡片后面
  const rank = (c: (typeof cards)[number]) => (c.wide ? 2 : c.key === currentKey ? 1 : c.key === 'ext' && extHere ? 0.5 : 0);
  cards.sort((a, b) => rank(b) - rank(a));

  return (
    <section className="settings-section" aria-labelledby="clients-h">
      <SectionHead id="clients-h" title={t('settings.clients.title')}>
        {t('settings.clients.desc')}
      </SectionHead>

      <ShellStatus />

      {load.state === 'loading' && (
        <div className="client-loading" aria-busy="true" aria-label={t('settings.clients.loadingLabel')}>
          <span className="skeleton skeleton-line" style={{ width: '40%' }} />
          <span className="skeleton skeleton-line short" />
        </div>
      )}
      {load.state === 'error' && (
        <div className="banner banner-warn client-fallback" role="status">
          <TriangleAlert size={16} aria-hidden />
          <div className="banner-text">
            {t('settings.clients.loadError')}
          </div>
          <div className="client-fallback-actions">
            <ExtLink className="btn btn-primary" href={downloadHref()}>
              <ExternalLink size={15} aria-hidden />
              {t('settings.clients.openDownloadPage')}
            </ExtLink>
            <button type="button" className="btn" onClick={read}>
              <RefreshCw size={14} aria-hidden />
              {t('common.retry')}
            </button>
          </div>
        </div>
      )}
      {m && (
        <div className="client-release">
          <p className="client-release-h">
            {m.released_at && day(m.released_at)
              ? rich('settings.clients.latestReleased', { version: <span className="num">{m.version}</span>, date: <span className="num">{day(m.released_at)}</span> })
              : rich('settings.clients.latest', { version: <span className="num">{m.version}</span> })}
          </p>
          {notes.length > 0 && (
            <ul className="client-notes">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {load.state !== 'loading' && <div className="client-grid">{cards.map((c) => <div key={c.key} className={`client-cell ${c.wide ? 'is-wide' : ''}`}>{c.node}</div>)}</div>}

      {load.state === 'ok' && (
        <p className="client-alt">
          {rich('settings.clients.allVersions', {
            link: (
              <ExtLink className="link-btn" href={downloadHref()}>
                {t('settings.clients.downloadPageLink')}
              </ExtLink>
            ),
          })}
        </p>
      )}
    </section>
  );
}

/** 原生壳里：当前版本 + 手动检查更新（区分有新版、已最新、检查失败）。 */
function ShellStatus() {
  const kind = shellKind();
  const [version, setVersion] = useState<string | null>(null);
  const [applyFailed, setApplyFailed] = useState(false);
  const [bundle, setBundle] = useState<AppUpdateInfo | null>(null);
  const [bundleCheck, setBundleCheck] = useState<'ready' | 'latest' | 'failed' | null>(null);
  const pendingBundle = usePendingBundle();
  useEffect(() => {
    if (hasAppUpdate()) appUpdateInfo().then(setBundle, () => setBundle(null));
  }, [pendingBundle]);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ManualCheck | null>(null);
  useEffect(() => {
    if (!kind) return;
    currentVersion(kind).then(setVersion, () => setVersion(null));
  }, [kind]);
  const check = async () => {
    setChecking(true);
    setResult(null);
    setBundleCheck(null);
    const [r, b] = await Promise.all([kind ? checkNow() : null, checkBundle()]);
    setResult(r);
    setBundleCheck(b.status);
    setChecking(false);
  };
  const ready = !!pendingBundle || bundleCheck === 'ready';
  const upgrade = !(kind === 'android' && ready) && result?.status === 'newer' ? result : null;
  const inst = useApkInstall(upgrade?.apk);
  return (
    <div className="client-shell" role="group" aria-label={t('settings.clients.shell.label')}>
      <CheckCircle2 size={18} aria-hidden className="client-shell-ic" />
      <div className="client-shell-text">
        <strong>{!inShell() ? t('update.webTitle') : version ? t('settings.clients.shell.titleVersion', { version }) : t('settings.clients.shell.title')}</strong>
        {!ready && bundleCheck !== 'failed' && result?.status === 'latest' && <span>{t('settings.clients.shell.latest')}</span>}
        {upgrade && <span className="is-new">{t('settings.clients.shell.newer', { latest: upgrade.latest, current: upgrade.current })}</span>}
        {!ready && result?.status === 'failed' && <span className="is-error">{t('settings.clients.shell.failed')}</span>}
        {inst.st.state === 'error' && <span className="is-error">{inst.st.text}</span>}
        {inst.st.state === 'launched' && <span>{t('settings.clients.shell.launched')}</span>}
        {bundle && (
          <span>
            {bundle.bundle_id !== bundle.builtin_id
              ? t('settings.clients.shell.bundleUpdated', { label: bundleLabel(bundle.bundle_id) })
              : t('settings.clients.shell.bundle', { label: bundleLabel(bundle.bundle_id) })}
          </span>
        )}
        {!bundle && <span>{t('settings.clients.shell.bundle', { label: bundleLabel(__BUILD_ID__) })}</span>}
        {!ready && bundleCheck === 'failed' && result?.status !== 'failed' && <span className="is-error">{t('update.uiCheckFailed')}</span>}
        {applyFailed && <span className="is-error">{t('update.applyFailed')}</span>}
        {ready && <span>{inShell() ? t('settings.clients.shell.bundleReady') : t('update.webReady')}</span>}
        {!ready && !result && bundleCheck === 'latest' && <span>{t('settings.clients.shell.bundleLatest')}</span>}
      </div>
      <div className="client-shell-actions">
        {upgrade &&
          (inst.can && !(inst.st.state === 'error' && inst.st.fallback) ? (
            <InstallButton inst={inst} className="btn btn-primary" />
          ) : (
            <ExtLink className="btn btn-primary" href={downloadPage()}>
              <ArrowUpCircle size={15} aria-hidden />
              {t('update.goDownload')}
            </ExtLink>
          ))}
        {pendingBundle && <button type="button" className="btn btn-primary" onClick={() => void applyBundleNow().catch(() => setApplyFailed(true))}>{t('update.bundleBar.now')}</button>}
        {!pendingBundle && !upgrade && <button type="button" className="btn" onClick={() => void check()} disabled={checking} aria-busy={checking}>
            <RefreshCw size={14} aria-hidden className={checking ? 'spin' : undefined} />
            {checking ? t('settings.clients.shell.checking') : t('settings.clients.shell.check')}
        </button>}
      </div>
    </div>
  );
}
