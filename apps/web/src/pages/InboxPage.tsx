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

  const runBatch = async (verb: string, fn: (n: NoteSummary) => Promise<unknown>) => {
    setBatchError(null);
    const failed: string[] = [];
    for (let i = 0; i < chosen.length; i++) {
      setBusy(`正在${verb} ${i + 1}/${chosen.length}`);
      try {
        await fn(chosen[i]);
      } catch (e) {
        failed.push(`「${chosen[i].title}」：${errorMessage(e)}`);
      }
    }
    setBusy(null);
    bumpNotes();
    const ok = chosen.length - failed.length;
    if (failed.length) {
      setBatchError(`${ok} 条已${verb}，${failed.length} 条失败，仍保持选中，可重试。\n${failed.slice(0, 3).join('\n')}`);
      setSelected(new Set(chosen.filter((n) => failed.some((f) => f.startsWith(`「${n.title}」`))).map((n) => n.id)));
      return false;
    }
    setSelected(new Set());
    setSelecting(false);
    toast({ text: `已${verb} ${ok} 条` });
    return true;
  };

  const doMove = async (loc: Location) => {
    const name = spaces?.find((s) => s.id === loc.space_id)?.name ?? '知识库';
    const ok = await runBatch('归入', (n) => api.moveNote(n.id, loc));
    if (ok) {
      setBatch(null);
      toast({ text: `已归入「${name}」`, action: { label: '打开', run: () => navigate(`/space/${loc.space_id}`) } });
    }
  };
  const doTags = async () => {
    if (!batchTags.length) return;
    const ok = await runBatch('加标签', (n) => patchWithRetry(n, (cur) => ({ tags: [...new Set([...cur.tags, ...batchTags])], version: cur.version })));
    if (ok) {
      setBatch(null);
      setBatchTags([]);
    }
  };
  const doArchive = () => runBatch('归档', (n) => patchWithRetry(n, (cur) => ({ status: 'archived', version: cur.version })));
  const doTrash = async () => {
    const ok = await runBatch('移到回收站', (n) => api.deleteNote(n.id));
    if (ok) setBatch(null);
  };

  const listTo = (id: string) => `/inbox/${id}${app ? `?app=${app}` : ''}`;
  const allChecked = !!list.items?.length && list.items.every((n) => selected.has(n.id));

  const total = all.items ? `${all.items.length}${all.next ? '+' : ''}` : null;
  const listPane = (
    <>
      <PaneHeader title="收件箱" sub={total ? (all.items!.length ? `${total} 条待整理` : '没有待整理的内容') : undefined}>
        {!!list.items?.length && (
          <button
            className={`icon-btn ${selectMode ? 'is-on' : ''}`}
            aria-label={selectMode ? '退出多选' : '多选'}
            aria-pressed={selectMode}
            title={selectMode ? '退出多选' : '多选'}
            onClick={() => (selectMode ? exitSelect() : setSelecting(true))}
          >
            <ListChecks size={18} />
          </button>
        )}
        <a className="btn" href="#/share">
          <ClipboardPaste size={15} aria-hidden />
          粘贴链接
        </a>
      </PaneHeader>
      {(counts.size > 0 || app) && (
        <div className="chips" role="tablist" aria-label="按来源筛选">
          <a role="tab" aria-selected={!app} className={`fchip ${!app ? 'is-on' : ''}`} href="#/inbox">
            全部 {all.items && <span className="n">{total}</span>}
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
          <label className="row-check" title="全选">
            <input
              type="checkbox"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = selected.size > 0 && !allChecked;
              }}
              onChange={(e) => setSelected(e.target.checked ? new Set(list.items!.map((n) => n.id)) : new Set())}
              aria-label="全选"
            />
          </label>
          {selected.size === 0 ? (
            <span className="batch-hint">{selectMode ? '点选要处理的内容' : '勾选多条后可批量归入、加标签或归档'}</span>
          ) : (
            <>
              <span className="batch-count num">已选 {selected.size}</span>
              <div className="batch-actions">
                <button className="btn btn-small btn-primary" disabled={!!busy} onClick={() => setBatch('move')}>
                  <FolderInput size={15} aria-hidden />
                  归入
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => setBatch('tags')}>
                  <Tags size={15} aria-hidden />
                  <span className="hide-xs">标签</span>
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => void doArchive()} aria-label="归档所选" title="归档所选">
                  <Archive size={15} aria-hidden />
                  <span className="hide-xs">归档</span>
                </button>
                <button className="icon-btn icon-btn-sm" disabled={!!busy} onClick={() => setBatch('trash')} aria-label="删除所选" title="删除所选">
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </>
          )}
          {selectMode && (
            <button className="icon-btn icon-btn-sm batch-exit" onClick={exitSelect} aria-label="退出多选" title="退出多选">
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
            知道了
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
                <EmptyState icon={<Inbox size={26} />} title={`没有来自${APP_LABELS[app as App] ?? app}的待整理内容`} desc="其他来源可能还有。">
                  <a className="btn" href="#/inbox">
                    查看全部来源
                  </a>
                </EmptyState>
              ) : (
                <EmptyState icon={<Inbox size={26} />} title="收件箱清空了" desc="在其他应用里点「分享」选择笔记，或复制链接后回到这里粘贴。">
                  <a className="btn btn-primary btn-lg" href="#/share">
                    <ClipboardPaste size={17} aria-hidden />
                    粘贴链接
                  </a>
                  <a className="text-link" href="#/memo">
                    写一条速记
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
            {list.loadingMore ? '正在加载…' : '加载更多'}
          </button>
        )}
      </div>

      <MoveDialog
        open={batch === 'move'}
        title={`把 ${chosen.length} 条归入知识库`}
        confirmLabel="归入"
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
        title={`给 ${chosen.length} 条加标签`}
        onClose={() => {
          setBatch(null);
          setBatchError(null);
        }}
        footer={
          <>
            <button className="btn" onClick={() => setBatch(null)}>
              取消
            </button>
            <button className="btn btn-primary" disabled={!!busy || !batchTags.length} onClick={() => void doTags()}>
              {busy ?? '添加'}
            </button>
          </>
        }
      >
        <p className="hint">新标签追加到每条笔记，已有标签保留。</p>
        <TagInput value={batchTags} onChange={setBatchTags} />
        {batchError && <p className="field-error pre-line">{batchError}</p>}
      </Dialog>
      <Dialog
        open={batch === 'trash'}
        title={`把 ${chosen.length} 条移到回收站？`}
        onClose={() => setBatch(null)}
        footer={
          <>
            <button className="btn" onClick={() => setBatch(null)}>
              取消
            </button>
            <button className="btn btn-danger" disabled={!!busy} onClick={() => void doTrash()}>
              {busy ?? '移到回收站'}
            </button>
          </>
        }
      >
        <p className="dialog-message">移到回收站后不再出现在收件箱和搜索结果中。</p>
        {batchError && <p className="field-error pre-line">{batchError}</p>}
      </Dialog>
    </>
  );

  return (
    <Split
      hasDetail={!!openId}
      list={listPane}
      empty={<EmptyState compact icon={<Inbox size={24} />} title="选择一条内容" desc="查看、编辑，或归入知识库。" />}
      detail={openId && <NoteView id={openId} onBack={() => navigate(app ? `/inbox?app=${app}` : '/inbox')} backLabel="收件箱" />}
    />
  );
}
