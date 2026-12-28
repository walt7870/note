// 主题：三层叠加（内置预设 ← 站点模板 ← 个人模板）后生成 CSS 变量，写进 <style id="theme-runtime">。
// 首屏不闪：index.html 里的内联脚本先从 localStorage 取上次的 CSS 和明暗设置套上，这里再异步拉最新。
// 明暗模式（跟随系统 / 浅 / 深）不属于模板格式，只存在本机。
import { useSyncExternalStore } from 'react';
import { buildCss, resolveTheme, type ResolvedTheme, type Theme } from '@note/theme';
import { api } from '../api/client';
import { getBaseUrl, getToken } from './settings';

export type ColorModePref = 'system' | 'light' | 'dark';

const KEY_MODE = 'note.themeMode';
const KEY_CSS = 'note.theme.css';
const KEY_LAYERS = 'note.theme.layers';
const KEY_CHROME = 'note.theme.chrome';

interface State {
  site: Theme | null;
  personal: Theme | null;
  /** 站点模板是否已从服务端取到（取不到时为 false，界面据此提示）。 */
  siteLoaded: boolean;
  prefsLoaded: boolean;
  resolved: ResolvedTheme;
  mode: ColorModePref;
}

function readLayers(): { site: Theme | null; personal: Theme | null } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY_LAYERS) ?? 'null');
    return { site: v?.site ?? null, personal: v?.personal ?? null };
  } catch {
    return { site: null, personal: null };
  }
}

function readMode(): ColorModePref {
  const m = localStorage.getItem(KEY_MODE);
  return m === 'light' || m === 'dark' ? m : 'system';
}

const initial = readLayers();
let state: State = {
  ...initial,
  siteLoaded: false,
  prefsLoaded: false,
  resolved: safeResolve(initial.site, initial.personal),
  mode: readMode(),
};
const listeners = new Set<() => void>();

function safeResolve(site: Theme | null, personal: Theme | null): ResolvedTheme {
  try {
    return resolveTheme({ site, personal });
  } catch {
    return resolveTheme();
  }
}

function emit() {
  listeners.forEach((l) => l());
}

const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

/** 当前实际显示的明暗。 */
export function currentScheme(mode = state.mode): 'light' | 'dark' {
  if (mode === 'system') return darkQuery?.matches ? 'dark' : 'light';
  return mode;
}

function applyChrome() {
  const p = state.resolved.colors[currentScheme()];
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', p.panel));
}

function apply() {
  const css = buildCss(state.resolved, { root: ':root:root' });
  let el = document.getElementById('theme-runtime') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'theme-runtime';
    document.head.appendChild(el);
  }
  if (el.textContent !== css) el.textContent = css;
  const root = document.documentElement;
  if (state.mode === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', state.mode);
  root.dataset.base = state.resolved.base;
  applyChrome();
  try {
    localStorage.setItem(KEY_CSS, css);
    localStorage.setItem(KEY_LAYERS, JSON.stringify({ site: state.site, personal: state.personal }));
    localStorage.setItem(KEY_CHROME, JSON.stringify({ light: state.resolved.colors.light.panel, dark: state.resolved.colors.dark.panel }));
  } catch {
    /* 存储满或被禁用：下次启动用默认主题，不影响使用 */
  }
}

function set(p: Partial<State>) {
  const next = { ...state, ...p };
  if ('site' in p || 'personal' in p) next.resolved = safeResolve(next.site, next.personal);
  state = next;
  apply();
  emit();
}

let started = false;
/** 应用启动时调用一次：套用缓存，监听系统明暗，拉站点模板。 */
export function startTheme() {
  if (started) return;
  started = true;
  apply();
  darkQuery?.addEventListener('change', () => {
    applyChrome();
    emit();
  });
  void refreshSiteTheme();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshSiteTheme();
  });
  window.addEventListener('online', () => void refreshSiteTheme());
  window.addEventListener('storage', event => {
    if (event.key === KEY_LAYERS && event.newValue) {
      const { site } = readLayers();
      if (JSON.stringify(site) !== JSON.stringify(state.site)) void refreshSiteTheme();
    }
  });
}

/** 拉站点模板（公开接口）。任何失败都静默保留缓存，不打扰用户。 */
let siteRequest = 0;
export async function refreshSiteTheme(baseUrl = getBaseUrl()) {
  const requestId = ++siteRequest;
  try {
    const r = await api.siteTheme(baseUrl);
    if (requestId !== siteRequest) return;
    const site = r.site ?? null;
    if (!state.siteLoaded || JSON.stringify(site) !== JSON.stringify(state.site)) {
      set({ site, siteLoaded: true });
    }
  } catch {
    /* 服务端未实现主题接口（404）、断网等：沿用缓存 */
  }
}

/** 登录后拉个人模板。 */
export async function refreshPrefs() {
  if (!getToken()) return;
  try {
    const r = await api.prefs();
    set({ personal: r.theme ?? null, prefsLoaded: true });
  } catch {
    /* 同上 */
  }
}

export function setSiteTheme(t: Theme | null) {
  siteRequest++;
  set({ site: t, siteLoaded: true });
}

export function setPersonalTheme(t: Theme | null) {
  set({ personal: t, prefsLoaded: true });
}

/** 退出登录：个人模板不再适用，站点模板保留。 */
export function clearPersonalTheme() {
  set({ personal: null, prefsLoaded: false });
}

export function setColorMode(mode: ColorModePref) {
  if (mode === 'system') localStorage.removeItem(KEY_MODE);
  else localStorage.setItem(KEY_MODE, mode);
  set({ mode });
}

export function useTheme(): State & { scheme: 'light' | 'dark' } {
  const s = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
  return { ...s, scheme: currentScheme(s.mode) };
}
