// 原生壳（Capacitor 安卓、Tauri 桌面）启动时检查发布页 manifest.json，有新版本就提示。
// 网页界面包由 appUpdate.ts 单独检查。任何失败（断网、跨域、格式不对）都静默放弃，不打扰用户。
// manifest 结构见 apps/download/README.md。「设置 → 客户端」也用这里的 fetchManifest 读版本和安装包信息（浏览器里同样会读）。
import { App } from '@capacitor/app';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { lang } from '../i18n';

/** 发布目录（中文下载页、manifest.json 与安装包都在这里）。英文下载页在其下的 en/，见 downloadPage()。 */
export const DOWNLOAD_PAGE = 'https://www.niuwancheng.cn/note/download/';
/** 英文界面用的页面子路径（官网、下载页）；manifest 和安装包不分语言。 */
const PAGE_LANG = lang === 'en' ? 'en/' : '';
const DISMISS_PREFIX = 'note.updateDismissed.';

export type ShellKind = 'android' | 'tauri';

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}
export function tauri(): TauriInternals | null {
  const ti = (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return ti && typeof ti.invoke === 'function' ? ti : null;
}

export function shellKind(): ShellKind | null {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') return 'android';
  // 桌面壳（apps/desktop）通过 CapacitorCustomPlatform 声明平台名；目前只发布 Windows 安装包，
  // macOS / Linux 壳没有对应安装包，不提示
  if (tauri() && (Capacitor.getPlatform() === 'windows' || /Windows NT/.test(navigator.userAgent))) return 'tauri';
  return null;
}

/** 是否运行在原生壳里（安卓、iOS、鸿蒙壳或任意平台的 Tauri 桌面壳）。 */
export function inShell(): boolean {
  return Capacitor.isNativePlatform() || !!tauri();
}

/** Android 热更新不会改变系统的 APK 版本，按已运行的较新版本判断是否还需升级。 */
export async function currentVersion(kind: ShellKind): Promise<string | null> {
  if (kind === 'android') {
    const installed = (await App.getInfo()).version;
    return isNewer(__APP_VERSION__, installed) ? __APP_VERSION__ : installed;
  }
  // 等价于 @tauri-apps/api/app 的 getVersion()，不引入依赖；需要 Tauri 端开启 core:app:allow-version
  const v = await tauri()!.invoke('plugin:app|version');
  return typeof v === 'string' ? v : null;
}

export interface ManifestPackage {
  version?: string;
  file?: string;
  display_name?: string;
  bytes?: number;
  sha256?: string;
  min_android?: string;
  min_os?: string;
  signed?: boolean;
  version_code?: number;
  /** 浏览器扩展：支持的浏览器（chrome、edge）与最低 Chrome 主版本号 */
  browsers?: string[];
  min_chrome?: string;
}
export interface Manifest {
  version?: string;
  released_at?: string;
  notes?: string[];
  /** 英文更新说明（可选）；英文界面优先用它，没有时退回 notes */
  notes_en?: string[];
  web_url?: string;
  apk?: ManifestPackage;
  windows?: ManifestPackage;
  /** 浏览器扩展「笔记剪藏」的 zip；旧 manifest 没有这个字段 */
  extension?: ManifestPackage;
}

/**
 * 读取发布页 manifest.json。
 * 安卓壳用原生 HTTP（壳内页面来源为 https://localhost，不依赖服务端为下载目录放行 CORS）；
 * 其他原生壳用线上地址（服务端对 manifest.json 放行了 CORS）；浏览器里用同站相对路径。
 */
export async function fetchManifest(): Promise<Manifest> {
  const url = `${downloadBase()}manifest.json?t=${Date.now()}`;
  let data: unknown;
  if (shellKind() === 'android') {
    const res = await CapacitorHttp.get({ url, responseType: 'json', connectTimeout: 8000, readTimeout: 8000 });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } else {
    const ctl = new AbortController();
    const timer = window.setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(url, { cache: 'no-store', signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } finally {
      window.clearTimeout(timer);
    }
  }
  // dev 服务等 SPA 回退会把未知路径返回成 HTML，JSON 解析失败就走到 catch；这里再挡掉结构不对的
  if (!data || typeof data !== 'object' || typeof (data as Manifest).version !== 'string') throw new Error('invalid manifest');
  return data as Manifest;
}

/** 只允许同目录下的普通文件名（与发布页 render.mjs 的 safeFile 一致），防止 manifest 被篡改后指向别处。 */
export function safeFile(f: unknown): string {
  return typeof f === 'string' && /^[A-Za-z0-9._-]+$/.test(f) ? f : '';
}

/** 安装包下载地址；文件名不合规时返回空串。 */
export function packageHref(pkg: ManifestPackage | undefined): string {
  const f = safeFile(pkg?.file);
  return f ? downloadBase() + f : '';
}

/** 按界面语言取更新说明：英文界面优先 notes_en（非空时），否则用 notes；只保留字符串项。 */
export function releaseNotes(m: Pick<Manifest, 'notes' | 'notes_en'> | null | undefined): string[] {
  const pick = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : []);
  const en = lang === 'en' ? pick(m?.notes_en) : [];
  return en.length ? en : pick(m?.notes);
}

/** 电脑版 Chrome / Edge（能加载扩展），规则与发布页一致；手机、平板和应用内浏览器不算。 */
export function isDesktopChromium(ua = navigator.userAgent): boolean {
  if (/MicroMessenger|\bQQ\/|Lark|Feishu|DingTalk|Weibo|AlipayClient|aweme|NewsArticle/i.test(ua)) return false;
  return /(?:Chrome|Chromium|Edg)\/\d/.test(ua) && !/Android|Mobile|iPhone|iPad|OpenHarmony|OPR\//i.test(ua);
}

export type DevicePlatform = 'android' | 'windows' | 'apple' | 'other';
/** 按 UA 判断当前设备，规则与发布页一致；iPadOS 的 Safari 报 Macintosh，同样归到 apple。鸿蒙 NEXT 不能装 APK。 */
export function devicePlatform(ua = navigator.userAgent): DevicePlatform {
  if (/Android/i.test(ua) && !/OpenHarmony/i.test(ua)) return 'android';
  if (/Windows NT/i.test(ua)) return 'windows';
  if (/iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua)) return 'apple';
  return 'other';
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
  /** 安卓：可一键安装时的安装包信息 */
  apk?: { file: string; sha256: string; version_code: number };
}

/** manifest 里的安卓包信息完整时返回，供 AppUpdate.installApk 使用。 */
export function apkPackage(m: Manifest): UpdateInfo['apk'] {
  const file = safeFile(m.apk?.file);
  const sha256 = m.apk?.sha256 ?? '';
  const version_code = Number(m.apk?.version_code ?? 0);
  return file && /^[0-9a-f]{64}$/.test(sha256) && version_code > 0 ? { file, sha256, version_code } : undefined;
}

/** 有可安装的新版本且这个版本没被关闭过时返回信息，否则返回 null。 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const kind = shellKind();
  if (!kind) return null;
  try {
    const current = await currentVersion(kind);
    if (!current) return null;
    const m = await fetchManifest();
    const latest = typeof m.version === 'string' ? m.version : '';
    // 只在 manifest 里真有本平台安装包时提示，避免把用户带到没有下载按钮的页面
    const hasPackage = kind === 'android' ? !!m.apk?.file : !!m.windows?.file;
    if (!latest || !hasPackage || !isNewer(latest, current)) return null;
    if (localStorage.getItem(DISMISS_PREFIX + latest)) return null;
    const notes = releaseNotes(m).slice(0, 3);
    return { kind, current, latest, notes, apk: kind === 'android' ? apkPackage(m) : undefined };
  } catch (e) {
    console.info('update check failed, skipped', e);
    return null;
  }
}

export type ManualCheck =
  | { status: 'newer'; current: string; latest: string; apk?: UpdateInfo['apk'] }
  | { status: 'latest'; current: string; latest: string }
  | { status: 'failed' };

/** 「检查更新」按钮用：区分有新版、已是最新和检查失败，不看「这个版本不再提示」的记录。 */
export async function checkNow(): Promise<ManualCheck> {
  const kind = shellKind();
  if (!kind) return { status: 'failed' };
  try {
    const current = await currentVersion(kind);
    const m = await fetchManifest();
    const latest = m.version ?? '';
    const hasPackage = kind === 'android' ? !!safeFile(m.apk?.file) : !!safeFile(m.windows?.file);
    if (!current || !latest) return { status: 'failed' };
    return hasPackage && isNewer(latest, current)
      ? { status: 'newer', current, latest, apk: kind === 'android' ? apkPackage(m) : undefined }
      : { status: 'latest', current, latest };
  } catch (e) {
    console.info('update check failed', e);
    return { status: 'failed' };
  }
}

/** Windows 桌面壳（0.4.0 起）在后台已下载并校验好的新版本号；没有或旧壳不支持时为 null。 */
export async function desktopPendingUpdate(): Promise<string | null> {
  const t = tauri();
  if (!t) return null;
  try {
    const v = await t.invoke('update_status');
    return typeof v === 'string' ? v : null;
  } catch {
    return null; // 旧壳没有这个命令
  }
}

/** 立即安装已下载的新版本：安装程序接管，当前窗口会关闭，装好后重新打开即可。 */
export async function installDesktopUpdate(): Promise<void> {
  await tauri()!.invoke('install_update');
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
export async function openDownloadPage(kind: ShellKind | null, url = downloadPage()): Promise<boolean> {
  if (kind !== 'tauri' && !(kind === null && tauri())) return false;
  try {
    await tauri()!.invoke('plugin:opener|open_url', { url });
  } catch {
    window.location.assign(url);
  }
  return true;
}

/** 发布目录（manifest.json、安装包）：浏览器里用同站相对路径（/note/download/），原生壳里用线上地址。不分语言。 */
function downloadBase(): string {
  return inShell() ? DOWNLOAD_PAGE : './download/';
}

/** 下载页（给人看的页面）：英文界面指向 download/en/。hash 如 '#install-android' 原样附在后面。 */
export function downloadHref(hash = ''): string {
  return downloadBase() + PAGE_LANG + hash;
}

/** 下载页的绝对地址（二维码、在系统浏览器打开），按界面语言。 */
export function downloadPage(hash = ''): string {
  return DOWNLOAD_PAGE + PAGE_LANG + hash;
}

/** 官网首页。壳里是本地页面，用绝对地址（在系统浏览器打开）；浏览器里用相对地址，跟随部署路径。英文界面指向 site/en/。 */
export const SITE_PAGE = 'https://www.niuwancheng.cn/note/site/';
export function siteHref(hash = ''): string {
  return (inShell() ? SITE_PAGE : './site/') + PAGE_LANG + hash;
}

/**
 * 未登录访客在浏览器里直接打开工作台根地址（{BASE}/，没有 # 路由）时，先去官网首页。
 * 只认部署路径 /note/：开发服务器、安卓和桌面壳都不跳；带 #/login 等路由的链接照常显示登录页。
 */
export function shouldOpenLanding(): boolean {
  if (inShell()) return false;
  const { pathname, hash } = window.location;
  return /\/note\/(index\.html)?$/.test(pathname) && (hash === '' || hash === '#' || hash === '#/');
}
