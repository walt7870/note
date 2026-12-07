import { useState } from 'react';
import { api, ApiError, errorMessage } from '../api/client';
import { defaultBaseUrl, getBaseUrl, normalizeBaseUrl, saveSession } from '../lib/settings';

export function LoginPage({ expired, onLogin }: { expired: boolean; onLogin: () => void }) {
  const [server, setServer] = useState(getBaseUrl());
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setError(null);
    setServerError(null);
    let base: string;
    try {
      base = normalizeBaseUrl(server);
    } catch {
      setServerError('服务器地址格式不对，例如 https://www.niuwancheng.cn/note/api/v1');
      return;
    }
    if (!password) {
      setError('请输入密码');
      return;
    }
    setBusy(true);
    try {
      const r = await api.login(base, password);
      saveSession(base, r.token);
      setPassword('');
      onLogin();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setError('密码不正确');
      else if (e instanceof ApiError && e.status === 429) setError('密码错误次数太多，请过 10 分钟再试');
      else if (e instanceof ApiError && e.status === 501) setServerError('服务端还没有设置登录密码，暂时无法登录');
      else if (e instanceof ApiError && e.status === 404) setServerError('这个地址上没有找到笔记服务，请检查服务器地址');
      else setServerError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form
        className="login-card"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="login-brand">
          <img src="./icon.svg" alt="" width={40} height={40} />
          <h1>笔记</h1>
        </div>
        {expired && (
          <p className="banner banner-warn" role="status">
            登录已过期，请重新登录。
          </p>
        )}
        <label className="field">
          <span className="field-label">服务器地址</span>
          <input
            className={`input ${serverError ? 'is-invalid' : ''}`}
            value={server}
            inputMode="url"
            autoComplete="url"
            spellCheck={false}
            onChange={(e) => setServer(e.target.value)}
            aria-invalid={!!serverError}
            aria-describedby="server-hint"
          />
          {serverError ? (
            <span id="server-hint" className="field-error" role="alert">
              {serverError}
            </span>
          ) : (
            <span id="server-hint" className="field-hint">
              一般不用改。{server !== defaultBaseUrl() && (
                <button type="button" className="btn btn-text btn-small" onClick={() => setServer(defaultBaseUrl())}>
                  恢复默认
                </button>
              )}
            </span>
          )}
        </label>
        <input type="text" name="username" autoComplete="username" value="note" readOnly hidden />
        <label className="field">
          <span className="field-label">密码</span>
          <input
            className={`input ${error ? 'is-invalid' : ''}`}
            type="password"
            autoComplete="current-password"
            value={password}
            autoFocus
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error}
          />
          {error && (
            <span className="field-error" role="alert">
              {error}
            </span>
          )}
        </label>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy ? '正在登录…' : '登录'}
        </button>
      </form>
    </main>
  );
}
