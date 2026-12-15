import { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen, ChevronRight, FileText, Hash, Inbox, Link2, MailWarning, PenLine, Search, Server } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../api/client';
import { defaultBaseUrl, getBaseUrl, lastEmail, normalizeBaseUrl, saveSession } from '../lib/settings';
import { refreshSiteTheme } from '../lib/theme';
import { AuthShell, EMAIL_RE, PasswordInput, useAuthConfig, useCooldown } from './auth/AuthShell';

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

  // 开了统一登录：首次打开且没有会话时直接走统一登录，不再停在这一页等人点。
  // 主动退出过、用的是自定义服务器、或 30 秒内已自动跳过一次（统一登录不通或账号未关联）时停在本页，邮箱登录照常可用。
  useEffect(() => {
    const url = config?.sso_url;
    if (!url || sessionStorage.getItem('note.sso.manual') === '1') return;
    if (getBaseUrl() !== defaultBaseUrl().replace(/\/+$/, '')) return;
    const last = Number(sessionStorage.getItem('note.sso.auto') || 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem('note.sso.auto', String(Date.now()));
    window.location.replace(url);
  }, [config?.sso_url]);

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
      failServer('服务器地址格式不对，例如 https://www.niuwancheng.cn/note/api/v1');
      return;
    }
    const mail = email.trim();
    if (!EMAIL_RE.test(mail)) {
      setEmailError(mail ? '邮箱格式不正确，例如 name@example.com' : '请输入邮箱');
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      setError('请输入密码');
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
        setError('邮箱或密码不正确，请重新输入');
        requestAnimationFrame(() => pwRef.current?.select());
      } else if (e instanceof ApiError && e.code === 'email_not_verified') {
        setUnverified(mail);
        setResent('idle');
      } else if (e instanceof ApiError && e.code === 'account_disabled') setError('这个账号已被管理员停用。如有疑问请联系管理员');
      else if (e instanceof ApiError && e.status === 429) setError('尝试次数太多，请过几分钟再试');
      else if (e instanceof ApiError && e.status === 404) failServer('这个地址上没有找到笔记服务，请检查服务器地址');
      else if (e instanceof NetworkError) failServer('连不上这个服务器，请检查网络或服务器地址');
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
      title={config?.site_name || '笔记'}
      sub="把刷到的、想到的、学到的，收进一个地方。"
      backdrop={<LoginBackdrop />}
      foot={
        canRegister ? (
          <>
            还没有账号？
            <a className="text-link" href="#/register">
              {config.registration === 'invite' ? '用邀请码注册' : '注册'}
            </a>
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
            <span className="banner-text">登录已过期，请重新登录。</span>
          </p>
        )}
        {unverified && (
          <div className="banner banner-warn" role="alert">
            <MailWarning size={16} aria-hidden />
            <div className="banner-text">
              <strong>邮箱还没有验证。</strong>
              {resent === 'sent' ? (
                <span>
                  验证邮件已重新发送到 <b className="mono-inline">{unverified}</b>，点开邮件里的链接后再登录。没收到可以看看垃圾邮件。
                </span>
              ) : resent === 'error' ? (
                <span>发送失败，请检查网络后重试。</span>
              ) : (
                <span>请点开注册时收到的验证邮件里的链接。</span>
              )}
              <button type="button" className="link-btn banner-link" onClick={() => void resend()} disabled={resent === 'busy' || cooldown.left > 0}>
                {resent === 'busy' ? '正在发送…' : cooldown.left ? `${cooldown.left} 秒后可再次发送` : resent === 'sent' ? '再发一次' : '重新发送验证邮件'}
              </button>
            </div>
          </div>
        )}
        <div className={`field ${emailError ? 'has-error' : ''}`}>
          <label htmlFor="login-email">邮箱</label>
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
            <label htmlFor="login-pw">密码</label>
            <a className="label-link" href="#/forgot">
              忘记密码？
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
          <span>{busy ? '正在登录…' : '登录'}</span>
          {!busy && (
            <span className="k" aria-hidden>
              回车
            </span>
          )}
        </button>
        {config?.sso_url && (
          <a className="btn btn-block sso-login" href={config.sso_url}>
            使用统一账号登录
          </a>
        )}
        <details className="adv" open={advOpen} onToggle={(e) => setAdvOpen((e.target as HTMLDetailsElement).open)}>
          <summary>
            <Server size={15} aria-hidden />
            高级设置
            <ChevronRight size={15} className="chev" aria-hidden />
          </summary>
          <div className={`field ${serverError ? 'has-error' : ''}`}>
            <label htmlFor="login-srv">服务器地址</label>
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
                一般不用改，连接自建服务器时再填写。
                {server.replace(/\/+$/, '') !== defaultBaseUrl().replace(/\/+$/, '') && (
                  <button type="button" className="link-btn" onClick={() => setServer(defaultBaseUrl().replace(/\/+$/, ''))}>
                    恢复默认地址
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
  const rows = ['大模型推理优化的 7 个技巧', 'Zotero 论文阅读流', 'RAG 召回率排查清单', 'vLLM Block Manager', '从零实现 PagedAttention'];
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
          {rows.map((t, i) => (
            <div className={`lb-row ${i === 1 ? 'is-on' : ''}`} key={t}>
              <Link2 size={14} />
              <span>
                <b>{t}</b>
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
            <b className="lb-title">KV Cache 学习笔记</b>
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
