import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Editor as TEditor } from '@tiptap/react';
import {
  AlertCircle, Check, ChevronRight, CircleDashed, CloudOff, Download, Eye, File as FileIcon, FileArchive, FileAudio, FileImage, FileSpreadsheet,
  FileText, FileVideo, Flag, Lock, Paperclip, Plus, Presentation, Search, Share2, Trash2, Upload, Users, X,
} from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import {
  REQ_PRIORITIES, REQ_STATUSES, type FileItem, type ReqPriority, type ReqStatus, type Requirement, type RequirementSummary, type ShareTargets, type Team,
} from '../api/types';
import { ConfirmDialog, Dialog, PromptDialog } from '../components/Dialog';
import { Editor } from '../components/Editor';
import { Menu } from '../components/Menu';
import { BackButton } from '../components/NoteView';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { useToast } from '../components/Toast';
import { fullTime, relTime } from '../lib/format';
import { fileGroup, openFileUrl, uploadFile } from '../lib/files';
import { href, navigate, type Route } from '../lib/router';
import { fmtBytes, t } from '../i18n';
import { PreviewDialog } from './FilesPage';

// ───────────────────────────── 列表与详情之间的通知 ─────────────────────────────

/** 详情页保存、删除后通知列表刷新（不用整页重新加载）。 */
const changeListeners = new Set<() => void>();
function reqsChanged() {
  changeListeners.forEach((l) => l());
}

const statusLabel = (s: ReqStatus) => t(`req.status.${s}` as const);
const priorityLabel = (p: ReqPriority) => t(`req.priority.${p}` as const);

const FILE_ICONS: Record<ReturnType<typeof fileGroup>, ReactNode> = {
  folder: <FileIcon size={18} aria-hidden />,
  image: <FileImage size={18} aria-hidden />,
  pdf: <FileText size={18} aria-hidden />,
  text: <FileText size={18} aria-hidden />,
  audio: <FileAudio size={18} aria-hidden />,
  video: <FileVideo size={18} aria-hidden />,
  archive: <FileArchive size={18} aria-hidden />,
  doc: <FileText size={18} aria-hidden />,
  sheet: <FileSpreadsheet size={18} aria-hidden />,
  slide: <Presentation size={18} aria-hidden />,
  other: <FileIcon size={18} aria-hidden />,
};

/** 状态标签：文字 + 形状区分（不只靠颜色）。 */
export function StatusChip({ status }: { status: ReqStatus }) {
  return (
    <span className={`req-status req-status-${status}`}>
      {status === 'done' ? <Check size={12} aria-hidden /> : status === 'draft' ? <CircleDashed size={12} aria-hidden /> : <span className="req-dot" aria-hidden />}
      {statusLabel(status)}
    </span>
  );
}

function PriorityChip({ p }: { p: ReqPriority }) {
  if (p === 'normal') return null;
  const label = t('req.priorityChip', { p: priorityLabel(p) });
  return (
    <span className={`req-prio req-prio-${p}`} title={label} aria-label={label}>
      <Flag size={12} aria-hidden />
      {priorityLabel(p)}
    </span>
  );
}

// ───────────────────────────── 页面 ─────────────────────────────

type Scope = 'all' | 'mine' | 'shared';

/** 需求：#/reqs（?scope=mine|shared&team=&status=&q=），#/reqs/<id> 打开一条。 */
export function RequirementsPage({ route }: { route: Route }) {
  const openId = route.parts[1];
  const scope = (['mine', 'shared'].includes(route.query.get('scope') ?? '') ? route.query.get('scope') : 'all') as Scope;
  const team = route.query.get('team') ?? '';
  const status = route.query.get('status') ?? '';
  const q = route.query.get('q') ?? '';
  const qs = route.query.toString();
  const toast = useToast();

  const [items, setItems] = useState<RequirementSummary[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [search, setSearch] = useState(q);
  const [creating, setCreating] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const reqSeq = useRef(0);

  const go = (patch: Record<string, string>) => {
    const p = new URLSearchParams(qs);
    for (const [k, v] of Object.entries(patch)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const s = p.toString();
    navigate(`/reqs${openId ? `/${openId}` : ''}${s ? `?${s}` : ''}`, true);
  };

  const load = useCallback(async () => {
    const my = ++reqSeq.current;
    setError(null);
    try {
      const r = await api.listRequirements({ scope: team ? 'all' : scope, team_id: team || undefined, status: status || undefined, q: q || undefined, limit: 50 });
      if (my !== reqSeq.current) return;
      setItems(r.items);
      setNext(r.next_offset);
    } catch (e) {
      if (my !== reqSeq.current) return;
      setError(errorMessage(e));
    }
  }, [scope, team, status, q]);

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
  useEffect(() => {
    api
      .listTeams()
      .then((r) => setTeams(r.items))
      .catch(() => setTeams([]));
  }, []);
  useEffect(() => setSearch(q), [q]);
  // 搜索框停止输入 300ms 后再查
  useEffect(() => {
    if (search.trim() === q) return;
    const h = window.setTimeout(() => go({ q: search.trim() }), 300);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const loadMore = async () => {
    if (next == null) return;
    setLoadingMore(true);
    try {
      const r = await api.listRequirements({ scope: team ? 'all' : scope, team_id: team || undefined, status: status || undefined, q: q || undefined, limit: 50, offset: next });
      setItems((old) => [...(old ?? []), ...r.items.filter((x) => !old?.some((o) => o.id === x.id))]);
      setNext(r.next_offset);
    } catch (e) {
      toast({ text: errorMessage(e), tone: 'error' });
    } finally {
      setLoadingMore(false);
    }
  };

  const create = async (title: string) => {
    setCreateBusy(true);
    setCreateErr(null);
    try {
      const r = await api.createRequirement({ title: title.trim() || t('req.untitled') });
      setCreating(false);
      reqsChanged();
      navigate(`/reqs/${r.id}${qs ? `?${qs}` : ''}`);
    } catch (e) {
      setCreateErr(errorMessage(e));
    } finally {
      setCreateBusy(false);
    }
  };

  const filtered = !!(status || q);
  const teamName = teams?.find((x) => x.id === team)?.name;
  const backTo = `/reqs${qs ? `?${qs}` : ''}`;

  const empty = filtered ? (
    <EmptyState compact icon={<Search size={22} />} title={t('req.empty.filtered')}>
      <button className="btn" onClick={() => go({ status: '', q: '' })}>
        {t('req.empty.clearFilter')}
      </button>
    </EmptyState>
  ) : team ? (
    <EmptyState compact icon={<Users size={22} />} title={t('req.empty.teamTitle')} />
  ) : scope === 'shared' ? (
    <EmptyState compact icon={<Users size={22} />} title={t('req.empty.sharedTitle')} desc={t('req.empty.sharedDesc')} />
  ) : (
    <EmptyState compact icon={<FileText size={22} />} title={scope === 'mine' ? t('req.empty.mineTitle') : t('req.empty.allTitle')} desc={t('req.empty.allDesc')}>
      <button className="btn btn-primary" onClick={() => setCreating(true)}>
        <Plus size={15} aria-hidden />
        {t('req.new')}
      </button>
    </EmptyState>
  );

  const list = (
    <>
      <PaneHeader title={t('req.title')} sub={items && next == null ? t('req.sub.count', { count: items.length }) : undefined}>
        <a className="btn btn-ghost" href={href('/teams')} title={t('nav.teams')}>
          <Users size={15} aria-hidden />
          <span className="hide-xs">{t('req.teamsLink')}</span>
        </a>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>
          <Plus size={15} aria-hidden />
          {t('req.newShort')}
        </button>
      </PaneHeader>
      <div className="chips" role="tablist" aria-label={t('req.scope.aria')}>
        {(['all', 'mine', 'shared'] as Scope[]).map((s) => {
          const on = !team && scope === s;
          return (
            <button key={s} role="tab" aria-selected={on} className={`fchip ${on ? 'is-on' : ''}`} onClick={() => go({ scope: s === 'all' ? '' : s, team: '' })}>
              {t(`req.scope.${s}` as const)}
            </button>
          );
        })}
        {(teams ?? []).map((tm) => (
          <button key={tm.id} role="tab" aria-selected={team === tm.id} className={`fchip ${team === tm.id ? 'is-on' : ''}`} onClick={() => go({ team: tm.id, scope: '' })} title={tm.name}>
            <Users size={13} aria-hidden />
            <span className="fchip-text">{tm.name}</span>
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
            placeholder={t('req.search.placeholder')}
            aria-label={t('req.search.aria')}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <select className="input input-sm req-status-select" value={status} aria-label={t('req.filter.status')} onChange={(e) => go({ status: e.target.value })}>
          <option value="">{t('req.filter.anyStatus')}</option>
          {REQ_STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
      </div>
      <div className="list-scroll">
        {!items || items.length === 0 ? (
          <ListState error={error} onRetry={() => void load()} loading={!items && !error} empty={empty} />
        ) : (
          <ul className="note-list" aria-label={teamName ?? t(`req.scope.${scope}` as const)}>
            {items.map((r) => (
              <ReqRow key={r.id} r={r} active={r.id === openId} to={`/reqs/${r.id}${qs ? `?${qs}` : ''}`} />
            ))}
          </ul>
        )}
        {next != null && (
          <button className="btn load-more" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? t('common.loading') : t('req.loadMore')}
          </button>
        )}
      </div>
      <PromptDialog
        open={creating}
        title={t('req.create.title')}
        label={t('req.create.label')}
        placeholder={t('req.create.placeholder')}
        confirmLabel={t('req.create.confirm')}
        busy={createBusy}
        error={createErr}
        onSubmit={(v) => void create(v)}
        onClose={() => {
          setCreating(false);
          setCreateErr(null);
        }}
      />
    </>
  );

  return (
    <Split
      wide
      list={list}
      hasDetail={!!openId}
      detail={openId ? <RequirementDetail key={openId} id={openId} onBack={() => navigate(backTo)} /> : null}
      empty={<p className="muted">{t('req.detail.empty')}</p>}
    />
  );
}

function ReqRow({ r, active, to }: { r: RequirementSummary; active: boolean; to: string }) {
  const shared = r.shared && (r.shared.teams || r.shared.users);
  return (
    <li className={`note-row req-row ${active ? 'is-active' : ''}`}>
      <a className="row-main" href={href(to)} aria-current={active ? 'page' : undefined}>
        <span className="row-body">
          <span className="row-title">{r.title || t('req.untitled')}</span>
          {r.excerpt && <span className="row-excerpt">{r.excerpt}</span>}
          <span className="row-meta">
            <StatusChip status={r.status} />
            <PriorityChip p={r.priority} />
            {!r.mine ? (
              <span className="req-owner">{t('req.row.by', { name: r.owner.name })}</span>
            ) : shared ? (
              <span className="row-inline req-shared">
                <Users size={12} aria-hidden />
                {t('req.row.shared')}
              </span>
            ) : (
              <span className="row-inline">
                <Lock size={12} aria-hidden />
                {t('req.row.private')}
              </span>
            )}
            {r.attachment_count > 0 && (
              <span className="row-inline" title={t('req.row.attachments', { count: r.attachment_count })}>
                <Paperclip size={12} aria-hidden />
                <span className="num">{r.attachment_count}</span>
              </span>
            )}
            <time dateTime={r.updated_at}>{relTime(r.updated_at)}</time>
          </span>
        </span>
      </a>
    </li>
  );
}

// ───────────────────────────── 详情 ─────────────────────────────

function RequirementDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [req, setReq] = useState<Requirement | null>(null);
  const [error, setError] = useState<{ msg: string; notFound: boolean } | null>(null);
  const load = useCallback(() => {
    setError(null);
    api
      .getRequirement(id)
      .then(setReq)
      .catch((e) => setError({ msg: errorMessage(e), notFound: e instanceof ApiError && e.status === 404 }));
  }, [id]);
  useEffect(load, [load]);

  if (error)
    return (
      <div className="note-view">
        <div className="doc-bar">
          <BackButton onBack={onBack} label={t('req.crumb')} />
        </div>
        <div className="doc-scroll">
          <div className="article">
            <ListState error={error.msg} onRetry={error.notFound ? undefined : load} />
          </div>
        </div>
      </div>
    );
  if (!req)
    return (
      <div className="note-view">
        <div className="doc-bar">
          <BackButton onBack={onBack} label={t('req.crumb')} />
        </div>
        <div className="doc-scroll">
          <div className="article">
            <ListState loading />
          </div>
        </div>
      </div>
    );
  return <LoadedRequirement initial={req} onBack={onBack} />;
}

type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';
type Draft = { title: string; body: string; status: ReqStatus; priority: ReqPriority };

function LoadedRequirement({ initial, onBack }: { initial: Requirement; onBack: () => void }) {
  const toast = useToast();
  const [req, setReq] = useState(initial);
  const [title, setTitle] = useState(initial.title);
  const [saveState, setSaveState] = useState<SaveState>('clean');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Requirement | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const mine = req.mine;

  const editorRef = useRef<TEditor | null>(null);
  const versionRef = useRef(initial.version);
  /** 服务器上最后确认的内容 */
  const baseRef = useRef<Draft>({ title: initial.title, body: initial.body, status: initial.status, priority: initial.priority });
  /** 本页当前内容 */
  const draftRef = useRef<Draft>({ ...baseRef.current });
  const bodyDirty = useRef(false);
  const gen = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const blocked = useRef(false);

  const readBody = () => {
    const ed = editorRef.current;
    if (ed && !ed.isDestroyed && bodyDirty.current) draftRef.current.body = ed.getMarkdown();
    return draftRef.current.body;
  };

  const buildPatch = () => {
    const d = draftRef.current;
    const b = baseRef.current;
    const p: Partial<Draft> = {};
    const nextTitle = d.title.trim() || t('req.untitled');
    if (nextTitle !== b.title) p.title = nextTitle;
    if (bodyDirty.current) {
      const body = readBody();
      if (body !== b.body) p.body = body;
    }
    if (d.status !== b.status) p.status = d.status;
    if (d.priority !== b.priority) p.priority = d.priority;
    return Object.keys(p).length ? p : null;
  };

  const adopt = (r: Requirement) => {
    versionRef.current = r.version;
    baseRef.current = { title: r.title, body: r.body, status: r.status, priority: r.priority };
    setReq(r);
  };

  const saveOnce = async (): Promise<void> => {
    if (blocked.current || !mine) return;
    const patch = buildPatch();
    if (!patch) {
      bodyDirty.current = false;
      setSaveState((s) => (s === 'saving' || s === 'dirty' ? 'saved' : s));
      return;
    }
    const g = gen.current;
    setSaveState('saving');
    try {
      const r = await api.patchRequirement(req.id, { ...patch, version: versionRef.current });
      adopt(r);
      setSaveError(null);
      reqsChanged();
      if (gen.current === g) {
        bodyDirty.current = false;
        setSaveState('saved');
      } else schedule(400);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const cur = (e.body as { current?: Requirement } | null)?.current;
        if (cur) {
          blocked.current = true;
          setConflict(cur);
          setSaveState('conflict');
          return;
        }
      }
      setSaveState('error');
      setSaveError(errorMessage(e));
    }
  };

  const saveNow = () => {
    window.clearTimeout(timer.current);
    chain.current = chain.current.then(() => saveOnce());
    return chain.current;
  };
  const schedule = (ms = 1200) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void saveNow(), ms);
  };
  const markDirty = (ms?: number) => {
    gen.current += 1;
    if (!blocked.current) setSaveState('dirty');
    schedule(ms);
  };

  // 切换需求、关闭页面、切到后台时补存
  useEffect(() => {
    const onHide = () => {
      if (blocked.current) return;
      const p = buildPatch();
      if (!p) return;
      window.clearTimeout(timer.current);
      void api.patchRequirement(req.id, { ...p, version: versionRef.current }, true).catch(() => {});
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') void saveNow();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      window.clearTimeout(timer.current);
      // 排在进行中的保存之后，避免带着旧 version 再发一次而 409
      if (!blocked.current && buildPatch()) void saveNow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resolveConflict = async (keepMine: boolean) => {
    if (!conflict) return;
    if (keepMine) {
      versionRef.current = conflict.version;
      baseRef.current = { title: conflict.title, body: conflict.body, status: conflict.status, priority: conflict.priority };
      bodyDirty.current = true;
      blocked.current = false;
      setConflict(null);
      await saveNow();
    } else {
      adopt(conflict);
      draftRef.current = { title: conflict.title, body: conflict.body, status: conflict.status, priority: conflict.priority };
      setTitle(conflict.title);
      bodyDirty.current = false;
      blocked.current = false;
      setConflict(null);
      setEditorKey((k) => k + 1);
      setSaveState('clean');
    }
  };

  const setField = <K extends 'status' | 'priority'>(k: K, v: Draft[K]) => {
    draftRef.current[k] = v;
    setReq((o) => ({ ...o, [k]: v }));
    markDirty(0);
  };

  const doDelete = async () => {
    setDeleteBusy(true);
    setDeleteErr(null);
    try {
      blocked.current = true;
      window.clearTimeout(timer.current);
      await api.deleteRequirement(req.id);
      reqsChanged();
      toast({ text: t('req.delete.done') });
      onBack();
    } catch (e) {
      blocked.current = false;
      setDeleteErr(errorMessage(e));
      setDeleteBusy(false);
    }
  };

  const saveText: Record<SaveState, string> = {
    clean: '',
    dirty: t('req.save.dirty'),
    saving: t('common.saving'),
    saved: t('common.saved'),
    error: t('req.save.failed'),
    conflict: t('req.save.conflict'),
  };
  const saveIcon =
    saveState === 'saved' ? <Check size={14} aria-hidden /> : saveState === 'saving' ? <span className="spinner spinner-xs" aria-hidden /> : saveState === 'error' || saveState === 'conflict' ? <CloudOff size={14} aria-hidden /> : null;

  const shareSummary = useMemo(() => {
    if (!req.shares) return null;
    const parts = [
      ...req.shares.teams.map((x) => (x.active ? x.name : t('req.share.teamInactive', { name: x.name }))),
      ...req.shares.users.map((x) => (x.active ? x.name : t('req.share.inactive', { name: x.name }))),
    ];
    return parts.length ? t('req.share.to', { list: parts.join(t('req.listSep')) }) : null;
  }, [req.shares]);

  const editable = mine && saveState !== 'conflict';

  return (
    <article className="note-view req-view" aria-label={title || t('req.untitled')}>
      <div className="doc-bar">
        <BackButton onBack={onBack} label={t('req.crumb')} />
        <nav className="crumb" aria-label={t('req.crumbLabel')}>
          <span>{t('req.crumb')}</span>
          <span className="crumb-part crumb-current">
            <ChevronRight size={14} aria-hidden />
            <b>{title || t('req.untitled')}</b>
          </span>
        </nav>
        {mine && (
          <span className={`save-state save-${saveState}`} aria-live="polite">
            {saveIcon}
            {saveText[saveState]}
          </span>
        )}
        {mine && (
          <div className="note-actions">
            <button className="btn btn-primary" onClick={() => setShareOpen(true)}>
              <Share2 size={15} aria-hidden />
              {t('req.share.button')}
            </button>
            <Menu
              label={t('req.action.more')}
              items={[{ label: t('req.action.delete'), icon: <Trash2 size={16} />, danger: true, run: () => setDeleteOpen(true) }]}
            />
          </div>
        )}
      </div>
      {mine && <div className="doc-toolbar" ref={setToolbarHost} />}

      <div className="doc-scroll">
        <div className="doc-layout">
          <div className="article">
            {saveState === 'error' && (
              <div className="banner banner-error" role="alert">
                <AlertCircle size={16} aria-hidden />
                <span className="banner-text">{t('req.save.banner', { error: saveError ?? t('req.save.failed') })}</span>
                <button className="btn btn-small" onClick={() => void saveNow()}>
                  {t('req.save.retry')}
                </button>
              </div>
            )}
            {conflict && (
              <div className="banner banner-warn" role="alert">
                <AlertCircle size={16} aria-hidden />
                <span className="banner-text">{t('req.conflict.text', { version: conflict.version })}</span>
                <span className="banner-actions">
                  <button className="btn btn-small" onClick={() => void resolveConflict(false)}>
                    {t('req.conflict.takeTheirs')}
                  </button>
                  <button className="btn btn-small btn-primary" onClick={() => void resolveConflict(true)}>
                    {t('req.conflict.keepMine')}
                  </button>
                </span>
              </div>
            )}
            {!mine && (
              <p className="req-readonly">
                <Lock size={14} aria-hidden />
                <span>
                  {t('req.readonly', { name: req.owner.name })}
                  {req.via && (req.via.teams.length > 0 || req.via.direct) && (
                    <span className="muted">
                      {' · '}
                      {[req.via.teams.length ? t('req.readonly.via', { teams: req.via.teams.map((x) => x.name).join(t('req.listSep')) }) : null, req.via.direct ? t('req.readonly.direct') : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </span>
              </p>
            )}

            <textarea
              className="note-title"
              value={title}
              rows={1}
              placeholder={t('req.untitled')}
              aria-label={t('req.titleLabel')}
              maxLength={200}
              readOnly={!editable}
              onChange={(e) => {
                const v = e.target.value.replace(/\n/g, '');
                setTitle(v);
                draftRef.current.title = v;
                markDirty();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  editorRef.current?.commands.focus('start');
                }
              }}
              ref={(el) => {
                if (el) {
                  el.style.height = 'auto';
                  el.style.height = el.scrollHeight + 'px';
                }
              }}
            />

            <div className="req-props">
              <label className="req-prop">
                <span className="req-prop-k">{t('req.filter.status')}</span>
                {editable ? (
                  <select className="input input-sm" value={req.status} onChange={(e) => setField('status', e.target.value as ReqStatus)}>
                    {REQ_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {statusLabel(s)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <StatusChip status={req.status} />
                )}
              </label>
              <label className="req-prop">
                <span className="req-prop-k">{t('req.priority.label')}</span>
                {editable ? (
                  <select className="input input-sm" value={req.priority} onChange={(e) => setField('priority', e.target.value as ReqPriority)}>
                    {REQ_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {priorityLabel(p)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="req-prop-v">{priorityLabel(req.priority)}</span>
                )}
              </label>
              <span className="req-prop">
                <span className="req-prop-k">{t('req.meta.authorLabel')}</span>
                <span className="req-prop-v">{mine ? t('req.meta.you') : req.owner.name}</span>
              </span>
              <span className="req-prop muted" title={t('req.meta.created', { time: fullTime(req.created_at) })}>
                {t('req.meta.updated', { time: relTime(req.updated_at) })}
              </span>
            </div>

            {mine && (
              <div className="req-sharebar">
                {shareSummary ? <Users size={15} aria-hidden /> : <Lock size={15} aria-hidden />}
                <span className="req-sharebar-text">{shareSummary ?? t('req.share.private')}</span>
                <button className="btn btn-small" onClick={() => setShareOpen(true)}>
                  {t('req.share.button')}
                </button>
              </div>
            )}

            <div className="req-body">
              {mine && !typed && !initial.body.trim() && editorKey === 0 && <p className="hint req-body-hint">{t('req.bodyPlaceholder')}</p>}
              {!mine && !req.body.trim() ? (
                <p className="muted">{t('req.bodyEmpty')}</p>
              ) : (
                <Editor
                  key={editorKey}
                  initialMarkdown={draftRef.current.body}
                  editable={editable}
                  toolbarHost={mine ? toolbarHost : undefined}
                  onReady={(ed) => {
                    if (!ed && editorRef.current && !editorRef.current.isDestroyed) readBody();
                    editorRef.current = ed;
                  }}
                  onUserChange={() => {
                    setTyped(true);
                    bodyDirty.current = true;
                    markDirty();
                  }}
                />
              )}
            </div>

            <Attachments req={req} onChange={(items) => setReq((o) => ({ ...o, attachments: items }))} />
          </div>
        </div>
      </div>

      {mine && <ShareDialog open={shareOpen} req={req} onClose={() => setShareOpen(false)} onSaved={(r) => {
        versionRef.current = r.version;
        setReq((o) => ({ ...o, shares: r.shares }));
        reqsChanged();
      }} />}
      <ConfirmDialog
        open={deleteOpen}
        title={t('req.delete.title')}
        message={t('req.delete.message', { title: req.title, count: req.attachments.length })}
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

// ───────────────────────────── 附件 ─────────────────────────────

interface Pending {
  key: string;
  name: string;
  size: number;
  sent: number;
  error?: string;
  xhr?: XMLHttpRequest;
}

function Attachments({ req, onChange }: { req: Requirement; onChange: (items: FileItem[]) => void }) {
  const mine = req.mine;
  const [pending, setPending] = useState<Pending[]>([]);
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [del, setDel] = useState<FileItem | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [maxBytes, setMaxBytes] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  useEffect(() => {
    if (!mine) return;
    api
      .filesUsage()
      .then((u) => setMaxBytes(u.max_file_bytes))
      .catch(() => {});
  }, [mine]);
  const itemsRef = useRef(req.attachments);
  itemsRef.current = req.attachments;
  const seq = useRef(0);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const add = (all: File[]) => {
    // 超过单个上限的先拦下（服务端同样会拒绝）
    const tooBig = maxBytes ? all.filter((f) => f.size > maxBytes) : [];
    if (tooBig.length) toast({ tone: 'error', text: t('files.tooBig', { count: tooBig.length, max: fmtBytes(maxBytes!) }) });
    const files = all.filter((f) => !tooBig.includes(f));
    for (const file of files) {
      const key = `p${++seq.current}`;
      const p: Pending = { key, name: file.name || t('files.untitled'), size: file.size, sent: 0 };
      setPending((old) => [...old, p]);
      uploadFile(
        file,
        p.name,
        null,
        (sent) => alive.current && setPending((old) => old.map((x) => (x.key === key ? { ...x, sent } : x))),
        (xhr) => (p.xhr = xhr),
        req.id,
      )
        .then((f) => {
          if (!alive.current) return;
          setPending((old) => old.filter((x) => x.key !== key));
          onChange([...itemsRef.current, f]);
          reqsChanged();
        })
        .catch((e: unknown) => {
          if (!alive.current) return;
          setPending((old) => old.map((x) => (x.key === key ? { ...x, error: e instanceof Error ? e.message : t('files.upload.failedRetry') } : x)));
        });
    }
  };

  const open = (f: FileItem) => {
    if (f.status !== 'ready') return;
    if (f.preview && f.preview !== 'pdf') setPreview(f);
    else if (f.preview === 'pdf' && f.inline_url) openFileUrl(f.inline_url, true);
    else if (f.download_url) openFileUrl(f.download_url, false);
  };

  const doDelete = async () => {
    if (!del) return;
    setDelBusy(true);
    setDelErr(null);
    try {
      await api.deleteRequirementAttachment(req.id, del.id);
      onChange(itemsRef.current.filter((x) => x.id !== del.id));
      reqsChanged();
      setDel(null);
    } catch (e) {
      setDelErr(errorMessage(e));
    } finally {
      setDelBusy(false);
    }
  };

  const dropProps = mine
    ? {
        onDragOver: (e: React.DragEvent) => {
          if (![...e.dataTransfer.types].includes('Files')) return;
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        },
        onDrop: (e: React.DragEvent) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setOver(false);
          add([...e.dataTransfer.files]);
        },
      }
    : {};

  const items = req.attachments;
  return (
    <section className={`note-section req-atts ${over ? 'is-over' : ''}`} aria-labelledby="req-att-h" {...dropProps}>
      <div className="req-atts-head">
        <h3 className="section-title" id="req-att-h">
          {t('req.att.title')} <span className="muted num">{items.length || ''}</span>
        </h3>
        {mine && (
          <>
            <button className="btn btn-small" onClick={() => input.current?.click()}>
              <Upload size={14} aria-hidden />
              {t('req.att.add')}
            </button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) add(files);
              }}
            />
          </>
        )}
      </div>
      {items.length === 0 && pending.length === 0 ? (
        mine ? (
          <button type="button" className="req-drop" onClick={() => input.current?.click()}>
            <Paperclip size={16} aria-hidden />
            <span>{maxBytes ? t('req.att.dropHint', { max: fmtBytes(maxBytes) }) : t('req.att.dropHintShort')}</span>
          </button>
        ) : (
          <p className="muted">{t('req.att.empty')}</p>
        )
      ) : (
        <ul className="file-list">
          {items.map((f) => {
            const g = fileGroup(f);
            return (
              <li key={f.id} className="file-row">
                <button className="file-main" onClick={() => open(f)} aria-label={t('req.att.open', { name: f.name })}>
                  <span className={`file-ic file-ic-${g}`}>{FILE_ICONS[g]}</span>
                  <span className="file-text">
                    <span className="file-name" title={f.name}>
                      {f.name}
                    </span>
                    <span className="file-meta">
                      <span className="num">{fmtBytes(f.size ?? 0)}</span>
                      <span>{relTime(f.created_at)}</span>
                    </span>
                  </span>
                </button>
                {f.preview && f.preview !== 'pdf' && (
                  <button className="icon-btn icon-btn-sm" aria-label={t('files.row.preview', { name: f.name })} title={t('files.menu.preview')} onClick={() => setPreview(f)}>
                    <Eye size={16} />
                  </button>
                )}
                {f.download_url && (
                  <button className="icon-btn icon-btn-sm" aria-label={t('req.att.download', { name: f.name })} title={t('common.download')} onClick={() => openFileUrl(f.download_url!, false)}>
                    <Download size={16} />
                  </button>
                )}
                {mine && (
                  <button className="icon-btn icon-btn-sm" aria-label={t('req.att.deleteOf', { name: f.name })} title={t('req.att.delete')} onClick={() => setDel(f)}>
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            );
          })}
          {pending.map((p) => (
            <li key={p.key} className={`file-row ${p.error ? 'is-failed' : ''}`}>
              <div className="file-main" aria-live="polite">
                <span className="file-ic">{p.error ? <AlertCircle size={18} aria-hidden /> : <span className="spinner spinner-xs" aria-hidden />}</span>
                <span className="file-text">
                  <span className="file-name" title={p.name}>
                    {p.name}
                  </span>
                  {p.error ? (
                    <span className="file-meta file-error">{t('req.att.uploadFailed', { name: p.name, error: p.error })}</span>
                  ) : (
                    <>
                      <span className="file-meta num">
                        {fmtBytes(p.sent)} / {fmtBytes(p.size)}
                      </span>
                      <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.size ? Math.round((p.sent / p.size) * 100) : 0} aria-label={t('req.att.uploading', { name: p.name })}>
                        <span style={{ width: `${p.size ? Math.min(100, (p.sent / p.size) * 100) : 0}%` }} />
                      </span>
                    </>
                  )}
                </span>
              </div>
              <button
                className="icon-btn icon-btn-sm"
                aria-label={p.error ? t('req.att.dismiss') : t('common.cancel')}
                title={p.error ? t('req.att.dismiss') : t('common.cancel')}
                onClick={() => {
                  p.xhr?.abort();
                  setPending((old) => old.filter((x) => x.key !== p.key));
                }}
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {mine && items.length + pending.length > 0 && <p className="hint">{maxBytes ? t('req.att.dropHint', { max: fmtBytes(maxBytes) }) : t('req.att.dropHintShort')}</p>}
      {!mine && items.length > 0 && <p className="hint">{t('req.att.readerLink')}</p>}

      <PreviewDialog item={preview} onClose={() => setPreview(null)} loadText={(f) => api.requirementAttachmentText(req.id, f.id)} />
      <ConfirmDialog
        open={!!del}
        title={t('req.att.deleteTitle')}
        message={t('req.att.deleteMessage', { name: del?.name ?? '' })}
        confirmLabel={t('common.delete')}
        danger
        busy={delBusy}
        error={delErr}
        onConfirm={() => void doDelete()}
        onClose={() => {
          setDel(null);
          setDelErr(null);
        }}
      />
    </section>
  );
}

// ───────────────────────────── 分享 ─────────────────────────────

function ShareDialog({ open, req, onClose, onSaved }: { open: boolean; req: Requirement; onClose: () => void; onSaved: (r: Requirement) => void }) {
  const toast = useToast();
  const [targets, setTargets] = useState<ShareTargets | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [teams, setTeams] = useState<Set<string>>(new Set());
  const [users, setUsers] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setLoadErr(null);
    setTargets(null);
    setTeams(new Set(req.shares?.teams.map((x) => x.id) ?? []));
    setUsers(new Set(req.shares?.users.map((x) => x.id) ?? []));
    api
      .shareTargets()
      .then(setTargets)
      .catch((e) => setLoadErr(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (set: Set<string>, fn: (s: Set<string>) => void, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    fn(n);
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      // 只提交仍然可选的目标（对方已不在团队里的会被服务端拒绝）
      const okTeams = [...teams].filter((id) => targets?.teams.some((x) => x.id === id));
      const okUsers = [...users].filter((id) => targets?.users.some((x) => x.id === id));
      const r = await api.putRequirementShares(req.id, { teams: okTeams, users: okUsers });
      onSaved(r);
      toast({ text: t('req.share.saved') });
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const noTeams = targets && targets.teams.length === 0;
  return (
    <Dialog
      open={open}
      title={t('req.share.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {!noTeams && (
            <button className="btn btn-primary" disabled={busy || !targets} onClick={() => void save()}>
              {busy ? t('common.saving') : t('req.share.save')}
            </button>
          )}
        </>
      }
    >
      <p className="muted req-share-desc">{t('req.share.desc')}</p>
      {loadErr ? (
        <p className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          {t('req.share.loadFailed', { error: loadErr })}
        </p>
      ) : !targets ? (
        <ListState loading />
      ) : noTeams ? (
        <div className="req-share-empty">
          <p>{t('req.share.noTeams')}</p>
          <a className="btn btn-primary" href={href('/teams')} onClick={onClose}>
            <Users size={15} aria-hidden />
            {t('req.share.goTeams')}
          </a>
        </div>
      ) : (
        <>
          <fieldset className="req-share-group">
            <legend>{t('req.share.teams')}</legend>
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
              <legend>{t('req.share.people')}</legend>
              <p className="hint">{t('req.share.peopleHint')}</p>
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
    </Dialog>
  );
}
