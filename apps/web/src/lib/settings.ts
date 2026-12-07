import { Capacitor } from '@capacitor/core';

const KEY_BASE = 'note.baseUrl';
const KEY_TOKEN = 'note.token';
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

export function saveSession(baseUrl: string, token: string) {
  localStorage.setItem(KEY_BASE, baseUrl);
  localStorage.setItem(KEY_TOKEN, token);
}

export function clearToken() {
  localStorage.removeItem(KEY_TOKEN);
}

export function hasStoredBaseUrl(): boolean {
  return localStorage.getItem(KEY_BASE) !== null;
}
