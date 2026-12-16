// 安卓壳的 AppUpdate 插件（0.4.0 起）：界面包热更新 + APK 一键更新。契约见 docs/API.md「安卓壳与 Web 的桥接」。
// 旧壳没有这个插件时，所有函数都安全地什么也不做，界面退回「去下载」。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { t } from '../i18n';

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

let started = false;
/** 在应用根部、首屏渲染后调用一次：告诉壳「这个界面启动成功」，并监听新界面包下载完成。 */
export async function startAppUpdate() {
  if (started || !hasAppUpdate()) return;
  started = true;
  try {
    await AppUpdate.addListener('bundleReady', (e) => setPending(e.id));
    const info = await AppUpdate.ready();
    if (info.pending_id) setPending(info.pending_id);
  } catch (e) {
    console.warn('AppUpdate unavailable', e);
  }
}

export const appUpdateInfo = () => AppUpdate.info();
export const checkBundle = () => AppUpdate.checkBundle();
export const applyBundleNow = () => AppUpdate.applyNow();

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
