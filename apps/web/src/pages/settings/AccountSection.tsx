import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, KeyRound, LogOut } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../api/client';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/Toast';
import { fullTime } from '../../lib/format';
import { fmtBytes, t } from '../../i18n';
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
    if ([...name.trim()].length > 50) return setNameError(t('settings.account.nameTooLong'));
    setSaving(true);
    setNameError(null);
    try {
      setUser(await api.patchMe({ display_name: name.trim() }));
      toast({ text: t('settings.account.nameSaved') });
    } catch (e) {
      setNameError(t('settings.saveFailed', { error: errorMessage(e) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="account-h">
      <SectionHead id="account-h" title={t('settings.tab.account')} />
      <div className="account-card">
        <span className="avatar avatar-lg" aria-hidden>
          {initialOf(user)}
        </span>
        <div className="account-main">
          <p className="account-name">{displayName(user) || '—'}</p>
          <p className="account-mail">{user?.email ?? t('settings.account.loadingUser')}</p>
        </div>
        {user && <span className={`chip ${user.role === 'admin' ? 'chip-accent' : ''}`}>{user.role === 'admin' ? t('settings.role.admin') : t('settings.role.member')}</span>}
      </div>
      <div className="set-block">
        <Row label={t('settings.account.name')} htmlFor="me-name" hint={t('settings.account.nameHint')}>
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
              {t('common.save')}
            </button>
          </form>
          {nameError && (
            <p className="field-error" id="me-name-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {nameError}
            </p>
          )}
        </Row>
        <Row label={t('settings.account.email')} hint={t('settings.account.emailHint')}>
          <span className="set-value">{user?.email ?? '—'}</span>
        </Row>
        {user && (
          <Row label={t('settings.account.createdAt')}>
            <span className="set-value num">{fullTime(user.created_at)}</span>
          </Row>
        )}
        <Row label={t('settings.account.imageStorage')} hint={t('settings.account.imageStorageHint')}>
          <StorageMeter />
        </Row>
        <Row label={t('settings.account.password')} hint={t('settings.account.passwordHint')}>
          <button className="btn" onClick={() => setPwOpen(true)}>
            <KeyRound size={15} aria-hidden />
            {t('settings.account.changePassword')}
          </button>
        </Row>
        <Row label={t('settings.account.signOut')} hint={t('settings.account.signOutHint')}>
          <button className="btn" onClick={() => setConfirmOut(true)}>
            <LogOut size={15} aria-hidden />
            {t('settings.account.signOut')}
          </button>
        </Row>
        {!isAdmin() && user?.role === 'admin' && (
          <p className="hint admin-note">
            <AlertCircle size={14} aria-hidden />
            {t('settings.account.staleAdmin')}
          </p>
        )}
      </div>
      <PasswordDialog open={pwOpen} email={user?.email ?? ''} onClose={() => setPwOpen(false)} />
      <Dialog
        open={confirmOut}
        title={t('settings.account.signOutTitle')}
        onClose={() => setConfirmOut(false)}
        footer={
          <>
            <button className="btn" onClick={() => setConfirmOut(false)}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary" onClick={onLogout} autoFocus>
              {t('settings.account.signOut')}
            </button>
          </>
        }
      >
        <p className="dialog-message">
          {user?.email ? t('settings.account.signOutMessage', { email: user.email }) : t('settings.account.signOutMessageCurrent')}
        </p>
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
      <div className="storage-bar" role="meter" aria-valuemin={0} aria-valuemax={s.quota_bytes} aria-valuenow={s.used_bytes} aria-label={kind === 'files' ? t('settings.storage.filesUsedLabel') : t('settings.storage.imagesUsedLabel')}>
        <span className={`storage-fill storage-${tone}`} style={{ width: `${Math.max(ratio * 100, s.used_bytes > 0 ? 1 : 0)}%` }} />
      </div>
      <p className="storage-text num">
        {t('settings.storage.used', { used: fmtBytes(s.used_bytes), total: fmtBytes(s.quota_bytes) })}
        <span className="muted">
          {' · '}
          {t(kind === 'files' ? 'settings.storage.files' : 'settings.storage.images', { count: s.count })}
        </span>
        {tone !== 'ok' && <span className={`storage-warn storage-${tone}`}>{tone === 'danger' ? t('settings.storage.almostFull') : t('settings.storage.over80')}</span>}
      </p>
    </div>
  );
}

export function StorageMeter({ kind = 'images' }: { kind?: 'images' | 'files' }) {
  const [s, setS] = useState<Storage | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    setErr(null);
    try {
      setS(await (kind === 'files' ? api.filesUsage() : api.myStorage()));
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [kind]);
  useEffect(() => {
    void load();
  }, [load]);
  if (err)
    return (
      <p className="field-error" role="alert">
        <AlertCircle size={15} aria-hidden />
        {t('settings.loadFailedWith', { error: err })}
        <button className="link-btn" onClick={() => void load()}>
          {t('common.retry')}
        </button>
      </p>
    );
  if (!s) return <span className="skeleton" style={{ width: 220, height: 12 }} aria-label={t('common.loading')} />;
  return <StorageBar s={s} kind={kind} />;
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
    if (!cur) return setCurError(t('settings.password.curRequired'));
    if (!passwordOk(next, email)) return setNextError(t('settings.password.rulesNotMet'));
    if (next === cur) return setNextError(t('settings.password.same'));
    setBusy(true);
    try {
      await api.changePassword(cur, next);
      toast({ text: t('settings.password.changed') });
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'wrong_password') setCurError(t('error.code.wrong_password'));
      else if (e instanceof ApiError && e.code === 'invalid_password') setNextError(errorMessage(e));
      else setFormError(t('settings.password.failed', { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={t('settings.account.changePassword')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" form="pw-form" type="submit" aria-disabled={busy}>
            {busy ? <span className="spinner spinner-xs" aria-hidden /> : <Check size={15} aria-hidden />}
            {busy ? t('common.saving') : t('settings.password.save')}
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
          <label htmlFor="pw-cur">{t('settings.password.current')}</label>
          <PasswordInput id="pw-cur" value={cur} autoComplete="current-password" autoFocus invalid={!!curError} describedBy={curError ? 'pw-cur-err' : undefined} onChange={(v) => { setCur(v); setCurError(null); }} />
          {curError && (
            <p className="field-error" id="pw-cur-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {curError}
            </p>
          )}
        </div>
        <div className={`field ${nextError ? 'has-error' : ''}`}>
          <label htmlFor="pw-next">{t('settings.password.new')}</label>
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
