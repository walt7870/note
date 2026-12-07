import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CircleCheck, Clock3, KeyRound, Link2Off, LoaderCircle, MailCheck, RefreshCw, ShieldOff, WifiOff } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../../api/client';
import { clearToken, getToken, lastEmail } from '../../lib/settings';
import type { Route } from '../../lib/router';
import { AuthShell, EMAIL_RE, PasswordInput, PasswordRules, StatusPanel, passwordOk, useAuthConfig, useCooldown } from './AuthShell';

const BackToLogin = ({ primary = false, label = '返回登录' }: { primary?: boolean; label?: string }) => (
  <a className={`btn ${primary ? 'btn-primary' : ''} btn-lg`} href="#/login">
    {label}
  </a>
);

/** 已发送验证邮件后的状态：收件提示 + 重新发送（冷却）+ 返回登录。注册成功、登录时邮箱未验证都会用到。 */
function MailSent({ email, mailEnabled, title = '查收验证邮件' }: { email: string; mailEnabled: boolean; title?: string }) {
  const cd = useCooldown(60);
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  useEffect(() => cd.start(), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!mailEnabled)
    return (
      <StatusPanel tone="info" icon={<MailCheck size={26} />} title="账号已创建，等待管理员确认" actions={<BackToLogin primary />}>
        <p>本站没有配置邮件服务，不会发送验证邮件。请联系管理员在「设置 → 管理 → 用户」里把 <b className="mono-inline">{email}</b> 标记为已验证，之后就能登录。</p>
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
          <BackToLogin primary label="去登录" />
          <button className="btn btn-lg" onClick={() => void resend()} disabled={state === 'busy' || cd.left > 0}>
            {state === 'busy' && <span className="spinner spinner-xs" aria-hidden />}
            {cd.left ? `${cd.left} 秒后可重新发送` : '重新发送'}
          </button>
        </>
      }
    >
      <p>
        验证链接已发送到 <b className="mono-inline">{email}</b>，24 小时内有效。点开邮件里的链接完成验证后就能登录。
      </p>
      <p className="hint">
        {state === 'sent' ? '已重新发送。' : state === 'error' ? '重新发送失败，请检查网络后再试。' : ''}
        没收到？看看垃圾邮件，或确认邮箱拼写。
      </p>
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
    if (needInvite && !invite.trim()) e.invite = '请输入邀请码';
    if (!EMAIL_RE.test(mail)) e.email = mail ? '邮箱格式不正确，例如 name@example.com' : '请输入邮箱';
    if (!passwordOk(password, mail)) e.password = '密码还不符合下面的规则';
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
        setErrors({ invite: '邀请码无效、已用完或已过期。请向邀请你的人要一个新的' });
        inviteRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'invalid_email') {
        setErrors({ email: '邮箱格式不正确' });
        emailRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'invalid_password') {
        setErrors({ password: errorMessage(err) });
        pwRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'registration_closed') setErrors({ form: '本站刚刚关闭了注册，请联系管理员' });
      else if (err instanceof NetworkError) setErrors({ form: '连不上服务器，请检查网络后重试。填写的内容已保留' });
      else setErrors({ form: errorMessage(err) + '。填写的内容已保留，可以重试' });
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <AuthShell title="注册成功" sub="还差一步：验证邮箱">
        <MailSent email={done} mailEnabled={config?.mail_enabled !== false} />
      </AuthShell>
    );

  if (config === undefined)
    return (
      <AuthShell title="注册">
        <StatusPanel tone="busy" icon={<LoaderCircle size={26} className="spin" />} title="正在读取注册设置…" />
      </AuthShell>
    );
  if (failed)
    return (
      <AuthShell title="注册">
        <StatusPanel
          tone="error"
          icon={<WifiOff size={26} />}
          title="连不上服务器"
          actions={
            <>
              <button className="btn btn-primary btn-lg" onClick={retry}>
                <RefreshCw size={15} aria-hidden />
                重试
              </button>
              <BackToLogin />
            </>
          }
        >
          <p>暂时读不到本站的注册设置，请检查网络后重试。</p>
        </StatusPanel>
      </AuthShell>
    );
  if (config?.registration === 'closed')
    return (
      <AuthShell title="注册">
        <StatusPanel tone="info" icon={<ShieldOff size={26} />} title="本站暂不开放注册" actions={<BackToLogin primary />}>
          <p>需要账号的话，请联系管理员。</p>
        </StatusPanel>
      </AuthShell>
    );

  return (
    <AuthShell
      title={`注册${config?.site_name && config.site_name !== '笔记' ? `「${config.site_name}」` : '笔记'}`}
      sub={needInvite ? '本站凭邀请码注册。' : '用邮箱注册，注册后需要验证邮箱。'}
      foot={
        <>
          已有账号？
          <a className="text-link" href="#/login">
            登录
          </a>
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
            <label htmlFor="reg-invite">邀请码</label>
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
                {inviteFromLink ? '已从邀请链接自动填入。' : '12 位字母和数字，向邀请你的人索取。'}
              </p>
            )}
          </div>
        )}
        <div className={`field ${errors.email ? 'has-error' : ''}`}>
          <label htmlFor="reg-email">邮箱</label>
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
              用于登录和找回密码，会收到一封验证邮件。
            </p>
          )}
        </div>
        <div className={`field ${errors.password ? 'has-error' : ''}`}>
          <label htmlFor="reg-pw">密码</label>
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
            昵称 <span className="optional">可选</span>
          </label>
          <input id="reg-name" className="input input-lg" value={name} maxLength={40} autoComplete="nickname" readOnly={busy} onChange={(e) => setName(e.target.value)} aria-describedby="reg-name-hint" />
          <p className="hint" id="reg-name-hint">
            显示在侧栏头像旁，之后可以在设置里改。
          </p>
        </div>
        <button type="submit" className="btn btn-primary btn-block" aria-disabled={busy}>
          {busy && <span className="spinner" aria-hidden />}
          <span>{busy ? '正在注册…' : '注册'}</span>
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
        注册用的邮箱
      </label>
      <div className="row-inline resend-row">
        <input id="resend-email" className="input input-lg" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={bad || undefined} />
        <button className="btn btn-primary btn-lg" type="submit" disabled={!EMAIL_RE.test(email.trim()) || cd.left > 0} aria-disabled={state === 'busy'}>
          {state === 'busy' && <span className="spinner spinner-xs" aria-hidden />}
          {cd.left ? `${cd.left} 秒` : '重新发送验证邮件'}
        </button>
      </div>
      <p className={state === 'error' ? 'field-error' : 'hint'} role={state === 'error' ? 'alert' : 'status'}>
        {state === 'sent' ? '如果这个邮箱已注册且尚未验证，新的验证邮件已经发出，24 小时内有效。' : state === 'error' ? '发送失败，请检查网络后重试。' : '会给这个邮箱发一封新的验证邮件。'}
      </p>
    </form>
  );
}

// 验证成功的链接记在本次会话里：刷新页面或返回时仍显示成功，而不是「链接已使用」
const VERIFIED_KEY = 'note.verifiedTokens';
const wasVerified = (t: string) => (sessionStorage.getItem(VERIFIED_KEY) ?? '').split(' ').includes(t);
const rememberVerified = (t: string) => sessionStorage.setItem(VERIFIED_KEY, [...(sessionStorage.getItem(VERIFIED_KEY) ?? '').split(' ').filter(Boolean).slice(-9), t].join(' '));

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
    <AuthShell title="验证邮箱">
      {state === 'working' && <StatusPanel tone="busy" icon={<LoaderCircle size={26} className="spin" />} title="正在验证…" />}
      {state === 'ok' && (
        <StatusPanel tone="ok" icon={<CircleCheck size={26} />} title="邮箱已验证" actions={authed ? <a className="btn btn-primary btn-lg" href="#/inbox">进入笔记</a> : <BackToLogin primary label="去登录" />}>
          <p>现在可以用这个邮箱和密码登录了。</p>
        </StatusPanel>
      )}
      {state === 'expired' && (
        <StatusPanel tone="warn" icon={<Clock3 size={26} />} title="验证链接已过期">
          <p>验证链接 24 小时内有效。填写注册用的邮箱，重新发一封。</p>
          <ResendBox />
        </StatusPanel>
      )}
      {state === 'invalid' && (
        <StatusPanel tone="error" icon={<Link2Off size={26} />} title="验证链接无效" actions={<BackToLogin />}>
          <p>{token ? '这个链接可能已经用过了（邮箱也许已经验证好，可以直接登录），或者复制时不完整。' : '链接里缺少验证信息，请从邮件里重新打开完整的链接。'}</p>
          <ResendBox />
        </StatusPanel>
      )}
      {state === 'network' && (
        <StatusPanel
          tone="error"
          icon={<WifiOff size={26} />}
          title="暂时无法验证"
          actions={
            <button className="btn btn-primary btn-lg" onClick={() => setN((x) => x + 1)}>
              <RefreshCw size={15} aria-hidden />
              重试
            </button>
          }
        >
          <p>连不上服务器，链接还没有被使用，联网后重试即可。</p>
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
      setError(mail ? '邮箱格式不正确，例如 name@example.com' : '请输入邮箱');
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
      else setFormError(e instanceof NetworkError ? '连不上服务器，请检查网络后重试' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if ((config && !config.mail_enabled) || mailOff)
    return (
      <AuthShell title="找回密码">
        <StatusPanel tone="info" icon={<KeyRound size={26} />} title="本站暂不支持自助找回密码" actions={<BackToLogin primary />}>
          <p>本站没有配置邮件服务，无法发送重置链接。请联系管理员帮你处理。</p>
        </StatusPanel>
      </AuthShell>
    );

  if (sent)
    return (
      <AuthShell title="找回密码">
        <StatusPanel
          tone="ok"
          icon={<MailCheck size={26} />}
          title="查收重置邮件"
          actions={
            <>
              <BackToLogin primary />
              <button className="btn btn-lg" onClick={() => void submit(true)} disabled={busy || cd.left > 0}>
                {busy && <span className="spinner spinner-xs" aria-hidden />}
                {cd.left ? `${cd.left} 秒后可重新发送` : '重新发送'}
              </button>
            </>
          }
        >
          <p>
            如果 <b className="mono-inline">{sent}</b> 注册过，重置密码的链接已经发出，30 分钟内有效，只能使用一次。
          </p>
          {formError ? (
            <p className="field-error" role="alert">
              {formError}
            </p>
          ) : (
            <p className="hint">没收到？看看垃圾邮件，或确认邮箱拼写。</p>
          )}
        </StatusPanel>
      </AuthShell>
    );

  return (
    <AuthShell
      title="找回密码"
      sub="输入注册用的邮箱，我们会发一封重置密码的邮件。"
      foot={
        <>
          想起来了？
          <a className="text-link" href="#/login">
            返回登录
          </a>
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
          <label htmlFor="forgot-email">邮箱</label>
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
          <span>{busy ? '正在发送…' : '发送重置邮件'}</span>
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
      setError('密码还不符合下面的规则');
      return pwRef.current?.focus();
    }
    if (password !== confirm) {
      setConfirmError('两次输入的密码不一致');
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
      } else setFormError((e instanceof NetworkError ? '连不上服务器，请检查网络后重试' : errorMessage(e)) + '。输入的密码已保留');
    } finally {
      setBusy(false);
    }
  };

  const again = (
    <>
      <a className="btn btn-primary btn-lg" href="#/forgot">
        重新获取重置链接
      </a>
      <BackToLogin />
    </>
  );

  return (
    <AuthShell title="设置新密码" sub={state === 'form' ? '设置后，所有设备上的登录都会退出，需要用新密码重新登录。' : undefined}>
      {state === 'ok' && (
        <StatusPanel tone="ok" icon={<CircleCheck size={26} />} title="密码已重置" actions={<BackToLogin primary label="用新密码登录" />}>
          <p>所有设备上的登录都已退出，请用新密码重新登录。</p>
        </StatusPanel>
      )}
      {state === 'expired' && (
        <StatusPanel tone="warn" icon={<Clock3 size={26} />} title="重置链接已过期" actions={again}>
          <p>重置链接 30 分钟内有效。重新获取一封就好，原来的密码没有被改动。</p>
        </StatusPanel>
      )}
      {state === 'invalid' && (
        <StatusPanel tone="error" icon={<Link2Off size={26} />} title="重置链接无效" actions={again}>
          <p>{token ? '这个链接已经用过，或者复制时不完整。每个重置链接只能使用一次。' : '链接里缺少重置信息，请从邮件里重新打开完整的链接。'}</p>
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
            <label htmlFor="reset-pw">新密码</label>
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
            <label htmlFor="reset-pw2">再输入一次</label>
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
            <span>{busy ? '正在保存…' : '设置新密码'}</span>
          </button>
        </form>
      )}
    </AuthShell>
  );
}

/** 不需要登录就能打开的账号页面。 */
export const PUBLIC_SECTIONS = ['register', 'verify', 'forgot', 'reset'];
