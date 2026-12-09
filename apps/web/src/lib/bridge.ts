// 安卓壳（以后的 iOS、鸿蒙壳同样）通过 ShareReceiver 插件把系统分享交给 Web 层，契约见 docs/API.md。
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { uuid } from './format';

export interface SharedFile {
  path: string;
  mime: string;
  name: string;
}
export interface SharedItem {
  text?: string;
  subject?: string;
  files: SharedFile[];
  /** 来源：系统分享（缺省）、分屏/小窗拖放、选中文字后的「存到笔记」 */
  via?: 'share' | 'drop' | 'select';
}
export interface DropState {
  active: boolean;
  over: boolean;
}
interface ShareReceiverPlugin {
  getPending(): Promise<{ items: SharedItem[] }>;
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
  items = [...items, ...list.map((i) => ({ text: i.text, subject: i.subject, files: i.files ?? [], via: i.via, key: uuid(), received_at: new Date().toISOString() }))];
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
    // 旧版壳没有这个事件：注册不会报错，只是永远收不到
    await ShareReceiver.addListener('dropState', (s) => {
      drop = { active: !!s.active, over: !!s.over };
      dropListeners.forEach((l) => l());
    });
    const { items: pending } = await ShareReceiver.getPending();
    if (pending?.length) {
      addShares(pending);
      onArrive();
    }
  } catch (e) {
    console.warn('ShareReceiver 不可用', e);
  }
}
