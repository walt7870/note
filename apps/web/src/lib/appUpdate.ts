// 安卓壳的 AppUpdate 插件（0.4.0 起）：界面包热更新 + APK 一键更新。契约见 docs/API.md「安卓壳与 Web 的桥接」。
// 旧壳没有这个插件时，所有函数都安全地什么也不做，界面退回「去下载」。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n';
import { inShell, tauri } from './update';

export interface AppUpdateInfo {
  shell_api: number;
  apk_version_code: number;
  builtin_id: string | null;
  bundle_id: string | null;
  pending_id: string | null;
  trial: boolean;
}
interface AppUpdatePlugin {
  ready(): Promise<AppUpdateInfo>;
  info(): Promise<AppUpdateInfo>;
  checkBundle(): Promise<{ status: 'ready' | 'latest' | 'failed'; id?: string }>;
  applyNow(): Promise<void>;
  installApk(o: { file: string; sha256: string; version_code: number }): Promise<void>;
  addListener(event: 'bundleReady', cb: (e: { id: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'apkProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
}
const AppUpdate = registerPlugin<AppUpdatePlugin>('AppUpdate');

export function hasAppUpdate(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AppUpdate');
}

// 已下载好、下次打开生效的新界面
let pending: string | null = null;
const subs = new Set<() => void>();
function setPending(id: string | null) {
  pending = id;
  subs.forEach((f) => f());
}
export function usePendingBundle(): string | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => pending,
  );
}

type Result = { status: 'ready' | 'latest' | 'failed'; id?: string };
let checking: Promise<Result> | null = null;
let started = false;

async function pollBundle(): Promise<Result> {
  if (hasAppUpdate()) return AppUpdate.checkBundle();
  const desktop = tauri();
  if (desktop) return await desktop.invoke('ui_check') as Result;
  if (inShell()) return { status: 'failed' };
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch('./build-info.json', { cache: 'no-store', signal: ctl.signal });
    if (!res.ok) throw Error('build-info');
    const info = await res.json();
    if (!Number.isSafeInteger(info.built_at) || typeof info.id !== 'string' ||
        !info.id.startsWith(String(info.built_at) + '-') || !/^\d{10,16}-[0-9a-z]{4,40}$/.test(info.id)) throw Error('invalid build');
    return info.built_at > __BUILD_AT__ ? { status: 'ready', id: info.id } : { status: 'latest' };
  } finally {
    clearTimeout(timer);
  }
}

export function checkBundle(): Promise<Result> {
  if (!checking) {
    checking = pollBundle().then((r) => {
      if (r.status === 'ready' && r.id) setPending(r.id);
      if (r.status === 'latest' && !inShell()) setPending(null);
      return r;
    }).catch(() => ({ status: 'failed' as const })).finally(() => { checking = null; });
  }
  return checking;
}

// One scheduler per window. Hidden pages check once on returning, never force a reload.
export async function startAppUpdate() {
  if (started) return;
  started = true;
  const native = hasAppUpdate();
  const desktop = tauri();
  if (native) {
    try {
      await AppUpdate.addListener('bundleReady', (e) => setPending(e.id));
      const info = await AppUpdate.ready();
      if (info.pending_id) setPending(info.pending_id);
    } catch (e) { console.warn('AppUpdate unavailable', e); }
  } else if (desktop) {
    try { await desktop.invoke('ui_ready', { id: __BUILD_ID__ }); }
    catch { return; } // Old shells retain their signed installer updater.
  } else if (inShell() || import.meta.env.DEV) return;
  let last = native ? Date.now() : 0;
  const tick = () => {
    if (document.hidden || Date.now() - last < 5 * 60_000) return;
    last = Date.now();
    void checkBundle();
  };
  window.setTimeout(tick, 3000);
  window.setInterval(tick, 15 * 60_000);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('online', tick);
}

export const appUpdateInfo = () => AppUpdate.info();
export async function applyBundleNow() {
  if (document.querySelector('.save-dirty,.save-saving,.save-error,.save-conflict')) {
    throw Error('unsaved');
  }
  if (hasAppUpdate()) return AppUpdate.applyNow();
  const desktop = tauri();
  if (desktop) return desktop.invoke('ui_apply');
  window.location.reload();
}

/** 下载并交给系统安装。onProgress 收到 0–1 的进度（服务器没给总大小时为 null）。 */
export async function installApk(pkg: { file: string; sha256: string; version_code: number }, onProgress: (p: number | null) => void) {
  const h = await AppUpdate.addListener('apkProgress', (e) => onProgress(e.total > 0 ? Math.min(e.received / e.total, 1) : null));
  try {
    await AppUpdate.installApk(pkg);
  } finally {
    void h.remove();
  }
}

/** 界面版本的简短显示：构建日期 + git 短哈希。 */
export function bundleLabel(id: string | null | undefined): string {
  if (!id) return t('update.bundle.unknown');
  const [at, sha] = id.split('-');
  const d = new Date(Number(at));
  if (Number.isNaN(d.getTime())) return id;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${sha ? ` · ${sha.slice(0, 7)}` : ''}`;
}
