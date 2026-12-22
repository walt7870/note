import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Globe,
  History,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  StickyNote,
  Trash2,
  UserRound,
  Users,
} from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { VAULT_KINDS, type VaultAccess, type VaultItem, type VaultKind, type VaultPlain } from '../api/types';
import { ConfirmDialog } from '../components/Dialog';
import { Menu } from '../components/Menu';
import { BackButton } from '../components/NoteView';
import { ShareBar } from '../components/ShareDialog';
import { ReadonlyBanner } from '../components/SharedContent';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { useToast } from '../components/Toast';
import { fullTime, relTime } from '../lib/format';
import { href, navigate, type Route } from '../lib/router';
import { t } from '../i18n';

type Scope = 'all' | 'mine' | 'shared';

/** 明文显示多久后自动隐藏 */
const REVEAL_MS = 30_000;

const changeListeners = new Set<() => void>();
function vaultChanged() {
  changeListeners.forEach((l) => l());
}

const kindLabel = (k: VaultKind) => t(`vault.kind.${k}` as const);

function KindIcon({ kind, size = 16 }: { kind: VaultKind; size?: number }) {
  if (kind === 'api_key') return <KeyRound size={size} aria-hidden />;
  if (kind === 'other') return <StickyNote size={size} aria-hidden />;
  return <UserRound size={size} aria-hidden />;
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 密钥箱：#/vault（?scope=mine|shared&kind=&q=），#/vault/new 新建，#/vault/<id> 查看。 */
export function VaultPage({ route }: { route: Route }) {
  const openId = route.parts[1];
  const scope = (['mine', 'shared'].includes(route.query.get('scope') ?? '') ? route.query.get('scope') : 'all') as Scope;
  const kind = (route.query.get('kind') ?? '') as VaultKind | '';
  const q = route.query.get('q') ?? '';
  const qs = route.query.toString();

  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(q);
  const seq = useRef(0);

  const go = (patch: Record<string, string>) => {
    const p = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const s = p.toString();
    navigate(`/vault${openId ? `/${openId}` : ''}${s ? `?${s}` : ''}`, true);
  };

  const load = useCallback(async () => {
    const my = ++seq.current;
    setError(null);
    try {
      const r = await api.listVault({ scope, kind, q: q || undefined });
      if (my === seq.current) setItems(r.items);
    } catch (e) {
      if (my === seq.current) setError(errorMessage(e));
    }
  }, [scope, kind, q]);

  useEffect(() => {
    setItems(null);
    void load();
  }, [load]);
  useEffect(() => {
    changeListeners.add(load);
    return () => {
      changeListeners.delete(load);
    };
  }, [load]);
  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    if (search.trim() === q) return;
    const h = window.setTimeout(() => go({ q: search.trim() }), 300);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const filtered = !!(kind || q);
  const backTo = `/vault${qs ? `?${qs}` : ''}`;
  const empty = filtered ? (
    <EmptyState compact icon={<Search size={22} />} title={t('vault.empty.filtered')}>
      <button className="btn" onClick={() => go({ kind: '', q: '' })}>
        {t('vault.empty.clearFilter')}
      </button>
    </EmptyState>
  ) : scope === 'shared' ? (
    <EmptyState compact icon={<Users size={22} />} title={t('vault.empty.sharedTitle')} desc={t('vault.empty.sharedDesc')} />
  ) : (
    <EmptyState compact icon={<ShieldCheck size={22} />} title={t('vault.empty.title')} desc={t('vault.empty.desc')}>
      <a className="btn btn-primary" href={href(`/vault/new${qs ? `?${qs}` : ''}`)}>
        <Plus size={15} aria-hidden />
        {t('vault.new')}
      </a>
    </EmptyState>
  );

  const list = (
    <>
      <PaneHeader title={t('vault.title')} sub={items ? t('vault.sub.count', { count: items.length }) : undefined}>
        <a className="btn btn-primary" href={href(`/vault/new${qs ? `?${qs}` : ''}`)}>
          <Plus size={15} aria-hidden />
          {t('vault.newShort')}
        </a>
      </PaneHeader>
      <div className="chips" role="tablist" aria-label={t('vault.scope.aria')}>
        {(['all', 'mine', 'shared'] as Scope[]).map((s) => (
          <button key={s} role="tab" aria-selected={scope === s} className={`fchip ${scope === s ? 'is-on' : ''}`} onClick={() => go({ scope: s === 'all' ? '' : s })}>
            {t(`vault.scope.${s}` as const)}
          </button>
        ))}
      </div>
      <div className="req-filters">
        <label className="req-search">
          <Search size={15} aria-hidden />
          <input
            className="input input-sm"
            type="search"
            value={search}
            placeholder={t('vault.search.placeholder')}
            aria-label={t('vault.search.aria')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select className="input input-sm req-status-select" value={kind} aria-label={t('vault.filter.kind')} onChange={(e) => go({ kind: e.target.value })}>
          <option value="">{t('vault.filter.anyKind')}</option>
          {VAULT_KINDS.map((k) => (
            <option key={k} value={k}>
              {kindLabel(k)}
            </option>
          ))}
        </select>
      </div>
      <div className="list-scroll">
        {!items || items.length === 0 ? (
          <ListState error={error} onRetry={() => void load()} loading={!items && !error} empty={empty} />
        ) : (
          <ul className="note-list" aria-label={t(`vault.scope.${scope}` as const)}>
            {items.map((v) => (
              <VaultRow key={v.id} v={v} active={v.id === openId} to={`/vault/${v.id}${qs ? `?${qs}` : ''}`} />
            ))}
          </ul>
        )}
      </div>
    </>
  );

  return (
    <Split
      wide
      list={list}
      hasDetail={!!openId}
      detail={
        openId === 'new' ? (
          <VaultEditor key="new" onBack={() => navigate(backTo)} onSaved={(v) => navigate(`/vault/${v.id}${qs ? `?${qs}` : ''}`, true)} />
        ) : openId ? (
          <VaultDetail key={openId} id={openId} onBack={() => navigate(backTo)} />
        ) : null
      }
      empty={
        <div className="vault-empty-detail">
          <ShieldCheck size={22} aria-hidden />
          <p className="muted">{t('vault.detail.empty')}</p>
        </div>
      }
    />
  );
}

function VaultRow({ v, active, to }: { v: VaultItem; active: boolean; to: string }) {
  const shared = v.shared && (v.shared.teams || v.shared.users || v.shared.links);
  const sub = v.username || (v.url ? hostOf(v.url) : '');
  return (
    <li className={`note-row vault-row ${active ? 'is-active' : ''}`}>
      <a className="row-main" href={href(to)} aria-current={active ? 'page' : undefined}>
        <span className={`vault-ic vault-ic-${v.kind}`}>
          <KindIcon kind={v.kind} />
        </span>
        <span className="row-body">
          <span className="row-title">{v.title}</span>
          {sub && <span className="row-excerpt">{sub}</span>}
          <span className="row-meta">
            <span className="chip">{kindLabel(v.kind)}</span>
            {!v.mine ? (
              <span className="req-owner">{t('shared.from', { name: v.owner.name })}</span>
            ) : shared ? (
              <span className="row-inline req-shared">
                {v.shared?.links ? <Globe size={12} aria-hidden /> : <Users size={12} aria-hidden />}
                {t('req.row.shared')}
              </span>
            ) : (
              <span className="row-inline">
                <Lock size={12} aria-hidden />
                {t('req.row.private')}
              </span>
            )}
            <time dateTime={v.updated_at}>{relTime(v.updated_at)}</time>
          </span>
        </span>
      </a>
    </li>
  );
}

// ───────────────────────────── 详情 ─────────────────────────────

function VaultDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [item, setItem] = useState<VaultItem | null>(null);
  const [error, setError] = useState<{ msg: string; notFound: boolean } | null>(null);
  const [editing, setEditing] = useState<VaultPlain | null>(null);
  const load = useCallback(() => {
    setError(null);
    api
      .getVaultItem(id)
      .then(setItem)
      .catch((e) =>
        setError({
          msg: errorMessage(e),
          notFound: e instanceof ApiError && e.status === 404,
        }),
      );
  }, [id]);
  useEffect(load, [load]);

  if (error || !item)
    return (
      <div className="note-view">
        <div className="doc-bar">
          <BackButton onBack={onBack} label={t('vault.crumb')} />
        </div>
        <div className="doc-scroll">
          <div className="doc-layout">
            <div className="article">{error ? <ListState error={error.msg} onRetry={error.notFound ? undefined : load} /> : <ListState loading />}</div>
          </div>
        </div>
      </div>
    );
  if (editing)
    return (
      <VaultEditor
        initial={item}
        plain={editing}
        onBack={() => setEditing(null)}
        onSaved={(v) => {
          setItem(v);
          setEditing(null);
        }}
      />
    );
  return <VaultView item={item} onBack={onBack} onEdit={setEditing} />;
}

/** 明文字段：默认遮住，点「显示」或「复制」时才向服务端取明文（每次都会记录）。 */
function SecretField({
  field,
  label,
  value,
  has,
  onReveal,
  busy,
}: {
  field: 'secret' | 'notes';
  label: string;
  value: string | null;
  has: boolean;
  onReveal: () => Promise<VaultPlain | null>;
  busy: boolean;
}) {
  const multiline = field === 'notes';
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  useEffect(() => {
    if (!shown) return;
    const h = window.setTimeout(() => setShown(false), REVEAL_MS);
    return () => window.clearTimeout(h);
  }, [shown]);
  if (!has)
    return (
      <div className="vault-field">
        <span className="vault-k">{label}</span>
        <span className="vault-v muted">{t('vault.field.none')}</span>
      </div>
    );
  const copy = async () => {
    const text = value ?? (await onReveal())?.[field] ?? null;
    if (text == null) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      setCopied('fail');
      setShown(true);
    }
    window.setTimeout(() => setCopied(null), 1600);
  };
  return (
    <div className="vault-field">
      <span className="vault-k">{label}</span>
      <span className={`vault-v vault-secret ${multiline ? 'is-multi' : ''}`}>
        {shown && value != null ? (
          <span className="vault-plain">{value}</span>
        ) : (
          <span className="vault-mask" aria-label={t('vault.field.hidden')}>
            ••••••••••
          </span>
        )}
      </span>
      <span className="vault-acts">
        <button
          className="btn btn-small"
          disabled={busy}
          aria-pressed={shown}
          onClick={async () => {
            if (shown) return setShown(false);
            if (value == null && !(await onReveal())) return;
            setShown(true);
          }}
        >
          {shown ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
          {shown ? t('vault.hide') : t('vault.show')}
        </button>
        {!multiline && (
          <button className="btn btn-small" disabled={busy} onClick={() => void copy()}>
            <Copy size={14} aria-hidden />
            <span aria-live="polite">{copied === 'ok' ? t('common.copied') : copied === 'fail' ? t('settings.copyFailed') : t('common.copy')}</span>
          </button>
        )}
      </span>
    </div>
  );
}

function PlainField({ label, value, link }: { label: string; value: string; link?: boolean }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  return (
    <div className="vault-field">
      <span className="vault-k">{label}</span>
      <span className="vault-v">
        {link ? (
          <a href={value} target="_blank" rel="noreferrer noopener">
            {value}
          </a>
        ) : (
          value
        )}
      </span>
      <span className="vault-acts">
        <button
          className="btn btn-small"
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            })
          }
        >
          <Copy size={14} aria-hidden />
          <span aria-live="polite">{copied ? t('common.copied') : t('common.copy')}</span>
        </button>
      </span>
    </div>
  );
}

function VaultView({ item, onBack, onEdit }: { item: VaultItem; onBack: () => void; onEdit: (p: VaultPlain) => void }) {
  const toast = useToast();
  const [plain, setPlain] = useState<VaultPlain | null>(null);
  const [revealBusy, setRevealBusy] = useState(false);
  const [revealErr, setRevealErr] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [logKey, setLogKey] = useState(0);
  const mine = item.mine;

  // 明文只在页面上停留 REVEAL_MS，过后丢掉，再看要重新取（重新记录）
  useEffect(() => {
    if (!plain) return;
    const h = window.setTimeout(() => setPlain(null), REVEAL_MS);
    return () => window.clearTimeout(h);
  }, [plain]);

  const reveal = async () => {
    setRevealBusy(true);
    setRevealErr(null);
    try {
      const p = await api.revealVaultItem(item.id);
      setPlain(p);
      setLogKey((k) => k + 1);
      return p;
    } catch (e) {
      setRevealErr(errorMessage(e));
      return null;
    } finally {
      setRevealBusy(false);
    }
  };

  const startEdit = async () => {
    const p = plain ?? (await reveal());
    if (p) onEdit(p);
  };

  const doDelete = async () => {
    setDeleteBusy(true);
    setDeleteErr(null);
    try {
      await api.deleteVaultItem(item.id);
      vaultChanged();
      toast({ text: t('vault.deleted', { title: item.title }) });
      onBack();
    } catch (e) {
      setDeleteErr(errorMessage(e));
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <article className="note-view vault-view" aria-label={item.title}>
      <div className="doc-bar">
        <BackButton onBack={onBack} label={t('vault.crumb')} />
        <nav className="crumb" aria-label={t('vault.crumbLabel')}>
          <span>{t('vault.crumb')}</span>
          <span className="crumb-part crumb-current">
            <ChevronRight size={14} aria-hidden />
            <b>{item.title}</b>
          </span>
        </nav>
        {mine && (
          <div className="note-actions">
            <button className="btn" disabled={revealBusy} onClick={() => void startEdit()}>
              <Pencil size={15} aria-hidden />
              {t('vault.edit')}
            </button>
            <button className="btn btn-primary" onClick={() => setShareOpen(true)}>
              <Share2 size={15} aria-hidden />
              {t('sh.button')}
            </button>
            <Menu
              label={t('req.action.more')}
              items={[
                {
                  label: t('vault.delete'),
                  icon: <Trash2 size={16} />,
                  danger: true,
                  run: () => setDeleteOpen(true),
                },
              ]}
            />
          </div>
        )}
      </div>
      <div className="doc-scroll">
        <div className="doc-layout">
          <div className="article">
            <div className="vault-head">
              <span className={`vault-ic vault-ic-lg vault-ic-${item.kind}`}>
                <KindIcon kind={item.kind} size={22} />
              </span>
              <div>
                <h1 className="vault-title">{item.title}</h1>
                <p className="muted vault-meta">
                  {kindLabel(item.kind)}
                  {' · '}
                  {mine ? t('vault.meta.mine') : t('vault.meta.owner', { name: item.owner.name })}
                  {' · '}
                  <span
                    title={t('req.meta.created', {
                      time: fullTime(item.created_at),
                    })}
                  >
                    {t('req.meta.updated', { time: relTime(item.updated_at) })}
                  </span>
                </p>
              </div>
            </div>

            {mine ? (
              <ShareBar type="vault" id={item.id} title={item.title} open={shareOpen} onOpenChange={setShareOpen} onChanged={vaultChanged} />
            ) : (
              <ReadonlyBanner owner={item.owner.name} via={item.via} />
            )}

            <div className="vault-fields">
              <PlainField label={t('vault.field.url')} value={item.url} link={/^https?:\/\//i.test(item.url)} />
              <PlainField label={t('vault.field.username')} value={item.username} />
              <SecretField
                field="secret"
                label={t(item.kind === 'api_key' ? 'vault.field.key' : 'vault.field.secret')}
                value={plain?.secret ?? null}
                has={item.has_secret}
                onReveal={reveal}
                busy={revealBusy}
              />
              <SecretField field="notes" label={t('vault.field.notes')} value={plain?.notes ?? null} has={item.has_notes} onReveal={reveal} busy={revealBusy} />
            </div>
            {revealErr && (
              <p className="field-error" role="alert">
                <AlertCircle size={15} aria-hidden />
                {revealErr}
              </p>
            )}
            <p className="hint vault-audit-hint">
              <ShieldCheck size={14} aria-hidden />
              {mine ? t('vault.hint.owner') : t('vault.hint.reader')}
            </p>

            {mine && <AccessLog id={item.id} refresh={logKey} />}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={deleteOpen}
        title={t('vault.deleteTitle')}
        message={t('vault.deleteMessage', { title: item.title })}
        confirmLabel={t('common.delete')}
        danger
        busy={deleteBusy}
        error={deleteErr}
        onConfirm={() => void doDelete()}
        onClose={() => {
          setDeleteOpen(false);
          setDeleteErr(null);
        }}
      />
    </article>
  );
}

function AccessLog({ id, refresh }: { id: string; refresh: number }) {
  const [items, setItems] = useState<VaultAccess[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    setErr(null);
    api.vaultAccessLog(id).then(
      (r) => setItems(r.items),
      (e) => setErr(errorMessage(e)),
    );
  }, [id]);
  useEffect(load, [load, refresh]);
  return (
    <section className="vault-log" aria-labelledby="vault-log-h">
      <h2 id="vault-log-h" className="vault-log-h">
        <History size={15} aria-hidden />
        {t('vault.log.title')}
      </h2>
      {err ? (
        <ListState error={err} onRetry={load} />
      ) : !items ? (
        <ListState loading />
      ) : items.length === 0 ? (
        <p className="muted">{t('vault.log.empty')}</p>
      ) : (
        <ul className="vault-log-list">
          {items.map((a, i) => (
            <li key={i}>
              <span className="vault-log-who">{a.viewer ? a.viewer.name : t('vault.log.public')}</span>
              <span className="chip">{t(`vault.log.via.${a.via}` as const)}</span>
              <time dateTime={a.at} title={fullTime(a.at)}>
                {relTime(a.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ───────────────────────────── 新建与编辑 ─────────────────────────────

function VaultEditor({ initial, plain, onBack, onSaved }: { initial?: VaultItem; plain?: VaultPlain; onBack: () => void; onSaved: (v: VaultItem) => void }) {
  const toast = useToast();
  const [kind, setKind] = useState<VaultKind>(initial?.kind ?? 'login');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [username, setUsername] = useState(initial?.username ?? '');
  const [secret, setSecret] = useState(plain?.secret ?? '');
  const [notes, setNotes] = useState(plain?.notes ?? '');
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const save = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!title.trim()) return setErr(t('vault.form.titleRequired'));
    setBusy(true);
    setErr(null);
    try {
      const body = {
        kind,
        title: title.trim(),
        url: url.trim(),
        username,
        secret,
        notes,
      };
      const v = initial
        ? await api.patchVaultItem(initial.id, {
            ...body,
            secret: secret || null,
            notes: notes || null,
            version: conflict ? undefined : initial.version,
          })
        : await api.createVaultItem(body);
      vaultChanged();
      toast({ text: t('vault.saved') });
      onSaved(v);
    } catch (e2) {
      if (e2 instanceof ApiError && e2.status === 409) {
        setConflict(true);
        setErr(t('vault.form.conflict'));
      } else setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  const secretLabel = t(kind === 'api_key' ? 'vault.field.key' : 'vault.field.secret');
  return (
    <form className="note-view vault-view" onSubmit={(e) => void save(e)} aria-label={initial ? t('vault.form.editTitle') : t('vault.form.newTitle')}>
      <div className="doc-bar">
        <BackButton onBack={onBack} label={initial ? t('common.cancel') : t('vault.crumb')} />
        <nav className="crumb" aria-label={t('vault.crumbLabel')}>
          <span>{t('vault.crumb')}</span>
          <span className="crumb-part crumb-current">
            <ChevronRight size={14} aria-hidden />
            <b>{initial ? t('vault.form.editTitle') : t('vault.form.newTitle')}</b>
          </span>
        </nav>
        <div className="note-actions">
          <button type="button" className="btn" onClick={onBack}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? t('common.saving') : conflict ? t('vault.form.overwrite') : t('common.save')}
          </button>
        </div>
      </div>
      <div className="doc-scroll">
        <div className="doc-layout">
          <div className="article vault-form">
            <p className="hint vault-audit-hint">
              <Lock size={14} aria-hidden />
              {t('vault.form.encrypted')}
            </p>
            <div className="field">
              <label htmlFor="vf-kind">{t('vault.field.kind')}</label>
              <select id="vf-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as VaultKind)}>
                {VAULT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {kindLabel(k)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="vf-title">{t('vault.field.title')}</label>
              <input
                id="vf-title"
                className="input"
                value={title}
                maxLength={200}
                required
                autoFocus={!initial}
                placeholder={t('vault.form.titlePlaceholder')}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="vf-url">{t('vault.field.url')}</label>
              <input
                id="vf-url"
                className="input"
                value={url}
                maxLength={2000}
                inputMode="url"
                placeholder="https://"
                autoComplete="off"
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
            {kind !== 'api_key' && (
              <div className="field">
                <label htmlFor="vf-user">{t('vault.field.username')}</label>
                <input id="vf-user" className="input" value={username} maxLength={500} autoComplete="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
              </div>
            )}
            <div className="field">
              <label htmlFor="vf-secret">{secretLabel}</label>
              <div className="vault-secret-input">
                <input
                  id="vf-secret"
                  className="input mono"
                  type={showSecret ? 'text' : 'password'}
                  value={secret}
                  maxLength={10000}
                  autoComplete="new-password"
                  spellCheck={false}
                  onChange={(e) => setSecret(e.target.value)}
                />
                <button type="button" className="btn btn-small" aria-pressed={showSecret} onClick={() => setShowSecret((s) => !s)}>
                  {showSecret ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
                  {showSecret ? t('vault.hide') : t('vault.show')}
                </button>
              </div>
            </div>
            <div className="field">
              <label htmlFor="vf-notes">{t('vault.field.notes')}</label>
              <textarea
                id="vf-notes"
                className="input vault-notes"
                rows={5}
                value={notes}
                maxLength={20000}
                placeholder={t('vault.form.notesPlaceholder')}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            {err && (
              <p className="field-error" role="alert">
                <AlertCircle size={15} aria-hidden />
                {err}
              </p>
            )}
          </div>
        </div>
      </div>
    </form>
  );
}
