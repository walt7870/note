import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Ban, FolderOpen, HardDrive, MailCheck, Plus, RefreshCw, Shield, ShieldOff, Ticket, UserCheck, UserX, Users } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { AdminUser, Invite, Registration, SiteSettings } from '../../api/types';
import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { Menu } from '../../components/Menu';
import { EmptyState } from '../../components/Split';
import { useToast } from '../../components/Toast';
import { fullTime, relTime } from '../../lib/format';
import { displayName, getUser, initialOf } from '../../lib/settings';
import { formatBytes } from '../../lib/images';
import { StorageBar } from './AccountSection';
import { CopyButton, Row, SectionHead, Segmented } from './parts';

/** 仅管理员可见：注册方式、邀请码、用户。 */
export function AdminSection() {
  return (
    <>
      <RegistrationBlock />
      <InvitesBlock />
      <UsersBlock />
    </>
  );
}

function LoadError({ what, error, retry }: { what: string; error: string; retry: () => void }) {
  return (
    <div className="list-error" role="alert">
      <AlertCircle size={18} aria-hidden />
      <div>
        <p className="list-error-t">{what}加载失败</p>
        <p className="muted">{error}</p>
      </div>
      <button className="btn btn-small" onClick={retry}>
        <RefreshCw size={14} aria-hidden />
        重试
      </button>
    </div>
  );
}

const Skeleton = () => (
  <div className="table-skeleton" aria-busy="true" aria-label="正在加载">
    {[0, 1, 2].map((i) => (
      <span key={i} className="skeleton skeleton-line" />
    ))}
  </div>
);

// ---------------- 注册方式 ----------------
const REG_TEXT: Record<Registration, string> = {
  invite: '凭邀请码注册：登录页显示「用邀请码注册」，只有拿到邀请链接或邀请码的人能注册。',
  open: '开放注册：任何人都能用邮箱注册（仍需验证邮箱）。填了有效邀请码也会计入使用次数。',
  closed: '关闭注册：登录页不显示注册入口，已有账号不受影响。',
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
      setSaveError('保存失败：' + errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="reg-h">
      <SectionHead id="reg-h" title="注册与站点">
        这里的设置对整个站点生效。
      </SectionHead>
      {error ? (
        <LoadError what="站点设置" error={error} retry={load} />
      ) : !s ? (
        <Skeleton />
      ) : (
        <div className="set-block">
          <Row label="注册方式">
            <Segmented<Registration>
              label="注册方式"
              value={s.registration}
              onChange={(v) => v !== s.registration && !saving && void save({ registration: v }, v === 'closed' ? '已关闭注册' : v === 'open' ? '已改为开放注册' : '已改为凭邀请码注册')}
              options={[
                { value: 'invite', label: '凭邀请码' },
                { value: 'open', label: '开放注册' },
                { value: 'closed', label: '关闭' },
              ]}
            />
            <p className="hint">{REG_TEXT[s.registration]}</p>
          </Row>
          <Row label="站点名称" htmlFor="site-name" hint="显示在登录页标题和邮件里。">
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && name.trim() !== s.site_name) void save({ site_name: name.trim() }, '站点名称已保存');
              }}
            >
              <input id="site-name" className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              <button className="btn btn-primary" type="submit" disabled={!name.trim() || name.trim() === s.site_name} aria-disabled={saving}>
                保存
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
const STATE_LABEL: Record<InviteState, string> = { active: '有效', used_up: '已用完', expired: '已过期', revoked: '已作废' };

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
      toast({ text: `邀请码 ${revoke.code} 已作废` });
      setRevoke(null);
    } catch (e) {
      setRevokeError('作废失败：' + errorMessage(e));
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
        title="邀请码"
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            生成邀请码
          </button>
        }
      >
        把邀请链接发给对方，打开后会自动填好邀请码。
      </SectionHead>
      {error ? (
        <LoadError what="邀请码" error={error} retry={load} />
      ) : !items ? (
        <Skeleton />
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<Ticket size={22} />} title="还没有邀请码" desc="生成一个，把链接发给要邀请的人。">
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={15} aria-hidden />
              生成邀请码
            </button>
          </EmptyState>
        </div>
      ) : (
        <>
          {shown.length === 0 ? (
            <p className="muted panel-note">没有有效的邀请码。</p>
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
                        <span className="num">
                          已用 {i.used_count}/{i.max_uses}
                        </span>
                        <span title={fullTime(i.expires_at)}>{st === 'expired' ? `${relTime(i.expires_at)}过期` : `${fullTime(i.expires_at).slice(0, 10)} 前有效`}</span>
                        <span>创建于 {relTime(i.created_at)}</span>
                      </p>
                      {!!i.used_by?.length && (
                        <details className="used-by">
                          <summary>新注册的账号（{i.used_by.length}）</summary>
                          <ul>
                            {i.used_by.map((u) => (
                              <li key={u.email + u.at}>
                                <span>{u.email}</span>
                                <span className="muted">{relTime(u.at)}注册</span>
                              </li>
                            ))}
                          </ul>
                          {i.used_count > i.used_by.length && <p className="hint">另有 {i.used_count - i.used_by.length} 次用已注册的邮箱提交，没有新建账号，也计入使用次数。</p>}
                        </details>
                      )}
                    </div>
                    {st === 'active' && (
                      <div className="data-actions">
                        <CopyButton text={inviteLink(i)} className="btn btn-small" label="复制邀请链接" copiedLabel="链接已复制" />
                        <button className="icon-btn icon-btn-sm" title="作废" aria-label={`作废邀请码 ${i.code}`} onClick={() => setRevoke(i)}>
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
              {showAll ? '只看有效的' : `显示已用完、过期和作废的（${inactive.length}）`}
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
        title="作废邀请码？"
        message={revoke ? `作废后，${revoke.code} 和它的邀请链接不能再用来注册。已经用它注册的账号不受影响。` : ''}
        confirmLabel="作废"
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
      setError('生成失败：' + errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (created)
    return (
      <Dialog open={open} title="邀请码已生成" onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>完成</button>}>
        <p className="dialog-message">
          可以使用 {created.max_uses} 次，{fullTime(created.expires_at).slice(0, 10)} 前有效。把链接发给对方，打开后会自动填好邀请码。
        </p>
        <div className="token-reveal">
          <code className="token-value invite-big">{created.code}</code>
          <CopyButton text={created.code} className="btn" label="复制邀请码" />
        </div>
        <div className="token-reveal">
          <code className="token-value">{inviteLink(created)}</code>
          <CopyButton text={inviteLink(created)} className="btn btn-primary" label="复制邀请链接" copiedLabel="链接已复制" />
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open={open}
      title="生成邀请码"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="invite-form" disabled={usesBad || daysBad} aria-disabled={busy}>
            {busy && <span className="spinner spinner-xs" aria-hidden />}
            生成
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
            <label htmlFor="inv-uses">可用次数</label>
            <input id="inv-uses" className="input num" type="number" inputMode="numeric" min={1} max={100} value={uses} onChange={(e) => setUses(e.target.value)} aria-describedby="inv-uses-h" aria-invalid={usesBad || undefined} />
            <p id="inv-uses-h" className={usesBad ? 'field-error' : 'hint'}>
              1–100 次
            </p>
          </div>
          <div className={`field ${daysBad ? 'has-error' : ''}`}>
            <label htmlFor="inv-days">有效天数</label>
            <input id="inv-days" className="input num" type="number" inputMode="numeric" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} aria-describedby="inv-days-h" aria-invalid={daysBad || undefined} />
            <p id="inv-days-h" className={daysBad ? 'field-error' : 'hint'}>
              1–90 天
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="inv-note">
            备注 <span className="optional">可选</span>
          </label>
          <input id="inv-note" className="input" value={note} maxLength={60} placeholder="例如：组里同学" onChange={(e) => setNote(e.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}

// ---------------- 用户 ----------------
type UserAction = { user: AdminUser; patch: { status?: 'active' | 'disabled'; role?: 'admin' | 'member'; email_verified?: boolean }; title: string; message: string; confirm: string; danger?: boolean };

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
      toast({ text: `${action.confirm}：${action.user.email}` });
      setAction(null);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="users-h">
      <SectionHead id="users-h" title="用户">
        停用后对方立即退出登录、不能再登录，数据保留；可以随时重新启用。
      </SectionHead>
      {error ? (
        <LoadError what="用户列表" error={error} retry={load} />
      ) : !items ? (
        <Skeleton />
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<Users size={22} />} title="还没有其他用户" desc="生成邀请码，邀请别人注册。" />
        </div>
      ) : (
        <ul className="data-list">
          {items.map((u) => {
            const self = u.id === me?.id;
            const lastAdmin = u.role === 'admin' && u.status === 'active' && admins <= 1;
            const menu = [
              u.role === 'admin'
                ? { label: '取消管理员', icon: <ShieldOff size={16} />, disabled: lastAdmin, run: () => setAction({ user: u, patch: { role: 'member' }, title: '取消管理员？', message: `${u.email} 将变为普通成员，下次登录后不再看到「管理」。`, confirm: '已取消管理员' }) }
                : { label: '设为管理员', icon: <Shield size={16} />, disabled: u.status !== 'active', run: () => setAction({ user: u, patch: { role: 'admin' }, title: '设为管理员？', message: `${u.email} 将能管理邀请码、用户、注册方式和站点外观。对方重新登录后生效。`, confirm: '已设为管理员' }) },
              ...(!(u.email_verified ?? !!u.email_verified_at)
                ? [{ label: '标记邮箱已验证', icon: <MailCheck size={16} />, run: () => setAction({ user: u, patch: { email_verified: true }, title: '标记邮箱已验证？', message: `确认 ${u.email} 确实属于对方后再标记。标记后对方可以直接登录。`, confirm: '已标记为已验证' }) }]
                : []),
              { label: '调整图片空间', icon: <HardDrive size={16} />, run: () => setQuotaFor({ user: u, kind: 'images' }) },
              { label: '调整文件空间', icon: <FolderOpen size={16} />, run: () => setQuotaFor({ user: u, kind: 'files' }) },
              u.status === 'active'
                ? { label: '停用账号', icon: <UserX size={16} />, danger: true, disabled: self || lastAdmin, run: () => setAction({ user: u, patch: { status: 'disabled' }, title: '停用账号？', message: `${u.email} 会立即退出所有设备、不能再登录。笔记数据保留，可以随时重新启用。`, confirm: '已停用', danger: true }) }
                : { label: '重新启用', icon: <UserCheck size={16} />, run: () => setAction({ user: u, patch: { status: 'active' }, title: '重新启用账号？', message: `${u.email} 可以重新登录。`, confirm: '已启用' }) },
            ];
            return (
              <li key={u.id} className={`data-row ${u.status === 'disabled' ? 'is-dim' : ''}`}>
                <span className="avatar" aria-hidden>
                  {initialOf(u)}
                </span>
                <div className="data-main">
                  <p className="data-title">
                    <span className="user-row-name">{displayName(u)}</span>
                    {self && <span className="chip chip-sm">我</span>}
                    {u.role === 'admin' && <span className="chip chip-sm chip-accent">管理员</span>}
                    {u.status === 'disabled' && <span className="chip chip-sm chip-danger">已停用</span>}
                    {!(u.email_verified ?? !!u.email_verified_at) && <span className="chip chip-sm chip-warn">未验证邮箱</span>}
                  </p>
                  <p className="data-meta">
                    <span className="data-mail">{u.email}</span>
                    <span>{u.last_login_at ? `最近登录 ${relTime(u.last_login_at)}` : '还没登录过'}</span>
                    <span className="hide-xs">注册于 {fullTime(u.created_at).slice(0, 10)}</span>
                    {u.storage && (
                      <span className={u.storage.used_bytes >= u.storage.quota_bytes * 0.95 ? 'text-danger' : undefined}>
                        图片 {formatBytes(u.storage.used_bytes)} / {formatBytes(u.storage.quota_bytes)}
                        {u.storage.custom ? '（单独设置）' : ''}
                      </span>
                    )}
                    {u.files_storage && (
                      <span className={u.files_storage.used_bytes >= u.files_storage.quota_bytes * 0.95 ? 'text-danger' : undefined}>
                        文件 {formatBytes(u.files_storage.used_bytes)} / {formatBytes(u.files_storage.quota_bytes)}
                        {u.files_storage.custom ? '（单独设置）' : ''}
                      </span>
                    )}
                  </p>
                </div>
                <Menu label={`${u.email} 的操作`} items={menu} />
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
          toast({ text: `已调整${quotaFor?.kind === 'files' ? '文件' : '图片'}空间：${u.email}` });
          setQuotaFor(null);
        }}
      />
      <ConfirmDialog
        open={!!action}
        title={action?.title ?? ''}
        message={action?.message ?? ''}
        confirmLabel={action?.title.replace(/？$/, '') ?? ''}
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

function QuotaDialog({ user, kind, onClose, onSaved }: { user: AdminUser | null; kind: QuotaKind; onClose: () => void; onSaved: (u: AdminUser) => void }) {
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
    if (!reset && !(n >= 0.1 && n <= max)) return setErr(`请输入 0.1 到 ${max} 之间的数字（单位 GB）`);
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
      title={kind === 'files' ? '调整文件空间' : '调整图片空间'}
      onClose={onClose}
      footer={
        <>
          {storage?.custom && (
            <button className="btn btn-ghost push-right" onClick={() => void save(true)} disabled={busy}>
              恢复默认
            </button>
          )}
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void save(false)} disabled={busy}>
            {busy ? '保存中…' : '保存'}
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
          上限（GB）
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
          {kind === 'files' ? '调小不会删除已有文件，只是超出后不能再上传或转存。' : '调小不会删除已有图片，只是超出后不能再上传。'}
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
