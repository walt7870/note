import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, KeyRound, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { ApiTokenInfo, TokenScope } from '../../api/types';
import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { EmptyState } from '../../components/Split';
import { useToast } from '../../components/Toast';
import { fullTime, relTime } from '../../lib/format';
import { getBaseUrl } from '../../lib/settings';
import { t } from '../../i18n';
import { rich } from '../../i18n/rich';
import { CopyButton, SectionHead } from './parts';

const SCOPES: { value: TokenScope; label: string; desc: string }[] = [
  { value: 'read', label: t('settings.tokens.scope.read'), desc: t('settings.tokens.scope.readDesc') },
  { value: 'usage', label: t('settings.tokens.scope.usage'), desc: t('settings.tokens.scope.usageDesc') },
  { value: 'write', label: t('settings.tokens.scope.write'), desc: t('settings.tokens.scope.writeDesc') },
  { value: 'secrets', label: t('settings.tokens.scope.secrets'), desc: t('settings.tokens.scope.secretsDesc') },
];
const scopeList = (s: ApiTokenInfo['scopes']) => (Array.isArray(s) ? s : String(s).split(',').filter(Boolean)) as TokenScope[];
const scopeLabel = (s: string) => SCOPES.find((x) => x.value === s)?.label ?? s;

export function TokensSection() {
  const toast = useToast();
  const [items, setItems] = useState<ApiTokenInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [revoke, setRevoke] = useState<ApiTokenInfo | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.listTokens().then(setItems, (e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  const doRevoke = async () => {
    if (!revoke) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await api.revokeToken(revoke.id);
      setItems((xs) => xs?.filter((x) => x.id !== revoke.id) ?? xs);
      toast({ text: t('settings.tokens.revoked', { name: revoke.name }) });
      setRevoke(null);
    } catch (e) {
      setRevokeError(t('settings.tokens.revokeFailed', { error: errorMessage(e) }));
    } finally {
      setRevoking(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="tokens-h">
      <SectionHead
        id="tokens-h"
        title={t('settings.tokens.title')}
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            {t('settings.tokens.new')}
          </button>
        }
      >
        {t('settings.tokens.desc')}
      </SectionHead>

      {error ? (
        <div className="list-error" role="alert">
          <AlertCircle size={18} aria-hidden />
          <div>
            <p className="list-error-t">{t('settings.tokens.loadFailed')}</p>
            <p className="muted">{error}</p>
          </div>
          <button className="btn btn-small" onClick={load}>
            <RefreshCw size={14} aria-hidden />
            {t('common.retry')}
          </button>
        </div>
      ) : !items ? (
        <div className="table-skeleton" aria-busy="true" aria-label={t('common.loading')}>
          {[0, 1].map((i) => (
            <span key={i} className="skeleton skeleton-line" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<KeyRound size={22} />} title={t('settings.tokens.emptyTitle')} desc={t('settings.tokens.emptyDesc')}>
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={15} aria-hidden />
              {t('settings.tokens.new')}
            </button>
          </EmptyState>
        </div>
      ) : (
        <ul className="data-list">
          {items.map((tk) => (
            <li key={tk.id} className="data-row">
              <span className="tile tile-sm" aria-hidden>
                <KeyRound size={16} />
              </span>
              <div className="data-main">
                <p className="data-title">{tk.name}</p>
                <p className="data-meta">
                  {scopeList(tk.scopes).map((s) => (
                    <span key={s} className={`chip chip-sm ${s === 'write' ? 'chip-warn' : ''}`}>
                      {scopeLabel(s)}
                    </span>
                  ))}
                  <span title={fullTime(tk.created_at)}>{t('settings.tokens.createdAt', { time: relTime(tk.created_at) })}</span>
                  <span>{tk.last_used_at ? t('settings.tokens.lastUsed', { time: relTime(tk.last_used_at) }) : t('settings.tokens.neverUsed')}</span>
                </p>
              </div>
              <button className="btn btn-ghost btn-danger-text" onClick={() => setRevoke(tk)} aria-label={t('settings.tokens.revokeLabel', { name: tk.name })}>
                <Trash2 size={15} aria-hidden />
                <span className="hide-xs">{t('settings.tokens.revoke')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Guide />

      <CreateTokenDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(tk) => setItems((xs) => [tk, ...(xs ?? [])])}
      />
      <ConfirmDialog
        open={!!revoke}
        title={t('settings.tokens.revokeTitle')}
        message={revoke ? t('settings.tokens.revokeMessage', { name: revoke.name }) : ''}
        confirmLabel={t('settings.tokens.revoke')}
        danger
        busy={revoking}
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

/** 怎么用：note CLI 与 MCP。令牌不写进命令参数（会留在 shell 历史里），由 note login 从标准输入读取。 */
function Guide({ token }: { token?: string }) {
  const base = getBaseUrl();
  const login = `note login --base-url ${base}`;
  const mcp = 'claude mcp add -s user note -- note-mcp';
  const mcpWrite = 'claude mcp add -s user note -e NOTE_MCP_WRITE=1 -- note-mcp';
  return (
    <div className="guide">
      <h3 className="set-h">{t('settings.tokens.guide.title')}</h3>
      <ol className="guide-steps">
        <li>
          <p>
            {rich(token ? 'settings.tokens.guide.cliBodyNew' : 'settings.tokens.guide.cliBody', {
              title: <b>{t('settings.tokens.guide.cliTitle')}</b>,
              path: <code>~/.config/note/config.json</code>,
            })}
          </p>
          <CodeLine text={login} />
          <p className="hint">
            {rich('settings.tokens.guide.cliHint', { baseUrl: <code>NOTE_BASE_URL</code>, token: <code>NOTE_TOKEN</code>, status: <code>note status</code> })}
          </p>
        </li>
        <li>
          <p>
            {rich('settings.tokens.guide.mcpBody', { title: <b>{t('settings.tokens.guide.mcpTitle')}</b> })}
          </p>
          <CodeLine text={mcp} />
          <p className="hint">{t('settings.tokens.guide.mcpWrite')}</p>
          <CodeLine text={mcpWrite} />
          <p className="hint">{rich('settings.tokens.guide.codex', { cmd: <code>codex mcp add note -- note-mcp</code> })}</p>
        </li>
      </ol>
      <p className="hint guide-scope">{t('settings.tokens.guide.scopeTip')}</p>
    </div>
  );
}

function CodeLine({ text }: { text: string }) {
  return (
    <div className="code-line">
      <code>{text}</code>
      <CopyButton text={text} className="btn btn-ghost btn-small" label={t('common.copy')} />
    </div>
  );
}

function CreateTokenDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (t: ApiTokenInfo) => void }) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Set<TokenScope>>(new Set(['read', 'usage']));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [created, setCreated] = useState<(ApiTokenInfo & { token: string }) | null>(null);
  const [ack, setAck] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setScopes(new Set(['read', 'usage']));
      setError(null);
      setNameError(null);
      setCreated(null);
      setAck(false);
    }
  }, [open]);

  const submit = async () => {
    if (busy) return;
    if (!name.trim()) return setNameError(t('settings.tokens.nameRequired'));
    if (!scopes.size) return setError(t('settings.tokens.scopeRequired'));
    setBusy(true);
    setError(null);
    try {
      const order: TokenScope[] = ['read', 'usage', 'write', 'secrets'];
      const tk = await api.createToken(name.trim(), order.filter((s) => scopes.has(s)));
      setCreated(tk);
      const { token, ...info } = tk;
      void token;
      onCreated(info);
    } catch (e) {
      setError(t('settings.tokens.createFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  // 已显示过令牌值：关闭前确认用户已经复制
  const close = () => {
    if (created && !ack) return;
    onClose();
  };

  if (created)
    return (
      <Dialog
        open={open}
        title={t('settings.tokens.createdTitle')}
        onClose={close}
        wide
        required={!ack}
        footer={
          <>
            <label className="ack">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              {t('settings.tokens.ack')}
            </label>
            <button className="btn btn-primary" onClick={onClose} disabled={!ack}>
              {t('settings.done')}
            </button>
          </>
        }
      >
        <div className="banner banner-warn token-warn">
          <ShieldAlert size={16} aria-hidden />
          <span className="banner-text">
            {rich('settings.tokens.onceBody', { title: <strong>{t('settings.tokens.onceTitle')}</strong> })}
          </span>
        </div>
        <div className="token-reveal">
          <span className="sr-only">{t('settings.tokens.valueLabel', { name: created.name })}</span>
          <code className="token-value" tabIndex={0}>
            {created.token}
          </code>
          <CopyButton text={created.token} className="btn btn-primary" label={t('settings.tokens.copyToken')} />
        </div>
        <p className="token-scopes">
          {t('settings.tokens.scopesLabel')}
          {scopeList(created.scopes).map((s) => (
            <span key={s} className={`chip chip-sm ${s === 'write' ? 'chip-warn' : ''}`}>
              {scopeLabel(s)}
            </span>
          ))}
        </p>
        <Guide token={created.token} />
      </Dialog>
    );

  return (
    <Dialog
      open={open}
      title={t('settings.tokens.newTitle')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" type="submit" form="token-form" aria-disabled={busy}>
            {busy && <span className="spinner spinner-xs" aria-hidden />}
            {busy ? t('settings.tokens.creating') : t('settings.tokens.create')}
          </button>
        </>
      }
    >
      <form
        id="token-form"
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
        <div className={`field ${nameError ? 'has-error' : ''}`}>
          <label htmlFor="token-name">{t('settings.tokens.name')}</label>
          <input
            id="token-name"
            className="input"
            value={name}
            maxLength={60}
            autoFocus
            placeholder={t('settings.tokens.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
              setNameError(null);
            }}
            aria-invalid={!!nameError || undefined}
            aria-describedby={nameError ? 'token-name-err' : undefined}
          />
          {nameError && (
            <p className="field-error" id="token-name-err" role="alert">
              <AlertCircle size={15} aria-hidden />
              {nameError}
            </p>
          )}
        </div>
        <fieldset className="field scope-set">
          <legend className="field-label">{t('settings.tokens.scopes')}</legend>
          {SCOPES.map((s) => (
            <label key={s.value} className={`scope-opt ${scopes.has(s.value) ? 'is-on' : ''} ${s.value === 'secrets' ? 'scope-danger' : ''}`}>
              <input
                type="checkbox"
                checked={scopes.has(s.value)}
                onChange={(e) => {
                  setError(null);
                  setScopes((cur) => {
                    const n = new Set(cur);
                    if (e.target.checked) n.add(s.value);
                    else n.delete(s.value);
                    return n;
                  });
                }}
              />
              <span className="scope-text">
                <span className="scope-name">
                  {s.label} <code>{s.value}</code>
                </span>
                <span className="hint">{s.desc}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </form>
    </Dialog>
  );
}
