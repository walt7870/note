import { useEffect, useState } from 'react';
import { AlertCircle, Clock3, Eye, KeyRound, Link2Off, LoaderCircle, LockKeyhole, ShieldAlert, WifiOff } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../api/client';
import type { FileItem, PublicOpen, PublicPeek, ShareResType } from '../api/types';
import { FileCard, ReadonlyNote, ReadonlyReq, ReadonlyVault, type ReadonlyNoteData, type ReadonlyReqData, type ReadonlyVaultData } from '../components/SharedContent';
import { fullTime } from '../lib/format';
import type { Route } from '../lib/router';
import { LangSwitch } from '../components/LangSwitch';
import { t } from '../i18n';

const typeLabel = (x: ShareResType) => t(`shared.type.${x}` as const);

type Fail = { kind: 'gone'; code: string } | { kind: 'missing' } | { kind: 'network' } | { kind: 'other'; msg: string };

function failOf(e: unknown): Fail {
  if (e instanceof NetworkError) return { kind: 'network' };
  if (e instanceof ApiError) {
    if (e.status === 410) return { kind: 'gone', code: e.code };
    if (e.status === 404) return { kind: 'missing' };
  }
  return { kind: 'other', msg: errorMessage(e) };
}

/** 公网分享链接：#/s/<令牌>。不需要登录；先看概况（不计次数），点「查看」才取内容并计一次。 */
export function PublicSharePage({ route }: { route: Route }) {
  const token = route.parts[1] ?? '';
  const [peek, setPeek] = useState<PublicPeek | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const [opened, setOpened] = useState<PublicOpen | null>(null);
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPeek = () => {
    setFail(null);
    setPeek(null);
    api.publicPeek(token).then(setPeek, (e) => setFail(failOf(e)));
  };
  useEffect(() => {
    document.title = t('pub.docTitle');
    if (!token) setFail({ kind: 'missing' });
    else loadPeek();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const open = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (peek?.needs_code && !code.trim()) return setCodeErr(t('pub.codeRequired'));
    setBusy(true);
    setCodeErr(null);
    try {
      setOpened(await api.publicOpen(token, code.trim()));
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code === 'code_wrong') {
        const left = Number((e2.body as { attempts_left?: number } | null)?.attempts_left ?? NaN);
        setCodeErr(Number.isFinite(left) ? t('pub.codeWrongLeft', { count: left }) : t('pub.codeWrong'));
      } else if (e2 instanceof ApiError && e2.code === 'code_required') setCodeErr(t('pub.codeRequired'));
      else setFail(failOf(e2));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (fail) body = <FailPanel fail={fail} onRetry={fail.kind === 'network' || fail.kind === 'other' ? loadPeek : undefined} />;
  else if (!peek)
    body = (
      <div className="pub-card pub-center" aria-busy="true">
        <LoaderCircle className="spin" size={22} aria-hidden />
        <p className="muted">{t('common.loading')}</p>
      </div>
    );
  else if (opened) body = <Opened data={opened} owner={peek.owner_name} />;
  else
    body = (
      <form className="pub-card pub-gate" onSubmit={(e) => void open(e)}>
        <p className="pub-kicker">
          {t('pub.sharedBy', {
            name: peek.owner_name,
            type: typeLabel(peek.type),
          })}
        </p>
        <h1 className="pub-title">{peek.title ?? t('pub.titleHidden')}</h1>
        <ul className="pub-facts">
          <li>
            <Clock3 size={14} aria-hidden />
            {peek.expires_at ? t('pub.until', { time: fullTime(peek.expires_at) }) : t('pub.noExpiry')}
          </li>
          {peek.views_left != null && (
            <li>
              <Eye size={14} aria-hidden />
              {t('pub.viewsLeft', { count: peek.views_left })}
            </li>
          )}
        </ul>
        {peek.type === 'vault' && (
          <p className="share-warn">
            <ShieldAlert size={15} aria-hidden />
            {t('pub.vaultWarn')}
          </p>
        )}
        {peek.needs_code && (
          <div className="field">
            <label htmlFor="pub-code">{t('pub.code')}</label>
            <input
              id="pub-code"
              className="input"
              value={code}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
              aria-invalid={!!codeErr || undefined}
              aria-describedby={codeErr ? 'pub-code-err' : 'pub-code-hint'}
              onChange={(e) => {
                setCode(e.target.value);
                setCodeErr(null);
              }}
            />
            {codeErr ? (
              <p className="field-error" id="pub-code-err" role="alert">
                <AlertCircle size={15} aria-hidden />
                {codeErr}
              </p>
            ) : (
              <p className="hint" id="pub-code-hint">
                {t('pub.codeHint')}
              </p>
            )}
          </div>
        )}
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy}>
          {peek.needs_code ? <KeyRound size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          {busy ? t('common.loading') : t('pub.open')}
        </button>
        {peek.views_left != null && <p className="hint pub-count-hint">{t('pub.countHint')}</p>}
      </form>
    );

  return (
    <div className="pub-page">
      <header className="pub-head">
        <span className="pub-brand">{t('app.name')}</span>
        <span className="muted">{t('pub.headTag')}</span>
        <span className="pub-head-sp" />
        <LangSwitch />
      </header>
      <main className="pub-main">{body}</main>
      <footer className="pub-foot muted">{t('pub.footer')}</footer>
    </div>
  );
}

function FailPanel({ fail, onRetry }: { fail: Fail; onRetry?: () => void }) {
  const icon = fail.kind === 'network' ? <WifiOff size={26} /> : fail.kind === 'gone' && fail.code === 'link_locked' ? <LockKeyhole size={26} /> : <Link2Off size={26} />;
  const title =
    fail.kind === 'network'
      ? t('pub.fail.network')
      : fail.kind === 'missing'
        ? t('pub.fail.missing')
        : fail.kind === 'gone'
          ? fail.code === 'link_expired'
            ? t('pub.fail.expired')
            : fail.code === 'link_used_up'
              ? t('pub.fail.usedUp')
              : fail.code === 'link_locked'
                ? t('pub.fail.locked')
                : t('pub.fail.revoked')
          : t('pub.fail.other');
  return (
    <div className="pub-card pub-center" role="alert">
      <span className="pub-fail-ic" aria-hidden>
        {icon}
      </span>
      <h1 className="pub-title">{title}</h1>
      <p className="muted">{fail.kind === 'other' ? fail.msg : t('pub.fail.ask')}</p>
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

function Opened({ data, owner }: { data: PublicOpen; owner: string }) {
  const c = data.content;
  const title = String(c.title ?? c.name ?? '');
  return (
    <article className="pub-card pub-content">
      <p className="pub-kicker">{t('pub.sharedBy', { name: owner, type: typeLabel(data.type) })}</p>
      <h1 className="pub-title">{title}</h1>
      {data.type === 'note' && <ReadonlyNote note={c as unknown as ReadonlyNoteData} />}
      {data.type === 'req' && <ReadonlyReq req={c as unknown as ReadonlyReqData} />}
      {data.type === 'vault' && <ReadonlyVault item={c as unknown as ReadonlyVaultData} />}
      {data.type === 'file' && <FileCard file={c as unknown as FileItem} />}
      <p className="hint pub-after">
        {data.expires_at ? t('pub.until', { time: fullTime(data.expires_at) }) : t('pub.noExpiry')}
        {data.views_left != null ? ' · ' + t('pub.viewsLeft', { count: data.views_left }) : ''}
        {data.type === 'vault' ? ' · ' + t('pub.vaultAfter') : ''}
      </p>
    </article>
  );
}
