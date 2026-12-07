import { Capacitor } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import type { User } from '../api/types';

const KEY_BASE = 'note.baseUrl';
const KEY_TOKEN = 'note.token';
const KEY_SCOPES = 'note.scopes';
const KEY_USER = 'note.user';
const KEY_EMAIL = 'note.lastEmail';
const PROD_API = 'https://www.niuwancheng.cn/note/api/v1';

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** Web 下默认同源：当前页面所在目录 + api/v1；原生壳里默认线上地址。 */
export function defaultBaseUrl(): string {
  if (isNative()) return PROD_API;
  const here = new URL(window.location.href);
  here.hash = '';
  here.search = '';
  return new URL('./api/v1', here).href;
}

export function normalizeBaseUrl(input: string): string {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  u.hash = '';
  u.search = '';
  return u.href.replace(/\/+$/, '');
}

export function getBaseUrl(): string {
  return localStorage.getItem(KEY_BASE) || defaultBaseUrl().replace(/\/+$/, '');
}

export function getToken(): string | null {
  return localStorage.getItem(KEY_TOKEN);
}

export function saveSession(baseUrl: string, token: string, scopes = '', user?: User) {
  localStorage.setItem(KEY_BASE, baseUrl);
  localStorage.setItem(KEY_TOKEN, token);
  localStorage.setItem(KEY_SCOPES, scopes);
  if (user) {
    localStorage.setItem(KEY_EMAIL, user.email);
    setUser(user);
  }
}

export function clearToken() {
  localStorage.removeItem(KEY_TOKEN);
  localStorage.removeItem(KEY_SCOPES);
  localStorage.removeItem(KEY_USER);
  userCache = undefined;
  emit();
}

/** 上次登录用的邮箱：登录页预填，免得每次重输。 */
export function lastEmail(): string {
  return localStorage.getItem(KEY_EMAIL) ?? '';
}

// ---- 当前用户（登录响应或 GET /me 写入；侧栏、设置页订阅） ----
let userCache: User | null | undefined;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function getUser(): User | null {
  if (userCache === undefined) {
    try {
      userCache = JSON.parse(localStorage.getItem(KEY_USER) ?? 'null') as User | null;
    } catch {
      userCache = null;
    }
  }
  return userCache;
}

export function setUser(u: User) {
  userCache = u;
  localStorage.setItem(KEY_USER, JSON.stringify(u));
  emit();
}

export function useUser(): User | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getUser,
  );
}

/** 头像文字：昵称首字（中文取第一个字，英文取首字母大写），没有昵称用邮箱首字母。 */
export function initialOf(u: Pick<User, 'display_name' | 'email'> | null): string {
  const src = (u?.display_name || u?.email || '?').trim();
  const ch = [...src][0] ?? '?';
  return ch.toUpperCase();
}

export const displayName = (u: Pick<User, 'display_name' | 'email'> | null) => (u?.display_name?.trim() || u?.email.split('@')[0] || '');

/** 当前会话的权限（登录时服务端返回）。旧会话没有记录时视为无 admin，需要重新登录。 */
export function getScopes(): string[] {
  return (localStorage.getItem(KEY_SCOPES) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function isAdmin(): boolean {
  return getScopes().includes('admin');
}

export function hasStoredBaseUrl(): boolean {
  return localStorage.getItem(KEY_BASE) !== null;
}
