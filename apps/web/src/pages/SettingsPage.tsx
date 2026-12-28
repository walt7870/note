import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertCircle, Archive, HardDrive, ChevronLeft, Trash2, Check, Copy, FileDown, FileUp, Info, KeyRound, Monitor, Moon, Palette, RotateCcw, ShieldCheck, Smartphone, Sun, TriangleAlert, UserRound, X,
} from 'lucide-react';
import {
  checkContrast, contrastWarnings, parseTheme, PRESET_ORDER, resolveTheme, serializeTheme, themeVars,
  validateTheme, type Base, type ColorMode, type ContrastCheck, type Density, type Radius, type ResolvedTheme, type Theme, type ThemeError,
} from '@note/theme';
import { api, ApiError, errorMessage } from '../api/client';
import { ConfirmDialog } from '../components/Dialog';
import { PaneHeader } from '../components/Split';
import { CopyButton, Row, Segmented } from './settings/parts';
import { ProfileHome, RecoverySection } from './settings/ProfileHome';
import { AccountSection } from './settings/AccountSection';
import { PersonalStorage, AdminStorage } from './settings/StorageSection';
import { AdminSection } from './settings/AdminSection';
import { TokensSection } from './settings/TokensSection';
import { useToast } from '../components/Toast';
import type { Route } from '../lib/router';
import { getBaseUrl, isAdmin } from '../lib/settings';
import { setColorMode, setPersonalTheme, setSiteTheme, useTheme, type ColorModePref } from '../lib/theme';
import { inShell } from '../lib/update';
import { fmtNumber, isShell, lang, t, type Key } from '../i18n';
import { rich } from '../i18n/rich';
import { LangSwitch } from '../components/LangSwitch';

// 「客户端」分区带二维码库，单独分包，打开这个分区时才加载
const ClientsSection = lazy(() => import('./settings/ClientsSection').then((m) => ({ default: m.ClientsSection })));

const PERSONAL_ID = 'personal';
// 存进个人模板的名称，参与草稿比较（same），不随界面语言变化
const PERSONAL_NAME = '我的偏好'; // i18n-ok

/** 强调色色板：只给浅色值，深色由浅色推导（也可在下方单独设置）。 */
const SWATCHES: { name: string; color: string }[] = [
  { name: t('settings.swatch.teal'), color: '#0b7363' },
  { name: t('settings.swatch.slateBlue'), color: '#2f5d8a' },
  { name: t('settings.swatch.indigo'), color: '#4f46b8' },
  { name: t('settings.swatch.forest'), color: '#2f7a3d' },
  { name: t('settings.swatch.brick'), color: '#b4442c' },
  { name: t('settings.swatch.rose'), color: '#b8336a' },
  { name: t('settings.swatch.amber'), color: '#f2b13c' },
  { name: t('settings.swatch.graphite'), color: '#3d4450' },
];

/** 内置预设的显示名与一句话说明（@note/theme 里是中文，这里按界面语言给）。 */
const PRESET_NAME: Record<Base, string> = { crisp: t('settings.preset.crisp'), paper: t('settings.preset.paper'), soft: t('settings.preset.soft') };
const PRESET_NOTE: Record<Base, string> = { crisp: t('settings.preset.crispNote'), paper: t('settings.preset.paperNote'), soft: t('settings.preset.softNote') };
const MODE_NAME: Record<ColorMode, string> = { light: t('settings.mode.light'), dark: t('settings.mode.dark') };

/** 对比度检查项的名称：按前景 / 背景组合映射；@note/theme 新增组合时退回包里的原文。 */
const PAIR_KEY: Record<string, Key> = {
  'text/bg': 'settings.contrast.pair.textBg',
  'text/panel': 'settings.contrast.pair.textPanel',
  'text/surface': 'settings.contrast.pair.textSurface',
  'text_2/bg': 'settings.contrast.pair.text2Bg',
  'text_2/panel': 'settings.contrast.pair.text2Panel',
  'text_3/bg': 'settings.contrast.pair.text3Bg',
  'text_3/panel': 'settings.contrast.pair.text3Panel',
  'on_accent/accent': 'settings.contrast.pair.onAccentAccent',
  'accent_ink/bg': 'settings.contrast.pair.accentInkBg',
  'accent_ink/selected': 'settings.contrast.pair.accentInkSelected',
  'text/mark': 'settings.contrast.pair.textMark',
  'accent_ink/accent_soft': 'settings.contrast.pair.accentInkSoft',
  'danger/danger_soft': 'settings.contrast.pair.dangerSoft',
  'focus/bg': 'settings.contrast.pair.focusBg',
  'accent/bg': 'settings.contrast.pair.accentBg',
};
const pairLabel = (c: ContrastCheck) => {
  const k = PAIR_KEY[`${c.fg}/${c.bg}`];
  return k ? t(k) : c.label;
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function themeError(e: unknown): string {
  if (e instanceof ApiError && e.status === 413) return t('settings.theme.tooLarge');
  if (e instanceof ApiError && e.status === 403) return t('settings.theme.notAdmin');
  if (e instanceof ApiError && e.status === 404) return t('settings.theme.unsupported');
  return errorMessage(e);
}

/** 主题校验错误（@note/theme 只给中文说明，没有错误码）：英文界面只列出出错的字段。 */
function themeErrors(errs: ThemeError[]): string {
  if (lang === 'zh') return errs.map((e) => e.message).join('；'); // i18n-ok
  const paths = [...new Set(errs.map((e) => e.path).filter(Boolean))];
  return paths.length ? t('settings.theme.invalidFields', { fields: paths.join(', ') }) : t('settings.theme.invalid');
}

/** 版心一行大约能放多少字：中文按字号算，英文按平均半个字号的字符宽度算。 */
const perLine = (width: number, size: number) => Math.round(width / (lang === 'en' ? size * 0.5 : size));

const blank = (base: Base): Theme => ({ schema: 1, id: PERSONAL_ID, name: PERSONAL_NAME, base });

/** 去掉空对象，便于比较和保存。 */
function tidy(th: Theme): Theme {
  const r = validateTheme(th);
  return r.ok ? r.value : th;
}
const same = (a: Theme | null, b: Theme | null) => JSON.stringify(a && tidy(a)) === JSON.stringify(b && tidy(b));

type Tab = 'storage' | 'storage-admin' | 'archived' | 'trash' | 'account' | 'appearance' | 'site-theme' | 'tokens' | 'admin' | 'clients' | 'about';
const TABS: { key: Tab; label: string; icon: ReactNode; admin?: boolean }[] = [
  { key: 'account', label: t('settings.tab.account'), icon: <UserRound size={16} aria-hidden /> },
  { key: 'storage', label: t('profile.storage'), icon: <HardDrive size={16} aria-hidden /> },
  { key: 'storage-admin', label: t('storage.admin'), icon: <HardDrive size={16} aria-hidden />, admin: true },
  { key: 'appearance', label: t('settings.tab.appearance'), icon: <Palette size={16} aria-hidden /> },
  { key: 'tokens', label: t('settings.tab.tokens'), icon: <KeyRound size={16} aria-hidden /> },
  { key: 'admin', label: t('settings.tab.admin'), icon: <ShieldCheck size={16} aria-hidden />, admin: true },
  { key: 'site-theme', label: t('site.design'), icon: <Palette size={16} aria-hidden />, admin: true },
  { key: 'clients', label: t('settings.tab.clients'), icon: <Smartphone size={16} aria-hidden /> },
  { key: 'archived', label: t('list.status.archived'), icon: <Archive size={16} aria-hidden /> },
  { key: 'trash', label: t('list.status.trash'), icon: <Trash2 size={16} aria-hidden /> },
  { key: 'about', label: t('settings.tab.about'), icon: <Info size={16} aria-hidden /> },
];

/** 设置：#/settings/<分区>，未指定分区时显示个人主页。 */
export function SettingsPage({ route, onLogout }: { route: Route; onLogout: () => void }) {
  const admin = isAdmin();
  const tabs = TABS.filter((x) => !x.admin || admin);
  const want = route.parts[1] as Tab | undefined;
  const tab = tabs.find((x) => x.key === want)?.key;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.closest('.single-page')?.scrollTo({ top: 0 });
  }, [tab]);
  if (!tab) return <ProfileHome />;
  return (
    <div className="single-page settings-page">
      <div className="page-wrap page-wide" ref={ref}>
        <PaneHeader title={<a className="profile-back" href="#/settings"><ChevronLeft size={22} aria-hidden />{t('profile.me')}</a>} />
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t('settings.navLabel')}>
            {tabs.map((x) => (
              <a key={x.key} className={`settings-tab ${tab === x.key ? 'is-on' : ''}`} href={`#/settings/${x.key}`} aria-current={tab === x.key ? 'page' : undefined}>
                {x.icon}
                {x.label}
              </a>
            ))}
          </nav>
          <div className="settings-body">
            {(tab === 'archived' || tab === 'trash') && <RecoverySection key={tab} status={tab} />}
            {tab === 'account' && <AccountSection onLogout={onLogout} />}
            {(tab === 'appearance' || tab === 'site-theme') && <AppearanceSection key={tab} siteEditor={tab === 'site-theme'} />}
            {tab === 'tokens' && <TokensSection />}
            {tab === 'storage' && <PersonalStorage />}
            {tab === 'storage-admin' && admin && <AdminStorage />}
            {tab === 'admin' && admin && <AdminSection />}
            {tab === 'clients' && (
              <Suspense
                fallback={
                  <div className="client-loading" aria-busy="true" aria-label={t('common.loading')}>
                    <span className="skeleton skeleton-line" style={{ width: '40%' }} />
                    <span className="skeleton skeleton-line short" />
                  </div>
                }
              >
                <ClientsSection />
              </Suspense>
            )}
            {tab === 'about' && <AboutSection />}
          </div>
        </div>
      </div>
    </div>
  );
}

function AppearanceSection({ siteEditor }: { siteEditor: boolean }) {
  const toast = useToast();
  const { site, personal, mode, scheme } = useTheme();
  const admin = isAdmin() && siteEditor;
  const startDraft = () => admin ? site ?? blank('crisp') : personal ?? blank(site?.base ?? 'crisp');
  const [draft, setDraft] = useState<Theme>(startDraft);
  const [saving, setSaving] = useState<null | 'prefs' | 'reset' | 'site' | 'site-reset'>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState<null | 'prefs' | 'site'>(null);
  const [previewMode, setPreviewMode] = useState<ColorMode | null>(null);
  const [importErrors, setImportErrors] = useState<ThemeError[] | null>(null);
  const [siteName, setSiteName] = useState(site?.name ?? t('settings.appearance.siteNameDefault'));
  const [siteId, setSiteId] = useState(site?.id ?? 'site');
  const [customText, setCustomText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // 个人模板从服务端到达或被清除时，如果没有未保存的修改，同步到草稿
  const lastSite = useRef(site);
  const lastPersonal = useRef(personal);
  useEffect(() => {
    if (!admin && !same(lastPersonal.current, personal)) {
      setDraft((d) => (same(d, lastPersonal.current ?? blank(d.base)) ? personal ?? blank(site?.base ?? 'crisp') : d));
      lastPersonal.current = personal;
    }
  }, [admin, personal, site?.base]);
  useEffect(() => {
    if (!admin || same(lastSite.current, site)) return;
    const previous = lastSite.current;
    lastSite.current = site;
    setDraft(d => same(d, previous ?? blank('crisp')) ? site ?? blank('crisp') : d);
    setSiteName(name => name === (previous?.name ?? t('settings.appearance.siteNameDefault'))
      ? site?.name ?? t('settings.appearance.siteNameDefault') : name);
    setSiteId(id => id === (previous?.id ?? 'site') ? site?.id ?? 'site' : id);
  }, [admin, site]);

  const resolved = useMemo(() => {
    try {
      return admin ? resolveTheme({ site: draft }) : resolveTheme({ site, personal: draft });
    } catch {
      return resolveTheme({ site });
    }
  }, [site, draft, admin]);
  const checks = useMemo(() => checkContrast(resolved), [resolved]);
  const errors = checks.filter((c) => !c.pass && c.level === 'error');
  const warns = contrastWarnings(checks);
  const dirty = !same(draft, personal ?? blank(draft.base)) || (!personal && draft.base !== (site?.base ?? 'crisp'));
  const ty = resolved.typography;
  const pv = previewMode ?? scheme;

  const update = (fn: (d: Theme) => Theme) => {
    setError(null);
    setDraft((d) => fn(structuredClone(d)));
  };
  const setTypo = <K extends keyof NonNullable<Theme['typography']>>(k: K, v: NonNullable<Theme['typography']>[K]) =>
    update((d) => ({ ...d, typography: { ...d.typography, [k]: v } }));
  const lightAccentOverride = draft.colors?.light?.accent;
  const setAccent = (light: string | null, dark?: string | null) =>
    update((d) => {
      const colors = { light: { ...d.colors?.light }, dark: { ...d.colors?.dark } };
      if (light) colors.light.accent = light.toLowerCase();
      else delete colors.light.accent;
      if (dark) colors.dark.accent = dark.toLowerCase();
      else delete colors.dark.accent;
      return { ...d, colors };
    });

  const savePrefs = async () => {
    if (errors.length || saving) return;
    setSaving('prefs');
    setError(null);
    try {
      const saved = await api.putPrefsTheme(tidy({ ...draft, id: PERSONAL_ID, name: PERSONAL_NAME }));
      lastPersonal.current = saved;
      setPersonalTheme(saved);
      if (saved) setDraft(saved);
      toast({ text: t('settings.appearance.saved') });
    } catch (e) {
      setError(t('settings.appearance.saveFailed', { error: themeError(e) }));
    } finally {
      setSaving(null);
    }
  };
  const resetPrefs = async () => {
    setSaving('reset');
    setError(null);
    try {
      await api.putPrefsTheme(null);
      lastPersonal.current = null;
      setPersonalTheme(null);
      setDraft(blank(site?.base ?? 'crisp'));
      setConfirmReset(null);
      toast({ text: site ? t('settings.appearance.resetToSite') : t('settings.appearance.resetToDefault') });
    } catch (e) {
      setError(t('settings.appearance.resetFailed', { error: themeError(e) }));
      setConfirmReset(null);
    } finally {
      setSaving(null);
    }
  };
  /**
   * 站点模板 = 当前生效的站点层（同一预设时）+ 本页草稿，保持「只写改动」的稀疏形式。
   * 只用草稿会丢掉已有站点模板里本页没动过的字段（例如管理员只调了字号，原来的品牌色却没了）。
   */
  const siteTemplate = (): Theme => {
    const s = !admin && site && site.base === draft.base ? site : null;
    const colors: Theme['colors'] = {};
    for (const mode of ['light', 'dark'] as const) {
      const lower = { ...s?.colors?.[mode] };
      const mine = draft.colors?.[mode] ?? {};
      // 草稿改了强调色时，站点层里依赖强调色的值不再沿用（与 resolveTheme 的规则一致）
      if (mine.accent) for (const k of ['accent_ink', 'on_accent', 'selected'] as const) delete lower[k];
      const merged = { ...lower, ...mine };
      if (Object.keys(merged).length) colors[mode] = merged;
    }
    return tidy({
      schema: 1,
      id: siteId.trim(),
      name: siteName.trim(),
      base: draft.base,
      colors,
      typography: { ...s?.typography, ...draft.typography },
      shape: draft.shape ?? s?.shape,
      density: draft.density ?? s?.density,
    });
  };
  const saveSite = async () => {
    if (errors.length || saving) return;
    const v = validateTheme(siteTemplate());
    if (!v.ok) {
      setError(themeErrors(v.errors));
      return;
    }
    setSaving('site');
    setError(null);
    try {
      const saved = await api.putSiteTheme(v.value);
      setDraft(saved);
      setSiteTheme(saved);
      toast({ text: t('settings.appearance.siteSaved', { name: saved.name }) });
    } catch (e) {
      setError(t('settings.appearance.siteSaveFailed', { error: themeError(e) }));
    } finally {
      setSaving(null);
    }
  };
  const resetSite = async () => {
    setSaving('site-reset');
    setError(null);
    try {
      await api.deleteSiteTheme();
      setDraft(blank('crisp'));
      setSiteName(t('settings.appearance.siteNameDefault'));
      setSiteId('site');
      setSiteTheme(null);
      setConfirmReset(null);
      toast({ text: t('settings.appearance.siteReset') });
    } catch (e) {
      setError(t('settings.appearance.siteResetFailed', { error: themeError(e) }));
      setConfirmReset(null);
    } finally {
      setSaving(null);
    }
  };
  const exportJson = () => {
    const v = validateTheme(siteTemplate());
    if (!v.ok) {
      setError(t('settings.appearance.exportInvalid', { errors: themeErrors(v.errors) }));
      return;
    }
    const blob = new Blob([serializeTheme(v.value) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${v.value.id}.theme.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importJson = async (file: File) => {
    setImportErrors(null);
    setError(null);
    const text = await file.text();
    // 最常见的两种失败（太大、不是 JSON）没有字段路径，英文界面单独说明
    if (lang !== 'zh') {
      if (new Blob([text]).size > 16 * 1024) return setImportErrors([{ path: '', message: t('settings.theme.tooLarge') }]);
      try {
        JSON.parse(text);
      } catch {
        return setImportErrors([{ path: '', message: t('settings.theme.notJson') }]);
      }
    }
    const r = parseTheme(text);
    if (!r.ok) {
      setImportErrors(r.errors);
      return;
    }
    setDraft({ ...r.value });
    setSiteName(r.value.name);
    setSiteId(r.value.id);
    toast({ text: t('settings.appearance.imported', { name: r.value.name }) });
  };

  const accentChoice = lightAccentOverride ? (SWATCHES.find((s) => s.color === lightAccentOverride)?.color ?? 'custom') : 'preset';
  useEffect(() => {
    setCustomText(lightAccentOverride ?? resolved.colors.light.accent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightAccentOverride]);

  return (
    <section className="settings-section" aria-labelledby="appearance-h">
      <div className="section-head">
        <h2 id="appearance-h">{t(admin ? 'site.design' : 'settings.tab.appearance')}</h2>
        <p className="muted">{admin ? t('site.description') : site ? t('settings.appearance.descWithSite', { name: site.name }) : t('settings.appearance.desc')}</p>
      </div>
      <div className="appearance">
        <div className="appearance-form">
          {!admin && <div className="set-block">
            <Row label={t('lang.label')} hint={isShell() ? t('lang.hintShell') : t('lang.hint')}>
              <LangSwitch />
            </Row>
          </div>}

          <div className="set-block">
            <h3 className="set-h">{t('settings.appearance.preset')}</h3>
            <div className="preset-grid" role="radiogroup" aria-label={t('settings.appearance.preset')}>
              {PRESET_ORDER.map((b) => {
                const th = resolveTheme({ site: admin ? null : site, personal: blank(b) });
                const on = draft.base === b;
                return (
                  <button
                    key={b}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    className={`preset-card ${on ? 'is-on' : ''}`}
                    onClick={() => update(() => blank(b))}
                  >
                    <PresetThumb t={th} mode={scheme} />
                    <span className="preset-name">
                      {PRESET_NAME[b]}
                      {site?.base === b && <span className="chip chip-sm">{t('settings.appearance.siteDefault')}</span>}
                      {on && <Check size={15} aria-hidden className="preset-check" />}
                    </span>
                    <span className="preset-note">{PRESET_NOTE[b]}</span>
                  </button>
                );
              })}
            </div>
            <p className="hint">{t('settings.appearance.presetHint')}</p>
          </div>

          <div className="set-block">
            {!admin && <Row label={t('settings.appearance.colorMode')} hint={t('settings.appearance.colorModeHint')}>
              <Segmented<ColorModePref>
                label={t('settings.appearance.colorMode')}
                value={mode}
                onChange={(m) => {
                  setColorMode(m);
                  setPreviewMode(null);
                }}
                options={[
                  { value: 'system', label: t('settings.mode.system'), icon: <Monitor size={15} aria-hidden /> },
                  { value: 'light', label: MODE_NAME.light, icon: <Sun size={15} aria-hidden /> },
                  { value: 'dark', label: MODE_NAME.dark, icon: <Moon size={15} aria-hidden /> },
                ]}
              />
            </Row>}

            <Row label={t('settings.appearance.accent')} hint={t('settings.appearance.accentHint')}>
              <div className="swatches" role="radiogroup" aria-label={t('settings.appearance.accent')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={accentChoice === 'preset'}
                  className={`swatch swatch-preset ${accentChoice === 'preset' ? 'is-on' : ''}`}
                  style={{ '--sw': resolveTheme({ site: admin ? null : site, personal: blank(draft.base) }).colors.light.accent } as CSSProperties}
                  onClick={() => setAccent(null)}
                  title={t('settings.appearance.followPreset')}
                  aria-label={t('settings.appearance.followPreset')}
                >
                  <span />
                </button>
                {SWATCHES.map((s) => (
                  <button
                    key={s.color}
                    type="button"
                    role="radio"
                    aria-checked={accentChoice === s.color}
                    className={`swatch ${accentChoice === s.color ? 'is-on' : ''}`}
                    style={{ '--sw': s.color } as CSSProperties}
                    onClick={() => setAccent(s.color)}
                    title={s.name}
                    aria-label={s.name}
                  >
                    <span />
                  </button>
                ))}
              </div>
              <div className="custom-color">
                <label className="color-well" title={t('settings.appearance.pickColor')}>
                  <span className="sr-only">{t('settings.appearance.customAccent')}</span>
                  <input
                    type="color"
                    value={HEX.test(customText) ? customText.toLowerCase() : resolved.colors.light.accent}
                    onChange={(e) => {
                      setCustomText(e.target.value);
                      setAccent(e.target.value);
                    }}
                  />
                </label>
                <input
                  className={`input input-sm mono ${customText && !HEX.test(customText) ? 'is-invalid' : ''}`}
                  aria-label={t('settings.appearance.customHex')}
                  value={customText}
                  maxLength={7}
                  spellCheck={false}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setCustomText(v);
                    if (HEX.test(v)) setAccent(v);
                  }}
                />
                {accentChoice === 'custom' && <span className="chip chip-sm">{t('settings.appearance.custom')}</span>}
              </div>
              {customText && !HEX.test(customText) && <p className="field-error">{t('settings.appearance.hexInvalid')}</p>}
            </Row>

            <Row label={t('settings.appearance.font')} hint={ty.reading_font === 'serif' ? t('settings.appearance.serifHint') : undefined}>
              <Segmented
                label={t('settings.appearance.font')}
                value={ty.reading_font}
                onChange={(v) => setTypo('reading_font', v)}
                options={[
                  { value: 'sans', label: t('settings.appearance.sans') },
                  { value: 'serif', label: t('settings.appearance.serif') },
                ]}
              />
            </Row>
            <Row label={t('settings.appearance.size')} htmlFor="set-size">
              <Range id="set-size" min={14} max={20} step={1} value={ty.reading_size} format={(v) => `${v}px`} onChange={(v) => setTypo('reading_size', v)} />
            </Row>
            <Row label={t('settings.appearance.lineHeight')} htmlFor="set-lh">
              <Range id="set-lh" min={1.5} max={2} step={0.05} value={ty.reading_line_height} format={(v) => v.toFixed(2)} onChange={(v) => setTypo('reading_line_height', Math.round(v * 100) / 100)} />
            </Row>
            <Row label={t('settings.appearance.width')} htmlFor="set-width" hint={t('settings.appearance.widthHint', { count: perLine(ty.reading_width, ty.reading_size) })}>
              <Range id="set-width" min={560} max={860} step={20} value={ty.reading_width} format={(v) => `${v}px`} onChange={(v) => setTypo('reading_width', v)} />
            </Row>
            <Row label={t('settings.appearance.radius')}>
              <Segmented<Radius>
                label={t('settings.appearance.radius')}
                value={resolved.radius}
                onChange={(v) => update((d) => ({ ...d, shape: { radius: v } }))}
                options={[
                  { value: 'sharp', label: t('settings.appearance.radiusSharp') },
                  { value: 'default', label: t('settings.appearance.radiusDefault') },
                  { value: 'round', label: t('settings.appearance.radiusRound') },
                ]}
              />
            </Row>
            <Row label={t('settings.appearance.density')} hint={t('settings.appearance.densityHint')}>
              <Segmented<Density>
                label={t('settings.appearance.density')}
                value={resolved.density}
                onChange={(v) => update((d) => ({ ...d, density: v }))}
                options={[
                  { value: 'compact', label: t('settings.appearance.compact') },
                  { value: 'comfortable', label: t('settings.appearance.comfortable') },
                ]}
              />
            </Row>
          </div>

          <ContrastPanel errors={errors} warns={warns} total={checks.length} />

          {error && (
            <div className="banner banner-error" role="alert">
              <AlertCircle size={16} aria-hidden />
              <span className="banner-text">{error}</span>
            </div>
          )}

          {!admin && <div className="set-actions">
            <button className="btn btn-primary" onClick={() => void savePrefs()} disabled={!!errors.length || !dirty} aria-disabled={!!saving}>
              {saving === 'prefs' && <span className="spinner spinner-xs" aria-hidden />}
              {saving === 'prefs' ? t('common.saving') : t('settings.appearance.savePrefs')}
            </button>
            <button className="btn" onClick={() => setConfirmReset('prefs')} disabled={!personal && !dirty}>
              <RotateCcw size={15} aria-hidden />
              {t('settings.appearance.reset')}
            </button>
            <span className="set-status" aria-live="polite">
              {errors.length
                ? t('settings.appearance.status.contrast')
                : dirty
                  ? t('settings.appearance.status.dirty')
                  : personal
                    ? t('settings.appearance.status.saved')
                    : site
                      ? t('settings.appearance.status.site')
                      : t('settings.appearance.status.default')}
            </span>
          </div>}

          {admin && (
            <div className="set-block admin-block">
              <h3 className="set-h">{t('settings.appearance.siteDefault')}</h3>
              <p className="hint">{t('settings.appearance.siteHint')}</p>
              <details><summary>{t('site.template')}</summary><div className="admin-fields">
                <label className="field">
                  <span className="field-label">{t('settings.appearance.templateName')}</span>
                  <input className="input" value={siteName} maxLength={40} onChange={(e) => setSiteName(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">{t('settings.appearance.templateId')}</span>
                  <input className="input mono" value={siteId} maxLength={40} spellCheck={false} onChange={(e) => setSiteId(e.target.value)} aria-describedby="site-id-hint" />
                  <span className="hint" id="site-id-hint">
                    {t('settings.appearance.templateIdHint')}
                  </span>
                </label>
              </div></details>
              <div className="set-actions">
                <button className="btn btn-primary" onClick={() => void saveSite()} disabled={!!errors.length} aria-disabled={!!saving}>
                  {saving === 'site' && <span className="spinner spinner-xs" aria-hidden />}
                  {t('settings.appearance.setSite')}
                </button>
                <button className="btn" onClick={() => setConfirmReset('site')} disabled={!site}>
                  <RotateCcw size={15} aria-hidden />
                  {t('settings.appearance.resetSite')}
                </button>
                <span className="set-spacer" />
                <button className="btn btn-ghost" onClick={exportJson}>
                  <FileDown size={15} aria-hidden />
                  {t('settings.appearance.export')}
                </button>
                <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}>
                  <FileUp size={15} aria-hidden />
                  {t('settings.appearance.import')}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void importJson(f);
                  }}
                />
              </div>
              {importErrors && (
                <div className="banner banner-error" role="alert">
                  <AlertCircle size={16} aria-hidden />
                  <div className="banner-text">
                    <strong>{t('settings.appearance.importFailed')}</strong>
                    <ul className="error-list">
                      {importErrors.slice(0, 8).map((e, i) => (
                        <li key={i}>
                          {e.path && <code>{e.path}</code>} {lang === 'zh' || !e.path ? e.message : t('settings.theme.fieldInvalid')}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button className="icon-btn icon-btn-sm" aria-label={t('common.close')} onClick={() => setImportErrors(null)}>
                    <X size={15} />
                  </button>
                </div>
              )}
            </div>
          )}
          {!admin && (
            <p className="hint admin-note">
              <Info size={14} aria-hidden />
              {t('settings.appearance.adminNote')}
            </p>
          )}
        </div>

        <aside className="appearance-preview" aria-label={t('settings.preview.label')}>
          <div className="preview-head">
            <span>{t('settings.preview.title')}</span>
            <Segmented<ColorMode>
              label={t('settings.preview.mode')}
              value={pv}
              onChange={setPreviewMode}
              options={[
                { value: 'light', label: MODE_NAME.light },
                { value: 'dark', label: MODE_NAME.dark },
              ]}
            />
          </div>
          <ScopedTheme t={resolved} mode={pv} className="preview-frame">
            <SampleDoc />
          </ScopedTheme>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmReset === 'prefs'}
        title={t('settings.appearance.resetTitle')}
        message={site ? t('settings.appearance.resetMessageSite', { name: site.name }) : t('settings.appearance.resetMessage', { name: PRESET_NAME.crisp })}
        confirmLabel={t('settings.appearance.reset')}
        busy={saving === 'reset'}
        onConfirm={() => void resetPrefs()}
        onClose={() => setConfirmReset(null)}
      />
      <ConfirmDialog
        open={confirmReset === 'site'}
        title={t('settings.appearance.resetSiteTitle')}
        message={t('settings.appearance.resetSiteMessage', { name: PRESET_NAME.crisp })}
        confirmLabel={t('settings.appearance.resetSite')}
        danger
        busy={saving === 'site-reset'}
        onConfirm={() => void resetSite()}
        onClose={() => setConfirmReset(null)}
      />
    </section>
  );
}

function Range({ id, min, max, step, value, onChange, format }: { id: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void; format: (v: number) => string }) {
  return (
    <div className="range">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ '--p': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        aria-valuetext={format(value)}
      />
      <output htmlFor={id} className="num">
        {format(value)}
      </output>
    </div>
  );
}

function ContrastPanel({ errors, warns, total }: { errors: ContrastCheck[]; warns: ContrastCheck[]; total: number }) {
  if (!errors.length && !warns.length)
    return (
      <p className="contrast-ok" role="status">
        <Check size={15} aria-hidden />
        {t('settings.contrast.allPass', { count: total })}
      </p>
    );
  return (
    <div className={`contrast-panel ${errors.length ? 'has-error' : ''}`} role={errors.length ? 'alert' : 'status'}>
      {errors.length > 0 && (
        <>
          <p className="contrast-h">
            <AlertCircle size={16} aria-hidden />
            {t('settings.contrast.errorTitle')}
          </p>
          <p className="hint">{t('settings.contrast.errorHint')}</p>
          <ul>
            {errors.map((c) => (
              <li key={c.mode + c.label}>
                <Swatch fg={c.fgColor} bg={c.bgColor} />
                {t('settings.contrast.error', { mode: MODE_NAME[c.mode], pair: pairLabel(c), ratio: c.ratio.toFixed(2), min: c.min })}
              </li>
            ))}
          </ul>
        </>
      )}
      {warns.length > 0 && (
        <>
          <p className="contrast-h contrast-warn">
            <TriangleAlert size={16} aria-hidden />
            {t('settings.contrast.warnTitle')}
          </p>
          <ul>
            {warns.map((c) => (
              <li key={c.mode + c.label}>
                <Swatch fg={c.fgColor} bg={c.bgColor} />
                {t('settings.contrast.warn', { mode: MODE_NAME[c.mode], pair: pairLabel(c), ratio: c.ratio.toFixed(2) })}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Swatch({ fg, bg }: { fg: string; bg: string }) {
  return (
    <span className="ratio-swatch" style={{ background: bg, color: fg }} aria-hidden>
      {t('settings.contrast.swatchGlyph')}
    </span>
  );
}

/** themeVars 的普通属性（color-scheme）转成 React 的驼峰写法，自定义属性原样保留。 */
const toStyle = (vars: Record<string, string>) =>
  Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.startsWith('--') ? k : k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), v])) as CSSProperties;

/** 局部套用一套主题变量（预设卡片、示例预览），不影响全局。 */
export function ScopedTheme({ t: th, mode, className, children }: { t: ResolvedTheme; mode: ColorMode; className?: string; children: ReactNode }) {
  return (
    <div className={`scoped-theme ${className ?? ''}`} data-scheme={mode} data-base={th.base} style={toStyle(themeVars(th, mode))}>
      {children}
    </div>
  );
}

function PresetThumb({ t: th, mode }: { t: ResolvedTheme; mode: ColorMode }) {
  return (
    <ScopedTheme t={th} mode={mode} className="thumb">
      <span className="thumb-side">
        <i className="thumb-logo" />
        <i className="thumb-line" />
        <i className="thumb-line is-on" />
        <i className="thumb-line" />
      </span>
      <span className="thumb-main">
        <i className="thumb-title" />
        <i className="thumb-text" />
        <i className="thumb-text" style={{ width: '82%' }} />
        <i className="thumb-text" style={{ width: '64%' }} />
        <i className="thumb-btn" />
      </span>
    </ScopedTheme>
  );
}

/** 示例文档：与正文相同的类名，预览里能看到字体、版心、代码块、表格和强调色的真实效果。 */
function SampleDoc() {
  return (
    <div className="sample">
      <div className="sample-bar">
        <span className="crumb">
          {t('settings.sample.folder')} <span aria-hidden>›</span> <b>{t('settings.sample.title')}</b>
        </span>
        <span className="save-state save-saved">
          <Check size={13} aria-hidden />
          {t('common.saved')}
        </span>
        <span className="btn btn-primary btn-small" aria-hidden>
          {t('settings.sample.move')}
        </span>
      </div>
      <div className="sample-body">
        <h1 className="sample-title">{t('settings.sample.title')}</h1>
        <div className="note-meta">
          <span>{t('settings.sample.updated', { time: '14:32' })}</span>
          <span className="num">{t('settings.sample.words', { n: fmtNumber(2316) })}</span>
          <span className="chip chip-accent">kv-cache</span>
          <span className="chip chip-accent">{t('settings.sample.tag')}</span>
        </div>
        <div className="prose">
          <h2>{t('settings.sample.h2')}</h2>
          <p>{rich('settings.sample.p1', { mark: <mark>{t('settings.sample.p1Mark')}</mark> })}</p>
          <div className="codeblock">
            <div className="code-h">
              <span className="code-lang">Python</span>
              <span className="code-copy">
                <Copy size={13} aria-hidden />
                {t('common.copy')}
              </span>
            </div>
            <pre>
              <code>
                <span className="hljs-keyword">def</span> kv_bytes(layers, heads, dim):{'\n'}
                {'    '}
                <span className="hljs-keyword">return</span> <span className="hljs-number">2</span> * layers * heads * dim{'  '}
                <span className="hljs-comment"># FP16</span>
              </code>
            </pre>
          </div>
          <div className="tableWrapper">
            <table>
              <thead>
                <tr>
                  <th>{t('settings.sample.model')}</th>
                  <th>{t('settings.sample.perToken')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Llama-3-8B</td>
                  <td className="num">128 KB</td>
                </tr>
                <tr>
                  <td>Qwen2.5-7B</td>
                  <td className="num">56 KB</td>
                </tr>
              </tbody>
            </table>
          </div>
          <blockquote>
            <p>{t('settings.sample.quote')}</p>
          </blockquote>
          <p>
            {rich('settings.sample.further', {
              link: (
                <a href="#/settings" onClick={(e) => e.preventDefault()}>
                  {t('settings.sample.furtherLink')}
                </a>
              ),
            })}
          </p>
        </div>
      </div>
    </div>
  );
}

function AboutSection() {
  const base = getBaseUrl();
  return (
    <section className="settings-section" aria-labelledby="about-h">
      <div className="section-head">
        <h2 id="about-h">{t('settings.tab.about')}</h2>
      </div>
      <div className="set-block">
        <Row label={t('settings.about.version')}>
          <span className="num">{__APP_VERSION__}</span>
        </Row>
        <Row label={t('settings.about.server')} hint={t('settings.about.serverHint')}>
          <div className="server-line">
            <code className="mono-break">{base}</code>
            <CopyButton text={base} className="icon-btn icon-btn-sm" label="" copiedLabel="" ariaLabel={t('settings.about.copyServer')} />
          </div>
        </Row>
        <Row label={t('settings.tab.clients')} hint={inShell() ? t('settings.about.clientsHintShell') : t('settings.about.clientsHint')}>
          <a className="btn" href="#/settings/clients">
            <Smartphone size={15} aria-hidden />
            {inShell() ? t('settings.clients.shell.check') : t('settings.about.getApps')}
          </a>
        </Row>
      </div>
    </section>
  );
}
