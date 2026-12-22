import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Globe, KeyRound, Link2, Lock, Users } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { ShareInfo, ShareLink, ShareResType, ShareTargets } from '../api/types';
import { ConfirmDialog, Dialog } from './Dialog';
import { ListState } from './Split';
import { useToast } from './Toast';
import { CopyButton } from '../pages/settings/parts';
import { fullTime } from '../lib/format';
import { href } from '../lib/router';
import { t } from '../i18n';

// ───────────────────────────── 通用分享：个人 / 团队 / 公开链接 ─────────────────────────────

/** 公开链接：服务端配置了分享地址时用它，否则用当前页面地址拼（本机调试时）。 */
export function linkUrl(l: ShareLink): string | null {
  if (l.url) return l.url;
  if (!l.token) return null;
  return `${location.origin}${location.pathname}#/s/${l.token}`;
}

/** 「已分享给：A、B · 2 个公开链接」；没有分享时返回 null。 */
export function shareSummary(info: (Pick<ShareInfo, 'teams' | 'users'> & { links?: ShareLink[] }) | null | undefined): string | null {
  if (!info) return null;
  const parts = [
    ...info.teams.map((x) => (x.active ? x.name : t('sh.teamInactive', { name: x.name }))),
    ...info.users.map((x) => (x.active ? x.name : t('sh.userInactive', { name: x.name }))),
  ];
  const links = (info.links ?? []).filter((l) => l.state === 'active').length;
  const out: string[] = [];
  if (parts.length) out.push(t('sh.to', { list: parts.join(t('req.listSep')) }));
  if (links) out.push(t('sh.linkCount', { count: links }));
  return out.length ? out.join(' · ') : null;
}

/** 详情页顶部的分享条：当前分享情况 + 「分享」按钮（只给所有者用）。 */
export function ShareBar({
  type,
  id,
  title,
  onChanged,
  open: openProp,
  onOpenChange,
}: {
  type: ShareResType;
  id: string;
  title: string;
  onChanged?: () => void;
  /** 可由页面上的其他按钮打开对话框 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [openSelf, setOpenSelf] = useState(false);
  const open = openProp ?? openSelf;
  const setOpen = onOpenChange ?? setOpenSelf;
  useEffect(() => {
    let live = true;
    setInfo(null);
    api.getShares(type, id).then(
      (v) => live && setInfo(v),
      () => {
        /* 读不到时只显示按钮 */
      },
    );
    return () => {
      live = false;
    };
  }, [type, id]);
  const summary = shareSummary(info);
  const hasPublic = (info?.links ?? []).some((l) => l.state === 'active');
  return (
    <>
      <div className="req-sharebar">
        {hasPublic ? <Globe size={15} aria-hidden /> : summary ? <Users size={15} aria-hidden /> : <Lock size={15} aria-hidden />}
        <span className="req-sharebar-text">{info ? (summary ?? t('sh.private')) : '\u00a0'}</span>
        <button className="btn btn-small" onClick={() => setOpen(true)}>
          {t('sh.button')}
        </button>
      </div>
      <ShareDialog
        open={open}
        type={type}
        id={id}
        title={title}
        onClose={() => setOpen(false)}
        onChanged={(v) => {
          setInfo(v);
          onChanged?.();
        }}
      />
    </>
  );
}

const EXPIRY_HOURS = [1, 24, 24 * 7, 24 * 30] as const;

function expiryLabel(h: number | null) {
  if (h === null) return t('sh.link.never');
  if (h < 24) return t('sh.link.hours', { count: h });
  return t('sh.link.days', { count: h / 24 });
}

/** 生成 6 位访问码（去掉容易看混的字符）。 */
function randomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(6);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

export function ShareDialog({
  open,
  type,
  id,
  title,
  onClose,
  onChanged,
}: {
  open: boolean;
  type: ShareResType;
  id: string;
  title: string;
  onClose: () => void;
  onChanged?: (info: ShareInfo) => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<'people' | 'links'>('people');
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [targets, setTargets] = useState<ShareTargets | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [teams, setTeams] = useState<Set<string>>(new Set());
  const [users, setUsers] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    setLoadErr(null);
    setInfo(null);
    setTargets(null);
    Promise.all([api.getShares(type, id), api.shareTargets()]).then(
      ([s, tg]) => {
        setInfo(s);
        setTargets(tg);
        setTeams(new Set(s.teams.map((x) => x.id)));
        setUsers(new Set(s.users.map((x) => x.id)));
      },
      (e) => setLoadErr(errorMessage(e)),
    );
  };

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setTab('people');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, type, id]);

  const changed = (v: ShareInfo) => {
    setInfo(v);
    onChanged?.(v);
  };

  const toggle = (set: Set<string>, fn: (s: Set<string>) => void, x: string) => {
    const n = new Set(set);
    if (n.has(x)) n.delete(x);
    else n.add(x);
    fn(n);
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      // 只提交仍然可选的目标（对方已不在团队里的会被服务端拒绝）
      const okTeams = [...teams].filter((x) => targets?.teams.some((y) => y.id === x));
      const okUsers = [...users].filter((x) => targets?.users.some((y) => y.id === x));
      changed(await api.putShares(type, id, { teams: okTeams, users: okUsers }));
      toast({ text: t('sh.saved') });
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const noTeams = targets && targets.teams.length === 0;
  const ready = !!info && !!targets;
  return (
    <Dialog
      open={open}
      title={t('sh.title', { title: title || t('sh.untitled') })}
      onClose={onClose}
      wide
      footer={
        tab === 'people' && ready && !noTeams ? (
          <>
            <button className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {busy ? t('common.saving') : t('sh.save')}
            </button>
          </>
        ) : (
          <button className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        )
      }
    >
      <div className="segmented share-tabs" role="tablist" aria-label={t('sh.tabsLabel')}>
        <button role="tab" aria-selected={tab === 'people'} className={tab === 'people' ? 'is-on' : ''} onClick={() => setTab('people')}>
          <Users size={15} aria-hidden />
          {t('sh.tab.people')}
        </button>
        <button role="tab" aria-selected={tab === 'links'} className={tab === 'links' ? 'is-on' : ''} onClick={() => setTab('links')}>
          <Globe size={15} aria-hidden />
          {t('sh.tab.links')}
          {info && info.links.some((l) => l.state === 'active') ? <span className="share-tab-count">{info.links.filter((l) => l.state === 'active').length}</span> : null}
        </button>
      </div>

      {loadErr ? (
        <div className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          <span>{t('sh.loadFailed', { error: loadErr })}</span>
          <button className="btn btn-small" onClick={load}>
            {t('common.retry')}
          </button>
        </div>
      ) : !ready ? (
        <ListState loading />
      ) : tab === 'people' ? (
        <>
          <p className="muted req-share-desc">{t(type === 'vault' ? 'sh.descVault' : 'sh.desc')}</p>
          {noTeams ? (
            <div className="req-share-empty">
              <p>{t('sh.noTeams')}</p>
              <a className="btn btn-primary" href={href('/teams')} onClick={onClose}>
                <Users size={15} aria-hidden />
                {t('sh.goTeams')}
              </a>
            </div>
          ) : (
            <>
              <fieldset className="req-share-group">
                <legend>{t('sh.teams')}</legend>
                {targets.teams.map((tm) => (
                  <label key={tm.id} className="req-share-opt">
                    <input type="checkbox" checked={teams.has(tm.id)} onChange={() => toggle(teams, setTeams, tm.id)} />
                    <Users size={15} aria-hidden />
                    <span className="req-share-name">{tm.name}</span>
                  </label>
                ))}
              </fieldset>
              {targets.users.length > 0 && (
                <fieldset className="req-share-group">
                  <legend>{t('sh.people')}</legend>
                  <p className="hint">{t('sh.peopleHint')}</p>
                  {targets.users.map((u) => (
                    <label key={u.id} className="req-share-opt">
                      <input type="checkbox" checked={users.has(u.id)} onChange={() => toggle(users, setUsers, u.id)} />
                      <span className="avatar avatar-xs" aria-hidden>
                        {u.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="req-share-name">{u.name}</span>
                      <span className="muted req-share-mail">{u.email}</span>
                    </label>
                  ))}
                </fieldset>
              )}
            </>
          )}
          {err && (
            <p className="field-error" role="alert">
              <AlertCircle size={15} aria-hidden />
              {err}
            </p>
          )}
        </>
      ) : (
        <LinksPanel type={type} id={id} info={info} onChanged={changed} />
      )}
    </Dialog>
  );
}

function LinksPanel({ type, id, info, onChanged }: { type: ShareResType; id: string; info: ShareInfo; onChanged: (v: ShareInfo) => void }) {
  const isVault = type === 'vault';
  const [hours, setHours] = useState<number | null>(isVault ? 24 : 24 * 7);
  const [useCode, setUseCode] = useState(isVault);
  const [code, setCode] = useState(() => randomCode());
  const [views, setViews] = useState<number | null>(isVault ? 1 : null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    link: ShareLink;
    code: string | null;
  } | null>(null);
  const [revoking, setRevoking] = useState<ShareLink | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeErr, setRevokeErr] = useState<string | null>(null);

  const links = useMemo(() => info.links, [info.links]);

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const c = useCode ? code.trim() : '';
      const link = await api.createShareLink(type, id, {
        expires_in_hours: hours,
        code: c || undefined,
        max_views: views,
      });
      setCreated({ link, code: c || null });
      onChanged({ ...info, links: [link, ...info.links] });
      setCode(randomCode());
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setRevokeBusy(true);
    setRevokeErr(null);
    try {
      await api.revokeShareLink(revoking.id);
      onChanged({
        ...info,
        links: info.links.filter((l) => l.id !== revoking.id),
      });
      if (created?.link.id === revoking.id) setCreated(null);
      setRevoking(null);
    } catch (e) {
      setRevokeErr(errorMessage(e));
    } finally {
      setRevokeBusy(false);
    }
  };

  const hourOptions: (number | null)[] = isVault ? [...EXPIRY_HOURS] : [...EXPIRY_HOURS, null];
  return (
    <div className="share-links">
      <p className={isVault ? 'share-warn' : 'muted req-share-desc'}>
        {isVault ? <AlertCircle size={15} aria-hidden /> : null}
        {t(isVault ? 'sh.link.descVault' : 'sh.link.desc')}
      </p>
      {!info.public_url_configured && <p className="hint">{t('sh.link.noPublicUrl')}</p>}

      <div className="share-link-form">
        <label className="field">
          <span>{t('sh.link.expiry')}</span>
          <select className="input" value={hours === null ? '' : String(hours)} onChange={(e) => setHours(e.target.value === '' ? null : Number(e.target.value))}>
            {hourOptions.map((h) => (
              <option key={h ?? 'never'} value={h === null ? '' : String(h)}>
                {expiryLabel(h)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('sh.link.views')}</span>
          <select className="input" value={views === null ? '' : String(views)} onChange={(e) => setViews(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{t('sh.link.viewsUnlimited')}</option>
            {[1, 3, 10, 50].map((n) => (
              <option key={n} value={String(n)}>
                {t('sh.link.viewsN', { count: n })}
              </option>
            ))}
          </select>
        </label>
        <div className="field share-code-field">
          <label className="ack">
            <input type="checkbox" checked={useCode} onChange={(e) => setUseCode(e.target.checked)} />
            <span>{t('sh.link.useCode')}</span>
          </label>
          {useCode && (
            <div className="share-code-row">
              <input className="input" value={code} onChange={(e) => setCode(e.target.value)} maxLength={64} aria-label={t('sh.link.code')} autoComplete="off" spellCheck={false} />
              <button type="button" className="btn btn-small" onClick={() => setCode(randomCode())}>
                {t('sh.link.regen')}
              </button>
            </div>
          )}
        </div>
        <button className="btn btn-primary" disabled={busy || (useCode && code.trim().length < 4)} onClick={() => void create()}>
          <Link2 size={15} aria-hidden />
          {busy ? t('sh.link.creating') : t('sh.link.create')}
        </button>
      </div>
      {err && (
        <p className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          {err}
        </p>
      )}

      {created && (
        <div className="share-created" role="status">
          <p>
            <strong>{t('sh.link.created')}</strong>
            {created.code ? ' ' + t('sh.link.sendCodeApart') : ''}
          </p>
          <div className="share-created-row">
            <code className="share-url">{linkUrl(created.link) ?? ''}</code>
            {linkUrl(created.link) && <CopyButton text={linkUrl(created.link)!} className="btn btn-small" label={t('sh.link.copy')} />}
          </div>
          {created.code && (
            <div className="share-created-row">
              <KeyRound size={15} aria-hidden />
              <span>{t('sh.link.codeIs')}</span>
              <code>{created.code}</code>
              <CopyButton text={created.code} className="btn btn-small" label={t('sh.link.copyCode')} />
            </div>
          )}
        </div>
      )}

      <h3 className="share-sub">{t('sh.link.list')}</h3>
      {links.length === 0 ? (
        <p className="muted">{t('sh.link.none')}</p>
      ) : (
        <ul className="share-link-list">
          {links.map((l) => {
            const url = linkUrl(l);
            return (
              <li key={l.id} className={`share-link-item state-${l.state}`}>
                <div className="share-link-main">
                  <span className={`share-state share-state-${l.state}`}>{t(`sh.state.${l.state}` as const)}</span>
                  <span className="share-link-meta">
                    {l.expires_at ? t('sh.link.until', { time: fullTime(l.expires_at) }) : t('sh.link.never')}
                    {' · '}
                    {l.max_views
                      ? t('sh.link.viewed', {
                          count: l.view_count,
                          max: l.max_views,
                        })
                      : t('sh.link.viewedOpen', { count: l.view_count })}
                    {l.has_code ? ' · ' + t('sh.link.hasCode') : ''}
                  </span>
                </div>
                <div className="share-link-actions">
                  {url && l.state === 'active' && <CopyButton text={url} className="btn btn-small" label={t('sh.link.copy')} />}
                  <button className="btn btn-small btn-danger-text" onClick={() => setRevoking(l)}>
                    {t('sh.link.revoke')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!revoking}
        title={t('sh.link.revokeTitle')}
        message={t('sh.link.revokeMessage')}
        confirmLabel={t('sh.link.revoke')}
        danger
        busy={revokeBusy}
        error={revokeErr}
        onConfirm={() => void revoke()}
        onClose={() => {
          setRevoking(null);
          setRevokeErr(null);
        }}
      />
    </div>
  );
}
