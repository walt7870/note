import { useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpCircle, CheckCircle2, Download, ExternalLink, Monitor, Puzzle, RefreshCw, Smartphone, TabletSmartphone, TriangleAlert } from 'lucide-react';
import { QrCode } from '../../components/QrCode';
import { InstallButton, useApkInstall } from '../../components/UpdateBanner';
import { appUpdateInfo, bundleLabel, checkBundle, hasAppUpdate, usePendingBundle, type AppUpdateInfo } from '../../lib/appUpdate';
import {
  DOWNLOAD_PAGE, checkNow, currentVersion, devicePlatform, downloadHref, fetchManifest, inShell, isDesktopChromium, openDownloadPage, packageHref, shellKind,
  type DevicePlatform, type Manifest, type ManualCheck,
} from '../../lib/update';
import { CopyButton, SectionHead } from './parts';

const WEB_URL = 'https://www.niuwancheng.cn/note/';

function size(b?: number): string {
  if (!b || b <= 0) return '';
  return b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`;
}
const day = (iso?: string) => (iso ? String(iso).slice(0, 10) : '');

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
        {current && <span className="chip chip-accent client-now">{currentLabel ?? (inShell() ? '正在使用' : '当前设备')}</span>}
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
  const apkHref = packageHref(m?.apk);
  const winHref = packageHref(m?.windows);
  const extHref = packageHref(m?.extension);
  const extHere = !shell && isDesktopChromium();
  const webUrl = shell ? (/^https:\/\//.test(m?.web_url ?? '') ? m!.web_url! : WEB_URL) : window.location.origin + window.location.pathname;

  const cards: { key: DevicePlatform | 'ext'; node: ReactNode; wide?: boolean }[] = [];
  if (m && apkHref) {
    const apk = m.apk!;
    const showQr = platform !== 'android';
    cards.push({
      key: 'android',
      wide: showQr,
      node: (
        <Card
          id="client-android"
          icon={<TabletSmartphone size={18} aria-hidden />}
          title="安卓手机与平板"
          current={platform === 'android'}
          sub={`Android ${apk.min_android || '8.0'} 及以上${size(apk.bytes) ? ` · ${size(apk.bytes)}` : ''}。可以从其他应用直接分享到笔记。`}
        >
          <div className={`client-android ${showQr ? 'has-qr' : ''}`}>
            {showQr && (
              <figure className="client-qr">
                <QrCode text={DOWNLOAD_PAGE} label={`下载页二维码：${DOWNLOAD_PAGE}`} />
                <figcaption>
                  <strong>用手机扫码下载</strong>
                  <span>扫码打开下载页，页面会推荐安卓安装包</span>
                </figcaption>
              </figure>
            )}
            <div className="client-actions">
              <ExtLink className={`btn btn-lg ${platform === 'android' ? 'btn-primary' : ''}`} href={apkHref} download={apk.display_name || apk.file}>
                <Download size={16} aria-hidden />
                下载 APK
                {size(apk.bytes) && <span className="btn-meta num">{size(apk.bytes)}</span>}
              </ExtLink>
              <p className="hint">首次安装时，按提示允许浏览器「安装未知应用」。鸿蒙 NEXT 不能安装 APK，请用网页版。</p>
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
                未签名
              </span>
            ) : null
          }
          sub={`${w.min_os || 'Windows 10/11 64 位'}，需要 WebView2${size(w.bytes) ? ` · ${size(w.bytes)}` : ''}`}
        >
          <div className="client-actions">
            <ExtLink className={`btn btn-lg ${platform === 'windows' ? 'btn-primary' : ''}`} href={winHref} download={w.display_name || w.file}>
              <Download size={16} aria-hidden />
              下载 Windows 安装程序
            </ExtLink>
            {w.signed === true ? null : (
              <p className="hint">
                {w.signed === false ? '安装程序未做代码签名，运行时会出现' : '如果运行时出现'}「Windows 已保护你的电脑」：点「更多信息」，再点「仍要运行」。
              </p>
            )}
            <details className="client-more">
              <summary>校验值</summary>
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
      <Card id="client-apple" icon={<Smartphone size={18} aria-hidden />} title="iPhone、iPad、Mac" current={platform === 'apple' && !shell} sub="暂无安装包，用网页版即可，添加到主屏幕后像应用一样打开。">
        <ol className="client-steps">
          <li>
            用 Safari 打开网页版
            <span className="client-url">
              <code>{webUrl.replace(/^https?:\/\//, '')}</code>
              <CopyButton text={webUrl} className="btn btn-ghost btn-small" label="复制地址" />
            </span>
          </li>
          <li>iPhone、iPad：点底部的分享按钮，选「添加到主屏幕」。</li>
          <li>Mac：在 Safari 菜单栏选「文件 → 添加到程序坞」。</li>
        </ol>
      </Card>
    ),
  });
  // manifest 有 extension 时直接下载 zip；没有（旧 manifest、读取失败）时只给下载页
  const ext = extHref ? m!.extension! : null;
  const extMin = ext && /^\d+$/.test(String(ext.min_chrome ?? '')) ? ` ${ext.min_chrome} 及以上` : '';
  cards.push({
    key: 'ext',
    node: (
      <Card
        id="client-ext"
        icon={<Puzzle size={18} aria-hidden />}
        title="浏览器扩展：笔记剪藏"
        current={extHere}
        currentLabel="适合这个浏览器"
        sub={
          ext
            ? `电脑版 Chrome 或 Edge${extMin}${size(ext.bytes) ? ` · ${size(ext.bytes)}` : ''}。随手收藏网页，同步小红书、B 站、知乎、抖音的收藏。`
            : '随手收藏网页，同步小红书、B 站、知乎、抖音的收藏。'
        }
      >
        <ol className="client-steps">
          <li>{ext ? '下载' : '在下载页下载'}扩展压缩包并解压，把 <code>note-clipper</code> 文件夹放在长期保留的位置。</li>
          <li>
            Chrome 打开 <code>chrome://extensions</code>，Edge 打开 <code>edge://extensions</code>，开启「开发者模式」。
          </li>
          <li>点「加载已解压的扩展程序」，选择 <code>note-clipper</code> 文件夹。</li>
          <li>在扩展设置里填服务地址和 API 令牌（本页「API 令牌」分区新建，勾选读取和写入）。</li>
        </ol>
        {ext ? (
          <div className="client-actions">
            <ExtLink className={`btn btn-lg ${extHere ? 'btn-primary' : ''}`} href={extHref} download={ext.display_name || ext.file}>
              <Download size={16} aria-hidden />
              下载扩展压缩包
              {size(ext.bytes) && <span className="btn-meta num">{size(ext.bytes)}</span>}
            </ExtLink>
            <p className="hint">升级：解压覆盖原来的文件夹，再在扩展页点「重新加载」，设置会保留。</p>
            <Hash label="SHA-256" value={ext.sha256} />
          </div>
        ) : (
          <ExtLink className="btn" href={downloadHref()}>
            <ExternalLink size={15} aria-hidden />
            打开下载页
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
      <SectionHead id="clients-h" title="客户端">
        在手机、平板和电脑上使用笔记，内容与网页版同步。
      </SectionHead>

      {shell && <ShellStatus />}

      {load.state === 'loading' && (
        <div className="client-loading" aria-busy="true" aria-label="正在读取最新版本">
          <span className="skeleton skeleton-line" style={{ width: '40%' }} />
          <span className="skeleton skeleton-line short" />
        </div>
      )}
      {load.state === 'error' && (
        <div className="banner banner-warn client-fallback" role="status">
          <TriangleAlert size={16} aria-hidden />
          <div className="banner-text">
            暂时读不到最新版本信息。可以直接打开下载页，安卓、Windows 安装包和浏览器扩展都在那里。
          </div>
          <div className="client-fallback-actions">
            <ExtLink className="btn btn-primary" href={downloadHref()}>
              <ExternalLink size={15} aria-hidden />
              打开下载页
            </ExtLink>
            <button type="button" className="btn" onClick={read}>
              <RefreshCw size={14} aria-hidden />
              重试
            </button>
          </div>
        </div>
      )}
      {m && (
        <div className="client-release">
          <p className="client-release-h">
            最新版本 <span className="num">{m.version}</span>
            {m.released_at && (
              <>
                {' · '}
                <span className="num">{day(m.released_at)}</span> 发布
              </>
            )}
          </p>
          {Array.isArray(m.notes) && m.notes.length > 0 && (
            <ul className="client-notes">
              {m.notes.filter((n) => typeof n === 'string').map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {load.state !== 'loading' && <div className="client-grid">{cards.map((c) => <div key={c.key} className={`client-cell ${c.wide ? 'is-wide' : ''}`}>{c.node}</div>)}</div>}

      {load.state === 'ok' && <p className="client-alt">
        所有版本、更早的安装包和常见安装问题见
        <ExtLink className="link-btn" href={downloadHref()}>
          下载页
        </ExtLink>
      </p>}
    </section>
  );
}

/** 原生壳里：当前版本 + 手动检查更新（区分有新版、已最新、检查失败）。 */
function ShellStatus() {
  const kind = shellKind();
  const [version, setVersion] = useState<string | null>(null);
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
    const [r, b] = await Promise.all([checkNow(), hasAppUpdate() ? checkBundle().then((x) => x.status, () => 'failed' as const) : Promise.resolve(null)]);
    setResult(r);
    setBundleCheck(b);
    setChecking(false);
  };
  const inst = useApkInstall(result?.status === 'newer' ? result.apk : undefined);
  return (
    <div className="client-shell" role="group" aria-label="当前客户端">
      <CheckCircle2 size={18} aria-hidden className="client-shell-ic" />
      <div className="client-shell-text">
        <strong>当前已是客户端{version ? `，版本 ${version}` : ''}</strong>
        {result?.status === 'latest' && <span>已是最新版本</span>}
        {result?.status === 'newer' && <span className="is-new">有新版本 {result.latest}，当前 {result.current}</span>}
        {result?.status === 'failed' && <span className="is-error">检查失败，请确认网络后重试</span>}
        {inst.st.state === 'error' && <span className="is-error">{inst.st.text}</span>}
        {inst.st.state === 'launched' && <span>已打开系统安装界面，点「安装」即可</span>}
        {bundle && (
          <span>
            界面版本 {bundleLabel(bundle.bundle_id)}
            {bundle.bundle_id !== bundle.builtin_id ? '（已在线更新）' : ''}
            {pendingBundle || bundleCheck === 'ready' ? '，新界面已下载，下次打开生效' : bundleCheck === 'latest' ? '，已是最新' : ''}
          </span>
        )}
      </div>
      <div className="client-shell-actions">
        {result?.status === 'newer' &&
          (inst.can && !(inst.st.state === 'error' && inst.st.fallback) ? (
            <InstallButton inst={inst} className="btn btn-primary" />
          ) : (
            <ExtLink className="btn btn-primary" href={DOWNLOAD_PAGE}>
              <ArrowUpCircle size={15} aria-hidden />
              去下载
            </ExtLink>
          ))}
        {kind && (
          <button type="button" className="btn" onClick={() => void check()} disabled={checking} aria-busy={checking}>
            <RefreshCw size={14} aria-hidden className={checking ? 'spin' : undefined} />
            {checking ? '正在检查…' : '检查更新'}
          </button>
        )}
      </div>
    </div>
  );
}
