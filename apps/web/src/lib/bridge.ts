// 安卓壳（以后的 iOS、鸿蒙壳同样）通过 ShareReceiver 插件把系统分享交给 Web 层，契约见 docs/API.md。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { uuid } from './format';
import { t, type Key } from '../i18n';

export interface SharedFile {
  path: string;
  mime: string;
  name: string;
  /** 字节数（0.5.0 起的壳才有） */
  size?: number;
}
/** 壳没能收下的文件（0.5.0 起）：超过 1 GB、读不到、一次超过 20 个 */
export interface SkippedFile {
  name: string;
  reason: 'too_large' | 'unreadable' | 'too_many';
}
export interface SharedItem {
  text?: string;
  subject?: string;
  files: SharedFile[];
  skipped?: SkippedFile[];
  /** 来源：系统分享（缺省）、分屏/小窗拖放、选中文字后的「存到笔记」 */
  via?: 'share' | 'drop' | 'select';
}
export interface DropState {
  active: boolean;
  over: boolean;
}
interface ShareReceiverPlugin {
  getPending(): Promise<{ items: SharedItem[] }>;
  release(o: { paths: string[] }): Promise<void>;
  addListener(event: 'shareReceiving', cb: (s: { active: boolean; count: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'shareReceived', cb: (item: SharedItem) => void): Promise<PluginListenerHandle>;
  addListener(event: 'dropState', cb: (s: DropState) => void): Promise<PluginListenerHandle>;
}

const ShareReceiver = registerPlugin<ShareReceiverPlugin>('ShareReceiver');

/** 待确认的分享。带 key（也作为 POST /share 的 client_id），持久化以便经过登录页后仍在。 */
export interface PendingShare extends SharedItem {
  key: string;
  received_at: string;
}

const KEY = 'note.pendingShares';
let items: PendingShare[] = load();
const listeners = new Set<() => void>();

function load(): PendingShare[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function save() {
  localStorage.setItem(KEY, JSON.stringify(items));
  listeners.forEach((l) => l());
}

export function addShares(list: SharedItem[]) {
  if (!list.length) return;
  items = [...items, ...list.map((i) => ({ text: i.text, subject: i.subject, files: i.files ?? [], skipped: i.skipped, via: i.via, key: uuid(), received_at: new Date().toISOString() }))];
  save();
}

/** 放弃全部待确认的分享，并删掉壳缓存里的文件副本。 */
export function discardAllShares() {
  releaseSharedFiles(items.flatMap((i) => i.files.map((f) => f.path)));
  items = [];
  save();
}

export function removeShare(key: string) {
  items = items.filter((i) => i.key !== key);
  save();
}

export function useShares(): PendingShare[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
  );
}

export function hasShareBridge(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ShareReceiver');
}

export function fileSrc(path: string): string {
  return Capacitor.convertFileSrc(path);
}

export function deviceName(): string {
  const p = Capacitor.getPlatform();
  return p === 'web' ? 'web' : p;
}

/** 文件上传完后删掉壳缓存里的副本（大文件不必等一天后自动清理）。旧壳没有这个方法，忽略即可。 */
export function releaseSharedFiles(paths: string[]) {
  if (!paths.length || !hasShareBridge()) return;
  ShareReceiver.release({ paths }).catch(() => undefined);
}

/** 不是图片的文件存进「文件」；只有图片时可选存成笔记还是文件。 */
export const isImageFile = (f: SharedFile) => f.mime.startsWith('image/');

const SKIP_REASON: Record<SkippedFile['reason'], Key> = {
  too_large: 'share.skipped.tooLarge',
  unreadable: 'share.skipped.unreadable',
  too_many: 'share.skipped.tooMany',
};
/** 没收下的文件逐个说明原因，用语言包里的分隔符连接（不带句末标点，由外层整句决定）。 */
export function skippedText(list: SkippedFile[]): string {
  return list.map((s) => t(SKIP_REASON[s.reason] ?? 'share.skipped.unreadable', { name: s.name })).join(t('share.listSep'));
}

// 正在从其他应用复制文件（大文件要几秒到几十秒），只在 0.5.0 起的壳里推送
let receivingCount = 0;
const receivingListeners = new Set<() => void>();
export function useReceiving(): number {
  return useSyncExternalStore(
    (cb) => {
      receivingListeners.add(cb);
      return () => receivingListeners.delete(cb);
    },
    () => receivingCount,
  );
}

// 拖放状态：只在安卓壳里由原生拖放监听推送，用于显示「松手保存到笔记」
let drop: DropState = { active: false, over: false };
const dropListeners = new Set<() => void>();
export function useDropState(): DropState {
  return useSyncExternalStore(
    (cb) => {
      dropListeners.add(cb);
      return () => dropListeners.delete(cb);
    },
    () => drop,
  );
}

let started = false;
/** 在应用根部调用一次：冷启动取出待处理分享，运行中监听新分享。 */
export async function startShareBridge(onArrive: () => void) {
  if (started || !hasShareBridge()) return;
  started = true;
  try {
    await ShareReceiver.addListener('shareReceived', (item) => {
      addShares([item]);
      onArrive();
    });
    // 旧版壳没有这些事件：注册不会报错，只是永远收不到
    await ShareReceiver.addListener('shareReceiving', (s) => {
      receivingCount = s.active ? Math.max(1, s.count) : 0;
      receivingListeners.forEach((l) => l());
    });
    await ShareReceiver.addListener('dropState', (s) => {
      drop = { active: !!s.active, over: !!s.over };
      dropListeners.forEach((l) => l());
    });
    // 冷启动时壳可能还在复制大文件（那时界面还没监听 shareReceiving），getPending 会等复制完才返回：
    // 超过 0.4 秒没返回就显示「正在接收」
    const slow = window.setTimeout(() => {
      receivingCount = Math.max(receivingCount, 1);
      receivingListeners.forEach((l) => l());
    }, 400);
    const { items: pending } = await ShareReceiver.getPending().finally(() => {
      window.clearTimeout(slow);
      receivingCount = 0;
      receivingListeners.forEach((l) => l());
    });
    if (pending?.length) {
      addShares(pending);
      onArrive();
    }
  } catch (e) {
    console.warn('ShareReceiver unavailable', e);
  }
}
