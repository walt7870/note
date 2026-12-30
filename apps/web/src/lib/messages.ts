import { request } from '../api/client';
import { t } from '../i18n';

export type Connection = { state: 'disabled' | 'disconnected' | 'connected'; account?: string; writable?: boolean };
export type Member = { id: string; name: string; active: boolean };
export type Chat = {
  chat: number; kind: 'direct' | 'group'; title?: string; with?: Member; members?: Member[];
  last?: { id: number; title: string; at: string }; unread: number; peerReadUpto?: number; gone?: boolean;
};
export type Attachment = { id: string; name: string; size: number };
export type Message = {
  id: number; text: string; mine: boolean; fromName: string; at: string; read: boolean;
  replyTo?: number; attachments?: Attachment[];
};
export type Notice = { id: number; title: string; type: string; read: boolean; createdAt: string; text?: string };
export type History = Chat & { items: Message[]; more: boolean };

export async function im<T>(action: string, body: unknown = {}, signal?: AbortSignal) {
  return (await request<T>('/messages/' + action, { method: 'POST', body, signal })).data;
}

type Page = { clock?: number; items: Chat[]; more: boolean; reset?: boolean; notModified?: boolean };
export type Snapshot = { clock?: number; chats: Chat[] };

export async function syncChats(previous: Snapshot, signal: AbortSignal): Promise<Snapshot> {
  let page = await im<Page>('chats', { since: previous.clock, limit: 100 }, signal);
  if (page.notModified) return previous;
  const clock = page.clock;
  const since = page.reset ? undefined : previous.clock;
  const map = new Map((since == null ? [] : previous.chats).map(c => [c.chat, c]));
  for (;;) {
    for (const chat of page.items) {
      if (chat.gone) map.delete(chat.chat);
      else map.set(chat.chat, chat);
    }
    if (!page.more) break;
    const last = page.items.at(-1);
    if (!last) throw new Error(t('im.failed'));
    page = await im<Page>('chats', { since, before: last.last?.id ?? 0, before_chat: last.chat, limit: 100 }, signal);
  }
  const chats = [...map.values()].sort((a, b) => (b.last?.id ?? 0) - (a.last?.id ?? 0) || b.chat - a.chat);
  return { clock, chats };
}

type Upload = { upload: string; parts: number; urls: { number: number; size: number; url: string }[] };

export async function uploadAttachment(file: File, progress: (percent: number) => void, signal: AbortSignal) {
  const data = await im<Upload>('upload', { name: file.name, size: file.size }, signal);
  if (data.parts !== data.urls.length) throw new Error(t('im.failed'));
  let offset = 0;
  for (const part of data.urls) {
    if (new URL(part.url).protocol !== 'https:') throw new Error(t('im.failed'));
    const res = await fetch(part.url, {
      method: 'PUT', body: file.slice(offset, offset + part.size), credentials: 'omit',
      referrerPolicy: 'no-referrer', redirect: 'error', signal,
    });
    if (!res.ok) throw new Error(t('im.failed'));
    offset += part.size;
    progress(Math.round(offset / file.size * 100));
  }
  if (offset !== file.size) throw new Error(t('im.failed'));
  return im<Attachment>('finish', { upload: data.upload }, signal);
}
