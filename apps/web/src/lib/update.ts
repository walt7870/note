// 原生壳（Capacitor 安卓、Tauri 桌面）启动时检查发布页 manifest.json，有新版本就提示。
// 浏览器里的 Web 版总是最新的，不检查。任何失败（断网、跨域、格式不对）都静默放弃，不打扰用户。
// manifest 结构见 apps/download/README.md。
import { App } from '@capacitor/app';
import { Capacitor, CapacitorHttp } from '@capacitor/core';

export const DOWNLOAD_PAGE = 'https://www.niuwancheng.cn/note/download/';
const MANIFEST_URL = DOWNLOAD_PAGE + 'manifest.json';
const DISMISS_PREFIX = 'note.updateDismissed.';

export type ShellKind = 'android' | 'tauri';

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}
function tauri(): TauriInternals | null {
  const t = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return t && typeof t.invoke === 'function' ? t : null;
}

export function shellKind(): ShellKind | null {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') return 'android';
  // 桌面壳（apps/desktop）通过 CapacitorCustomPlatform 声明平台名；目前只发布 Windows 安装包，
  // macOS / Linux 壳没有对应安装包，不提示
  if (tauri() && (Capacitor.getPlatform() === 'windows' || /Windows NT/.test(navigator.userAgent))) return 'tauri';
  return null;
}

/** 当前壳的版本号；拿不到时返回 null（例如 Tauri 未授予 app 版本权限）。 */
async function currentVersion(kind: ShellKind): Promise<string | null> {
  if (kind === 'android') return (await App.getInfo()).version;
  // 等价于 @tauri-apps/api/app 的 getVersion()，不引入依赖；需要 Tauri 端开启 core:app:allow-version
  const v = await tauri()!.invoke('plugin:app|version');
  return typeof v === 'string' ? v : null;
}

interface Manifest {
  version?: string;
  notes?: string[];
  apk?: { file?: string };
  windows?: { file?: string };
}

async function fetchManifest(kind: ShellKind): Promise<Manifest> {
  const url = `${MANIFEST_URL}?t=${Date.now()}`;
  if (kind === 'android') {
    // 壳内页面来源为 https://localhost，用原生 HTTP 发请求，不依赖服务端为下载目录放行 CORS
    const res = await CapacitorHttp.get({ url, responseType: 'json', connectTimeout: 8000, readTimeout: 8000 });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  }
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

/** 按数字逐段比较 1.2.10 > 1.2.9；忽略 -beta 之类后缀。 */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => v.split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

export interface UpdateInfo {
  kind: ShellKind;
  current: string;
  latest: string;
  notes: string[];
}

/** 有可安装的新版本且这个版本没被关闭过时返回信息，否则返回 null。 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const kind = shellKind();
  if (!kind) return null;
  try {
    const current = await currentVersion(kind);
    if (!current) return null;
    const m = await fetchManifest(kind);
    const latest = typeof m.version === 'string' ? m.version : '';
    // 只在 manifest 里真有本平台安装包时提示，避免把用户带到没有下载按钮的页面
    const hasPackage = kind === 'android' ? !!m.apk?.file : !!m.windows?.file;
    if (!latest || !hasPackage || !isNewer(latest, current)) return null;
    if (localStorage.getItem(DISMISS_PREFIX + latest)) return null;
    const notes = Array.isArray(m.notes) ? m.notes.filter((n): n is string => typeof n === 'string').slice(0, 3) : [];
    return { kind, current, latest, notes };
  } catch (e) {
    console.info('检查更新失败，跳过', e);
    return null;
  }
}

export function dismissUpdate(version: string) {
  localStorage.setItem(DISMISS_PREFIX + version, '1');
}

/**
 * 用系统浏览器打开发布页。
 * 安卓：Capacitor 拦截到外部域名的跳转后交给系统浏览器（Bridge.launchIntent → ACTION_VIEW），所以用普通链接即可，
 * 这里返回 false 让 <a target="_blank"> 自己处理。
 * Tauri：优先走 opener 插件（需要前端权限 opener:allow-open-url）；没有权限时做一次顶层跳转，
 * 由 apps/desktop 的导航拦截（open_external）交给系统浏览器，当前页面不会离开。
 */
export async function openDownloadPage(kind: ShellKind): Promise<boolean> {
  if (kind !== 'tauri') return false;
  try {
    await tauri()!.invoke('plugin:opener|open_url', { url: DOWNLOAD_PAGE });
  } catch {
    window.location.assign(DOWNLOAD_PAGE);
  }
  return true;
}

/** 发布页地址：浏览器里用同站相对路径（/note/download/），原生壳里用线上地址。 */
export function downloadHref(): string {
  const inShell = Capacitor.isNativePlatform() || !!tauri();
  return inShell ? DOWNLOAD_PAGE : './download/';
}
