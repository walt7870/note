import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, ClipboardList, File as FileIcon, FileText, Globe, KeyRound, Share2, Users } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import type { MyShareItem, SharedFile, SharedNote, SharedWithMeItem, ShareResType } from '../api/types';
import { BackButton } from '../components/NoteView';
import { ShareDialog, shareSummary } from '../components/ShareDialog';
import { FileCard, ReadonlyBanner, ReadonlyNote } from '../components/SharedContent';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { fullTime, relTime } from '../lib/format';
import { href, navigate, type Route } from '../lib/router';
import { t } from '../i18n';

type Tab = 'with-me' | 'mine';
const TYPES: ShareResType[] = ['req', 'vault', 'note', 'file'];

function TypeIcon({ type, size = 16 }: { type: ShareResType; size?: number }) {
  if (type === 'req') return <ClipboardList size={size} aria-hidden />;
  if (type === 'vault') return <KeyRound size={size} aria-hidden />;
  if (type === 'note') return <FileText size={size} aria-hidden />;
  return <FileIcon size={size} aria-hidden />;
}

/** 别人分享给我的内容：需求、密钥去各自页面看；笔记、文件在这里只读查看。 */
function openPath(x: { type: ShareResType; id: string }) {
  if (x.type === 'req') return `/reqs/${x.id}`;
  if (x.type === 'vault') return `/vault/${x.id}`;
  return `/shared/${x.type}/${x.id}`;
}

/** 自己的内容的位置（「我分享的」里点标题去原处）。 */
function ownPath(x: { type: ShareResType; id: string }) {
  if (x.type === 'req') return `/reqs/${x.id}`;
  if (x.type === 'vault') return `/vault/${x.id}`;
  if (x.type === 'note') return `/note/${x.id}`;
  return '/files';
}

/** 共享：#/shared（?tab=mine&type=），#/shared/note/<id>、#/shared/file/<id> 只读查看。 */
export function SharedPage({ route }: { route: Route }) {
  const tab: Tab = route.query.get('tab') === 'mine' ? 'mine' : 'with-me';
  const type = (TYPES.includes(route.query.get('type') as ShareResType) ? route.query.get('type') : '') as ShareResType | '';
  const qs = route.query.toString();
  const detailType = route.parts[1] as 'note' | 'file' | undefined;
  const detailId = route.parts[2];

  const go = (patch: Record<string, string>) => {
    const p = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const s = p.toString();
    navigate(`/shared${s ? `?${s}` : ''}`, true);
  };

  const list = (
    <>
      <PaneHeader title={t('shared.title')}>
        <a className="btn btn-ghost" href={href('/teams')}>
          <Users size={15} aria-hidden />
          <span className="hide-xs">{t('req.teamsLink')}</span>
        </a>
      </PaneHeader>
      <div className="chips" role="tablist" aria-label={t('shared.tabs')}>
        {(['with-me', 'mine'] as Tab[]).map((x) => (
          <button key={x} role="tab" aria-selected={tab === x} className={`fchip ${tab === x ? 'is-on' : ''}`} onClick={() => go({ tab: x === 'with-me' ? '' : x, type: '' })}>
            {t(`shared.tab.${x}` as const)}
          </button>
        ))}
      </div>
      {tab === 'with-me' ? <WithMe type={type} onType={(v) => go({ type: v })} activeId={detailId} qs={qs} /> : <Mine />}
    </>
  );

  return (
    <Split
      wide
      list={list}
      hasDetail={!!(detailType && detailId)}
      detail={
        detailType && detailId ? <SharedDetail key={`${detailType}/${detailId}`} type={detailType} id={detailId} onBack={() => navigate(`/shared${qs ? `?${qs}` : ''}`)} /> : null
      }
      empty={<p className="muted">{t('shared.detail.empty')}</p>}
    />
  );
}

function WithMe({ type, onType, activeId, qs }: { type: ShareResType | ''; onType: (t: string) => void; activeId?: string; qs: string }) {
  const [items, setItems] = useState<SharedWithMeItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    setItems(null);
    api.sharedWithMe(type || undefined).then(
      (r) => setItems(r.items),
      (e) => setError(errorMessage(e)),
    );
  }, [type]);
  useEffect(load, [load]);
  return (
    <>
      <div className="req-filters">
        <select className="input input-sm" value={type} aria-label={t('shared.filter.type')} onChange={(e) => onType(e.target.value)}>
          <option value="">{t('shared.filter.anyType')}</option>
          {TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`shared.type.${x}` as const)}
            </option>
          ))}
        </select>
      </div>
      <div className="list-scroll">
        {!items || items.length === 0 ? (
          <ListState
            error={error}
            onRetry={load}
            loading={!items && !error}
            empty={<EmptyState compact icon={<Users size={22} />} title={t('shared.empty.withMe')} desc={t('shared.empty.withMeDesc')} />}
          />
        ) : (
          <ul className="note-list" aria-label={t('shared.tab.with-me')}>
            {items.map((x) => {
              const to = openPath(x) + (x.type === 'note' || x.type === 'file' ? (qs ? `?${qs}` : '') : '');
              return (
                <li key={`${x.type}/${x.id}`} className={`note-row ${activeId === x.id ? 'is-active' : ''}`}>
                  <a className="row-main" href={href(to)} aria-current={activeId === x.id ? 'page' : undefined}>
                    <span className={`vault-ic shared-ic-${x.type}`}>
                      <TypeIcon type={x.type} />
                    </span>
                    <span className="row-body">
                      <span className="row-title">{x.title || t('sh.untitled')}</span>
                      <span className="row-meta">
                        <span className="chip">{t(`shared.type.${x.type}` as const)}</span>
                        <span className="req-owner">{t('shared.from', { name: x.owner.name })}</span>
                        <time dateTime={x.updated_at}>{relTime(x.updated_at)}</time>
                      </span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

function Mine() {
  const [items, setItems] = useState<MyShareItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [managing, setManaging] = useState<MyShareItem | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.myShares().then(
      (r) => setItems(r.items),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);
  return (
    <div className="list-scroll">
      <p className="hint shared-mine-hint">{t('shared.mineHint')}</p>
      {!items || items.length === 0 ? (
        <ListState
          error={error}
          onRetry={load}
          loading={!items && !error}
          empty={<EmptyState compact icon={<Share2 size={22} />} title={t('shared.empty.mine')} desc={t('shared.empty.mineDesc')} />}
        />
      ) : (
        <ul className="note-list" aria-label={t('shared.tab.mine')}>
          {items.map((x) => (
            <li key={`${x.type}/${x.id}`} className="note-row shared-mine-row">
              <div className="row-main">
                <span className={`vault-ic shared-ic-${x.type}`}>
                  <TypeIcon type={x.type} />
                </span>
                <span className="row-body">
                  <a className="row-title" href={href(ownPath(x))}>
                    {x.title || t('sh.untitled')}
                  </a>
                  <span className="row-excerpt">{shareSummary(x)}</span>
                  <span className="row-meta">
                    <span className="chip">{t(`shared.type.${x.type}` as const)}</span>
                    {x.links.length > 0 && (
                      <span className="row-inline">
                        <Globe size={12} aria-hidden />
                        {t('sh.linkCount', { count: x.links.length })}
                      </span>
                    )}
                  </span>
                </span>
                <button className="btn btn-small shared-manage" onClick={() => setManaging(x)}>
                  {t('shared.manage')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {managing && (
        <ShareDialog
          open
          type={managing.type}
          id={managing.id}
          title={managing.title}
          onClose={() => {
            setManaging(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function SharedDetail({ type, id, onBack }: { type: 'note' | 'file'; id: string; onBack: () => void }) {
  const [data, setData] = useState<SharedNote | SharedFile | null>(null);
  const [error, setError] = useState<{ msg: string; notFound: boolean } | null>(null);
  const load = useCallback(() => {
    setError(null);
    (type === 'note' ? api.sharedNote(id) : api.sharedFile(id)).then(setData, (e) =>
      setError({
        msg: errorMessage(e),
        notFound: e instanceof ApiError && e.status === 404,
      }),
    );
  }, [type, id]);
  useEffect(load, [load]);
  const title = data ? ('body_md' in data ? data.title : data.name) : '';
  return (
    <article className="note-view" aria-label={title || t('shared.title')}>
      <div className="doc-bar">
        <BackButton onBack={onBack} label={t('shared.title')} />
        <nav className="crumb" aria-label={t('shared.crumbLabel')}>
          <span>{t('shared.title')}</span>
          {title && (
            <span className="crumb-part crumb-current">
              <ChevronRight size={14} aria-hidden />
              <b>{title}</b>
            </span>
          )}
        </nav>
      </div>
      <div className="doc-scroll">
        <div className="doc-layout">
          <div className="article">
            {error ? (
              <ListState error={error.msg} onRetry={error.notFound ? undefined : load} />
            ) : !data ? (
              <ListState loading />
            ) : (
              <>
                <h1 className="vault-title shared-title">{title || t('sh.untitled')}</h1>
                {!data.mine && <ReadonlyBanner owner={data.owner.name} via={data.via} />}
                <p className="muted shared-meta" title={fullTime(data.updated_at)}>
                  {t('req.meta.updated', { time: relTime(data.updated_at) })}
                </p>
                {'body_md' in data ? <ReadonlyNote note={data} /> : <FileCard file={data} />}
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
