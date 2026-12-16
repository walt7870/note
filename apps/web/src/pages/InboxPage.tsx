import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Archive, ClipboardPaste, FolderInput, Inbox, ListChecks, Tags, Trash2, X } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { APP_LABELS, type App, type Note, type NoteSummary } from '../api/types';
import { Dialog } from '../components/Dialog';
import { MoveDialog } from '../components/MoveDialog';
import { NoteRow } from '../components/NoteRow';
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
  const app = route.query.get('app') ?? '';
  const openId = route.parts[1];
  const toast = useToast();
  const { spaces } = useData();
  const all = useNoteList({ status: 'inbox' });
  const filtered = useNoteList(app ? { status: 'inbox', app } : null);
  const list = app ? filtered : all;

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<null | 'move' | 'tags' | 'trash'>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);

  useEffect(() => setSelected(new Set()), [app]);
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

  const counts = useMemo(() => {
    const m = new Map<App, number>();
    (all.items ?? []).forEach((n) => n.source_app && m.set(n.source_app, (m.get(n.source_app) ?? 0) + 1));
    return m;
  }, [all.items]);

  const groups = useMemo(() => {
    const items = list.items ?? [];
    if (app) return [{ key: app, label: APP_LABELS[app as App] ?? app, items }];
    const m = new Map<string, NoteSummary[]>();
    items.forEach((n) => {
      // 服务端新增的来源前端还不认识时归入「网页」，条目不能在分组视图里消失
      const k = !n.source_app ? 'manual' : APP_ORDER.includes(n.source_app as App) ? n.source_app : 'web';
      m.set(k, [...(m.get(k) ?? []), n]);
    });
    return APP_ORDER.filter((k) => m.has(k)).map((k) => ({ key: k, label: APP_LABELS[k], items: m.get(k)! }));
  }, [list.items, app]);

  const chosen = (list.items ?? []).filter((n) => selected.has(n.id));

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
      setBatchError([summary, ...failed.slice(0, 3).map((f) => f.text)].join('\n'));
      setSelected(new Set(failed.map((f) => f.id)));
      return false;
    }
    setSelected(new Set());
    setSelecting(false);
    toast({ text: t(`inbox.batch.done.${action}` as const, { count: ok }) });
    return true;
  };

  const doMove = async (loc: Location) => {
    const name = spaces?.find((s) => s.id === loc.space_id)?.name ?? t('inbox.defaultSpace');
    const ok = await runBatch('move', (n) => api.moveNote(n.id, loc));
    if (ok) {
      setBatch(null);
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

  const listTo = (id: string) => `/inbox/${id}${app ? `?app=${app}` : ''}`;
  const allChecked = !!list.items?.length && list.items.every((n) => selected.has(n.id));

  const total = all.items ? `${all.items.length}${all.next ? '+' : ''}` : null;
  const listPane = (
    <>
      <PaneHeader title={t('inbox.title')} sub={total ? (all.items!.length ? t('inbox.sub.count', { n: total }) : t('inbox.sub.empty')) : undefined}>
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
        <a className="btn" href="#/share">
          <ClipboardPaste size={15} aria-hidden />
          {t('inbox.pasteLink')}
        </a>
      </PaneHeader>
      {(counts.size > 0 || app) && (
        <div className="chips" role="tablist" aria-label={t('inbox.filter.aria')}>
          <a role="tab" aria-selected={!app} className={`fchip ${!app ? 'is-on' : ''}`} href="#/inbox">
            {t('inbox.filter.all')} {all.items && <span className="n">{total}</span>}
          </a>
          {APP_ORDER.filter((k) => counts.has(k) || k === app).map((k) => (
            <a key={k} role="tab" aria-selected={app === k} className={`fchip ${app === k ? 'is-on' : ''}`} href={`#/inbox?app=${k}`}>
              {APP_LABELS[k]} <span className="n">{counts.get(k) ?? 0}</span>
            </a>
          ))}
        </div>
      )}
      {list.items && list.items.length > 0 && (
        <div className={`batch-bar ${selectMode ? 'is-on' : ''}`}>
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
            <span className="batch-hint">{selectMode ? t('inbox.batch.hintSelecting') : t('inbox.batch.hint')}</span>
          ) : (
            <>
              <span className="batch-count num">{t('inbox.batch.selected', { count: selected.size })}</span>
              <div className="batch-actions">
                <button className="btn btn-small btn-primary" disabled={!!busy} onClick={() => setBatch('move')}>
                  <FolderInput size={15} aria-hidden />
                  {t('inbox.batch.move')}
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => setBatch('tags')}>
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
          {selectMode && (
            <button className="icon-btn icon-btn-sm batch-exit" onClick={exitSelect} aria-label={t('inbox.select.exit')} title={t('inbox.select.exit')}>
              <X size={16} />
            </button>
          )}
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
      <div className="list-scroll">
        {!list.items || list.items.length === 0 ? (
          <ListState
            error={list.error}
            onRetry={list.reload}
            loading={!list.items && !list.error}
            empty={
              app ? (
                <EmptyState icon={<Inbox size={26} />} title={t('inbox.empty.appTitle', { app: APP_LABELS[app as App] ?? app })} desc={t('inbox.empty.appDesc')}>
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
              {!app && (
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
                    hideApp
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
        {list.next && (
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
      empty={<EmptyState compact icon={<Inbox size={24} />} title={t('inbox.detail.title')} desc={t('inbox.detail.desc')} />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(app ? `/inbox?app=${app}` : '/inbox')} backLabel={t('inbox.title')} />}
    />
  );
}
