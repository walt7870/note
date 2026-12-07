import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, KeyRound, Plus, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../api/client';
import type { ApiTokenInfo, TokenScope } from '../../api/types';
import { ConfirmDialog, Dialog } from '../../components/Dialog';
import { EmptyState } from '../../components/Split';
import { useToast } from '../../components/Toast';
import { fullTime, relTime } from '../../lib/format';
import { getBaseUrl } from '../../lib/settings';
import { CopyButton, SectionHead } from './parts';

const SCOPES: { value: TokenScope; label: string; desc: string }[] = [
  { value: 'read', label: '读取', desc: '检索、查看笔记和知识库' },
  { value: 'usage', label: '登记使用', desc: '记录某条笔记被哪篇文章、哪个视频用作素材' },
  { value: 'write', label: '写入', desc: '新建速记、修改和整理笔记' },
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
      toast({ text: `已吊销「${revoke.name}」，使用它的工具会立即失去访问权限` });
      setRevoke(null);
    } catch (e) {
      setRevokeError('吊销失败：' + errorMessage(e));
    } finally {
      setRevoking(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="tokens-h">
      <SectionHead
        id="tokens-h"
        title="API 令牌"
        actions={
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus size={15} aria-hidden />
            新建令牌
          </button>
        }
      >
        给 note 命令行、Claude Code / Codex 的 MCP 或自己的脚本使用。令牌只能访问你自己的笔记，权限按下面勾选的范围限制。
      </SectionHead>

      {error ? (
        <div className="list-error" role="alert">
          <AlertCircle size={18} aria-hidden />
          <div>
            <p className="list-error-t">令牌列表加载失败</p>
            <p className="muted">{error}</p>
          </div>
          <button className="btn btn-small" onClick={load}>
            <RefreshCw size={14} aria-hidden />
            重试
          </button>
        </div>
      ) : !items ? (
        <div className="table-skeleton" aria-busy="true" aria-label="正在加载">
          {[0, 1].map((i) => (
            <span key={i} className="skeleton skeleton-line" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="panel-empty">
          <EmptyState compact icon={<KeyRound size={22} />} title="还没有令牌" desc="需要让命令行或 AI 工具读取笔记时，新建一个。">
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              <Plus size={15} aria-hidden />
              新建令牌
            </button>
          </EmptyState>
        </div>
      ) : (
        <ul className="data-list">
          {items.map((t) => (
            <li key={t.id} className="data-row">
              <span className="tile tile-sm" aria-hidden>
                <KeyRound size={16} />
              </span>
              <div className="data-main">
                <p className="data-title">{t.name}</p>
                <p className="data-meta">
                  {scopeList(t.scopes).map((s) => (
                    <span key={s} className={`chip chip-sm ${s === 'write' ? 'chip-warn' : ''}`}>
                      {scopeLabel(s)}
                    </span>
                  ))}
                  <span title={fullTime(t.created_at)}>创建于 {relTime(t.created_at)}</span>
                  <span>{t.last_used_at ? `最近使用 ${relTime(t.last_used_at)}` : '还没用过'}</span>
                </p>
              </div>
              <button className="btn btn-ghost btn-danger-text" onClick={() => setRevoke(t)} aria-label={`吊销「${t.name}」`}>
                <Trash2 size={15} aria-hidden />
                <span className="hide-xs">吊销</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Guide />

      <CreateTokenDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(t) => setItems((xs) => [t, ...(xs ?? [])])}
      />
      <ConfirmDialog
        open={!!revoke}
        title="吊销令牌？"
        message={revoke ? `「${revoke.name}」会立即失效，使用它的命令行或 MCP 需要换成新令牌。这一步不能撤销。` : ''}
        confirmLabel="吊销"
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
      <h3 className="set-h">怎么使用</h3>
      <ol className="guide-steps">
        <li>
          <p>
            <b>配置 note 命令行。</b>运行下面的命令，按提示粘贴{token ? '刚才的' : ''}令牌（输入不显示）。配置保存在 <code>~/.config/note/config.json</code>。
          </p>
          <CodeLine text={login} />
          <p className="hint">
            令牌不要直接写在命令参数里，会留在 shell 历史中。也可以用环境变量 <code>NOTE_BASE_URL</code>、<code>NOTE_TOKEN</code>，它们优先于配置文件。运行 <code>note status</code> 检查是否连上。
          </p>
        </li>
        <li>
          <p>
            <b>注册 MCP。</b>note-mcp 会读取上一步的配置，不需要在注册命令里写令牌。
          </p>
          <CodeLine text={mcp} />
          <p className="hint">让 AI 代记速记时，令牌要勾选「写入」，并改用：</p>
          <CodeLine text={mcpWrite} />
          <p className="hint">Codex 的写法是 <code>codex mcp add note -- note-mcp</code>。</p>
        </li>
      </ol>
      <p className="hint guide-scope">建议：AI 日常检索和登记选「读取 + 登记使用」；只读脚本选「读取」；只有需要写入时才勾「写入」。</p>
    </div>
  );
}

function CodeLine({ text }: { text: string }) {
  return (
    <div className="code-line">
      <code>{text}</code>
      <CopyButton text={text} className="btn btn-ghost btn-small" label="复制" />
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
    if (!name.trim()) return setNameError('给令牌起个名字，方便以后认出它，例如「MacBook 上的 Claude」');
    if (!scopes.size) return setError('至少勾选一项权限');
    setBusy(true);
    setError(null);
    try {
      const order: TokenScope[] = ['read', 'usage', 'write'];
      const t = await api.createToken(name.trim(), order.filter((s) => scopes.has(s)));
      setCreated(t);
      const { token, ...info } = t;
      void token;
      onCreated(info);
    } catch (e) {
      setError('创建失败：' + errorMessage(e));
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
        title="令牌已创建"
        onClose={close}
        wide
        required={!ack}
        footer={
          <>
            <label className="ack">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              我已复制并保存好令牌
            </label>
            <button className="btn btn-primary" onClick={onClose} disabled={!ack}>
              完成
            </button>
          </>
        }
      >
        <div className="banner banner-warn token-warn">
          <ShieldAlert size={16} aria-hidden />
          <span className="banner-text">
            <strong>令牌只显示这一次。</strong>关闭后无法再次查看；弄丢了就吊销它，再新建一个。不要把它发到聊天或提交进仓库。
          </span>
        </div>
        <div className="token-reveal">
          <span className="sr-only">令牌「{created.name}」的值</span>
          <code className="token-value" tabIndex={0}>
            {created.token}
          </code>
          <CopyButton text={created.token} className="btn btn-primary" label="复制令牌" />
        </div>
        <p className="token-scopes">
          权限：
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
      title="新建 API 令牌"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="token-form" aria-disabled={busy}>
            {busy && <span className="spinner spinner-xs" aria-hidden />}
            {busy ? '正在创建…' : '创建'}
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
          <label htmlFor="token-name">名称</label>
          <input
            id="token-name"
            className="input"
            value={name}
            maxLength={60}
            autoFocus
            placeholder="例如：MacBook 上的 Claude Code"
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
          <legend className="field-label">权限</legend>
          {SCOPES.map((s) => (
            <label key={s.value} className={`scope-opt ${scopes.has(s.value) ? 'is-on' : ''}`}>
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
