import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Editor as TEditor } from '@tiptap/react';
import {
  AlertCircle, Archive, ArchiveRestore, ArrowLeft, Check, ChevronRight, CloudOff, FolderInput, Lightbulb, PenLine, RefreshCw, Trash2, X,
} from 'lucide-react';
import { api, ApiError, errorMessage, resolveAssetUrl } from '../api/client';
import { KIND_LABELS, STATUS_LABELS, type ClassifySuggestion, type Note, type Status } from '../api/types';
import { bumpNotes, emitNoteUpdated, useData } from '../lib/data';
import { fullTime, relTime, uuid } from '../lib/format';
import { renderMarkdownSafe } from '../lib/markdown';
import { attachmentMap, displayUrl, referencedIds, toDisplay, toStored } from '../lib/attachments';
import { checkImage } from '../lib/images';
import { ImageGrid } from './Gallery';
import { href, navigate } from '../lib/router';
import { Editor, type Outline } from './Editor';
import { Dialog } from './Dialog';
import { Menu } from './Menu';
import { MoveDialog } from './MoveDialog';
import { SourceCard } from './SourceCard';
import { TagInput } from './TagInput';
import { useToast } from './Toast';
import { enqueue, flush } from '../lib/outbox';
import type { Location } from './LocationPicker';

type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';

interface Base {
  title: string;
  body_md: string;
  tags: string[];
}

const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

function summaryOf(n: Note) {
  const { body_md, source, attachments, usages, ...rest } = n;
  void source; void usages;
  // 列表行的配图与服务端列表接口一致：前 3 张可显示的缩略图 + 总数
  const images = attachments
    .filter((a) => (a.state ?? 'ready') === 'ready')
    .slice(0, 3)
    .map((a) => ({ id: a.id, thumb_url: a.thumb_url || a.url, width: a.width ?? null, height: a.height ?? null }));
  return { ...rest, excerpt: n.excerpt || body_md.slice(0, 160), images, image_count: attachments.length };
}

export interface Crumb {
  label: string;
  href?: string;
}

interface Props {
  id: string;
  onBack?: () => void;
  backLabel?: string;
  /** 知识库里的目录路径（不含知识库名和本篇），用于面包屑。 */
  trail?: Crumb[];
}

/** 上传成功但无法插进正文（如服务器无法转换的 HEIC）。 */
const NO_INLINE = '__no_inline__';

export function NoteView(props: Props) {
  const [note, setNote] = useState<Note | null>(null);
  const [loadError, setLoadError] = useState<{ msg: string; notFound: boolean } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let alive = true;
    setNote(null);
    setLoadError(null);
    api
      .getNote(props.id)
      .then((n) => alive && setNote(n))
      .catch((e) => alive && setLoadError({ msg: errorMessage(e), notFound: e instanceof ApiError && e.status === 404 }));
    return () => {
      alive = false;
    };
  }, [props.id, reloadKey]);

  if (loadError) {
    return (
      <div className="note-view">
        <div className="doc-bar">{props.onBack && <BackButton onBack={props.onBack} label={props.backLabel} />}</div>
        <div className="empty-state" role="alert">
          <span className="empty-ic">
            <AlertCircle size={26} aria-hidden />
          </span>
          <p className="empty-t">{loadError.notFound ? '这条笔记不存在或已被删除' : '笔记加载失败'}</p>
          <p className="empty-d">{loadError.notFound ? '它可能已被移到回收站。' : loadError.msg}</p>
          {!loadError.notFound && (
            <button className="btn" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw size={15} aria-hidden />
              重试
            </button>
          )}
        </div>
      </div>
    );
  }
  if (!note) {
    return (
      <div className="note-view">
        <div className="doc-bar">
          {props.onBack && <BackButton onBack={props.onBack} label={props.backLabel} />}
          <span className="skeleton" style={{ width: 180, height: 12 }} />
        </div>
        <div className="doc-scroll">
          <div className="doc-layout">
            <div className="article" aria-busy="true" aria-label="正在加载">
              <div className="skeleton skeleton-title" />
              <div className="skeleton skeleton-meta" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line short" />
            </div>
          </div>
        </div>
      </div>
    );
  }
  return <LoadedNote key={note.id} initial={note} {...props} />;
}

export function BackButton({ onBack, label = '返回' }: { onBack: () => void; label?: string }) {
  return (
    <button className="btn btn-ghost back-btn" onClick={onBack} aria-label={`返回${label === '返回' ? '' : '「' + label + '」'}`}>
      <ArrowLeft size={18} aria-hidden />
      <span className="back-label">{label}</span>
    </button>
  );
}

function LoadedNote({ initial, onBack, backLabel, trail }: Props & { initial: Note }) {
  const toast = useToast();
  const { spaces } = useData();
  const [note, setNote] = useState<Note>(initial);
  const [title, setTitle] = useState(initial.title);
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [saveState, setSaveState] = useState<SaveState>('clean');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Note | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [classify, setClassify] = useState<
    { state: 'loading' } | { state: 'none' } | { state: 'error'; msg: string } | { state: 'ok'; items: ClassifySuggestion[] } | null
  >(null);
  const [applying, setApplying] = useState<number | null>(null);

  const editorRef = useRef<TEditor | null>(null);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [outline, setOutline] = useState<Outline | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const jumpTo = (pos: number) => {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return;
    const el = ed.view.nodeDOM(pos) as HTMLElement | null;
    el?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  };
  const versionRef = useRef(initial.version);
  const baseRef = useRef<Base>({ title: initial.title, body_md: initial.body_md, tags: initial.tags });
  const bodyDirty = useRef(false);
  const latestMd = useRef(initial.body_md);
  const titleRef = useRef(title);
  titleRef.current = title;
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const gen = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const mdTimer = useRef<number | undefined>(undefined);
  const blocked = useRef(false); // 冲突未解决时暂停自动保存
  const unmounted = useRef(false);
  const isFolder = note.kind === 'folder';
  // 正文里没有引用的图片（安卓分享、速记配图、从正文删掉的图）显示在下方「图片」里
  const loose = useMemo(() => {
    const used = referencedIds(note.body_md);
    return note.attachments.filter((a) => !used.has(a.id));
  }, [note.body_md, note.attachments]);

  const atts = useRef(attachmentMap(initial.attachments));
  /** 编辑器当前正文（保存用的形式：附件地址不带签名）。 */
  const readMd = () => {
    const ed = editorRef.current;
    if (ed && !ed.isDestroyed) latestMd.current = toStored(ed.getMarkdown(), atts.current);
    return latestMd.current;
  };

  const buildPatch = () => {
    const p: { title?: string; body_md?: string; tags?: string[] } = {};
    const t = titleRef.current.trim() || '无标题';
    if (t !== baseRef.current.title) p.title = t;
    if (bodyDirty.current) p.body_md = readMd();
    if (!sameTags(tagsRef.current, baseRef.current.tags)) p.tags = tagsRef.current;
    return Object.keys(p).length ? p : null;
  };

  const adopt = useCallback((n: Note) => {
    versionRef.current = n.version;
    setNote(n);
    emitNoteUpdated(summaryOf(n));
  }, []);

  /**
   * 合并服务器上的新版本（409 或补全轮询时）：
   * - 正文：本页没改正文就采用服务器正文；两边都改了才算冲突，返回 false。
   * - 标题、标签：本页改过的保留本页，没改的采用服务器的；标签按两边的增删合并。
   */
  const merge = (cur: Note): boolean => {
    const b = baseRef.current;
    if (cur.body_md !== b.body_md && bodyDirty.current) return false;
    versionRef.current = cur.version;
    if (cur.body_md !== b.body_md) {
      latestMd.current = cur.body_md;
      setEditorKey((k) => k + 1);
    }
    const localTitle = titleRef.current.trim() || '无标题';
    const titleTouched = localTitle !== b.title;
    if (!titleTouched && cur.title !== b.title) {
      titleRef.current = cur.title;
      setTitle(cur.title);
    }
    let nextTags = tagsRef.current;
    if (!sameTags(cur.tags, b.tags)) {
      if (sameTags(tagsRef.current, b.tags)) nextTags = cur.tags;
      else {
        const added = cur.tags.filter((t) => !b.tags.includes(t));
        const removed = b.tags.filter((t) => !cur.tags.includes(t));
        nextTags = [...new Set([...tagsRef.current, ...added])].filter((t) => !removed.includes(t));
      }
      tagsRef.current = nextTags;
      setTags(nextTags);
    }
    baseRef.current = { title: cur.title, body_md: cur.body_md, tags: cur.tags };
    cur.attachments.forEach((a) => atts.current.set(a.id, displayUrl(a)));
    setNote((old) => ({ ...cur, title: titleTouched ? old.title : cur.title }));
    emitNoteUpdated(summaryOf(cur));
    return true;
  };

  /** 保存一次。由 chain 串行化，同一时刻最多一个 PATCH，版本取自上一次响应。 */
  const saveOnce = async (retried = 0): Promise<void> => {
    if (blocked.current) return;
    const patch = buildPatch();
    if (!patch) {
      setSaveState((s) => (s === 'saving' || s === 'dirty' ? 'saved' : s));
      return;
    }
    const g = gen.current;
    setSaveState('saving');
    try {
      const n = await api.patchNote(note.id, { ...patch, version: versionRef.current });
      baseRef.current = { title: n.title, body_md: n.body_md, tags: n.tags };
      adopt(n);
      setSaveError(null);
      if (gen.current === g) {
        bodyDirty.current = false;
        setSaveState('saved');
      } else {
        schedule(400);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const current = (e.body as { current?: Note } | null)?.current;
        if (!current) {
          setSaveState('error');
          setSaveError('内容已在别处被修改，请刷新后再编辑');
          return;
        }
        // 后台补全会改标题和来源并让版本号加一：正文不冲突就自动合并后重试，正文两边都改了才让用户选。
        if (retried < 3 && merge(current)) return saveOnce(retried + 1);
        if (unmounted.current) return rescue(patch, '这篇笔记在别处被修改过');
        blocked.current = true;
        setConflict(current);
        setSaveState('conflict');
        return;
      }
      if (unmounted.current) return rescue(patch, errorMessage(e));
      setSaveState('error');
      setSaveError(errorMessage(e));
    }
  };

  /**
   * 已离开本页（切换文档）后保存失败：不能再弹窗让用户选，把本页修改另存为一篇新笔记，
   * 通过离线队列提交（带 client_id，断网也能稍后补传），并提示用户。
   */
  const rescue = async (patch: { title?: string; body_md?: string; tags?: string[] }, why: string) => {
    const title = (patch.title ?? baseRef.current.title) + '（未保存的修改）';
    const client_id = uuid();
    await enqueue({
      client_id,
      created_at: new Date().toISOString(),
      payload: {
        kind: note.kind === 'folder' ? 'doc' : note.kind,
        title,
        body_md: patch.body_md ?? baseRef.current.body_md,
        tags: patch.tags ?? baseRef.current.tags,
        status: 'inbox',
      },
    });
    void flush();
    toast({ text: `${why}，「${baseRef.current.title}」的修改已另存为新笔记「${title}」`, tone: 'error' });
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

  const markDirty = () => {
    gen.current += 1;
    if (!blocked.current) setSaveState('dirty');
    schedule();
  };

  // 离开页面、切换文档、断网恢复时补存。
  useEffect(() => {
    unmounted.current = false;
    // 关闭或刷新页面：页面即将销毁，只能用 keepalive 发出（浏览器限制请求体约 64 KB，超出时退回普通请求）。
    const onHide = () => {
      if (blocked.current) return;
      const p = buildPatch();
      if (!p) return;
      const body = JSON.stringify({ ...p, version: versionRef.current });
      if (body.length > 60_000) {
        void saveNow();
        return;
      }
      window.clearTimeout(timer.current);
      void api.patchNote(note.id, { ...p, version: versionRef.current }, true).catch(() => {});
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') void saveNow();
    };
    const onOnline = () => {
      setSaveState((s) => {
        if (s === 'error') void saveNow();
        return s;
      });
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      // 切换文档：页面还在，先同步取出正文，再排进保存队列（与进行中的保存串行，409 照常合并）。
      readMd();
      unmounted.current = true;
      if (!blocked.current && buildPatch()) void saveNow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id]);

  // 来源补全进行中时轮询，只更新来源和版本号，不碰正在编辑的内容。
  const [pollTick, setPollTick] = useState(0);
  useEffect(() => {
    if (note.source?.enrich_status !== 'pending') return;
    let n = 0;
    const t = window.setInterval(async () => {
      n += 1;
      try {
        const cur = await api.getNote(note.id);
        if (cur.source?.enrich_status !== 'pending' || n > 20) {
          window.clearInterval(t);
          setNote((old) => ({ ...old, source: cur.source, attachments: cur.attachments, usages: cur.usages }));
          if (cur.version > versionRef.current) merge(cur);
        }
      } catch {
        /* 下一轮再试 */
      }
    }, 2500);
    return () => window.clearInterval(t);
  }, [note.id, note.source?.enrich_status, pollTick]);

  /** 改状态（归档、恢复、移到回收站）：先存正文，再单独 PATCH status；409 时只更新版本号重试，正文不受影响。 */
  const patchStatus = async (status: Status) => {
    await saveNow();
    const run = async (version: number): Promise<Note> => {
      try {
        return await api.patchNote(note.id, { status, version });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const cur = (e.body as { current?: Note })?.current ?? (await api.getNote(note.id));
          return api.patchNote(note.id, { status, version: cur.version });
        }
        throw e;
      }
    };
    const n = await run(versionRef.current);
    const b = baseRef.current;
    if (n.title === b.title && n.body_md === b.body_md) adopt(n);
    else versionRef.current = n.version;
    setNote((old) => ({ ...old, status: n.status, version: n.version }));
    bumpNotes();
    return n;
  };

  const doStatus = async (status: Status, done: string) => {
    const prev = note.status;
    setActionError(null);
    try {
      await patchStatus(status);
      toast({
        text: done,
        action: { label: '撤销', run: () => void patchStatus(prev).catch((e) => toast({ text: '撤销失败：' + errorMessage(e), tone: 'error' })) },
      });
      if (status === 'trash' && onBack) onBack();
    } catch (e) {
      setActionError(`${STATUS_LABELS[status] === '回收站' ? '删除' : '操作'}失败：${errorMessage(e)}`);
    }
  };

  const doMove = async (loc: Location) => {
    setMoveBusy(true);
    setMoveError(null);
    try {
      await saveNow();
      const n = await api.moveNote(note.id, { space_id: loc.space_id, parent_id: loc.parent_id });
      versionRef.current = n.version;
      setNote((old) => ({ ...old, space_id: n.space_id, parent_id: n.parent_id, status: n.status, version: n.version }));
      setMoveOpen(false);
      bumpNotes();
      const name = spaces?.find((s) => s.id === loc.space_id)?.name ?? '知识库';
      toast({ text: `已归入「${name}」`, action: { label: '打开', run: () => navigate(`/space/${loc.space_id}/${note.id}`) } });
    } catch (e) {
      setMoveError(errorMessage(e));
    } finally {
      setMoveBusy(false);
    }
  };

  const runClassify = async () => {
    setClassify({ state: 'loading' });
    try {
      const r = await api.classify(note.id);
      setClassify({ state: 'ok', items: r.suggestions ?? [] });
    } catch (e) {
      if (e instanceof ApiError && e.status === 501) setClassify({ state: 'none' });
      else setClassify({ state: 'error', msg: errorMessage(e) });
    }
  };

  const applySuggestion = async (s: ClassifySuggestion, i: number) => {
    setApplying(i);
    try {
      if (s.title) setTitle(s.title);
      if (s.tags.length) setTags((t) => [...new Set([...t, ...s.tags])]);
      if (s.title) titleRef.current = s.title;
      if (s.tags.length) tagsRef.current = [...new Set([...tagsRef.current, ...s.tags])];
      gen.current += 1;
      await saveNow();
      if (s.space_id) await doMove({ space_id: s.space_id, parent_id: null });
      setClassify(null);
      if (!s.space_id) toast({ text: '已采用建议' });
    } catch (e) {
      setClassify({ state: 'error', msg: errorMessage(e) });
    } finally {
      setApplying(null);
    }
  };

  // ---- 冲突处理 ----
  const keepMine = async () => {
    if (!conflict) return;
    setConflictBusy(true);
    setConflictError(null);
    try {
      const n = await api.patchNote(note.id, { title: titleRef.current.trim() || '无标题', body_md: readMd(), tags: tagsRef.current, version: conflict.version });
      baseRef.current = { title: n.title, body_md: n.body_md, tags: n.tags };
      adopt(n);
      bodyDirty.current = false;
      blocked.current = false;
      setConflict(null);
      setSaveState('saved');
      toast({ text: '已用本页内容覆盖服务器版本' });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict((e.body as { current: Note }).current);
      else setConflictError('保存失败：' + errorMessage(e) + '。本页内容仍保留，可重试。');
    } finally {
      setConflictBusy(false);
    }
  };
  const takeServer = (n: Note) => {
    n.attachments.forEach((a) => atts.current.set(a.id, displayUrl(a)));
    baseRef.current = { title: n.title, body_md: n.body_md, tags: n.tags };
    latestMd.current = n.body_md;
    bodyDirty.current = false;
    blocked.current = false;
    setTitle(n.title);
    setTags(n.tags);
    adopt(n);
    setConflict(null);
    setSaveState('clean');
    setEditorKey((k) => k + 1);
  };
  const keepBoth = async () => {
    if (!conflict) return;
    setConflictBusy(true);
    setConflictError(null);
    try {
      const copy = await api.createNote({
        kind: note.kind === 'folder' ? 'doc' : note.kind,
        title: (titleRef.current.trim() || '无标题') + '（本机副本）',
        body_md: readMd(),
        tags: tagsRef.current,
        status: note.status === 'inbox' ? 'inbox' : 'filed',
        space_id: note.space_id,
        parent_id: note.parent_id,
        client_id: uuid(),
      });
      takeServer(conflict);
      bumpNotes();
      toast({
        text: '本页内容已另存为副本',
        action: { label: '打开副本', run: () => navigate(note.space_id ? `/space/${note.space_id}/${copy.data.id}` : `/note/${copy.data.id}`) },
      });
    } catch (e) {
      setConflictError('另存失败：' + errorMessage(e) + '。本页内容仍保留，可重试。');
    } finally {
      setConflictBusy(false);
    }
  };

  const space = spaces?.find((s) => s.id === note.space_id);
  const saveText: Record<SaveState, string> = {
    clean: '',
    dirty: '未保存',
    saving: '保存中…',
    saved: '已保存',
    error: '保存失败',
    conflict: '有冲突，未保存',
  };
  const saveIcon =
    saveState === 'saved' ? <Check size={14} aria-hidden /> : saveState === 'saving' ? <span className="spinner spinner-xs" aria-hidden /> : saveState === 'error' || saveState === 'conflict' ? <CloudOff size={14} aria-hidden /> : null;
  const canFile = note.status === 'inbox' || !note.space_id;

  return (
    <article className="note-view" aria-label={title || '无标题'}>
      <div className="doc-bar">
        {onBack && <BackButton onBack={onBack} label={backLabel} />}
        <nav className="crumb" aria-label="位置">
          {space ? (
            <a href={href(`/space/${space.id}`)} className="crumb-link">
              {space.name}
            </a>
          ) : (
            <span>{STATUS_LABELS[note.status]}</span>
          )}
          {(trail ?? []).map((c, i) => (
            <span key={i} className="crumb-part">
              <ChevronRight size={14} aria-hidden />
              {c.href ? (
                <a href={c.href} className="crumb-link">
                  {c.label}
                </a>
              ) : (
                <span>{c.label}</span>
              )}
            </span>
          ))}
          <span className="crumb-part crumb-current">
            <ChevronRight size={14} aria-hidden />
            <b>{title || '无标题'}</b>
          </span>
        </nav>
        <span className={`save-state save-${saveState}`} aria-live="polite">
          {saveIcon}
          {saveText[saveState]}
        </span>
        {!isFolder && (
          <div className="note-actions">
            <button className={`btn ${canFile ? 'btn-primary' : ''}`} onClick={() => setMoveOpen(true)}>
              <FolderInput size={15} aria-hidden />
              <span className="hide-narrow">{canFile ? '归入知识库' : '移动'}</span>
              <span className="show-narrow">{canFile ? '归入' : '移动'}</span>
            </button>
            {note.status === 'archived' ? (
              <button className="btn" onClick={() => void doStatus('filed', '已取消归档')} aria-label="取消归档" title="取消归档">
                <ArchiveRestore size={15} aria-hidden />
                <span className="hide-narrow">取消归档</span>
              </button>
            ) : (
              <button className="btn" onClick={() => void doStatus('archived', '已归档')} aria-label="归档" title="归档">
                <Archive size={15} aria-hidden />
                <span className="hide-narrow">归档</span>
              </button>
            )}
            <Menu
              label="更多操作"
              items={[
                { label: '智能建议', icon: <Lightbulb size={16} />, run: () => void runClassify() },
                {
                  label: note.visibility === 'blog-candidate' ? '取消博客素材标记' : '标记为博客素材',
                  icon: <PenLine size={16} />,
                  run: async () => {
                    await saveNow();
                    try {
                      const n = await api.patchNote(note.id, {
                        visibility: note.visibility === 'blog-candidate' ? 'private' : 'blog-candidate',
                        version: versionRef.current,
                      });
                      versionRef.current = n.version;
                      setNote((o) => ({ ...o, visibility: n.visibility, version: n.version }));
                    } catch (e) {
                      setActionError('修改失败：' + errorMessage(e));
                    }
                  },
                },
                { label: '移到回收站', icon: <Trash2 size={16} />, danger: true, run: () => void doStatus('trash', '已移到回收站') },
              ]}
            />
          </div>
        )}
      </div>
      <div className="doc-toolbar" ref={setToolbarHost} />

      <div className="doc-scroll" ref={scrollRef}>
        <div className="doc-layout">
          <div className="article">
            {saveState === 'error' && (
              <div className="banner banner-error" role="alert">
                <AlertCircle size={16} aria-hidden />
                <span className="banner-text">
                  {saveError ?? '保存失败'}。内容仍保留在本页{saveError && /网络|连接/.test(saveError) ? '，联网后会自动重试' : ''}。
                </span>
                <button className="btn btn-small" onClick={() => void saveNow()}>
                  重试保存
                </button>
              </div>
            )}
            {actionError && (
              <div className="banner banner-error" role="alert">
                <AlertCircle size={16} aria-hidden />
                <span className="banner-text">{actionError}</span>
                <button className="btn btn-small" onClick={() => setActionError(null)}>
                  知道了
                </button>
              </div>
            )}

            <textarea
              className="note-title"
              value={title}
              rows={1}
              placeholder="无标题"
              aria-label="标题"
              maxLength={200}
              readOnly={saveState === 'conflict'}
              onChange={(e) => {
                setTitle(e.target.value.replace(/\n/g, ''));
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
            <div className="note-meta">
              <span title={'创建于 ' + fullTime(note.created_at)}>更新于 {relTime(note.updated_at)}</span>
              {!isFolder && outline && <span className="num">{outline.chars.toLocaleString('zh-CN')} 字</span>}
              <span className="chip">{KIND_LABELS[note.kind]}</span>
              {note.status !== 'filed' && <span className="chip">{STATUS_LABELS[note.status]}</span>}
              {note.visibility === 'blog-candidate' && <span className="chip chip-accent">博客素材</span>}
              {!isFolder && (
                <TagInput
                  value={tags}
                  onChange={(t) => {
                    setTags(t);
                    tagsRef.current = t;
                    markDirty();
                  }}
                />
              )}
            </div>

            {classify && (
              <section className="classify-panel" aria-label="智能建议">
                <div className="classify-head">
                  <Lightbulb size={16} aria-hidden />
                  <strong>智能建议</strong>
                  <button className="icon-btn icon-btn-sm push" aria-label="收起智能建议" onClick={() => setClassify(null)}>
                    <X size={15} />
                  </button>
                </div>
                {classify.state === 'loading' && (
                  <p className="muted row-inline">
                    <span className="spinner spinner-xs" aria-hidden />
                    正在获取建议…
                  </p>
                )}
                {classify.state === 'none' && <p className="muted">未配置分类服务。可以手动「归入知识库」并添加标签。</p>}
                {classify.state === 'error' && (
                  <p className="field-error">
                    获取建议失败：{classify.msg}{' '}
                    <button className="btn btn-text btn-small" onClick={() => void runClassify()}>
                      重试
                    </button>
                  </p>
                )}
                {classify.state === 'ok' && classify.items.length === 0 && <p className="muted">没有合适的建议。</p>}
                {classify.state === 'ok' &&
                  classify.items.map((s, i) => (
                    <div className="suggestion" key={i}>
                      <div className="suggestion-body">
                        {s.space_id && <div>归入「{spaces?.find((x) => x.id === s.space_id)?.name ?? '未知知识库'}」</div>}
                        {s.title && <div>标题改为「{s.title}」</div>}
                        {s.tags.length > 0 && (
                          <div className="tag-row">
                            {s.tags.map((t) => (
                              <span className="chip chip-accent" key={t}>
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                        <p className="muted">{s.reason}</p>
                      </div>
                      <button className="btn btn-small" disabled={applying !== null} onClick={() => void applySuggestion(s, i)}>
                        {applying === i ? '正在采用…' : '采用'}
                      </button>
                    </div>
                  ))}
              </section>
            )}

            {note.source && note.source.app !== 'manual' && (
              <SourceCard
                note={note}
                canWrite
                onRequested={() => {
                  setNote((o) => (o.source ? { ...o, source: { ...o.source, enrich_status: 'pending' } } : o));
                  setPollTick((t) => t + 1);
                }}
                onSourceSaved={(cur) => {
                  // 只改了来源：先换上新来源，再按版本号合并（正文、标题、标签沿用本页的合并规则），然后轮询补全结果
                  setNote((o) => ({ ...o, source: cur.source, source_app: cur.source_app, source_url: cur.source_url }));
                  if (cur.version > versionRef.current) merge(cur);
                  setPollTick((t) => t + 1);
                }}
              />
            )}

            {isFolder ? (
              <p className="muted">这是一个目录，可在左侧文档树中新建或移入文档。</p>
            ) : (
              <Editor
                key={editorKey}
                initialMarkdown={toDisplay(latestMd.current, atts.current)}
                editable={saveState !== 'conflict'}
                toolbarHost={toolbarHost}
                onOutline={setOutline}
                onReady={(ed) => {
                  // 编辑器卸载前先取出正文，避免最后几次按键还没进快照
                  if (!ed && editorRef.current && !editorRef.current.isDestroyed) readMd();
                  editorRef.current = ed;
                }}
                onUserChange={() => {
                  bodyDirty.current = true;
                  window.clearTimeout(mdTimer.current);
                  mdTimer.current = window.setTimeout(readMd, 250);
                  markDirty();
                }}
                onUploadImage={async (file) => {
                  const bad = checkImage(file);
                  if (bad) throw new Error(bad);
                  const a = await api.upload(file, file.name, note.id).catch((e) => {
                    throw new Error(errorMessage(e));
                  });
                  if (a.state && a.state !== 'ready') {
                    // 无法预览的格式不插进正文，放到下方「图片」里，可下载原图
                    setNote((old) => (old.attachments.some((x) => x.id === a.id) ? old : { ...old, attachments: [...old.attachments, a] }));
                    throw new Error(NO_INLINE);
                  }
                  atts.current.set(a.id, displayUrl(a));
                  return resolveAssetUrl(displayUrl(a));
                }}
                onUploadError={(m) =>
                  setActionError(m === NO_INLINE ? '这张图片无法在正文里预览，已保存在下方「图片」里，可下载原图' : '图片上传失败：' + m)
                }
              />
            )}

            {loose.length > 0 && (
              <section className="note-section">
                <h3 className="section-title">
                  图片 <span className="muted num">{loose.length}</span>
                </h3>
                <ImageGrid items={loose} />
              </section>
            )}

            {!isFolder && (
              <section className="note-section">
                <h3 className="section-title">被哪些项目用过</h3>
                {note.usages.length === 0 ? (
                  <p className="muted">还没有项目登记使用过这篇。</p>
                ) : (
                  <ul className="usage-list">
                    {note.usages.map((u, i) => (
                      <li key={i}>
                        <span className="chip">{u.project}</span>
                        <span className="usage-ref">{u.ref}</span>
                        <span className="muted">
                          {u.by}，{relTime(u.at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
          {!isFolder && outline && outline.headings.length >= 2 && (
            <Toc outline={outline} scrollEl={scrollRef.current} onJump={(pos) => jumpTo(pos)} />
          )}
        </div>
      </div>

      <MoveDialog
        open={moveOpen}
        title={canFile ? '归入知识库' : '移动到'}
        initial={{ space_id: note.space_id, parent_id: note.parent_id }}
        excludeId={note.id}
        confirmLabel={canFile ? '归入' : '移动'}
        busy={moveBusy}
        error={moveError}
        onClose={() => {
          setMoveOpen(false);
          setMoveError(null);
        }}
        onSubmit={(loc) => void doMove(loc)}
      />

      <Dialog
        open={!!conflict}
        wide
        required
        title="这篇笔记在别处被修改过"
        onClose={() => {}}
        footer={
          conflict && (
            <>
              <button className="btn" disabled={conflictBusy} onClick={() => takeServer(conflict)}>
                使用服务器版本
              </button>
              <button className="btn" disabled={conflictBusy} onClick={() => void keepBoth()}>
                两个都保留
              </button>
              <button className="btn btn-primary" disabled={conflictBusy} onClick={() => void keepMine()}>
                保留本页版本
              </button>
            </>
          )
        }
      >
        {conflict && (
          <>
            <p className="dialog-message">
              服务器上的版本更新于 {fullTime(conflict.updated_at)}，与本页尚未保存的修改不同。选择保留哪个版本；「两个都保留」会把本页内容另存为一篇副本。
            </p>
            {conflictError && (
              <p className="banner banner-error" role="alert">
                <AlertCircle size={16} aria-hidden />
                <span className="banner-text">{conflictError}</span>
              </p>
            )}
            <div className="conflict-grid">
              <div>
                <h4 className="section-title">本页版本</h4>
                <div className="conflict-preview prose">
                  <h1>{title}</h1>
                  <div dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(toDisplay(latestMd.current, atts.current)) }} />
                </div>
              </div>
              <div>
                <h4 className="section-title">服务器版本</h4>
                <div className="conflict-preview prose">
                  <h1>{conflict.title}</h1>
                  <div dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(toDisplay(conflict.body_md, atts.current)) }} />
                </div>
              </div>
            </div>
          </>
        )}
      </Dialog>
    </article>
  );
}


/** 右侧本页目录：宽屏显示，滚动时高亮当前小节。 */
function Toc({ outline, scrollEl, onJump }: { outline: Outline; scrollEl: HTMLElement | null; onJump: (pos: number) => void }) {
  const [active, setActive] = useState(0);
  const items = outline.headings;
  useEffect(() => {
    if (!scrollEl) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const hs = [...scrollEl.querySelectorAll<HTMLElement>('.editor-surface > h1, .editor-surface > h2, .editor-surface > h3')];
        const top = scrollEl.getBoundingClientRect().top + 24;
        let idx = 0;
        hs.forEach((h, i) => {
          if (h.getBoundingClientRect().top <= top) idx = i;
        });
        setActive(idx);
      });
    };
    onScroll();
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
  }, [scrollEl, items.length]);
  const minLevel = Math.min(...items.map((h) => h.level));
  return (
    <nav className="toc" aria-label="本页目录">
      <h3>本页目录</h3>
      <ul>
        {items.map((h, i) => (
          <li key={h.pos} style={{ paddingLeft: (h.level - minLevel) * 12 }}>
            <button type="button" className={i === active ? 'is-on' : ''} aria-current={i === active ? 'location' : undefined} onClick={() => onJump(h.pos)}>
              {h.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
