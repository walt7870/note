// 安卓壳 0.5.0 起的 FileShare 插件：把「文件」里的文件发给微信等其他应用。契约见 docs/API.md「安卓壳与 Web 的桥接」。
// 旧壳和浏览器里没有这个插件，界面不显示「发送到…」，继续用复制下载链接。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { resolveAssetUrl } from '../api/client';
import type { FileItem } from '../api/types';

interface FileSharePlugin {
  shareFile(o: { url: string; name: string; mime: string }): Promise<void>;
  cancel(): Promise<void>;
  addListener(event: 'shareProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
}
const FileShare = registerPlugin<FileSharePlugin>('FileShare');

export function canShareFiles(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('FileShare');
}

/** 由壳下载到手机缓存，再打开系统分享面板。resolve 只表示面板已打开，不代表对方已收到。 */
export async function shareFile(f: FileItem, onProgress: (received: number, total: number) => void): Promise<void> {
  if (!f.download_url) throw new Error('文件还不能下载');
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
