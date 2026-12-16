import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Circle, Download, Eye, EyeOff, Info } from 'lucide-react';
import { api } from '../../api/client';
import type { AuthConfig } from '../../api/types';
import { getBaseUrl } from '../../lib/settings';
import { useTheme } from '../../lib/theme';
import { downloadHref, siteHref } from '../../lib/update';
import { LangSwitch } from '../../components/LangSwitch';
import { t } from '../../i18n';

/** 服务端默认站名是「笔记」：默认站名按界面语言显示产品名，自定义站名原样显示。没有站名时返回 null。 */
export function customSiteName(name: string | null | undefined): string | null {
  return name && name !== '笔记' ? name : null; // i18n-ok 与服务端默认站名比较
}

/** 登录、注册、验证、找回、重置共用的外框：细网格底纹、品牌、居中卡片、页脚。 */
export function AuthShell({ title, sub, children, foot, backdrop }: { title: ReactNode; sub?: ReactNode; children: ReactNode; foot?: ReactNode; backdrop?: ReactNode }) {
  const { site } = useTheme();
  return (
    <div className="login-page">
      {backdrop}
      <main className="login-wrap">
        <div className="login-brand">
          <a className="logo logo-lg" href="#/login" aria-label={t('auth.logoLabel')}>
            {t('shell.logo')}
          </a>
          <h1>{title}</h1>
          {sub && <p className="tagline">{sub}</p>}
        </div>
        {children}
        {foot && <div className="auth-switch">{foot}</div>}
        <footer className="login-foot">
          <a href={siteHref()} target="_blank" rel="noopener noreferrer">
            <Info size={15} aria-hidden />
            {t('auth.foot.about')}
          </a>
          <span className="sep" aria-hidden />
          <a href={downloadHref()} target="_blank" rel="noopener noreferrer">
            <Download size={15} aria-hidden />
            {t('auth.foot.apps')}
          </a>
          <span className="sep" aria-hidden />
          <span className="num">{t('auth.foot.version', { version: __APP_VERSION__ })}</span>
          {site && (
            <>
              <span className="sep" aria-hidden />
              <span className="login-site" title={t('auth.foot.siteTitle')}>
                {site.name}
              </span>
            </>
          )}
          <span className="sep" aria-hidden />
          <LangSwitch compact />
        </footer>
      </main>
    </div>
  );
}

/** 站点注册方式与邮件能力。加载失败时为 null（按「不显示注册入口」处理，登录不受影响）。 */
export function useAuthConfig(baseUrl?: string) {
  const [config, setConfig] = useState<AuthConfig | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    api.authConfig(baseUrl ?? getBaseUrl()).then(
      (c) => alive && setConfig(c),
      () => {
        if (!alive) return;
        setConfig(null);
        setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [baseUrl, n]);
  return { config, failed, retry: () => setN((x) => x + 1) };
}

/** 重新发送类按钮的冷却（秒）。 */
export function useCooldown(seconds = 60) {
  const [left, setLeft] = useState(0);
  const timer = useRef(0);
  useEffect(() => () => window.clearInterval(timer.current), []);
  const start = () => {
    setLeft(seconds);
    window.clearInterval(timer.current);
    timer.current = window.setInterval(() => {
      setLeft((x) => {
        if (x <= 1) window.clearInterval(timer.current);
        return Math.max(0, x - 1);
      });
    }, 1000);
  };
  return { left, start };
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 密码规则（与服务端一致）：6–128 个字符。email 参数保留，便于以后加规则。 */
export function passwordRules(pw: string, email: string | null) {
  const len = [...pw].length;
  const rules = [
    { ok: len >= 6, label: t('auth.pw.min'), hideWhenOk: false },
    { ok: len <= 128, label: t('auth.pw.max'), hideWhenOk: true },
  ];
  void email;
  return rules;
}
export const passwordOk = (pw: string, email: string | null) => passwordRules(pw, email).every((r) => r.ok);

export function PasswordRules({ password, email, id }: { password: string; email: string | null; id: string }) {
  const rules = passwordRules(password, email).filter((r) => !(r.hideWhenOk && r.ok));
  return (
    <ul className="pw-rules" id={id} aria-live="polite">
      {rules.map((r) => (
        <li key={r.label} className={password && r.ok ? 'is-ok' : password ? 'is-bad' : ''}>
          {password && r.ok ? <Check size={14} aria-hidden /> : <Circle size={10} aria-hidden />}
          <span>{r.label}</span>
          <span className="sr-only">{password ? (r.ok ? t('auth.pw.met') : t('auth.pw.unmet')) : ''}</span>
        </li>
      ))}
    </ul>
  );
}

/** 带显示/隐藏切换的密码框。 */
export function PasswordInput({
  id, value, onChange, autoComplete, invalid, describedBy, inputRef, readOnly, autoFocus,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: 'current-password' | 'new-password';
  invalid?: boolean;
  describedBy?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  readOnly?: boolean;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  const local = useRef<HTMLInputElement | null>(null);
  return (
    <div className="input-wrap">
      <input
        id={id}
        ref={(el) => {
          local.current = el;
          if (typeof inputRef === 'function') inputRef(el);
          else if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
        }}
        className="input input-lg pw"
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={value}
        readOnly={readOnly}
        autoFocus={autoFocus}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
      />
      <button
        type="button"
        className="pw-toggle"
        aria-label={show ? t('auth.pw.hide') : t('auth.pw.show')}
        aria-pressed={show}
        onClick={() => {
          setShow((v) => !v);
          local.current?.focus();
        }}
      >
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

/** 结果状态卡：成功、失败、过期、已发送邮件等。 */
export function StatusPanel({ tone, icon, title, children, actions }: { tone: 'ok' | 'error' | 'warn' | 'info' | 'busy'; icon: ReactNode; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className={`login auth-status tone-${tone}`} role={tone === 'error' || tone === 'warn' ? 'alert' : 'status'} aria-busy={tone === 'busy' || undefined}>
      <span className="auth-status-ic">{icon}</span>
      <h2 className="auth-status-t">{title}</h2>
      {children && <div className="auth-status-d">{children}</div>}
      {actions && <div className="auth-status-actions">{actions}</div>}
    </section>
  );
}
