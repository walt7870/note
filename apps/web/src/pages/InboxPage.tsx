import { useEffect, useMemo, useState } from 'react';
import { Archive, ClipboardPaste, FolderInput, Tags, Trash2 } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import { APP_LABELS, type App, type Note, type NoteSummary } from '../api/types';
import { Dialog } from '../components/Dialog';
import { MoveDialog } from '../components/MoveDialog';
import { NoteRow } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { ListState, PaneHeader, Split } from '../components/Split';
import { TagInput } from '../components/TagInput';
import { useToast } from '../components/Toast';
import { bumpNotes, useData } from '../lib/data';
import { navigate, type Route } from '../lib/router';
import { useNoteList } from '../lib/useNoteList';
import type { Location } from '../components/LocationPicker';

const APP_ORDER: App[] = ['wechat', 'xhs', 'bilibili', 'zhihu', 'douyin', 'weibo', 'web', 'manual', 'agent', 'import'];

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

  useEffect(() => setSelected(new Set()), [app]);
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
      const k = n.source_app ?? 'manual';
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

  const listPane = (
    <>
      <PaneHeader title="收件箱" sub={all.items ? `${all.items.length}${all.next ? '+' : ''} 条待整理` : undefined}>
        <a className="btn btn-small" href="#/share">
          <ClipboardPaste size={16} aria-hidden />
          粘贴链接
        </a>
      </PaneHeader>
      <div className="chip-row" role="tablist" aria-label="按来源筛选">
        <a role="tab" aria-selected={!app} className={`chip ${!app ? 'is-on' : ''}`} href="#/inbox">
          全部
        </a>
        {APP_ORDER.filter((k) => counts.has(k) || k === app).map((k) => (
          <a key={k} role="tab" aria-selected={app === k} className={`chip ${app === k ? 'is-on' : ''}`} href={`#/inbox?app=${k}`}>
            {APP_LABELS[k]}
            <span className="chip-count">{counts.get(k) ?? 0}</span>
          </a>
        ))}
      </div>
      {list.items && list.items.length > 0 && (
        <div className="batch-bar">
          <label className="row-check">
            <input
              type="checkbox"
              checked={allChecked}
              onChange={(e) => setSelected(e.target.checked ? new Set(list.items!.map((n) => n.id)) : new Set())}
              aria-label="全选"
            />
          </label>
          {selected.size === 0 ? (
            <span className="muted">勾选多条后可批量处理</span>
          ) : (
            <>
              <span className="batch-count">已选 {selected.size}</span>
              <div className="batch-actions">
                <button className="btn btn-small btn-primary" disabled={!!busy} onClick={() => setBatch('move')}>
                  <FolderInput size={16} aria-hidden />
                  归入
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => setBatch('tags')}>
                  <Tags size={16} aria-hidden />
                  标签
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => void doArchive()}>
                  <Archive size={16} aria-hidden />
                  归档
                </button>
                <button className="btn btn-small" disabled={!!busy} onClick={() => setBatch('trash')} aria-label="删除所选" title="删除所选">
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {busy && <p className="batch-progress" aria-live="polite">{busy}</p>}
      {batchError && !batch && (
        <div className="banner banner-error" role="alert">
          <span className="pre-line">{batchError}</span>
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
              <>
                <p className="state-title">{app ? `没有来自${APP_LABELS[app as App] ?? app}的待整理内容` : '收件箱已清空'}</p>
                <p className="muted">从手机分享或在「速记」里记下的内容会先放在这里。</p>
                {app ? (
                  <a className="btn btn-small" href="#/inbox">
                    查看全部来源
                  </a>
                ) : (
                  <a className="btn btn-small" href="#/memo">
                    记一条速记
                  </a>
                )}
              </>
            }
          />
        ) : (
          groups.map((g) => (
            <div key={g.key} className="group">
              {!app && (
                <h2 className="group-title">
                  {g.label}
                  <span className="muted">{g.items.length}</span>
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
        <p className="field-hint">新标签追加到每条笔记，已有标签保留。</p>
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
      empty={<p className="muted">选择一条内容查看、编辑或归类</p>}
      detail={openId && <NoteView id={openId} onBack={() => navigate(app ? `/inbox?app=${app}` : '/inbox')} backLabel="收件箱" />}
    />
  );
}
