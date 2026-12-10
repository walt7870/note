import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, KeyRound, LogOut } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../api/client';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/Toast';
import { fullTime } from '../../lib/format';
import { formatBytes } from '../../lib/images';
import type { Storage } from '../../api/types';
import { displayName, getUser, initialOf, isAdmin, setUser, useUser } from '../../lib/settings';
import { PasswordInput, PasswordRules, passwordOk } from '../auth/AuthShell';
import { Row, SectionHead } from './parts';

export function AccountSection({ onLogout }: { onLogout: () => void }) {
  const user = useUser() ?? getUser();
  const toast = useToast();
  const [name, setName] = useState(user?.display_name ?? '');
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [pwOpen, setPwOpen] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);

  useEffect(() => setName(user?.display_name ?? ''), [user?.display_name]);

  const dirty = name.trim() !== (user?.display_name ?? '');
  const saveName = async () => {
    if (!dirty || saving) return;
    if ([...name.trim()].length > 50) return setNameError('昵称最多 50 个字符');
    setSaving(true);
    setNameError(null);
    try {
      setUser(await api.patchMe({ display_name: name.trim() }));
      toast({ text: '昵称已保存' });
    } catch (e) {
      setNameError('保存失败：' + errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="account-h">
      <SectionHead id="account-h" title="账号" />
      <div className="account-card">
        <span className="avatar avatar-lg" aria-hidden>
          {initialOf(user)}
        </span>
        <div className="account-main">
          <p className="account-name">{displayName(user) || '—'}</p>
          <p className="account-mail">{user?.email ?? '正在读取账号信息…'}</p>
        </div>
        {user && <span className={`chip ${user.role === 'admin' ? 'chip-accent' : ''}`}>{user.role === 'admin' ? '管理员' : '成员'}</span>}
      </div>
      <div className="set-block">
        <Row label="昵称" htmlFor="me-name" hint="显示在侧栏的头像旁。头像取昵称的第一个字。">
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveName();
            }}
          >
            <input
              id="me-name"
              className={`input ${nameError ? 'is-invalid' : ''}`}
              value={name}
              maxLength={50}
              placeholder={user?.email.split('@')[0]}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? 'me-name-err' : undefined}
            />
            <button className="btn btn-primary" type="submit" disabled={!dirty} aria-disabled={saving}>
              {saving && <span className="spinner spinner-xs" aria-hidden />}
              保存
            </button>
          </form>
          {nameError && (
            <p className="field-error" id="me-name-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {nameError}
            </p>
          )}
        </Row>
        <Row label="邮箱" hint="登录和找回密码用。暂不支持在这里修改。">
          <span className="set-value">{user?.email ?? '—'}</span>
        </Row>
        {user && (
          <Row label="注册时间">
            <span className="set-value num">{fullTime(user.created_at)}</span>
          </Row>
        )}
        <Row label="图片空间" hint="按原图计算，同一张图用在多处只算一次；缩略图不计。需要更多空间请联系管理员。">
          <StorageMeter />
        </Row>
        <Row label="密码" hint="修改后，其他设备上的登录会退出，本机保持登录。">
          <button className="btn" onClick={() => setPwOpen(true)}>
            <KeyRound size={15} aria-hidden />
            修改密码
          </button>
        </Row>
        <Row label="退出登录" hint="本机未同步的速记会保留，下次登录后继续上传。">
          <button className="btn" onClick={() => setConfirmOut(true)}>
            <LogOut size={15} aria-hidden />
            退出登录
          </button>
        </Row>
        {!isAdmin() && user?.role === 'admin' && (
          <p className="hint admin-note">
            <AlertCircle size={14} aria-hidden />
            你是管理员，但当前登录没有管理权限（多为旧版本留下的登录）。退出后重新登录即可看到「管理」。
          </p>
        )}
      </div>
      <PasswordDialog open={pwOpen} email={user?.email ?? ''} onClose={() => setPwOpen(false)} />
      <Dialog
        open={confirmOut}
        title="退出登录？"
        onClose={() => setConfirmOut(false)}
        footer={
          <>
            <button className="btn" onClick={() => setConfirmOut(false)}>
              取消
            </button>
            <button className="btn btn-primary" onClick={onLogout} autoFocus>
              退出登录
            </button>
          </>
        }
      >
        <p className="dialog-message">将退出 {user?.email ?? '当前账号'}。本机未同步的速记会保留，下次登录后继续上传。</p>
      </Dialog>
    </section>
  );
}

/** 已用 / 上限，带进度条；接近上限时变色并提示。 */
export function StorageBar({ s, kind = 'images' }: { s: Storage; kind?: 'images' | 'files' }) {
  const ratio = s.quota_bytes > 0 ? Math.min(s.used_bytes / s.quota_bytes, 1) : 0;
  const tone = ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warn' : 'ok';
  return (
    <div className="storage">
      <div className="storage-bar" role="meter" aria-valuemin={0} aria-valuemax={s.quota_bytes} aria-valuenow={s.used_bytes} aria-label={kind === 'files' ? '文件空间已用' : '图片空间已用'}>
        <span className={`storage-fill storage-${tone}`} style={{ width: `${Math.max(ratio * 100, s.used_bytes > 0 ? 1 : 0)}%` }} />
      </div>
      <p className="storage-text num">
        已用 {formatBytes(s.used_bytes)}，共 {formatBytes(s.quota_bytes)}
        <span className="muted">
          {' '}
          · {s.count} {kind === 'files' ? '个文件' : '张'}
        </span>
        {tone !== 'ok' && <span className={`storage-warn storage-${tone}`}>{tone === 'danger' ? '空间快用完了' : '已用 80% 以上'}</span>}
      </p>
    </div>
  );
}

function StorageMeter() {
  const [s, setS] = useState<Storage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    setErr(null);
    try {
      setS(await api.myStorage());
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (err)
    return (
      <p className="field-error" role="alert">
        <AlertCircle size={15} aria-hidden />
        读取失败：{err}
        <button className="link-btn" onClick={() => void load()}>
          重试
        </button>
      </p>
    );
  if (!s) return <span className="skeleton" style={{ width: 220, height: 12 }} aria-label="正在读取" />;
  return <StorageBar s={s} />;
}

function PasswordDialog({ open, email, onClose }: { open: boolean; email: string; onClose: () => void }) {
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [curError, setCurError] = useState<string | null>(null);
  const [nextError, setNextError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCur('');
      setNext('');
      setCurError(null);
      setNextError(null);
      setFormError(null);
    }
  }, [open]);

  const submit = async () => {
    if (busy) return;
    setFormError(null);
    if (!cur) return setCurError('请输入当前密码');
    if (!passwordOk(next, email)) return setNextError('新密码还不符合下面的规则');
    if (next === cur) return setNextError('新密码不能和当前密码一样');
    setBusy(true);
    try {
      await api.changePassword(cur, next);
      toast({ text: '密码已修改，其他设备上的登录已退出' });
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'wrong_password') setCurError('当前密码不正确');
      else if (e instanceof ApiError && e.code === 'invalid_password') setNextError(errorMessage(e));
      else setFormError('修改失败：' + errorMessage(e) + '。输入的内容已保留，可以重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="修改密码"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" form="pw-form" type="submit" aria-disabled={busy}>
            {busy ? <span className="spinner spinner-xs" aria-hidden /> : <Check size={15} aria-hidden />}
            {busy ? '正在保存…' : '保存新密码'}
          </button>
        </>
      }
    >
      <form
        id="pw-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        {formError && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={16} aria-hidden />
            <span className="banner-text">{formError}</span>
          </div>
        )}
        <div className={`field ${curError ? 'has-error' : ''}`}>
          <label htmlFor="pw-cur">当前密码</label>
          <PasswordInput id="pw-cur" value={cur} autoComplete="current-password" autoFocus invalid={!!curError} describedBy={curError ? 'pw-cur-err' : undefined} onChange={(v) => { setCur(v); setCurError(null); }} />
          {curError && (
            <p className="field-error" id="pw-cur-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {curError}
            </p>
          )}
        </div>
        <div className={`field ${nextError ? 'has-error' : ''}`}>
          <label htmlFor="pw-next">新密码</label>
          <PasswordInput id="pw-next" value={next} autoComplete="new-password" invalid={!!nextError} describedBy="pw-next-rules" onChange={(v) => { setNext(v); setNextError(null); }} />
          {nextError && (
            <p className="field-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              {nextError}
            </p>
          )}
          <PasswordRules id="pw-next-rules" password={next} email={email} />
        </div>
      </form>
    </Dialog>
  );
}
