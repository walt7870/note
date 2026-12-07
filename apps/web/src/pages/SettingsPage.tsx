import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertCircle, Check, Copy, FileDown, FileUp, Info, KeyRound, Monitor, Moon, Palette, RotateCcw, ShieldCheck, Smartphone, Sun, TriangleAlert, UserRound, X,
} from 'lucide-react';
import {
  checkContrast, contrastWarnings, explain, MODE_LABEL, parseTheme, PRESET_NOTES, PRESET_ORDER, PRESETS, resolveTheme, serializeTheme, themeVars,
  validateTheme, type Base, type ColorMode, type Density, type Radius, type ResolvedTheme, type Theme, type ThemeError,
} from '@note/theme';
import { api, ApiError, errorMessage } from '../api/client';
import { ConfirmDialog } from '../components/Dialog';
import { PaneHeader } from '../components/Split';
import { CopyButton, Row, Segmented } from './settings/parts';
import { AccountSection } from './settings/AccountSection';
import { AdminSection } from './settings/AdminSection';
import { TokensSection } from './settings/TokensSection';
import { useToast } from '../components/Toast';
import type { Route } from '../lib/router';
import { getBaseUrl, isAdmin } from '../lib/settings';
import { setColorMode, setPersonalTheme, setSiteTheme, useTheme, type ColorModePref } from '../lib/theme';
import { inShell } from '../lib/update';

// 「客户端」分区带二维码库，单独分包，打开这个分区时才加载
const ClientsSection = lazy(() => import('./settings/ClientsSection').then((m) => ({ default: m.ClientsSection })));

const PERSONAL_ID = 'personal';
const PERSONAL_NAME = '我的偏好';

/** 强调色色板：只给浅色值，深色由浅色推导（也可在下方单独设置）。 */
const SWATCHES: { name: string; color: string }[] = [
  { name: '青绿', color: '#0b7363' },
  { name: '黛蓝', color: '#2f5d8a' },
  { name: '靛青', color: '#4f46b8' },
  { name: '森绿', color: '#2f7a3d' },
  { name: '砖红', color: '#b4442c' },
  { name: '玫红', color: '#b8336a' },
  { name: '琥珀', color: '#f2b13c' },
  { name: '石墨', color: '#3d4450' },
];

const HEX = /^#[0-9a-fA-F]{6}$/;

function themeError(e: unknown): string {
  if (e instanceof ApiError && e.status === 413) return '主题模板不能超过 16 KB';
  if (e instanceof ApiError && e.status === 403) return '当前登录没有管理员权限。如果你是管理员，退出后重新登录再试';
  if (e instanceof ApiError && e.status === 404) return '服务器暂不支持主题模板，请升级服务端';
  return errorMessage(e);
}

const blank = (base: Base): Theme => ({ schema: 1, id: PERSONAL_ID, name: PERSONAL_NAME, base });

/** 去掉空对象，便于比较和保存。 */
function tidy(t: Theme): Theme {
  const r = validateTheme(t);
  return r.ok ? r.value : t;
}
const same = (a: Theme | null, b: Theme | null) => JSON.stringify(a && tidy(a)) === JSON.stringify(b && tidy(b));

type Tab = 'account' | 'appearance' | 'tokens' | 'admin' | 'clients' | 'about';
const TABS: { key: Tab; label: string; icon: ReactNode; admin?: boolean }[] = [
  { key: 'account', label: '账号', icon: <UserRound size={16} aria-hidden /> },
  { key: 'appearance', label: '外观', icon: <Palette size={16} aria-hidden /> },
  { key: 'tokens', label: 'API 令牌', icon: <KeyRound size={16} aria-hidden /> },
  { key: 'admin', label: '管理', icon: <ShieldCheck size={16} aria-hidden />, admin: true },
  { key: 'clients', label: '客户端', icon: <Smartphone size={16} aria-hidden /> },
  { key: 'about', label: '关于', icon: <Info size={16} aria-hidden /> },
];

/** 设置：#/settings/<分区>，桌面左侧分区导航，手机顶部横向分段。 */
export function SettingsPage({ route, onLogout }: { route: Route; onLogout: () => void }) {
  const admin = isAdmin();
  const tabs = TABS.filter((t) => !t.admin || admin);
  const want = route.parts[1] as Tab | undefined;
  const tab: Tab = tabs.some((t) => t.key === want) ? want! : 'account';
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.closest('.single-page')?.scrollTo({ top: 0 });
  }, [tab]);
  return (
    <div className="single-page settings-page">
      <div className="page-wrap page-wide" ref={ref}>
        <PaneHeader title="设置" />
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="设置分区">
            {tabs.map((t) => (
              <a key={t.key} className={`settings-tab ${tab === t.key ? 'is-on' : ''}`} href={`#/settings/${t.key}`} aria-current={tab === t.key ? 'page' : undefined}>
                {t.icon}
                {t.label}
              </a>
            ))}
          </nav>
          <div className="settings-body">
            {tab === 'account' && <AccountSection onLogout={onLogout} />}
            {tab === 'appearance' && <AppearanceSection />}
            {tab === 'tokens' && <TokensSection />}
            {tab === 'admin' && admin && <AdminSection />}
            {tab === 'clients' && (
              <Suspense
                fallback={
                  <div className="client-loading" aria-busy="true" aria-label="正在加载">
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

function AppearanceSection() {
  const toast = useToast();
  const { site, personal, mode, scheme } = useTheme();
  const admin = isAdmin();
  const startDraft = () => personal ?? blank(site?.base ?? 'crisp');
  const [draft, setDraft] = useState<Theme>(startDraft);
  const [saving, setSaving] = useState<null | 'prefs' | 'reset' | 'site' | 'site-reset'>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState<null | 'prefs' | 'site'>(null);
  const [previewMode, setPreviewMode] = useState<ColorMode | null>(null);
  const [importErrors, setImportErrors] = useState<ThemeError[] | null>(null);
  const [siteName, setSiteName] = useState(site?.name ?? '站点外观');
  const [siteId, setSiteId] = useState(site?.id ?? 'site');
  const [customText, setCustomText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  // 个人模板从服务端到达或被清除时，如果没有未保存的修改，同步到草稿
  const lastPersonal = useRef(personal);
  useEffect(() => {
    if (!same(lastPersonal.current, personal)) {
      setDraft((d) => (same(d, lastPersonal.current ?? blank(d.base)) ? personal ?? blank(site?.base ?? 'crisp') : d));
      lastPersonal.current = personal;
    }
  }, [personal, site?.base]);
  useEffect(() => {
    if (site) {
      setSiteName(site.name);
      setSiteId(site.id);
    }
  }, [site]);

  const resolved = useMemo(() => {
    try {
      return resolveTheme({ site, personal: draft });
    } catch {
      return resolveTheme({ site });
    }
  }, [site, draft]);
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
      toast({ text: '已保存到你的账号，换设备登录后同样生效' });
    } catch (e) {
      setError('保存失败：' + themeError(e) + '。当前设置仍保留在本页，可重试。');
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
      toast({ text: site ? '已恢复为站点默认外观' : '已恢复为默认外观' });
    } catch (e) {
      setError('恢复失败：' + themeError(e));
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
    const s = site && site.base === draft.base ? site : null;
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
    const t = siteTemplate();
    const v = validateTheme(t);
    if (!v.ok) {
      setError(v.errors.map((e) => e.message).join('；'));
      return;
    }
    setSaving('site');
    setError(null);
    try {
      const saved = await api.putSiteTheme(v.value);
      setSiteTheme(saved);
      toast({ text: `已设为站点默认「${saved.name}」，所有用户和登录页都会使用` });
    } catch (e) {
      setError('设为站点默认失败：' + themeError(e));
    } finally {
      setSaving(null);
    }
  };
  const resetSite = async () => {
    setSaving('site-reset');
    setError(null);
    try {
      await api.deleteSiteTheme();
      setSiteTheme(null);
      setConfirmReset(null);
      toast({ text: '站点已恢复为内置默认外观' });
    } catch (e) {
      setError('恢复站点默认失败：' + themeError(e));
      setConfirmReset(null);
    } finally {
      setSaving(null);
    }
  };
  const exportJson = () => {
    const t = siteTemplate();
    const v = validateTheme(t);
    if (!v.ok) {
      setError('导出前请先填写有效的模板名称和标识：' + v.errors.map((e) => e.message).join('；'));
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
    const r = parseTheme(text);
    if (!r.ok) {
      setImportErrors(r.errors);
      return;
    }
    setDraft({ ...r.value });
    setSiteName(r.value.name);
    setSiteId(r.value.id);
    toast({ text: `已载入「${r.value.name}」，检查预览后再保存或设为站点默认` });
  };

  const accentChoice = lightAccentOverride ? (SWATCHES.find((s) => s.color === lightAccentOverride)?.color ?? 'custom') : 'preset';
  useEffect(() => {
    setCustomText(lightAccentOverride ?? resolved.colors.light.accent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightAccentOverride]);

  return (
    <section className="settings-section" aria-labelledby="appearance-h">
      <div className="section-head">
        <h2 id="appearance-h">外观</h2>
        <p className="muted">
          {site ? `站点默认为「${site.name}」。` : ''}
          这里的设置保存在你的账号里，换设备登录后同样生效，不影响其他用户；明暗模式只对本设备生效。
        </p>
      </div>
      <div className="appearance">
        <div className="appearance-form">
          <div className="set-block">
            <h3 className="set-h">预设</h3>
            <div className="preset-grid" role="radiogroup" aria-label="预设">
              {PRESET_ORDER.map((b) => {
                const t = resolveTheme({ site, personal: blank(b) });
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
                    <PresetThumb t={t} mode={scheme} />
                    <span className="preset-name">
                      {PRESETS[b].name}
                      {site?.base === b && <span className="chip chip-sm">站点默认</span>}
                      {on && <Check size={15} aria-hidden className="preset-check" />}
                    </span>
                    <span className="preset-note">{PRESET_NOTES[b]}</span>
                  </button>
                );
              })}
            </div>
            <p className="hint">切换预设会使用该预设的全部默认值。</p>
          </div>

          <div className="set-block">
            <Row label="明暗模式" hint="只对本设备生效，立即生效。">
              <Segmented<ColorModePref>
                label="明暗模式"
                value={mode}
                onChange={(m) => {
                  setColorMode(m);
                  setPreviewMode(null);
                }}
                options={[
                  { value: 'system', label: '跟随系统', icon: <Monitor size={15} aria-hidden /> },
                  { value: 'light', label: '浅色', icon: <Sun size={15} aria-hidden /> },
                  { value: 'dark', label: '深色', icon: <Moon size={15} aria-hidden /> },
                ]}
              />
            </Row>

            <Row label="强调色" hint="按钮、选中项和链接使用。深色模式自动配一档更亮的同色。">
              <div className="swatches" role="radiogroup" aria-label="强调色">
                <button
                  type="button"
                  role="radio"
                  aria-checked={accentChoice === 'preset'}
                  className={`swatch swatch-preset ${accentChoice === 'preset' ? 'is-on' : ''}`}
                  style={{ '--sw': resolveTheme({ site, personal: blank(draft.base) }).colors.light.accent } as CSSProperties}
                  onClick={() => setAccent(null)}
                  title="跟随预设"
                  aria-label="跟随预设"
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
                <label className="color-well" title="选择自定义颜色">
                  <span className="sr-only">自定义强调色</span>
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
                  aria-label="自定义色值（#rrggbb）"
                  value={customText}
                  maxLength={7}
                  spellCheck={false}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    setCustomText(v);
                    if (HEX.test(v)) setAccent(v);
                  }}
                />
                {accentChoice === 'custom' && <span className="chip chip-sm">自定义</span>}
              </div>
              {customText && !HEX.test(customText) && <p className="field-error">请输入 #rrggbb 格式的颜色，例如 #0b7363</p>}
            </Row>

            <Row label="阅读字体" hint={ty.reading_font === 'serif' ? '宋体在部分 Windows 与安卓设备上会回退为系统字体。' : undefined}>
              <Segmented
                label="阅读字体"
                value={ty.reading_font}
                onChange={(v) => setTypo('reading_font', v)}
                options={[
                  { value: 'sans', label: '黑体' },
                  { value: 'serif', label: '宋体' },
                ]}
              />
            </Row>
            <Row label="正文字号" htmlFor="set-size">
              <Range id="set-size" min={14} max={20} step={1} value={ty.reading_size} format={(v) => `${v}px`} onChange={(v) => setTypo('reading_size', v)} />
            </Row>
            <Row label="行高" htmlFor="set-lh">
              <Range id="set-lh" min={1.5} max={2} step={0.05} value={ty.reading_line_height} format={(v) => v.toFixed(2)} onChange={(v) => setTypo('reading_line_height', Math.round(v * 100) / 100)} />
            </Row>
            <Row label="版心宽度" htmlFor="set-width" hint={`约 ${Math.round(ty.reading_width / ty.reading_size)} 字一行`}>
              <Range id="set-width" min={560} max={860} step={20} value={ty.reading_width} format={(v) => `${v}px`} onChange={(v) => setTypo('reading_width', v)} />
            </Row>
            <Row label="圆角">
              <Segmented<Radius>
                label="圆角"
                value={resolved.radius}
                onChange={(v) => update((d) => ({ ...d, shape: { radius: v } }))}
                options={[
                  { value: 'sharp', label: '方正' },
                  { value: 'default', label: '适中' },
                  { value: 'round', label: '圆润' },
                ]}
              />
            </Row>
            <Row label="密度" hint="触屏设备上按钮和行高至少 44px，不受此项影响。">
              <Segmented<Density>
                label="密度"
                value={resolved.density}
                onChange={(v) => update((d) => ({ ...d, density: v }))}
                options={[
                  { value: 'compact', label: '紧凑' },
                  { value: 'comfortable', label: '舒适' },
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

          <div className="set-actions">
            <button className="btn btn-primary" onClick={() => void savePrefs()} disabled={!!errors.length || !dirty} aria-disabled={!!saving}>
              {saving === 'prefs' && <span className="spinner spinner-xs" aria-hidden />}
              {saving === 'prefs' ? '正在保存…' : '保存为我的偏好'}
            </button>
            <button className="btn" onClick={() => setConfirmReset('prefs')} disabled={!personal && !dirty}>
              <RotateCcw size={15} aria-hidden />
              恢复默认
            </button>
            <span className="set-status" aria-live="polite">
              {errors.length ? '对比度不达标，不能保存' : dirty ? '有未保存的修改' : personal ? '已是你保存的偏好' : site ? '正在使用站点默认外观' : '正在使用默认外观'}
            </span>
          </div>

          {admin && (
            <div className="set-block admin-block">
              <h3 className="set-h">站点默认</h3>
              <p className="hint">管理员可以把当前设置设为整个站点的默认外观，所有用户和登录页都会使用；用户保存的个人偏好仍然优先。</p>
              <div className="admin-fields">
                <label className="field">
                  <span className="field-label">模板名称</span>
                  <input className="input" value={siteName} maxLength={40} onChange={(e) => setSiteName(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">模板标识</span>
                  <input className="input mono" value={siteId} maxLength={40} spellCheck={false} onChange={(e) => setSiteId(e.target.value)} aria-describedby="site-id-hint" />
                  <span className="hint" id="site-id-hint">
                    小写字母、数字、连字符
                  </span>
                </label>
              </div>
              <div className="set-actions">
                <button className="btn btn-primary" onClick={() => void saveSite()} disabled={!!errors.length} aria-disabled={!!saving}>
                  {saving === 'site' && <span className="spinner spinner-xs" aria-hidden />}
                  设为站点默认
                </button>
                <button className="btn" onClick={() => setConfirmReset('site')} disabled={!site}>
                  <RotateCcw size={15} aria-hidden />
                  恢复站点默认
                </button>
                <span className="set-spacer" />
                <button className="btn btn-ghost" onClick={exportJson}>
                  <FileDown size={15} aria-hidden />
                  导出模板 JSON
                </button>
                <button className="btn btn-ghost" onClick={() => fileRef.current?.click()}>
                  <FileUp size={15} aria-hidden />
                  导入模板 JSON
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
                    <strong>模板没有导入：</strong>
                    <ul className="error-list">
                      {importErrors.slice(0, 8).map((e, i) => (
                        <li key={i}>
                          {e.path && <code>{e.path}</code>} {e.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button className="icon-btn icon-btn-sm" aria-label="关闭" onClick={() => setImportErrors(null)}>
                    <X size={15} />
                  </button>
                </div>
              )}
            </div>
          )}
          {!admin && (
            <p className="hint admin-note">
              <Info size={14} aria-hidden />
              站点默认外观（登录页和所有用户的默认样式）由管理员设置。
            </p>
          )}
        </div>

        <aside className="appearance-preview" aria-label="示例文档预览">
          <div className="preview-head">
            <span>预览</span>
            <Segmented<ColorMode>
              label="预览明暗"
              value={pv}
              onChange={setPreviewMode}
              options={[
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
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
        title="恢复默认外观？"
        message={site ? `将清除你保存的偏好，改用站点默认「${site.name}」。` : '将清除你保存的偏好，改用内置的「清爽」外观。'}
        confirmLabel="恢复默认"
        busy={saving === 'reset'}
        onConfirm={() => void resetPrefs()}
        onClose={() => setConfirmReset(null)}
      />
      <ConfirmDialog
        open={confirmReset === 'site'}
        title="恢复站点默认？"
        message="站点模板将被删除，所有用户和登录页改用内置的「清爽」外观。用户各自保存的偏好不受影响。"
        confirmLabel="恢复站点默认"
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

function ContrastPanel({ errors, warns, total }: { errors: ReturnType<typeof checkContrast>; warns: ReturnType<typeof checkContrast>; total: number }) {
  if (!errors.length && !warns.length)
    return (
      <p className="contrast-ok" role="status">
        <Check size={15} aria-hidden />
        浅色、深色共 {total} 项对比度检查全部达标。
      </p>
    );
  return (
    <div className={`contrast-panel ${errors.length ? 'has-error' : ''}`} role={errors.length ? 'alert' : 'status'}>
      {errors.length > 0 && (
        <>
          <p className="contrast-h">
            <AlertCircle size={16} aria-hidden />
            颜色对比度不足，不能保存
          </p>
          <p className="hint">文字至少需要 4.5:1 才能在强光下和低视力时看清；强调色太接近背景时按钮和选中项会看不出来。换一个更深（浅色模式）或更亮（深色模式）的颜色再试。</p>
          <ul>
            {errors.map((c) => (
              <li key={c.mode + c.label}>
                <Swatch fg={c.fgColor} bg={c.bgColor} />
                {explain(c)}
              </li>
            ))}
          </ul>
        </>
      )}
      {warns.length > 0 && (
        <>
          <p className="contrast-h contrast-warn">
            <TriangleAlert size={16} aria-hidden />
            提示（不影响保存）
          </p>
          <ul>
            {warns.map((c) => (
              <li key={c.mode + c.label}>
                <Swatch fg={c.fgColor} bg={c.bgColor} />
                {MODE_LABEL[c.mode]}：{c.label} {c.ratio.toFixed(2)}:1。按钮靠文字识别，焦点环会改用更深的强调文字色。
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
      字
    </span>
  );
}

/** themeVars 的普通属性（color-scheme）转成 React 的驼峰写法，自定义属性原样保留。 */
const toStyle = (vars: Record<string, string>) =>
  Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.startsWith('--') ? k : k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), v])) as CSSProperties;

/** 局部套用一套主题变量（预设卡片、示例预览），不影响全局。 */
export function ScopedTheme({ t, mode, className, children }: { t: ResolvedTheme; mode: ColorMode; className?: string; children: ReactNode }) {
  return (
    <div className={`scoped-theme ${className ?? ''}`} data-scheme={mode} data-base={t.base} style={toStyle(themeVars(t, mode))}>
      {children}
    </div>
  );
}

function PresetThumb({ t, mode }: { t: ResolvedTheme; mode: ColorMode }) {
  return (
    <ScopedTheme t={t} mode={mode} className="thumb">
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
          推理加速 <span aria-hidden>›</span> <b>KV Cache 学习笔记</b>
        </span>
        <span className="save-state save-saved">
          <Check size={13} aria-hidden />
          已保存
        </span>
        <span className="btn btn-primary btn-small" aria-hidden>
          移动
        </span>
      </div>
      <div className="sample-body">
        <h1 className="sample-title">KV Cache 学习笔记</h1>
        <div className="note-meta">
          <span>更新于今天 14:32</span>
          <span className="num">2,316 字</span>
          <span className="chip chip-accent">kv-cache</span>
          <span className="chip chip-accent">推理</span>
        </div>
        <div className="prose">
          <h2>为什么需要 KV Cache</h2>
          <p>
            自回归生成时，每一步都要用到前面所有 token 的 Key 和 Value。KV Cache 把算过的 K、V 留在显存里，代价是显存随上下文长度<mark>线性增长</mark>。
          </p>
          <div className="codeblock">
            <div className="code-h">
              <span className="code-lang">Python</span>
              <span className="code-copy">
                <Copy size={13} aria-hidden />
                复制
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
                  <th>模型</th>
                  <th>每 token</th>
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
            <p>显存不是被模型权重吃掉的，是被 KV Cache 吃掉的。</p>
          </blockquote>
          <p>
            延伸阅读：<a href="#/settings" onClick={(e) => e.preventDefault()}>PagedAttention 与显存分页</a>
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
        <h2 id="about-h">关于</h2>
      </div>
      <div className="set-block">
        <Row label="版本">
          <span className="num">{__APP_VERSION__}</span>
        </Row>
        <Row label="服务器" hint="登录时在「高级设置」里填写。命令行和 MCP 用的也是这个地址。">
          <div className="server-line">
            <code className="mono-break">{base}</code>
            <CopyButton text={base} className="icon-btn icon-btn-sm" label="" copiedLabel="" />
          </div>
        </Row>
        <Row label="客户端" hint={inShell() ? '查看当前客户端版本、检查更新。' : '安卓手机与平板、Windows，以及 iPhone、iPad、Mac 的用法。'}>
          <a className="btn" href="#/settings/clients">
            <Smartphone size={15} aria-hidden />
            {inShell() ? '检查更新' : '下载客户端'}
          </a>
        </Row>
      </div>
    </section>
  );
}
