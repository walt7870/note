// 速记离线队列：保存失败（断网）时写入 IndexedDB，联网后按 client_id 幂等补传。
import { useSyncExternalStore } from 'react';
import { api, ApiError, NetworkError } from '../api/client';
import type { NewNote } from '../api/types';

export interface OutboxItem {
  client_id: string;
  payload: NewNote;
  created_at: string;
  /** 服务端拒绝（4xx）后不再自动重试，留给用户处理。error 是当时界面语言的服务端原文，code/status 便于换语言后重新取文案。 */
  error?: string;
  error_code?: string;
  error_status?: number;
}

const DB = 'note-web';
const STORE = 'outbox';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'client_id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { resolve(r.result); db.close(); };
    t.onerror = () => { reject(t.error); db.close(); };
  });
}

let items: OutboxItem[] = [];
let syncing = false;
const listeners = new Set<() => void>();
let state = { items, syncing };
function emit() {
  state = { items, syncing };
  listeners.forEach((l) => l());
}

async function reload() {
  items = (await tx<OutboxItem[]>('readonly', (s) => s.getAll())).sort((a, b) => a.created_at.localeCompare(b.created_at));
  emit();
}

export async function enqueue(item: OutboxItem) {
  await tx('readwrite', (s) => s.put(item));
  await reload();
}

export async function remove(clientId: string) {
  await tx('readwrite', (s) => s.delete(clientId));
  await reload();
}

let flushing: Promise<void> | null = null;
let onSynced: (() => void) | null = null;
export function setOnSynced(fn: () => void) {
  onSynced = fn;
}

/** 依次补传；断网即停，4xx 标记错误后跳过。同一时刻只有一个 flush。 */
export function flush(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    await reload();
    const todo = items.filter((i) => !i.error);
    if (!todo.length) return;
    syncing = true;
    emit();
    let sent = 0;
    try {
      for (const it of todo) {
        try {
          await api.createNote({ ...it.payload, client_id: it.client_id });
          await tx('readwrite', (s) => s.delete(it.client_id));
          sent += 1;
        } catch (e) {
          if (e instanceof NetworkError) break;
          if (e instanceof ApiError && e.status === 401) break;
          if (e instanceof ApiError && e.status < 500) {
            await tx('readwrite', (s) => s.put({ ...it, error: e.message, error_code: e.code, error_status: e.status }));
            continue;
          }
          break;
        }
      }
    } finally {
      syncing = false;
      await reload();
      if (sent && onSynced) onSynced();
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

export async function retry(clientId: string) {
  const it = items.find((i) => i.client_id === clientId);
  if (!it) return;
  await tx('readwrite', (s) => s.put({ ...it, error: undefined, error_code: undefined, error_status: undefined }));
  await flush();
}

let started = false;
export function startOutbox() {
  if (started) return;
  started = true;
  reload().then(() => flush()).catch(() => {});
  window.addEventListener('online', () => void flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void flush();
  });
  window.setInterval(() => void flush(), 30_000);
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useOutbox() {
  return useSyncExternalStore(subscribe, () => state);
}
