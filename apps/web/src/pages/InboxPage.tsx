import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Archive, ClipboardPaste, FolderInput, Inbox, ListChecks, Tags, Trash2, X } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { APP_LABELS, type App, type Note, type NoteSummary } from '../api/types';
import { Dialog } from '../components/Dialog';
import { MoveDialog } from '../components/MoveDialog';
import { NoteRow } from '../components/NoteRow';
import { NotesTabs } from '../components/NotesTabs';
import { PendingSharesBar } from '../components/PendingSharesBar';
import { NoteView } from '../components/NoteView';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { bumpNotes, useData } from '../lib/data';
import { navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';
import type { Location } from '../components/LocationPicker';
import { t } from '../i18n';

type BatchAction = 'move' | 'tags' | 'archive' | 'trash';

const APP_ORDER: App[] = ['wechat', 'xhs', 'bilibili', 'zhihu', 'douyin', 'weibo', 'youtube', 'github', 'juejin', 'csdn', 'sspai', 'web', 'manual', 'agent', 'import'];

/** PATCH 时遇到 409，取最新版本再试一次（只改状态或追加标签，不碰正文）。 */
async function patchWithRetry(n: NoteSummary, build: (cur: { version: number; tags: string[] }) => Parameters<typeof api.patchNote>[1]) {
  try {
    return await api.patchNote(n.id, build(n));
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      const cur = (e.body as { current?: Note })?.current ?? (await api.getNote(n.id));
      return api.patchNote(n.id, build(cur));
    }
    throw e;
  }
}

export function InboxPage({ route }: { route: Route }) {
  const app = APP_ORDER.find((k) => k === route.query.get('app'));
  const grouped = route.query.get('view') === 'source';
  const referenced = route.query.get('scope') === 'referenced';
  const link = (source?: string, group = false, used = referenced) => {
    const params = new URLSearchParams();
    if (used) params.set('scope', 'referenced');
    if (source) params.set('app', source);
    else if (group) params.set('view', 'source');
    return params.size ? '?' + params.toString() : '';
  };
  const suffix = link(app, grouped);
  const base = '/inbox' + suffix;
  const back = () => navigate(base);
  const openId = route.parts[1];
  const toast = useToast();
  const { spaces } = useData();
  const list = useNoteList({ scope: referenced ? 'referenced' : 'pending', status: 'inbox', kind: 'memo,doc,clip', sort: 'recent', app });
  const [quickMove, setQuickMove] = useState<NoteSummary | null>(null);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<null | 'move' | 'tags' | 'trash'>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    setSelected(new Set());
    setSelecting(false);
  }, [app, referenced]);
  const selectMode = selecting || selected.size > 0;
  const exitSelect = () => {
    setSelected(new Set());
    setSelecting(false);
  };
  // 列表刷新后，去掉已不在收件箱里的选择
  useEffect(() => {
    if (!list.items) return;
    setSelected((s) => new Set([...s].filter((id) => list.items!.some((n) => n.id === id))));
  }, [list.items]);

  const groups = useMemo(() => {
    const items = list.items ?? [];
    if (!grouped || app) return [{ key: 'all', label: '', items }];
    const m = new Map<string, NoteSummary[]>();
    items.forEach((n) => {
      // 服务端新增的来源前端还不认识时归入「网页」，条目不能在分组视图里消失
      const k = !n.source_app ? 'manual' : APP_ORDER.includes(n.source_app as App) ? n.source_app : 'web';
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(n);
    });
    return APP_ORDER.filter((k) => m.has(k)).map((k) => ({ key: k, label: APP_LABELS[k], items: m.get(k)! }));
  }, [list.items, app, grouped]);

  const chosen = quickMove ? [quickMove] : (list.items ?? []).filter((n) => selected.has(n.id));

  const runBatch = async (action: BatchAction, fn: (n: NoteSummary) => Promise<unknown>) => {
    setBatchError(null);
    const failed: { id: string; text: string }[] = [];
    for (let i = 0; i < chosen.length; i++) {
      setBusy(t(`inbox.batch.progress.${action}` as const, { done: i + 1, total: chosen.length }));
      try {
        await fn(chosen[i]);
      } catch (e) {
        failed.push({ id: chosen[i].id, text: t('inbox.batch.failedItem', { title: chosen[i].title || t('list.untitled'), error: errorMessage(e) }) });
      }
    }
    setBusy(null);
    bumpNotes();
    const ok = chosen.length - failed.length;
    if (failed.length) {
      const summary = t(`inbox.batch.partial.${action}` as const, { ok, failed: failed.length });
      setBatchError(quickMove ? failed[0].text : [summary, ...failed.slice(0, 3).map((f) => f.text)].join('\n'));
      if (!quickMove) setSelected(new Set(failed.map((f) => f.id)));
      return false;
    }
    setSelected(new Set());
    setSelecting(false);
    if (action !== 'move') toast({ text: t(`inbox.batch.done.${action}` as const, { count: ok }) });
    return true;
  };

  const doMove = async (loc: Location) => {
    const name = spaces?.find((s) => s.id === loc.space_id)?.name ?? t('inbox.defaultSpace');
    const ok = await runBatch('move', (n) => api.moveNote(n.id, loc));
    if (ok) {
      setBatch(null);
      setQuickMove(null);
      if (chosen.some((n) => n.id === openId)) back();
      toast({ text: t('inbox.movedTo', { name }), action: { label: t('inbox.open'), run: () => navigate(`/space/${loc.space_id}`) } });
    }
  };
  const doTags = async () => {
    if (!batchTags.length) return;
    const ok = await runBatch('tags', (n) => patchWithRetry(n, (cur) => ({ tags: [...new Set([...cur.tags, ...batchTags])], version: cur.version })));
    if (ok) {
      setBatch(null);
      setBatchTags([]);
    }
  };
  const doArchive = () => runBatch('archive', (n) => patchWithRetry(n, (cur) => ({ status: 'archived', version: cur.version })));
  const doTrash = async () => {
    const ok = await runBatch('trash', (n) => api.deleteNote(n.id));
    if (ok) setBatch(null);
  };

  const listTo = (id: string) => `/inbox/${id}${suffix}`;
  const allChecked = !!list.items?.length && list.items.every((n) => selected.has(n.id));

  const listPane = (
    <>
      <PaneHeader title={t('nav.recent')}>
        {!!list.items?.length && (
          <button
            className={`icon-btn ${selectMode ? 'is-on' : ''}`}
            aria-label={selectMode ? t('inbox.select.exit') : t('inbox.select.enter')}
            aria-pressed={selectMode}
            title={selectMode ? t('inbox.select.exit') : t('inbox.select.enter')}
            onClick={() => (selectMode ? exitSelect() : setSelecting(true))}
          >
            <ListChecks size={18} />
          </button>
        )}
        <a className="icon-btn" href="#/share" title={t('inbox.pasteLink')} aria-label={t('inbox.pasteLink')}>
          <ClipboardPaste size={17} aria-hidden />
        </a>
      </PaneHeader>
      <NotesTabs view="pending" />
      <PendingSharesBar />
      <div className="inbox-filters">
        <div className="segmented">
          <button className={!referenced ? 'is-on' : ''} aria-pressed={!referenced}
            onClick={() => navigate('/inbox' + link(app, grouped, false))}>{t('inbox.fresh')}</button>
          <button className={referenced ? 'is-on' : ''} aria-pressed={referenced}
            onClick={() => navigate('/inbox' + link(app, grouped, true))}>{t('inbox.referenced')}</button>
        </div>
      </div>
      {referenced && <p className="inbox-reference-hint hint">{t('inbox.references')}</p>}
      <div className="inbox-filters">
        <select className="input input-sm" aria-label={t('inbox.filter.aria')} value={app || ''}
          onChange={(e) => navigate('/inbox' + link(e.target.value))}>
          <option value="">{t('search.allSources')}</option>
          {APP_ORDER.map((k) => <option key={k} value={k}>{APP_LABELS[k]}</option>)}
        </select>
        {!app && (
          <div className="segmented">
            <button className={!grouped ? 'is-on' : ''} aria-pressed={!grouped} onClick={() => navigate('/inbox' + link())}>{t('inbox.latest')}</button>
            <button className={grouped ? 'is-on' : ''} aria-pressed={grouped} onClick={() => navigate('/inbox' + link(undefined, true))}>{t('inbox.group')}</button>
          </div>
        )}
        {app && <a className="text-link" href={'#/inbox' + link()}>{t('inbox.filter.all')}</a>}
      </div>
      {selectMode && !!list.items?.length && (
        <div className="batch-bar is-on">
          <label className="row-check" title={t('inbox.selectAll')}>
            <input
              type="checkbox"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && !allChecked;
              }}
              onChange={(e) => setSelected(e.target.checked ? new Set(list.items!.map((n) => n.id)) : new Set())}
              aria-label={t('inbox.selectAll')}
            />
          </label>
          {selected.size === 0 ? (
            <span className="batch-hint">{t('inbox.batch.hintSelecting')}</span>
          ) : (
            <>
              <span className="batch-count num">{t('inbox.batch.selected', { count: selected.size })}</span>
              <div className="batch-actions">
                <button className="btn btn-small btn-primary" disabled={!!busy} onClick={() => setBatch('move')}>
                  <FolderInput size={15} aria-hidden />
                  {t('inbox.batch.move')}
                </button>
                <button className="btn btn-small" disabled={!!busy} aria-label={t('inbox.batch.tags')} onClick={() => setBatch('tags')}>
                  <Tags size={15} aria-hidden />
                  <span className="hide-xs">{t('inbox.batch.tags')}</span>
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => void doArchive()} aria-label={t('inbox.batch.archiveAria')} title={t('inbox.batch.archiveAria')}>
                  <Archive size={15} aria-hidden />
                  <span className="hide-xs">{t('inbox.batch.archive')}</span>
                </button>
                <button className="icon-btn icon-btn-sm" disabled={!!busy} onClick={() => setBatch('trash')} aria-label={t('inbox.batch.trashAria')} title={t('inbox.batch.trashAria')}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </>
          )}
          <button className="icon-btn icon-btn-sm batch-exit" onClick={exitSelect} aria-label={t('inbox.select.exit')} title={t('inbox.select.exit')}>
            <X size={16} />
          </button>
        </div>
      )}
      {busy && (
        <p className="batch-progress" aria-live="polite">
          <span className="spinner spinner-xs" aria-hidden />
          {busy}
        </p>
      )}
      {batchError && !batch && (
        <div className="banner banner-error banner-inset" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text pre-line">{batchError}</span>
          <button className="btn btn-small" onClick={() => setBatchError(null)}>
            {t('inbox.gotIt')}
          </button>
        </div>
      )}
      <div className="list-scroll" key={base}>
        {!list.items || list.items.length === 0 ? (
          <ListState
            error={list.error}
            onRetry={list.reload}
            loading={!list.items && !list.error}
            empty={
              app ? (
                <EmptyState icon={<Inbox size={26} />} title={t('inbox.empty.appTitle', { app: APP_LABELS[app] })} desc={t('inbox.empty.appDesc')}>
                  <a className="btn" href="#/inbox">
                    {t('inbox.empty.allSources')}
                  </a>
                </EmptyState>
              ) : (
                <EmptyState icon={<Inbox size={26} />} title={t('inbox.empty.title')} desc={t('inbox.empty.desc')}>
                  <a className="btn btn-primary btn-lg" href="#/share">
                    <ClipboardPaste size={17} aria-hidden />
                    {t('inbox.pasteLink')}
                  </a>
                  <a className="text-link" href="#/recent?view=clips">{t('inbox.allClips')}</a>
                  <a className="text-link" href="#/memo">
                    {t('inbox.empty.writeMemo')}
                  </a>
                </EmptyState>
              )
            }
          />
        ) : (
          groups.map((g) => (
            <div key={g.key} className="group">
              {grouped && !app && (
                <h2 className="group-h">
                  {g.label}
                  <span className="num">{g.items.length}</span>
                </h2>
              )}
              <ul className="note-list">
                {g.items.map((n) => (
                  <NoteRow
                    key={n.id}
                    note={n}
                    to={listTo(n.id)}
                    active={n.id === openId}
                    selectable
                    hideApp={grouped || !!app}
                    time={n.recent_at}
                    action={!selectMode && (
                      <button className="inbox-move" disabled={!!busy} title={t('inbox.batch.move')}
                        aria-label={t('inbox.moveOne', { title: n.title || t('list.untitled') })}
                        onClick={() => {
                          setQuickMove(n);
                          setBatchError(null);
                          setBatch('move');
                        }}>
                        <FolderInput size={16} aria-hidden />
                        {t('inbox.batch.move')}
                      </button>
                    )}
                    selectMode={selectMode}
                    selected={selected.has(n.id)}
                    onSelect={(v) =>
                      setSelected((s) => {
                        const c = new Set(s);
                        if (v) c.add(n.id);
                        else c.delete(n.id);
                        return c;
                      })
                    }
                  />
                ))}
              </ul>
            </div>
          ))
        )}
        {list.next && list.error && <ListState error={list.error} onRetry={list.loadMore} />}
        {list.next && !list.error && (
          <button className="btn load-more" disabled={list.loadingMore} onClick={() => void list.loadMore()}>
            {list.loadingMore ? t('common.loading') : t('list.loadMore')}
          </button>
        )}
      </div>

      <MoveDialog
        open={batch === 'move'}
        title={t('inbox.moveDialog.title', { count: chosen.length })}
        confirmLabel={t('inbox.batch.move')}
        busy={!!busy}
        progress={busy}
        error={batchError}
        onClose={() => {
          setBatch(null);
          setQuickMove(null);
          setBatchError(null);
        }}
        onSubmit={(loc) => void doMove(loc)}
      />
      <Dialog
        open={batch === 'tags'}
        title={t('inbox.tagsDialog.title', { count: chosen.length })}
        onClose={() => {
          setBatch(null);
          setBatchError(null);
        }}
        footer={
          <>
            <button className="btn" onClick={() => setBatch(null)}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary" disabled={!!busy || !batchTags.length} onClick={() => void doTags()}>
              {busy ?? t('inbox.tagsDialog.add')}
            </button>
          </>
        }
      >
        <p className="hint">{t('inbox.tagsDialog.hint')}</p>
        <TagInput value={batchTags} onChange={setBatchTags} />
        {batchError && <p className="field-error pre-line">{batchError}</p>}
      </Dialog>
      <Dialog
        open={batch === 'trash'}
        title={t('inbox.trashDialog.title', { count: chosen.length })}
        onClose={() => setBatch(null)}
        footer={
          <>
            <button className="btn" onClick={() => setBatch(null)}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-danger" disabled={!!busy} onClick={() => void doTrash()}>
              {busy ?? t('inbox.trashDialog.confirm')}
            </button>
          </>
        }
      >
        <p className="dialog-message">{t('inbox.trashDialog.message')}</p>
        {batchError && <p className="field-error pre-line">{batchError}</p>}
      </Dialog>
    </>
  );

  return (
    <Split
      hasDetail={!!openId}
      list={listPane}
      empty={
        <EmptyState compact icon={<Inbox size={24} />} title={t('inbox.detail.title')} desc={t('inbox.detail.desc')}>
          <a className="text-link" href="#/recent?view=clips">{t('inbox.allClips')}</a>
        </EmptyState>
      }
      detail={openId && <NoteView id={openId} onBack={back} backLabel={t('nav.inbox')} />}
    />
  );
}
