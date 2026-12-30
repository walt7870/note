import { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, ChevronRight, FileText, Hash, Inbox, Link2, MailWarning, PenLine, Search, Server } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../api/client';
import { defaultBaseUrl, getBaseUrl, lastEmail, normalizeBaseUrl, saveSession } from '../lib/settings';
import { refreshSiteTheme } from '../lib/theme';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { restoreSession } from '../lib/sso';
import { inShell } from '../lib/update';
import { AuthShell, EMAIL_RE, PasswordInput, customSiteName, useAuthConfig, useCooldown } from './auth/AuthShell';
import { t } from '../i18n';
import { rich } from '../i18n/rich';

const personalLogin = registerPlugin<{ login(): Promise<{ payload: string }> }>('PersonalLogin');
const personalSso = 'https://note.niuwancheng.cn/note/api/v1/auth/sso';

const isMobile = () => window.matchMedia('(max-width: 699px)').matches;

export function LoginPage({ expired, onLogin }: { expired: boolean; onLogin: () => void }) {
  const [server, setServer] = useState(getBaseUrl());
  const [cfgBase, setCfgBase] = useState(getBaseUrl());
  const [email, setEmail] = useState(lastEmail());
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState<string | null>(null);
  const [resent, setResent] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  const [serverError, setServerError] = useState<string | null>(null);
  const [advOpen, setAdvOpen] = useState(() => getBaseUrl() !== defaultBaseUrl().replace(/\/+$/, ''));
  const emailRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const srvRef = useRef<HTMLInputElement>(null);
  const { config } = useAuthConfig(cfgBase);
  const cooldown = useCooldown(60);

  // 从另一台设备扫码进入时，把快传路径交给现有的登录回跳校验。
  let ssoUrl = config?.sso_url;
  if (ssoUrl && /^#\/devices(?:\?pair=[0-9a-f]{32})?$/.test(location.hash)) {
    const login = new URL(ssoUrl, location.href);
    login.searchParams.set('next', new URL('./', location.href).pathname + location.hash);
    ssoUrl = login.href;
  }

  // 开了统一登录：首次打开且没有会话时直接走统一登录，不再停在这一页等人点。
  // 主动退出过、用的是自定义服务器、或 30 秒内已自动跳过一次（统一登录不通或账号未关联）时停在本页，邮箱登录照常可用。
  useEffect(() => {
    const url = ssoUrl;
    // 手机端由用户主动打开独立登录窗口。
    if (!url || inShell() || sessionStorage.getItem('note.sso.manual') === '1') return;
    if (getBaseUrl() !== defaultBaseUrl().replace(/\/+$/, '')) return;
    const last = Number(sessionStorage.getItem('note.sso.auto') || 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem('note.sso.auto', String(Date.now()));
    window.location.replace(url);
  }, [ssoUrl]);

  useEffect(() => {
    if (isMobile()) return;
    (email ? pwRef : emailRef).current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 服务器地址出错：展开高级设置并把焦点放到地址框，错误不会藏在折叠区里。 */
  const failServer = (msg: string) => {
    setServerError(msg);
    setAdvOpen(true);
    requestAnimationFrame(() => srvRef.current?.focus());
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    setEmailError(null);
    setServerError(null);
    setUnverified(null);
    let base: string;
    try {
      base = normalizeBaseUrl(server);
    } catch {
      failServer(t('auth.login.badServer'));
      return;
    }
    const mail = email.trim();
    if (!EMAIL_RE.test(mail)) {
      setEmailError(mail ? t('auth.emailInvalid') : t('auth.emailRequired'));
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      setError(t('auth.login.pwRequired'));
      pwRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = await api.login(base, mail, password);
      saveSession(base, r.token, r.scopes, r.user);
      setPassword('');
      onLogin();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setError(t('auth.login.wrong'));
        requestAnimationFrame(() => pwRef.current?.select());
      } else if (e instanceof ApiError && e.code === 'email_not_verified') {
        setUnverified(mail);
        setResent('idle');
      } else if (e instanceof ApiError && e.code === 'account_disabled') setError(t('auth.login.disabled'));
      else if (e instanceof ApiError && e.status === 429) setError(t('auth.login.rateLimited'));
      else if (e instanceof ApiError && e.status === 404) failServer(t('auth.login.noService'));
      else if (e instanceof NetworkError) failServer(t('auth.login.unreachable'));
      else if (e instanceof ApiError && e.status < 500) setError(errorMessage(e));
      else failServer(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    if (!unverified || resent === 'busy' || cooldown.left) return;
    setResent('busy');
    try {
      await api.resendVerification(unverified, normalizeBaseUrl(server));
      setResent('sent');
      cooldown.start();
    } catch {
      setResent('error');
    }
  };

  const canRegister = config && config.registration !== 'closed';

  return (
    <AuthShell
      title={customSiteName(config?.site_name) ?? t('app.name')}
      sub={t('auth.login.sub')}
      backdrop={<LoginBackdrop />}
      foot={
        canRegister ? (
          <>
            {rich('auth.login.noAccount', {
              link: (
                <a className="text-link" href="#/register">
                  {config.registration === 'invite' ? t('auth.login.signUpInvite') : t('auth.signUp')}
                </a>
              ),
            })}
          </>
        ) : undefined
      }
    >
      <form
        className={`login ${busy ? 'is-loading' : ''}`}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {expired && (
          <p className="banner banner-warn" role="status">
            <AlertCircle size={16} aria-hidden />
            <span className="banner-text">{t('auth.login.expired')}</span>
          </p>
        )}
        {unverified && (
          <div className="banner banner-warn" role="alert">
            <MailWarning size={16} aria-hidden />
            <div className="banner-text">
              <strong>{t('auth.login.unverified')}</strong>
              {resent === 'sent' ? (
                <span>{rich('auth.login.resent', { email: <b className="mono-inline">{unverified}</b> })}</span>
              ) : resent === 'error' ? (
                <span>{t('auth.sendFailed')}</span>
              ) : (
                <span>{t('auth.login.openLink')}</span>
              )}
              <button type="button" className="link-btn banner-link" onClick={() => void resend()} disabled={resent === 'busy' || cooldown.left > 0}>
                {resent === 'busy' ? t('auth.sending') : cooldown.left ? t('auth.resendIn', { count: cooldown.left }) : resent === 'sent' ? t('auth.login.sendAgain') : t('auth.resendVerification')}
              </button>
            </div>
          </div>
        )}
        <div className={`field ${emailError ? 'has-error' : ''}`}>
          <label htmlFor="login-email">{t('auth.email')}</label>
          <input
            id="login-email"
            ref={emailRef}
            className="input input-lg"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="off"
            spellCheck={false}
            value={email}
            readOnly={busy}
            onChange={(e) => {
              setEmail(e.target.value);
              if (emailError) setEmailError(null);
            }}
            aria-invalid={!!emailError}
            aria-describedby={emailError ? 'login-email-err' : undefined}
          />
          {emailError && (
            <p className="field-error" id="login-email-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {emailError}
            </p>
          )}
        </div>
        <div className={`field ${error ? 'has-error' : ''}`}>
          <div className="label-row">
            <label htmlFor="login-pw">{t('auth.password')}</label>
            <a className="label-link" href="#/forgot">
              {t('auth.login.forgot')}
            </a>
          </div>
          <PasswordInput
            id="login-pw"
            inputRef={pwRef}
            value={password}
            autoComplete="current-password"
            readOnly={busy}
            onChange={(v) => {
              setPassword(v);
              if (error) setError(null);
            }}
            invalid={!!error}
            describedBy={error ? 'login-pw-err' : undefined}
          />
          {error && (
            <p className="field-error" id="login-pw-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {error}
            </p>
          )}
        </div>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy && <span className="spinner" aria-hidden />}
          <span>{busy ? t('auth.login.signingIn') : t('auth.signIn')}</span>
          {!busy && (
            <span className="k" aria-hidden>
              {t('auth.login.enterKey')}
            </span>
          )}
        </button>
        {config?.sso_url === personalSso && cfgBase === defaultBaseUrl() && Capacitor.isPluginAvailable('PersonalLogin') && (
          <button type="button" className="btn btn-block sso-login" disabled={busy} onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const { payload } = await personalLogin.login();
              if (restoreSession(payload)) onLogin();
              else setError(t('transfer.loginFailed'));
            } catch {
              setError(t('transfer.loginFailed'));
            } finally { setBusy(false); }
          }}>{t('transfer.login')}</button>
        )}
        {config?.sso_url && !inShell() && (
          <a className="btn btn-block sso-login" href={ssoUrl}>
            {config.sso_url === personalSso ? t('transfer.login') : t('auth.login.sso')}
          </a>
        )}
        <details className="adv" open={advOpen} onToggle={(e) => setAdvOpen((e.target as HTMLDetailsElement).open)}>
          <summary>
            <Server size={15} aria-hidden />
            {t('auth.login.advanced')}
            <ChevronRight size={15} className="chev" aria-hidden />
          </summary>
          <div className={`field ${serverError ? 'has-error' : ''}`}>
            <label htmlFor="login-srv">{t('auth.login.server')}</label>
            <input
              id="login-srv"
              ref={srvRef}
              className="input input-lg"
              value={server}
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              readOnly={busy}
              onChange={(e) => {
                setServer(e.target.value);
                if (serverError) setServerError(null);
              }}
              onBlur={() => {
                try {
                  const b = normalizeBaseUrl(server);
                  setCfgBase(b);
                  void refreshSiteTheme(b);
                } catch {
                  /* 地址不完整：提交时再提示 */
                }
              }}
              aria-invalid={!!serverError}
              aria-describedby="login-srv-hint"
            />
            {serverError ? (
              <p id="login-srv-hint" className="field-error" role="alert">
                <AlertCircle size={15} aria-hidden />
                {serverError}
              </p>
            ) : (
              <p id="login-srv-hint" className="hint">
                {t('auth.login.serverHint')}
                {server.replace(/\/+$/, '') !== defaultBaseUrl().replace(/\/+$/, '') && (
                  <button type="button" className="link-btn" onClick={() => setServer(defaultBaseUrl().replace(/\/+$/, ''))}>
                    {t('auth.login.resetServer')}
                  </button>
                )}
              </p>
            )}
          </div>
        </details>
      </form>
    </AuthShell>
  );
}

/** 登录页背景：淡化的产品界面局部（用主题变量画，随模板变化），纯装饰，读屏忽略。 */
function LoginBackdrop() {
  const rows = [t('auth.backdrop.row1'), t('auth.backdrop.row2'), t('auth.backdrop.row3'), t('auth.backdrop.row4'), t('auth.backdrop.row5')];
  return (
    <div className="login-backdrop" aria-hidden inert>
      <div className="lb-window">
        <div className="lb-side">
          <div className="lb-brand">
            <span className="logo" />
            <i className="lb-bar" style={{ width: 40 }} />
          </div>
          {[Inbox, PenLine, Search].map((I, i) => (
            <div className={`lb-nav ${i === 0 ? 'is-on' : ''}`} key={i}>
              <I size={14} />
              <i className="lb-bar" style={{ width: 56 - i * 8 }} />
            </div>
          ))}
          <div className="lb-h" />
          {[0, 1, 2].map((i) => (
            <div className="lb-nav" key={i}>
              <BookOpen size={14} />
              <i className="lb-bar" style={{ width: 70 - i * 14 }} />
            </div>
          ))}
          <div className="lb-h" />
          {[0, 1].map((i) => (
            <div className="lb-nav" key={i}>
              <Hash size={14} />
              <i className="lb-bar" style={{ width: 44 + i * 10 }} />
            </div>
          ))}
        </div>
        <div className="lb-list">
          <div className="lb-head">
            <i className="lb-bar lb-strong" style={{ width: 64 }} />
            <i className="lb-bar" style={{ width: 96 }} />
          </div>
          {rows.map((row, i) => (
            <div className={`lb-row ${i === 1 ? 'is-on' : ''}`} key={row}>
              <Link2 size={14} />
              <span>
                <b>{row}</b>
                <i className="lb-bar" style={{ width: 60 + ((i * 23) % 50) }} />
              </span>
            </div>
          ))}
        </div>
        <div className="lb-doc">
          <div className="lb-doc-bar">
            <FileText size={14} />
            <i className="lb-bar" style={{ width: 160 }} />
          </div>
          <div className="lb-article">
            <b className="lb-title">{t('auth.backdrop.doc')}</b>
            {[100, 92, 97, 60].map((w, i) => (
              <i className="lb-line" key={i} style={{ width: `${w}%` }} />
            ))}
            <div className="lb-code">
              {[70, 84, 40].map((w, i) => (
                <i className="lb-line" key={i} style={{ width: `${w}%` }} />
              ))}
            </div>
            {[95, 88, 72].map((w, i) => (
              <i className="lb-line" key={i} style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
