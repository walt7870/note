import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CircleCheck, Clock3, KeyRound, Link2Off, LoaderCircle, MailCheck, RefreshCw, ShieldOff, WifiOff } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../../api/client';
import { clearToken, getToken, lastEmail } from '../../lib/settings';
import type { Route } from '../../lib/router';
import { AuthShell, EMAIL_RE, PasswordInput, PasswordRules, StatusPanel, customSiteName, passwordOk, useAuthConfig, useCooldown } from './AuthShell';
import { t } from '../../i18n';
import { rich } from '../../i18n/rich';

const BackToLogin = ({ primary = false, label }: { primary?: boolean; label?: string }) => (
  <a className={`btn ${primary ? 'btn-primary' : ''} btn-lg`} href="#/login">
    {label ?? t('auth.backToLogin')}
  </a>
);

/** 已发送验证邮件后的状态：收件提示 + 重新发送（冷却）+ 返回登录。注册成功、登录时邮箱未验证都会用到。 */
function MailSent({ email, mailEnabled, title = t('auth.mail.title') }: { email: string; mailEnabled: boolean; title?: string }) {
  const cd = useCooldown(60);
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  useEffect(() => cd.start(), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!mailEnabled)
    return (
      <StatusPanel tone="info" icon={<MailCheck size={26} />} title={t('auth.mail.pendingTitle')} actions={<BackToLogin primary />}>
        <p>{rich('auth.mail.pendingDesc', { email: <b className="mono-inline">{email}</b> })}</p>
      </StatusPanel>
    );
  const resend = async () => {
    setState('busy');
    try {
      await api.resendVerification(email);
      setState('sent');
      cd.start();
    } catch {
      setState('error');
    }
  };
  return (
    <StatusPanel
      tone="ok"
      icon={<MailCheck size={26} />}
      title={title}
      actions={
        <>
          <BackToLogin primary label={t('auth.goLogin')} />
          <button className="btn btn-lg" onClick={() => void resend()} disabled={state === 'busy' || cd.left > 0}>
            {state === 'busy' && <span className="spinner spinner-xs" aria-hidden />}
            {cd.left ? t('auth.resendIn', { count: cd.left }) : t('auth.resend')}
          </button>
        </>
      }
    >
      <p>{rich('auth.mail.sentTo', { email: <b className="mono-inline">{email}</b> })}</p>
      <p className="hint">{state === 'sent' ? t('auth.mail.resentHint') : state === 'error' ? t('auth.mail.resendFailedHint') : t('auth.notReceived')}</p>
    </StatusPanel>
  );
}

// ---------------- 注册 ----------------
export function RegisterPage({ route }: { route: Route }) {
  const { config, failed, retry } = useAuthConfig();
  const inviteFromLink = (route.query.get('invite') ?? '').trim().toUpperCase();
  const [invite, setInvite] = useState(inviteFromLink);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ invite?: string; email?: string; password?: string; form?: string }>({});
  const [done, setDone] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const inviteRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  useEffect(() => setInvite(inviteFromLink), [inviteFromLink]);

  const needInvite = config?.registration === 'invite';
  const submit = async () => {
    if (busy || !config) return;
    const e: typeof errors = {};
    const mail = email.trim();
    if (needInvite && !invite.trim()) e.invite = t('auth.reg.inviteRequired');
    if (!EMAIL_RE.test(mail)) e.email = mail ? t('auth.emailInvalid') : t('auth.emailRequired');
    if (!passwordOk(password, mail)) e.password = t('auth.pwInvalid');
    setErrors(e);
    if (e.invite) return inviteRef.current?.focus();
    if (e.email) return emailRef.current?.focus();
    if (e.password) return pwRef.current?.focus();
    setBusy(true);
    try {
      await api.register({ email: mail, password, invite_code: invite.trim() || undefined, display_name: name.trim() || undefined });
      setPassword('');
      setDone(mail);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_invite') {
        setErrors({ invite: t('auth.reg.inviteInvalid') });
        inviteRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'invalid_email') {
        setErrors({ email: t('error.code.invalid_email') });
        emailRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'invalid_password') {
        setErrors({ password: errorMessage(err) });
        pwRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'registration_closed') setErrors({ form: t('auth.reg.closedNow') });
      else if (err instanceof NetworkError) setErrors({ form: t('auth.reg.offline') });
      else setErrors({ form: t('auth.reg.keptRetry', { error: errorMessage(err) }) });
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <AuthShell title={t('auth.reg.doneTitle')} sub={t('auth.reg.doneSub')}>
        <MailSent email={done} mailEnabled={config?.mail_enabled !== false} />
      </AuthShell>
    );

  if (config === undefined)
    return (
      <AuthShell title={t('auth.signUp')}>
        <StatusPanel tone="busy" icon={<LoaderCircle size={26} className="spin" />} title={t('auth.reg.loading')} />
      </AuthShell>
    );
  if (failed)
    return (
      <AuthShell title={t('auth.signUp')}>
        <StatusPanel
          tone="error"
          icon={<WifiOff size={26} />}
          title={t('auth.unreachable')}
          actions={
            <>
              <button className="btn btn-primary btn-lg" onClick={retry}>
                <RefreshCw size={15} aria-hidden />
                {t('common.retry')}
              </button>
              <BackToLogin />
            </>
          }
        >
          <p>{t('auth.reg.loadFailed')}</p>
        </StatusPanel>
      </AuthShell>
    );
  if (config?.registration === 'closed')
    return (
      <AuthShell title={t('auth.signUp')}>
        <StatusPanel tone="info" icon={<ShieldOff size={26} />} title={t('auth.reg.closed')} actions={<BackToLogin primary />}>
          <p>{t('auth.reg.closedDesc')}</p>
        </StatusPanel>
      </AuthShell>
    );

  return (
    <AuthShell
      title={customSiteName(config?.site_name) ? t('auth.reg.titleSite', { name: customSiteName(config?.site_name)! }) : t('auth.reg.titleDefault')}
      sub={needInvite ? t('auth.reg.subInvite') : t('auth.reg.subOpen')}
      foot={
        <>
          {rich('auth.reg.haveAccount', {
            link: (
              <a className="text-link" href="#/login">
                {t('auth.signIn')}
              </a>
            ),
          })}
        </>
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
        {errors.form && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={16} aria-hidden />
            <span className="banner-text">{errors.form}</span>
          </div>
        )}
        {(needInvite || inviteFromLink) && (
          <div className={`field ${errors.invite ? 'has-error' : ''}`}>
            <label htmlFor="reg-invite">{t('auth.reg.invite')}</label>
            <input
              id="reg-invite"
              ref={inviteRef}
              className="input input-lg mono invite-input"
              value={invite}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={32}
              readOnly={busy}
              onChange={(e) => {
                setInvite(e.target.value.toUpperCase());
                if (errors.invite) setErrors({ ...errors, invite: undefined });
              }}
              aria-invalid={!!errors.invite}
              aria-describedby="reg-invite-hint"
            />
            {errors.invite ? (
              <p className="field-error" id="reg-invite-hint" role="alert">
                <AlertCircle size={15} aria-hidden />
                {errors.invite}
              </p>
            ) : (
              <p className="hint" id="reg-invite-hint">
                {inviteFromLink ? t('auth.reg.inviteFromLink') : t('auth.reg.inviteHint')}
              </p>
            )}
          </div>
        )}
        <div className={`field ${errors.email ? 'has-error' : ''}`}>
          <label htmlFor="reg-email">{t('auth.email')}</label>
          <input
            id="reg-email"
            ref={emailRef}
            className="input input-lg"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="off"
            spellCheck={false}
            value={email}
            readOnly={busy}
            autoFocus={!!inviteFromLink}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errors.email) setErrors({ ...errors, email: undefined });
            }}
            aria-invalid={!!errors.email}
            aria-describedby={errors.email ? 'reg-email-err' : 'reg-email-hint'}
          />
          {errors.email ? (
            <p className="field-error" id="reg-email-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {errors.email}
            </p>
          ) : (
            <p className="hint" id="reg-email-hint">
              {t('auth.reg.emailHint')}
            </p>
          )}
        </div>
        <div className={`field ${errors.password ? 'has-error' : ''}`}>
          <label htmlFor="reg-pw">{t('auth.password')}</label>
          <PasswordInput
            id="reg-pw"
            inputRef={pwRef}
            value={password}
            autoComplete="new-password"
            readOnly={busy}
            onChange={(v) => {
              setPassword(v);
              if (errors.password) setErrors({ ...errors, password: undefined });
            }}
            invalid={!!errors.password}
            describedBy="reg-pw-rules"
          />
          {errors.password && (
            <p className="field-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              {errors.password}
            </p>
          )}
          <PasswordRules id="reg-pw-rules" password={password} email={email} />
        </div>
        <div className="field">
          <label htmlFor="reg-name">
            {t('auth.reg.name')} <span className="optional">{t('auth.reg.optional')}</span>
          </label>
          <input id="reg-name" className="input input-lg" value={name} maxLength={40} autoComplete="nickname" readOnly={busy} onChange={(e) => setName(e.target.value)} aria-describedby="reg-name-hint" />
          <p className="hint" id="reg-name-hint">
            {t('auth.reg.nameHint')}
          </p>
        </div>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy && <span className="spinner" aria-hidden />}
          <span>{busy ? t('auth.reg.submitting') : t('auth.signUp')}</span>
        </button>
      </form>
    </AuthShell>
  );
}

// ---------------- 验证邮箱 ----------------
type LinkState = 'working' | 'ok' | 'invalid' | 'expired' | 'network';

/** 链接失效或过期时：填邮箱重新发送验证邮件。 */
function ResendBox() {
  const [email, setEmail] = useState(lastEmail());
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  const cd = useCooldown(60);
  const bad = !!email && !EMAIL_RE.test(email.trim());
  return (
    <form
      className="resend-box"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!EMAIL_RE.test(email.trim()) || state === 'busy' || cd.left) return;
        setState('busy');
        try {
          await api.resendVerification(email.trim());
          setState('sent');
          cd.start();
        } catch {
          setState('error');
        }
      }}
    >
      <label htmlFor="resend-email" className="field-label">
        {t('auth.resendBox.label')}
      </label>
      <div className="row-inline resend-row">
        <input id="resend-email" className="input input-lg" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={bad || undefined} />
        <button className="btn btn-primary btn-lg" type="submit" disabled={!EMAIL_RE.test(email.trim()) || cd.left > 0} aria-disabled={state === 'busy'}>
          {state === 'busy' && <span className="spinner spinner-xs" aria-hidden />}
          {cd.left ? t('auth.resendBox.seconds', { count: cd.left }) : t('auth.resendBox.submit')}
        </button>
      </div>
      <p className={state === 'error' ? 'field-error' : 'hint'} role={state === 'error' ? 'alert' : 'status'}>
        {state === 'sent' ? t('auth.resendBox.sent') : state === 'error' ? t('auth.sendFailed') : t('auth.resendBox.hint')}
      </p>
    </form>
  );
}

// 验证成功的链接记在本次会话里：刷新页面或返回时仍显示成功，而不是「链接已使用」
const VERIFIED_KEY = 'note.verifiedTokens';
const wasVerified = (tok: string) => (sessionStorage.getItem(VERIFIED_KEY) ?? '').split(' ').includes(tok);
const rememberVerified = (tok: string) => sessionStorage.setItem(VERIFIED_KEY, [...(sessionStorage.getItem(VERIFIED_KEY) ?? '').split(' ').filter(Boolean).slice(-9), tok].join(' '));

export function VerifyPage({ route }: { route: Route }) {
  const token = route.query.get('token') ?? '';
  const [state, setState] = useState<LinkState>(!token ? 'invalid' : wasVerified(token) ? 'ok' : 'working');
  const [n, setN] = useState(0);
  const ran = useRef('');
  useEffect(() => {
    if (!token || ran.current === token + n) return;
    ran.current = token + n;
    if (wasVerified(token)) return setState('ok');
    setState('working');
    api.verifyEmail(token).then(
      () => {
        rememberVerified(token);
        setState('ok');
      },
      (e) => setState(e instanceof ApiError && e.code === 'token_expired' ? 'expired' : e instanceof ApiError ? 'invalid' : 'network'),
    );
  }, [token, n]);
  const authed = !!getToken();
  return (
    <AuthShell title={t('auth.verify.title')}>
      {state === 'working' && <StatusPanel tone="busy" icon={<LoaderCircle size={26} className="spin" />} title={t('auth.verify.working')} />}
      {state === 'ok' && (
        <StatusPanel
          tone="ok"
          icon={<CircleCheck size={26} />}
          title={t('auth.verify.ok')}
          actions={
            authed ? (
              <a className="btn btn-primary btn-lg" href="#/inbox">
                {t('auth.verify.open')}
              </a>
            ) : (
              <BackToLogin primary label={t('auth.goLogin')} />
            )
          }
        >
          <p>{t('auth.verify.okDesc')}</p>
        </StatusPanel>
      )}
      {state === 'expired' && (
        <StatusPanel tone="warn" icon={<Clock3 size={26} />} title={t('auth.verify.expired')}>
          <p>{t('auth.verify.expiredDesc')}</p>
          <ResendBox />
        </StatusPanel>
      )}
      {state === 'invalid' && (
        <StatusPanel tone="error" icon={<Link2Off size={26} />} title={t('auth.verify.invalid')} actions={<BackToLogin />}>
          <p>{token ? t('auth.verify.usedDesc') : t('auth.verify.missingDesc')}</p>
          <ResendBox />
        </StatusPanel>
      )}
      {state === 'network' && (
        <StatusPanel
          tone="error"
          icon={<WifiOff size={26} />}
          title={t('auth.verify.network')}
          actions={
            <button className="btn btn-primary btn-lg" onClick={() => setN((x) => x + 1)}>
              <RefreshCw size={15} aria-hidden />
              {t('common.retry')}
            </button>
          }
        >
          <p>{t('auth.verify.networkDesc')}</p>
        </StatusPanel>
      )}
    </AuthShell>
  );
}

// ---------------- 找回密码 ----------------
export function ForgotPage() {
  const { config } = useAuthConfig();
  const [email, setEmail] = useState(lastEmail());
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mailOff, setMailOff] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const cd = useCooldown(60);
  const ref = useRef<HTMLInputElement>(null);

  const submit = async (again = false) => {
    const mail = (again ? sent : email.trim()) ?? '';
    if (busy) return;
    if (!EMAIL_RE.test(mail)) {
      setError(mail ? t('auth.emailInvalid') : t('auth.emailRequired'));
      ref.current?.focus();
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await api.forgotPassword(mail);
      setSent(mail);
      cd.start();
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'mail_disabled' || e.status === 501)) setMailOff(true);
      else setFormError(e instanceof NetworkError ? t('auth.offline') : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if ((config && !config.mail_enabled) || mailOff)
    return (
      <AuthShell title={t('auth.forgot.title')}>
        <StatusPanel tone="info" icon={<KeyRound size={26} />} title={t('auth.forgot.noMail')} actions={<BackToLogin primary />}>
          <p>{t('auth.forgot.noMailDesc')}</p>
        </StatusPanel>
      </AuthShell>
    );

  if (sent)
    return (
      <AuthShell title={t('auth.forgot.title')}>
        <StatusPanel
          tone="ok"
          icon={<MailCheck size={26} />}
          title={t('auth.forgot.sentTitle')}
          actions={
            <>
              <BackToLogin primary />
              <button className="btn btn-lg" onClick={() => void submit(true)} disabled={busy || cd.left > 0}>
                {busy && <span className="spinner spinner-xs" aria-hidden />}
                {cd.left ? t('auth.resendIn', { count: cd.left }) : t('auth.resend')}
              </button>
            </>
          }
        >
          <p>{rich('auth.forgot.sentDesc', { email: <b className="mono-inline">{sent}</b> })}</p>
          {formError ? (
            <p className="field-error" role="alert">
              {formError}
            </p>
          ) : (
            <p className="hint">{t('auth.notReceived')}</p>
          )}
        </StatusPanel>
      </AuthShell>
    );

  return (
    <AuthShell
      title={t('auth.forgot.title')}
      sub={t('auth.forgot.sub')}
      foot={
        <>
          {rich('auth.forgot.remembered', {
            link: (
              <a className="text-link" href="#/login">
                {t('auth.backToLogin')}
              </a>
            ),
          })}
        </>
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
        {formError && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={16} aria-hidden />
            <span className="banner-text">{formError}</span>
          </div>
        )}
        <div className={`field ${error ? 'has-error' : ''}`}>
          <label htmlFor="forgot-email">{t('auth.email')}</label>
          <input
            id="forgot-email"
            ref={ref}
            className="input input-lg"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="off"
            spellCheck={false}
            autoFocus
            value={email}
            readOnly={busy}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError(null);
            }}
            aria-invalid={!!error}
            aria-describedby={error ? 'forgot-err' : undefined}
          />
          {error && (
            <p className="field-error" id="forgot-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {error}
            </p>
          )}
        </div>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy && <span className="spinner" aria-hidden />}
          <span>{busy ? t('auth.sending') : t('auth.forgot.submit')}</span>
        </button>
      </form>
    </AuthShell>
  );
}

// ---------------- 重置密码 ----------------
export function ResetPage({ route, onSignedOut }: { route: Route; onSignedOut: () => void }) {
  const token = route.query.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'form' | 'ok' | 'invalid' | 'expired'>(token ? 'form' : 'invalid');
  const [error, setError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const cfRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (busy) return;
    setFormError(null);
    if (!passwordOk(password, null)) {
      setError(t('auth.pwInvalid'));
      return pwRef.current?.focus();
    }
    if (password !== confirm) {
      setConfirmError(t('auth.reset.mismatch'));
      return cfRef.current?.focus();
    }
    setBusy(true);
    try {
      await api.resetPassword(token, password);
      setPassword('');
      setConfirm('');
      // 服务端已吊销这个账号的全部会话：本机如果登录着，也一并退出
      if (getToken()) {
        clearToken();
        onSignedOut();
      }
      setState('ok');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'token_expired') setState('expired');
      else if (e instanceof ApiError && e.code === 'invalid_token') setState('invalid');
      else if (e instanceof ApiError && e.code === 'invalid_password') {
        setError(errorMessage(e));
        pwRef.current?.focus();
      } else setFormError(t('auth.reset.keptPw', { error: e instanceof NetworkError ? t('auth.offline') : errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const again = (
    <>
      <a className="btn btn-primary btn-lg" href="#/forgot">
        {t('auth.reset.again')}
      </a>
      <BackToLogin />
    </>
  );

  return (
    <AuthShell title={t('auth.reset.title')} sub={state === 'form' ? t('auth.reset.sub') : undefined}>
      {state === 'ok' && (
        <StatusPanel tone="ok" icon={<CircleCheck size={26} />} title={t('auth.reset.ok')} actions={<BackToLogin primary label={t('auth.reset.loginNew')} />}>
          <p>{t('auth.reset.okDesc')}</p>
        </StatusPanel>
      )}
      {state === 'expired' && (
        <StatusPanel tone="warn" icon={<Clock3 size={26} />} title={t('auth.reset.expired')} actions={again}>
          <p>{t('auth.reset.expiredDesc')}</p>
        </StatusPanel>
      )}
      {state === 'invalid' && (
        <StatusPanel tone="error" icon={<Link2Off size={26} />} title={t('auth.reset.invalid')} actions={again}>
          <p>{token ? t('auth.reset.usedDesc') : t('auth.reset.missingDesc')}</p>
        </StatusPanel>
      )}
      {state === 'form' && (
        <form
          className={`login ${busy ? 'is-loading' : ''}`}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {formError && (
            <div className="banner banner-error" role="alert">
              <AlertCircle size={16} aria-hidden />
              <span className="banner-text">{formError}</span>
            </div>
          )}
          <div className={`field ${error ? 'has-error' : ''}`}>
            <label htmlFor="reset-pw">{t('auth.reset.newPw')}</label>
            <PasswordInput
              id="reset-pw"
              inputRef={pwRef}
              value={password}
              autoComplete="new-password"
              autoFocus
              readOnly={busy}
              onChange={(v) => {
                setPassword(v);
                setError(null);
              }}
              invalid={!!error}
              describedBy="reset-rules"
            />
            {error && (
              <p className="field-error" role="alert">
                <AlertCircle size={15} aria-hidden />
                {error}
              </p>
            )}
            <PasswordRules id="reset-rules" password={password} email={null} />
          </div>
          <div className={`field ${confirmError ? 'has-error' : ''}`}>
            <label htmlFor="reset-pw2">{t('auth.reset.confirm')}</label>
            <PasswordInput
              id="reset-pw2"
              inputRef={cfRef}
              value={confirm}
              autoComplete="new-password"
              readOnly={busy}
              onChange={(v) => {
                setConfirm(v);
                setConfirmError(null);
              }}
              invalid={!!confirmError}
              describedBy={confirmError ? 'reset-pw2-err' : undefined}
            />
            {confirmError && (
              <p className="field-error" id="reset-pw2-err" role="alert">
                <AlertCircle size={15} aria-hidden />
                {confirmError}
              </p>
            )}
          </div>
          <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
            {busy && <span className="spinner" aria-hidden />}
            <span>{busy ? t('common.saving') : t('auth.reset.submit')}</span>
          </button>
        </form>
      )}
    </AuthShell>
  );
}

/** 不需要登录就能打开的账号页面。 */
export const PUBLIC_SECTIONS = ['register', 'verify', 'forgot', 'reset'];
