import { useSyncExternalStore } from 'react';
import { ACCEPT_LANGUAGE, ApiError, NetworkError, apiErrorFrom, buildUrl, handleUnauthorized, resolveAssetUrl } from '../api/client';
import type { FileItem } from '../api/types';
import { t } from '../i18n';
import { getToken } from './settings';
import { inShell, openDownloadPage } from './update';

/**
 * 文件上传队列。放在模块里而不是页面状态里：离开「文件」页再回来，进行中的上传和失败项都还在。
 * 进度来自 XHR 的 upload.onprogress（真实已发送字节），同时最多传 2 个（服务端每人最多 4 个并发）。
 */
export interface UploadTask {
  node?: string;
  key: string;
  file: File;
  name: string;
  parentId: string | null;
  /** 上传时所在文件夹的名称，用于提示 */
  folderName: string;
  sent: number;
  state: 'queued' | 'uploading' | 'done' | 'failed';
  error?: string;
  result?: FileItem;
  xhr?: XMLHttpRequest;
}

const CONCURRENCY = 2;
let tasks: UploadTask[] = [];
const listeners = new Set<() => void>();
const doneListeners = new Set<(t: UploadTask) => void>();
let seq = 0;

function emit() {
  tasks = [...tasks];
  listeners.forEach((l) => l());
}

function update(key: string, patch: Partial<UploadTask>) {
  const t = tasks.find((x) => x.key === key);
  if (!t) return;
  Object.assign(t, patch);
  emit();
}

export function useUploads(): UploadTask[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tasks,
  );
}

/** 某个上传完成时通知（文件页据此刷新列表）。 */
export function onUploadDone(fn: (t: UploadTask) => void): () => void {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

/** 加入上传队列，返回各文件对应的任务 key（与 files 顺序一致）。 */
export function enqueueUploads(files: File[], parentId: string | null, folderName: string, node?: string): string[] {
  const keys: string[] = [];
  for (const file of files) {
    const key = `u${++seq}`;
    keys.push(key);
    tasks.push({ key, file, name: file.name || t('files.untitled'), parentId, folderName, node, sent: 0, state: 'queued' });
  }
  emit();
  pump();
  return keys;
}

export function retryUpload(key: string) {
  update(key, { state: 'queued', sent: 0, error: undefined });
  pump();
}

export function cancelUpload(key: string) {
  const t = tasks.find((x) => x.key === key);
  t?.xhr?.abort();
  tasks = tasks.filter((x) => x.key !== key);
  emit();
  pump();
}

/** 收起上传面板：去掉已完成和失败的（失败的可以重新选择文件上传）。 */
export function clearFinishedUploads() {
  tasks = tasks.filter((t) => t.state !== 'done' && t.state !== 'failed');
  emit();
}

function pump() {
  while (tasks.filter((t) => t.state === 'uploading').length < CONCURRENCY) {
    const next = tasks.find((t) => t.state === 'queued');
    if (!next) return;
    start(next);
  }
}

function start(task: UploadTask) {
  update(task.key, { state: 'uploading', sent: 0 });
  uploadFile(task.file, task.name, task.parentId, (sent) => update(task.key, { sent }), (xhr) => (task.xhr = xhr), undefined, task.node)
    .then((result) => {
      update(task.key, { state: 'done', sent: task.file.size, result, xhr: undefined });
      doneListeners.forEach((l) => l(task));
    })
    .catch((e: unknown) => {
      if (!tasks.some((x) => x.key === task.key)) return; // 已取消
      update(task.key, { state: 'failed', error: e instanceof Error ? e.message : t('files.upload.failedRetry'), xhr: undefined });
    })
    .finally(pump);
}

/** 上传一个文件：请求体就是文件内容（POST /files/upload?name=&parent_id=）。 */
export function uploadFile(
  file: Blob,
  name: string,
  parentId: string | null,
  onProgress: (sent: number) => void,
  onXhr?: (x: XMLHttpRequest) => void,
  /** 作为这条需求的附件上传（不进「文件」列表），此时忽略 parentId */
  reqId?: string,
  node?: string,
): Promise<FileItem> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    onXhr?.(xhr);
    xhr.open('POST', buildUrl('/files/upload', reqId ? { name, req_id: reqId } : { name, parent_id: parentId, node }));
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('Accept-Language', ACCEPT_LANGUAGE);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onerror = () => reject(new NetworkError());
    xhr.onabort = () => reject(new Error(t('files.upload.cancelled')));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as FileItem);
      if (xhr.status === 401) handleUnauthorized();
      // 反向代理在请求体超限时可能直接断开或返回网页，这里给出可读的原因
      if (xhr.status === 413 && !data) return reject(new ApiError(413, 'file_too_large', t('files.upload.tooLargeProxy'), null));
      reject(apiErrorFrom(xhr.status, data));
    };
    xhr.send(file);
  });
}

/**
 * 打开下载或预览地址。
 * - 浏览器：下载地址带 attachment，直接跳转不会离开当前页；预览在新标签页打开。
 * - 安卓壳：外部域名的链接由 Capacitor 交给系统浏览器，由它下载或显示。
 * - Windows 壳：交给系统浏览器（opener 插件或导航拦截）。
 */
export function openFileUrl(url: string, newTab: boolean) {
  const abs = resolveAssetUrl(url);
  if (inShell()) {
    void openDownloadPage(null, abs).then((handled) => {
      if (!handled) clickLink(abs, true);
    });
    return;
  }
  clickLink(abs, newTab);
}

function clickLink(url: string, newTab: boolean) {
  const a = document.createElement('a');
  a.href = url;
  if (newTab) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 按类型分组，用于图标与说明。 */
export function fileGroup(f: Pick<FileItem, 'kind' | 'mime' | 'name'>): 'folder' | 'image' | 'pdf' | 'text' | 'audio' | 'video' | 'archive' | 'doc' | 'sheet' | 'slide' | 'other' {
  if (f.kind === 'folder') return 'folder';
  const m = (f.mime ?? '').toLowerCase();
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (/zip|gzip|x-7z|rar|x-tar/.test(m)) return 'archive';
  if (/wordprocessing|msword/.test(m) || ext === 'docx' || ext === 'doc') return 'doc';
  if (/spreadsheet|ms-excel|csv/.test(m)) return 'sheet';
  if (/presentation|powerpoint/.test(m)) return 'slide';
  if (m.startsWith('text/') || /json|yaml|toml|xml/.test(m)) return 'text';
  return 'other';
}

export function hostOf(url?: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
