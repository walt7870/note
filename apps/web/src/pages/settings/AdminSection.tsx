import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Ban, FolderOpen, HardDrive, MailCheck, Palette, ChevronRight, Plus, RefreshCw, Shield, ShieldOff, Ticket, UserCheck, UserX, Users } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { AdminUser, Invite, Registration, SiteSettings } from '../../api/types';
import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { Menu } from '../../components/Menu';
import { EmptyState } from '../../components/Split';
import { useToast } from '../../components/Toast';
import { fullTime, relTime } from '../../lib/format';
import { displayName, getUser, initialOf } from '../../lib/settings';
import { fmtBytes, fmtDate, t } from '../../i18n';
import { StorageBar } from './AccountSection';
import { CopyButton, Row, SectionHead, Segmented } from './parts';

/** 仅管理员可见：注册方式、邀请码、用户。 */
export function AdminSection() {
  return (
    <>
      <a className="site-design-link" href="#/settings/site-theme">
        <span className="hub-symbol"><Palette size={21} /></span>
        <span><strong>{t('site.design')}</strong><small>{t('site.description')}</small></span>
        <ChevronRight size={18} />
      </a>
      <a className="site-design-link" href="#/settings/storage-admin">
        <span className="hub-symbol"><HardDrive size={21} /></span>
        <span><strong>{t('storage.admin')}</strong><small>{t('storage.adminHint')}</small></span>
        <ChevronRight size={18} />
      </a>
      <RegistrationBlock />
      <InvitesBlock />
      <UsersBlock />
    </>
  );
}

function LoadError({ title, error, retry }: { title: string; error: string; retry: () => void }) {
  return (
    <div className="list-error" role="alert">
      <AlertCircle size={18} aria-hidden />
      <div>
        <p className="list-error-t">{title}</p>
        <p className="muted">{error}</p>
      </div>
      <button className="btn btn-small" onClick={retry}>
        <RefreshCw size={14} aria-hidden />
        {t('common.retry')}
      </button>
    </div>
  );
}

const Skeleton = () => (
  <div className="table-skeleton" aria-busy="true" aria-label={t('common.loading')}>
    {[0, 1, 2].map((i) => (
      <span key={i} className="skeleton skeleton-line" />
    ))}
  </div>
);

// ---------------- 注册方式 ----------------
const REG_TEXT: Record<Registration, string> = {
  invite: t('settings.reg.inviteDesc'),
  open: t('settings.reg.openDesc'),
  closed: t('settings.reg.closedDesc'),
};

function RegistrationBlock() {
  const toast = useToast();
  const [s, setS] = useState<SiteSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.siteSettings().then(
      (v) => {
        setS(v);
        setName(v.site_name);
      },
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);

  const save = async (patch: Partial<SiteSettings>, msg: string) => {
    setSaving(true);
    setSaveError(null);
    try {
      const v = await api.putSiteSettings(patch);
      setS(v);
      setName(v.site_name);
      toast({ text: msg });
    } catch (e) {
      setSaveError(t('settings.saveFailed', { error: errorMessage(e) }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="reg-h">
      <SectionHead id="reg-h" title={t('settings.reg.title')}>
        {t('settings.reg.desc')}
      </SectionHead>
      {error ? (
        <LoadError title={t('settings.reg.loadFailed')} error={error} retry={load} />
      ) : !s ? (
        <Skeleton />
      ) : (
        <div className="set-block">
          <Row label={t('settings.reg.mode')}>
            <Segmented<Registration>
              label={t('settings.reg.mode')}
              value={s.registration}
              onChange={(v) =>
                v !== s.registration &&
                !saving &&
                void save({ registration: v }, v === 'closed' ? t('settings.reg.closedDone') : v === 'open' ? t('settings.reg.openDone') : t('settings.reg.inviteDone'))
              }
              options={[
                { value: 'invite', label: t('settings.reg.invite') },
                { value: 'open', label: t('settings.reg.open') },
                { value: 'closed', label: t('settings.reg.closed') },
              ]}
            />
            <p className="hint">{REG_TEXT[s.registration]}</p>
          </Row>
          <Row label={t('settings.reg.siteName')} htmlFor="site-name" hint={t('settings.reg.siteNameHint')}>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && name.trim() !== s.site_name) void save({ site_name: name.trim() }, t('settings.reg.siteNameSaved'));
              }}
            >
              <input id="site-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              <button className="btn btn-primary" type="submit" disabled={!name.trim() || name.trim() === s.site_name} aria-disabled={saving}>
                {t('common.save')}
              </button>
            </form>
          </Row>
          {saveError && (
            <p className="field-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              {saveError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------- 邀请码 ----------------
type InviteState = 'active' | 'used_up' | 'expired' | 'revoked';
function inviteState(i: Invite): InviteState {
  if (i.status) return i.status;
  if (i.revoked_at) return 'revoked';
  if (i.used_count >= i.max_uses) return 'used_up';
  if (Date.parse(i.expires_at) < Date.now()) return 'expired';
  return 'active';
}
const STATE_LABEL: Record<InviteState, string> = {
  active: t('settings.invites.state.active'),
  used_up: t('settings.invites.state.usedUp'),
  expired: t('settings.invites.state.expired'),
  revoked: t('settings.invites.state.revoked'),
};

/** 邀请链接以当前网页地址为准（服务端返回的 invite_url 依赖 NOTE_PUBLIC_URL 配置，开发环境可能不同）。 */
function inviteLink(i: Invite) {
  return i.invite_url || `${location.origin}${location.pathname}#/register?invite=${i.code}`;
}

function InvitesBlock() {
  const toast = useToast();
  const [items, setItems] = useState<Invite[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoke, setRevoke] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => {
    setError(null);
    api.listInvites().then(setItems, (e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  const doRevoke = async () => {
    if (!revoke) return;
    setBusy(true);
    setRevokeError(null);
    try {
      await api.revokeInvite(revoke.id);
      setItems((xs) => xs?.map((x) => (x.id === revoke.id ? { ...x, revoked_at: new Date().toISOString(), status: 'revoked' as const } : x)) ?? xs);
      toast({ text: t('settings.invites.revoked', { code: revoke.code }) });
      setRevoke(null);
    } catch (e) {
      setRevokeError(t('settings.invites.revokeFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  const active = items?.filter((i) => inviteState(i) === 'active') ?? [];
  const inactive = items?.filter((i) => inviteState(i) !== 'active') ?? [];
  const shown = showAll ? [...active, ...inactive] : active;

  return (
    <section className="settings-section" aria-labelledby="inv-h">
      <SectionHead
        id="inv-h"
        title={t('settings.invites.title')}
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            {t('settings.invites.create')}
          </button>
        }
      >
        {t('settings.invites.desc')}
      </SectionHead>
      {error ? (
        <LoadError title={t('settings.invites.loadFailed')} error={error} retry={load} />
      ) : !items ? (
        <Skeleton />
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<Ticket size={22} />} title={t('settings.invites.emptyTitle')} desc={t('settings.invites.emptyDesc')}>
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={15} aria-hidden />
              {t('settings.invites.create')}
            </button>
          </EmptyState>
        </div>
      ) : (
        <>
          {shown.length === 0 ? (
            <p className="muted panel-note">{t('settings.invites.noneActive')}</p>
          ) : (
            <ul className="data-list">
              {shown.map((i) => {
                const st = inviteState(i);
                return (
                  <li key={i.id} className={`data-row ${st !== 'active' ? 'is-dim' : ''}`}>
                    <div className="data-main">
                      <p className="data-title">
                        <code className="invite-code">{i.code}</code>
                        <span className={`chip chip-sm ${st === 'active' ? 'chip-ok' : ''}`}>{STATE_LABEL[st]}</span>
                        {i.note && <span className="data-note">{i.note}</span>}
                      </p>
                      <p className="data-meta">
                        <span className="num">{t('settings.invites.usedCount', { used: i.used_count, max: i.max_uses })}</span>
                        <span title={fullTime(i.expires_at)}>
                          {st === 'expired' ? t('settings.invites.expiredAt', { time: relTime(i.expires_at) }) : t('settings.invites.validUntil', { date: fmtDate(i.expires_at) })}
                        </span>
                        <span>{t('settings.createdAt', { time: relTime(i.created_at) })}</span>
                      </p>
                      {!!i.used_by?.length && (
                        <details className="used-by">
                          <summary>{t('settings.invites.usedBy', { count: i.used_by.length })}</summary>
                          <ul>
                            {i.used_by.map((u) => (
                              <li key={u.email + u.at}>
                                <span>{u.email}</span>
                                <span className="muted">{t('settings.invites.signedUpAt', { time: relTime(u.at) })}</span>
                              </li>
                            ))}
                          </ul>
                          {i.used_count > i.used_by.length && <p className="hint">{t('settings.invites.usedByExisting', { count: i.used_count - i.used_by.length })}</p>}
                        </details>
                      )}
                    </div>
                    {st === 'active' && (
                      <div className="data-actions">
                        <CopyButton text={inviteLink(i)} className="btn btn-small" label={t('settings.invites.copyLink')} copiedLabel={t('settings.invites.linkCopied')} />
                        <button className="icon-btn icon-btn-sm" title={t('settings.invites.revoke')} aria-label={t('settings.invites.revokeLabel', { code: i.code })} onClick={() => setRevoke(i)}>
                          <Ban size={15} />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {inactive.length > 0 && (
            <button className="text-link list-toggle" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
              {showAll ? t('settings.invites.showActive') : t('settings.invites.showInactive', { count: inactive.length })}
            </button>
          )}
        </>
      )}
      <CreateInviteDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(inv) => {
          setItems((xs) => [inv, ...(xs ?? [])]);
        }}
      />
      <ConfirmDialog
        open={!!revoke}
        title={t('settings.invites.revokeTitle')}
        message={revoke ? t('settings.invites.revokeMessage', { code: revoke.code }) : ''}
        confirmLabel={t('settings.invites.revoke')}
        danger
        busy={busy}
        error={revokeError}
        onConfirm={() => void doRevoke()}
        onClose={() => {
          setRevoke(null);
          setRevokeError(null);
        }}
      />
    </section>
  );
}

function CreateInviteDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (i: Invite) => void }) {
  const [uses, setUses] = useState('1');
  const [days, setDays] = useState('7');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Invite | null>(null);
  useEffect(() => {
    if (open) {
      setUses('1');
      setDays('7');
      setNote('');
      setError(null);
      setCreated(null);
    }
  }, [open]);
  const u = Number(uses);
  const d = Number(days);
  const usesBad = !Number.isInteger(u) || u < 1 || u > 100;
  const daysBad = !Number.isInteger(d) || d < 1 || d > 90;
  const submit = async () => {
    if (busy || usesBad || daysBad) return;
    setBusy(true);
    setError(null);
    try {
      const inv = await api.createInvite({ max_uses: u, expires_in_days: d, note: note.trim() || undefined });
      setCreated(inv);
      onCreated(inv);
    } catch (e) {
      setError(t('settings.invites.createFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };
  if (created)
    return (
      <Dialog
        open={open}
        title={t('settings.invites.createdTitle')}
        onClose={onClose}
        footer={
          <button className="btn btn-primary" onClick={onClose}>
            {t('settings.done')}
          </button>
        }
      >
        <p className="dialog-message">{t('settings.invites.createdMessage', { count: created.max_uses, date: fmtDate(created.expires_at) })}</p>
        <div className="token-reveal">
          <code className="token-value invite-big">{created.code}</code>
          <CopyButton text={created.code} className="btn" label={t('settings.invites.copyCode')} />
        </div>
        <div className="token-reveal">
          <code className="token-value">{inviteLink(created)}</code>
          <CopyButton text={inviteLink(created)} className="btn btn-primary" label={t('settings.invites.copyLink')} copiedLabel={t('settings.invites.linkCopied')} />
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open={open}
      title={t('settings.invites.create')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" type="submit" form="invite-form" disabled={usesBad || daysBad} aria-disabled={busy}>
            {busy && <span className="spinner spinner-xs" aria-hidden />}
            {t('settings.invites.generate')}
          </button>
        </>
      }
    >
      <form
        id="invite-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {error && (
          <div className="banner banner-error" role="alert">
            <AlertCircle size={16} aria-hidden />
            <span className="banner-text">{error}</span>
          </div>
        )}
        <div className="field-pair">
          <div className={`field ${usesBad ? 'has-error' : ''}`}>
            <label htmlFor="inv-uses">{t('settings.invites.maxUses')}</label>
            <input id="inv-uses" className="input num" type="number" inputMode="numeric" min={1} max={100} value={uses} onChange={(e) => setUses(e.target.value)} aria-describedby="inv-uses-h" aria-invalid={usesBad || undefined} />
            <p id="inv-uses-h" className={usesBad ? 'field-error' : 'hint'}>
              {t('settings.invites.maxUsesHint')}
            </p>
          </div>
          <div className={`field ${daysBad ? 'has-error' : ''}`}>
            <label htmlFor="inv-days">{t('settings.invites.days')}</label>
            <input id="inv-days" className="input num" type="number" inputMode="numeric" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} aria-describedby="inv-days-h" aria-invalid={daysBad || undefined} />
            <p id="inv-days-h" className={daysBad ? 'field-error' : 'hint'}>
              {t('settings.invites.daysHint')}
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="inv-note">
            {t('settings.invites.note')} <span className="optional">{t('settings.optional')}</span>
          </label>
          <input id="inv-note" className="input" value={note} maxLength={60} placeholder={t('settings.invites.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}

// ---------------- 用户 ----------------
type UserAction = {
  user: AdminUser;
  patch: { status?: 'active' | 'disabled'; role?: 'admin' | 'member'; email_verified?: boolean };
  title: string;
  message: string;
  /** 确认按钮文字 */
  button: string;
  /** 成功后的提示（整句，含邮箱） */
  done: string;
  danger?: boolean;
};

function UsersBlock() {
  const toast = useToast();
  const me = getUser();
  const [items, setItems] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<UserAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [quotaFor, setQuotaFor] = useState<{ user: AdminUser; kind: QuotaKind } | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.listUsers().then(setItems, (e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  const admins = items?.filter((u) => u.role === 'admin' && u.status === 'active').length ?? 0;
  const run = async () => {
    if (!action) return;
    setBusy(true);
    setActionError(null);
    try {
      const u = await api.patchUser(action.user.id, action.patch);
      setItems((xs) => xs?.map((x) => (x.id === u.id ? { ...x, ...u } : x)) ?? xs);
      toast({ text: action.done });
      setAction(null);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="users-h">
      <SectionHead id="users-h" title={t('settings.users.title')}>
        {t('settings.users.desc')}
      </SectionHead>
      {error ? (
        <LoadError title={t('settings.users.loadFailed')} error={error} retry={load} />
      ) : !items ? (
        <Skeleton />
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<Users size={22} />} title={t('settings.users.emptyTitle')} desc={t('settings.users.emptyDesc')} />
        </div>
      ) : (
        <ul className="data-list">
          {items.map((u) => {
            const self = u.id === me?.id;
            const lastAdmin = u.role === 'admin' && u.status === 'active' && admins <= 1;
            const email = u.email;
            const menu = [
              u.role === 'admin'
                ? {
                    label: t('settings.users.demote'),
                    icon: <ShieldOff size={16} />,
                    disabled: lastAdmin,
                    run: () =>
                      setAction({ user: u, patch: { role: 'member' }, title: t('settings.users.demoteTitle'), message: t('settings.users.demoteMessage', { email }), button: t('settings.users.demote'), done: t('settings.users.demoteDone', { email }) }),
                  }
                : {
                    label: t('settings.users.promote'),
                    icon: <Shield size={16} />,
                    disabled: u.status !== 'active',
                    run: () =>
                      setAction({ user: u, patch: { role: 'admin' }, title: t('settings.users.promoteTitle'), message: t('settings.users.promoteMessage', { email }), button: t('settings.users.promote'), done: t('settings.users.promoteDone', { email }) }),
                  },
              ...(!(u.email_verified ?? !!u.email_verified_at)
                ? [
                    {
                      label: t('settings.users.verify'),
                      icon: <MailCheck size={16} />,
                      run: () =>
                        setAction({ user: u, patch: { email_verified: true }, title: t('settings.users.verifyTitle'), message: t('settings.users.verifyMessage', { email }), button: t('settings.users.verify'), done: t('settings.users.verifyDone', { email }) }),
                    },
                  ]
                : []),
              { label: t('settings.users.imageQuota'), icon: <HardDrive size={16} />, run: () => setQuotaFor({ user: u, kind: 'images' }) },
              { label: t('settings.users.fileQuota'), icon: <FolderOpen size={16} />, run: () => setQuotaFor({ user: u, kind: 'files' }) },
              u.status === 'active'
                ? {
                    label: t('settings.users.disable'),
                    icon: <UserX size={16} />,
                    danger: true,
                    disabled: self || lastAdmin,
                    run: () =>
                      setAction({ user: u, patch: { status: 'disabled' }, title: t('settings.users.disableTitle'), message: t('settings.users.disableMessage', { email }), button: t('settings.users.disable'), done: t('settings.users.disableDone', { email }), danger: true }),
                  }
                : {
                    label: t('settings.users.enable'),
                    icon: <UserCheck size={16} />,
                    run: () =>
                      setAction({ user: u, patch: { status: 'active' }, title: t('settings.users.enableTitle'), message: t('settings.users.enableMessage', { email }), button: t('settings.users.enable'), done: t('settings.users.enableDone', { email }) }),
                  },
            ];
            return (
              <li key={u.id} className={`data-row ${u.status === 'disabled' ? 'is-dim' : ''}`}>
                <span className="avatar" aria-hidden>
                  {initialOf(u)}
                </span>
                <div className="data-main">
                  <p className="data-title">
                    <span className="user-row-name">{displayName(u)}</span>
                    {self && <span className="chip chip-sm">{t('settings.users.me')}</span>}
                    {u.role === 'admin' && <span className="chip chip-sm chip-accent">{t('settings.role.admin')}</span>}
                    {u.status === 'disabled' && <span className="chip chip-sm chip-danger">{t('settings.users.disabled')}</span>}
                    {!(u.email_verified ?? !!u.email_verified_at) && <span className="chip chip-sm chip-warn">{t('settings.users.unverified')}</span>}
                  </p>
                  <p className="data-meta">
                    <span className="data-mail">{u.email}</span>
                    <span>{u.last_login_at ? t('settings.users.lastLogin', { time: relTime(u.last_login_at) }) : t('settings.users.neverLoggedIn')}</span>
                    <span className="hide-xs">{t('settings.users.joined', { date: fmtDate(u.created_at) })}</span>
                    {u.storage && (
                      <span className={u.storage.used_bytes >= u.storage.quota_bytes * 0.95 ? 'text-danger' : undefined}>
                        {t(u.storage.custom ? 'settings.users.imagesUsageCustom' : 'settings.users.imagesUsage', { used: fmtBytes(u.storage.used_bytes), total: fmtBytes(u.storage.quota_bytes) })}
                      </span>
                    )}
                    {u.files_storage && (
                      <span className={u.files_storage.used_bytes >= u.files_storage.quota_bytes * 0.95 ? 'text-danger' : undefined}>
                        {t(u.files_storage.custom ? 'settings.users.filesUsageCustom' : 'settings.users.filesUsage', { used: fmtBytes(u.files_storage.used_bytes), total: fmtBytes(u.files_storage.quota_bytes) })}
                      </span>
                    )}
                  </p>
                </div>
                <Menu label={t('settings.users.actionsLabel', { email: u.email })} items={menu} />
              </li>
            );
          })}
        </ul>
      )}
      <QuotaDialog
        user={quotaFor?.user ?? null}
        kind={quotaFor?.kind ?? 'images'}
        onClose={() => setQuotaFor(null)}
        onSaved={(u) => {
          setItems((xs) => xs?.map((x) => (x.id === u.id ? { ...x, ...u } : x)) ?? xs);
          toast({ text: t(quotaFor?.kind === 'files' ? 'settings.quota.filesSaved' : 'settings.quota.imagesSaved', { email: u.email }) });
          setQuotaFor(null);
        }}
      />
      <ConfirmDialog
        open={!!action}
        title={action?.title ?? ''}
        message={action?.message ?? ''}
        confirmLabel={action?.button ?? ''}
        danger={action?.danger}
        busy={busy}
        error={actionError}
        onConfirm={() => void run()}
        onClose={() => {
          setAction(null);
          setActionError(null);
        }}
      />
    </section>
  );
}

/** 调整某个用户的图片空间（GB，可带一位小数）；「恢复默认」清除单独设置。 */
type QuotaKind = 'images' | 'files';

export function QuotaDialog({ user, kind, onClose, onSaved }: { user: AdminUser | null; kind: QuotaKind; onClose: () => void; onSaved: (u: AdminUser) => void }) {
  const [gb, setGb] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const storage = kind === 'files' ? user?.files_storage : user?.storage;
  const max = kind === 'files' ? 16384 : 1024;
  useEffect(() => {
    if (storage) setGb(String(Math.round((storage.quota_bytes / 1024 ** 3) * 10) / 10));
    setErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, kind]);
  const save = async (reset: boolean) => {
    if (!user || busy) return;
    const n = Number(gb);
    if (!reset && !(n >= 0.1 && n <= max)) return setErr(t('settings.quota.range', { max }));
    setBusy(true);
    setErr(null);
    try {
      const mb = reset ? null : Math.round(n * 1024);
      onSaved(await api.patchUser(user.id, kind === 'files' ? { files_quota_mb: mb } : { storage_quota_mb: mb }));
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!user}
      title={kind === 'files' ? t('settings.users.fileQuota') : t('settings.users.imageQuota')}
      onClose={onClose}
      footer={
        <>
          {storage?.custom && (
            <button className="btn btn-ghost push-right" onClick={() => void save(true)} disabled={busy}>
              {t('settings.quota.reset')}
            </button>
          )}
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={() => void save(false)} disabled={busy}>
            {busy ? t('common.saving') : t('common.save')}
          </button>
        </>
      }
    >
      {user && storage && (
        <div className="quota-now">
          <p className="muted">{user.email}</p>
          <StorageBar s={storage} kind={kind} />
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <label className="field-label" htmlFor="quota-gb">
          {t('settings.quota.limit')}
        </label>
        <input
          id="quota-gb"
          className={`input ${err ? 'is-invalid' : ''}`}
          inputMode="decimal"
          value={gb}
          onChange={(e) => {
            setGb(e.target.value);
            setErr(null);
          }}
          aria-invalid={!!err || undefined}
          aria-describedby="quota-hint"
          autoFocus
        />
        <p className="hint" id="quota-hint">
          {kind === 'files' ? t('settings.quota.filesHint') : t('settings.quota.imagesHint')}
        </p>
        {err && (
          <p className="field-error" role="alert">
            <AlertCircle size={15} aria-hidden />
            {err}
          </p>
        )}
      </form>
    </Dialog>
  );
}
