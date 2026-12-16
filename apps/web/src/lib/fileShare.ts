// 安卓壳 0.5.0 起的 FileShare 插件：把「文件」里的文件发给微信等其他应用。契约见 docs/API.md「安卓壳与 Web 的桥接」。
// 旧壳和浏览器里没有这个插件，界面不显示「发送到…」，继续用复制下载链接。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { errorMessage, resolveAssetUrl } from '../api/client';
import type { FileItem } from '../api/types';
import { lang, t, type Key } from '../i18n';

interface FileSharePlugin {
  shareFile(o: { url: string; name: string; mime: string }): Promise<void>;
  cancel(): Promise<void>;
  addListener(event: 'shareProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
}
const FileShare = registerPlugin<FileSharePlugin>('FileShare');

export function canShareFiles(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('FileShare');
}

class ShareError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/** 由壳下载到手机缓存，再打开系统分享面板。resolve 只表示面板已打开，不代表对方已收到。 */
export async function shareFile(f: FileItem, onProgress: (received: number, total: number) => void): Promise<void> {
  if (!f.download_url) throw new ShareError('not_ready');
  const h = await FileShare.addListener('shareProgress', (e) => onProgress(e.received, e.total));
  try {
    await FileShare.shareFile({ url: resolveAssetUrl(f.download_url), name: f.name, mime: f.mime || 'application/octet-stream' });
  } finally {
    void h.remove();
  }
}

export const cancelShare = () => FileShare.cancel();

/** 插件拒绝时带 code：cancelled 表示用户取消，不当错误显示。 */
export function shareCancelled(e: unknown): boolean {
  return (e as { code?: string })?.code === 'cancelled';
}

const CODE_KEYS: Record<string, Key> = {
  not_ready: 'files.send.err.notReady',
  bad_url: 'files.send.err.badUrl',
  chooser_failed: 'files.send.err.chooser',
  too_large: 'files.send.err.tooLarge',
  download_failed: 'files.send.err.download',
};

/**
 * download_failed 下壳给的是中文原因（FileSharePlugin.java 里的 UserError 与网络错误），没有独立 code：
 * 按原文对应到语言包；对不上的，中文界面显示原文，其他语言用通用说明。
 */
const NATIVE_MESSAGES: [RegExp, Key][] = [
  [/^无法写入手机缓存/, 'files.send.err.cache'], // i18n-ok 壳的原生消息
  [/^下载地址跳转过多/, 'files.send.err.redirects'], // i18n-ok 壳的原生消息
  [/^下载地址不安全/, 'files.send.err.insecure'], // i18n-ok 壳的原生消息
  [/^下载链接已失效/, 'files.send.err.expired'], // i18n-ok 壳的原生消息
  [/^手机存储空间不足/, 'files.send.err.noSpace'], // i18n-ok 壳的原生消息
  [/^下载不完整/, 'files.send.err.incomplete'], // i18n-ok 壳的原生消息
  [/^网络连接失败/, 'files.send.err.network'], // i18n-ok 壳的原生消息
];
const SERVER_STATUS = /^服务器暂时无法下载（(\d+)）/; // i18n-ok 壳的原生消息

/** 发送失败的说明：按插件的 code（和 download_failed 的原生原因）给出当前语言的文案。 */
export function shareErrorMessage(e: unknown): string {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  if (code === 'download_failed' && message) {
    const status = message.match(SERVER_STATUS)?.[1];
    if (status) return t('files.send.err.server', { status });
    const hit = NATIVE_MESSAGES.find(([re]) => re.test(message));
    if (hit) return t(hit[1]);
    if (lang === 'zh') return message;
  }
  if (code && code in CODE_KEYS) return t(CODE_KEYS[code]);
  return errorMessage(e);
}
