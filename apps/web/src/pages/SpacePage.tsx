import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle, ArrowDown, ArrowUp, BookOpen, ChevronDown, ChevronRight, FilePlus2, FileText, FolderInput, FolderPlus, Images, Link2, ListFilter, Pencil, Plus, Search, Trash2, X,
} from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { Kind, TreeNode } from '../api/types';
import { t } from '../i18n';
import { AddLinkDialog } from '../components/AddLinkDialog';
import { ConfirmDialog, PromptDialog } from '../components/Dialog';
import { Menu } from '../components/Menu';
import { MoveDialog } from '../components/MoveDialog';
import { KindIcon } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { SpaceGallery } from '../components/SpaceGallery';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { useToast } from '../components/Toast';
import { bumpNotes, onNoteUpdated, useData } from '../lib/data';
import { uuid } from '../lib/format';
import { href, navigate, type Route } from '../lib/router';
import { useSpaceActions } from './spaceActions';
import type { Location } from '../components/LocationPicker';

type DropPos = 'before' | 'after' | 'inside';

function findParent(nodes: TreeNode[], id: string, parent: TreeNode | null = null): { parent: TreeNode | null; siblings: TreeNode[] } | null {
  for (const n of nodes) {
    if (n.id === id) return { parent, siblings: nodes };
    const r = findParent(n.children, id, n);
    if (r) return r;
  }
  return null;
}
function contains(node: TreeNode, id: string): boolean {
  return node.children.some((c) => c.id === id || contains(c, id));
}
function findNode(nodes: TreeNode[], id: string): TreeNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const r = findNode(n.children, id);
    if (r) return r;
  }
  return null;
}
function pathTo(nodes: TreeNode[], id: string, acc: string[] = []): string[] | null {
  for (const n of nodes) {
    if (n.id === id) return acc;
    const r = pathTo(n.children, id, [...acc, n.id]);
    if (r) return r;
  }
  return null;
}

export function SpacePage({ route }: { route: Route }) {
  const spaceId = route.parts[1];
  const openId = route.parts[2];
  const gallery = !openId && route.query.get('view') === 'gallery';
  const toast = useToast();
  const { spaces, rev } = useData();
  const space = spaces?.find((s) => s.id === spaceId);
  const actions = useSpaceActions();

  const [tree, setTree] = useState<TreeNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('note.expanded') ?? '[]')));
  const [creating, setCreating] = useState<{ kind: Kind; parent: string | null } | null>(null);
  const [renaming, setRenaming] = useState<TreeNode | null>(null);
  const [addingLink, setAddingLink] = useState<{ parent: TreeNode | null } | null>(null);
  const [moving, setMoving] = useState<TreeNode | null>(null);
  const [deleting, setDeleting] = useState<TreeNode | null>(null);
  const [busy, setBusy] = useState(false);
  const [dlgError, setDlgError] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over?: string; pos?: DropPos } | null>(null);
  const [filter, setFilter] = useState('');
  const [directory, setDirectory] = useState(false);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) {
        setTree(null);
        setError(null);
      }
      try {
        setTree(await api.tree(spaceId));
        setError(null);
      } catch (e) {
        if (!quiet) setError(errorMessage(e));
      }
    },
    [spaceId],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);
  // 标题在编辑区改了，树上同步
  useEffect(
    () =>
      onNoteUpdated((n) =>
        setTree((t) => {
          if (!t) return t;
          const rename = (nodes: TreeNode[]): TreeNode[] => nodes.map((x) => ({ ...x, ...(x.id === n.id ? { title: n.title, kind: n.kind, status: n.status, excerpt: n.excerpt } : {}), children: rename(x.children) }));
          return rename(t);
        }),
      ),
    [],
  );
  // 打开的文档所在目录自动展开
  useEffect(() => {
    if (!tree || !openId) return;
    const p = pathTo(tree, openId);
    if (p?.length) setExpanded((s) => (p.every((x) => s.has(x)) ? s : new Set([...s, ...p])));
  }, [tree, openId]);
  useEffect(() => localStorage.setItem('note.expanded', JSON.stringify([...expanded])), [expanded]);

  const toggle = (id: string) =>
    setExpanded((s) => {
      const c = new Set(s);
      if (c.has(id)) c.delete(id);
      else c.add(id);
      return c;
    });

  const closeDlg = () => {
    setCreating(null);
    setRenaming(null);
    setMoving(null);
    setDeleting(null);
    setDlgError(null);
  };

  const create = async (title: string) => {
    if (!creating) return;
    setBusy(true);
    try {
      const r = await api.createNote({
        kind: creating.kind,
        title,
        body_md: '',
        status: 'filed',
        space_id: spaceId,
        parent_id: creating.parent,
        client_id: uuid(),
      });
      if (creating.kind === 'folder') setDirectory(true);
      if (creating.parent) setExpanded((s) => new Set([...s, creating.parent!]));
      closeDlg();
      bumpNotes();
      if (creating.kind !== 'folder') navigate(`/space/${spaceId}/${r.data.id}`);
    } catch (e) {
      setDlgError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (title: string) => {
    if (!renaming) return;
    setBusy(true);
    try {
      // 文档树节点不带版本号，先取最新版本再改名。
      const cur = await api.getNote(renaming.id);
      await api.patchNote(renaming.id, { title, version: cur.version });
      closeDlg();
      bumpNotes();
    } catch (e) {
      setDlgError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /** 把 node 放到 parentId 下第 index 个位置：同级重新编号 sort_order = 序号 × 10。 */
  const place = async (node: TreeNode, parentId: string | null, index: number) => {
    setOpError(null);
    if (!tree) return;
    const siblings = (parentId ? findNode(tree, parentId)?.children ?? [] : tree).filter((x) => x.id !== node.id);
    const order = [...siblings];
    order.splice(Math.max(0, Math.min(index, order.length)), 0, node);
    try {
      for (let i = 0; i < order.length; i++) {
        await api.moveNote(order[i].id, { space_id: spaceId, parent_id: parentId, sort_order: i * 10 });
      }
      if (parentId) setExpanded((s) => new Set([...s, parentId]));
    } catch (e) {
      setOpError(t('space.moveFailed', { error: errorMessage(e) }));
    } finally {
      bumpNotes();
    }
  };

  const shift = (node: TreeNode, delta: number) => {
    if (!tree) return;
    const f = findParent(tree, node.id);
    if (!f) return;
    const i = f.siblings.findIndex((x) => x.id === node.id);
    void place(node, f.parent?.id ?? null, i + delta);
  };

  const moveTo = async (loc: Location) => {
    if (!moving) return;
    setBusy(true);
    try {
      if (loc.space_id === spaceId) {
        const target = loc.parent_id ? findNode(tree ?? [], loc.parent_id) : null;
        await place(moving, loc.parent_id, (target ? target.children : tree ?? []).length);
      } else {
        await api.moveNote(moving.id, { space_id: loc.space_id, parent_id: loc.parent_id });
        bumpNotes();
        const name = spaces?.find((s) => s.id === loc.space_id)?.name;
        toast({ text: t('space.movedTo', { name: name ?? '' }), action: { label: t('space.open'), run: () => navigate(`/space/${loc.space_id}`) } });
      }
      closeDlg();
    } catch (e) {
      setDlgError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.deleteNote(deleting.id);
      if (openId === deleting.id) navigate(`/space/${spaceId}`);
      closeDlg();
      bumpNotes();
      toast({ text: t('space.trashed') });
    } catch (e) {
      setDlgError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (target: TreeNode, pos: DropPos) => {
    if (!tree || !drag) return;
    const node = findNode(tree, drag.id);
    setDrag(null);
    if (!node || node.id === target.id || contains(node, target.id)) return;
    if (pos === 'inside') {
      void place(node, target.id, target.children.length);
      return;
    }
    const f = findParent(tree, target.id)!;
    const sibs = f.siblings.filter((x) => x.id !== node.id);
    const idx = sibs.findIndex((x) => x.id === target.id) + (pos === 'after' ? 1 : 0);
    void place(node, f.parent?.id ?? null, idx);
  };

  const q = filter.trim().toLowerCase();
  /** 筛选：保留标题命中的节点及其祖先目录，命中目录下的内容全部保留。 */
  const filterTree = (nodes: TreeNode[]): TreeNode[] =>
    nodes.flatMap((n) => {
      if (n.title.toLowerCase().includes(q)) return [n];
      const kids = filterTree(n.children);
      return kids.length ? [{ ...n, children: kids }] : [];
    });
  const shown = tree && q ? filterTree(tree) : tree;
  const collectDocs = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap(n => [
    ...(n.kind === 'doc' && (!n.status || n.status === 'filed') ? [n] : []),
    ...collectDocs(n.children),
  ]);
  const docs = collectDocs(tree ?? []);
  const reading = !directory && docs.length > 0;
  const matches = docs.filter(n => !q || (n.title + ' ' + (n.excerpt ?? '')).toLowerCase().includes(q));

  const renderNodes = (nodes: TreeNode[], depth: number) => (
    <ul className={depth === 0 ? 'tree' : 'tree-children'} role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? t('space.tree.label') : undefined}>
      {nodes.map((n, i) => {
        const isFolder = n.kind === 'folder';
        const open = expanded.has(n.id) || !!q;
        const over = drag?.over === n.id ? drag.pos : undefined;
        return (
          <li key={n.id} role="treeitem" aria-expanded={isFolder ? open : undefined} aria-selected={n.id === openId}>
            <div
              className={`node ${n.id === openId ? 'is-on' : ''} ${over ? 'drop-' + over : ''} ${drag?.id === n.id ? 'is-dragging' : ''}`}
              draggable={!q}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-note-tree-node', n.id);
                setDrag({ id: n.id });
              }}
              onDragEnd={() => setDrag(null)}
              onDragOver={(e) => {
                if (!drag || drag.id === n.id) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                const y = (e.clientY - r.top) / r.height;
                const pos: DropPos = isFolder && y > 0.3 && y < 0.7 ? 'inside' : y < 0.5 ? 'before' : 'after';
                if (drag.over !== n.id || drag.pos !== pos) setDrag({ ...drag, over: n.id, pos });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag?.pos) onDrop(n, drag.pos);
              }}
            >
              {isFolder ? (
                <button className="caret" aria-label={t(open ? 'space.tree.collapse' : 'space.tree.expand', { name: n.title })} onClick={() => toggle(n.id)}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
              ) : (
                <span className="caret" aria-hidden />
              )}
              {isFolder ? (
                <button className="node-label" onClick={() => toggle(n.id)}>
                  <KindIcon kind={n.kind} />
                  <span className="t">{n.title}</span>
                </button>
              ) : (
                <a className="node-label" href={href(`/space/${spaceId}/${n.id}`)} aria-current={n.id === openId ? 'page' : undefined} title={n.title}>
                  <KindIcon kind={n.kind} />
                  <span className="t">{n.title || t('note.untitled')}</span>
                </a>
              )}
              {over === 'inside' && <span className="drop-tag">{t('space.tree.dropInside')}</span>}
              <span className="row-acts">
                {isFolder && (
                  <button className="icon-btn icon-btn-xs" aria-label={t('space.tree.newDocIn', { name: n.title })} title={t('space.tree.newDocHere')} onClick={() => setCreating({ kind: 'doc', parent: n.id })}>
                    <Plus size={14} />
                  </button>
                )}
                <Menu
                  small
                  label={t('space.actionsOf', { name: n.title })}
                  items={[
                    isFolder && { label: t('space.newDoc'), icon: <FilePlus2 size={16} />, run: () => setCreating({ kind: 'doc', parent: n.id }) },
                    isFolder && { label: t('space.newSubfolder'), icon: <FolderPlus size={16} />, run: () => setCreating({ kind: 'folder', parent: n.id }) },
                    isFolder && { label: t('space.addLink'), icon: <Link2 size={16} />, run: () => setAddingLink({ parent: n }) },
                    { label: t('common.rename'), icon: <Pencil size={16} />, run: () => setRenaming(n) },
                    { label: t('space.moveUp'), icon: <ArrowUp size={16} />, disabled: i === 0 || !!q, run: () => shift(n, -1) },
                    { label: t('space.moveDown'), icon: <ArrowDown size={16} />, disabled: i === nodes.length - 1 || !!q, run: () => shift(n, 1) },
                    { label: t('space.moveTo'), icon: <FolderInput size={16} />, run: () => setMoving(n) },
                    { label: t('space.trash'), icon: <Trash2 size={16} />, danger: true, run: () => setDeleting(n) },
                  ]}
                />
              </span>
            </div>
            {isFolder && open && n.children.length > 0 && renderNodes(n.children, depth + 1)}
            {isFolder && open && n.children.length === 0 && (
              <ul className="tree-children" role="group">
                <li className="node-empty">{t('space.tree.emptyFolder')}</li>
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );

  const folderNotEmpty = !!deleting && deleting.kind === 'folder' && deleting.children.length > 0;

  if (spaces && !space) {
    return (
      <EmptyState icon={<BookOpen size={26} />} title={t('space.notFound.title')} desc={t('space.notFound.desc')}>
        <a className="btn" href="#/spaces">
          {t('space.viewAll')}
        </a>
      </EmptyState>
    );
  }

  const sub = tree ? t('space.documentCount', { count: docs.length }) : space?.description;
  const listPane = (
    <>
      <PaneHeader title={space?.name ?? t('space.fallbackName')} sub={sub || undefined}>
        <a className="icon-btn" href={href('/search?space_id=' + spaceId + (reading ? '&scope=knowledge' : ''))} aria-label={t('knowledge.within')} title={t('knowledge.within')}>
          <Search size={17} aria-hidden />
        </a>
        <Menu
          label={t('space.menuLabel')}
          items={
            space
              ? [
                  { label: t('space.renameShort'), icon: <Pencil size={16} />, run: () => actions.rename(space) },
                  { label: t('space.delete'), icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(space) },
                ]
              : []
          }
        />
      </PaneHeader>
      <div className="pane-tools">
        <div className="pane-actions">
          <button className="btn" onClick={() => setCreating({ kind: 'doc', parent: null })}>
            <FilePlus2 size={15} aria-hidden />
            {t('space.newDoc')}
          </button>
          <button className="btn" onClick={() => setCreating({ kind: 'folder', parent: null })}>
            <FolderPlus size={15} aria-hidden />
            {t('space.newFolder')}
          </button>
          <button className="btn" onClick={() => setAddingLink({ parent: null })} title={t('space.addLinkHint')}>
            <Link2 size={15} aria-hidden />
            {t('space.addLink')}
          </button>
          <a className={`btn ${gallery ? 'is-on' : ''}`} href={href(`/space/${spaceId}?view=gallery`)} aria-current={gallery ? 'page' : undefined} title={t('space.galleryHint')}>
            <Images size={15} aria-hidden />
            {t('gallery.title')}
          </a>
        </div>
        {!!docs.length && (
          <div className="segmented recent-filter" role="group" aria-label={t('knowledge.scope')}>
            <button aria-pressed={reading} className={reading ? 'is-on' : ''} onClick={() => setDirectory(false)}>{t('knowledge.docs')}</button>
            <button aria-pressed={!reading} className={!reading ? 'is-on' : ''} onClick={() => setDirectory(true)}>{t('space.directory')}</button>
          </div>
        )}
        {!!tree?.length && (
          <label className="filter-input">
            <ListFilter size={15} aria-hidden />
            <span className="sr-only">{t('space.filter')}</span>
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('space.filter')} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
            {filter && (
              <button className="icon-btn icon-btn-xs" aria-label={t('space.clearFilter')} onClick={() => setFilter('')}>
                <X size={14} />
              </button>
            )}
          </label>
        )}
      </div>
      {opError && (
        <div className="banner banner-error banner-inset" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{opError}</span>
          <button className="btn btn-small" onClick={() => setOpError(null)}>
            {t('space.dismiss')}
          </button>
        </div>
      )}
      <div
        className={`list-scroll tree-scroll ${drag ? 'is-dragging' : ''}`}
        onDragOver={(e) => drag && e.target === e.currentTarget && e.preventDefault()}
        onDrop={(e) => {
          // 拖到空白处：放到根目录末尾
          if (e.target !== e.currentTarget || !drag || !tree) return;
          const node = findNode(tree, drag.id);
          setDrag(null);
          if (node) void place(node, null, tree.length);
        }}
      >
        {!tree || tree.length === 0 ? (
          <ListState
            error={error}
            onRetry={() => void load()}
            loading={!tree && !error}
            empty={
              <EmptyState icon={<FileText size={26} />} title={t('space.tree.emptyTitle')} desc={t('space.tree.emptyDesc')}>
                <button className="btn btn-primary" onClick={() => setCreating({ kind: 'doc', parent: null })}>
                  <FilePlus2 size={15} aria-hidden />
                  {t('space.newDoc')}
                </button>
                <button className="btn" onClick={() => setAddingLink({ parent: null })}>
                  <Link2 size={15} aria-hidden />
                  {t('space.addLink')}
                </button>
              </EmptyState>
            }
          />
        ) : reading && matches.length ? (
          <ul className="space-documents">
            {matches.map(n => (
              <li key={n.id}>
                <a href={href('/space/' + spaceId + '/' + n.id)} aria-current={openId === n.id ? 'page' : undefined}>
                  <strong>{n.title || t('note.untitled')}</strong>
                  {n.excerpt && <span>{n.excerpt}</span>}
                </a>
              </li>
            ))}
          </ul>
        ) : reading || (shown && shown.length === 0) ? (
          <p className="tree-none">{t('space.tree.noMatch', { q: filter.trim() })}</p>
        ) : (
          renderNodes(shown ?? [], 0)
        )}
      </div>
      {!reading && !!tree?.length && <p className="pane-foot hide-touch">{q ? t('space.tree.noDragWhileFilter') : t('space.tree.dragHint')}</p>}

      <PromptDialog
        open={!!creating}
        title={creating?.kind === 'folder' ? t('space.newFolder') : t('space.newDoc')}
        label={creating?.kind === 'folder' ? t('space.folderName') : t('space.docTitle')}
        confirmLabel={t('space.create.confirm')}
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(v) => void create(v)}
      />
      <AddLinkDialog
        open={!!addingLink}
        where={[space?.name ?? t('space.fallbackName'), addingLink?.parent?.title].filter(Boolean).join(' / ')}
        loc={{ space_id: spaceId, parent_id: addingLink?.parent?.id ?? null }}
        onClose={() => setAddingLink(null)}
        onSaved={(note) => {
          const parent = addingLink?.parent?.id;
          setAddingLink(null);
          setDirectory(true);
          if (parent) setExpanded((s) => new Set([...s, parent]));
          bumpNotes();
          void load(true);
          toast({ text: t('space.linkAdded') });
          navigate(`/space/${spaceId}/${note.id}`);
        }}
      />
      <PromptDialog
        open={!!renaming}
        title={t('common.rename')}
        label={t('space.nameLabel')}
        initial={renaming?.title}
        confirmLabel={t('common.save')}
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(v) => void rename(v)}
      />
      <MoveDialog
        open={!!moving}
        title={t('space.moveItem', { name: moving?.title ?? '' })}
        initial={{ space_id: spaceId, parent_id: null }}
        excludeId={moving?.id}
        confirmLabel={t('space.moveConfirm')}
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(loc) => void moveTo(loc)}
      />
      <ConfirmDialog
        open={!!deleting}
        title={t('space.trashDlg.title')}
        message={
          folderNotEmpty
            ? t('space.trashDlg.folderNotEmpty', { name: deleting!.title, count: deleting!.children.length })
            : t('space.trashDlg.message', { name: deleting?.title ?? '' })
        }
        confirmLabel={folderNotEmpty ? t('space.dismiss') : t('space.trash')}
        danger={!folderNotEmpty}
        busy={busy}
        error={dlgError}
        onConfirm={() => (folderNotEmpty ? closeDlg() : void remove())}
        onClose={closeDlg}
      />
      {actions.dialogs}
    </>
  );

  return (
    <Split
      hasDetail={!!openId || gallery}
      list={listPane}
      empty={<EmptyState compact icon={<FileText size={24} />} title={t('space.pick.title')} desc={t('space.pick.desc')} />}
      detail={
        gallery ? (
          <SpaceGallery spaceId={spaceId} spaceName={space?.name ?? t('space.fallbackName')} onBack={() => navigate(`/space/${spaceId}`)} />
        ) : openId && (
          <NoteView
            id={openId}
            onBack={() => navigate(`/space/${spaceId}`)}
            backLabel={space?.name ?? t('space.tree.label')}
            trail={(tree ? pathTo(tree, openId) ?? [] : []).map((id) => ({ label: findNode(tree!, id)?.title ?? '' }))}
          />
        )
      }
    />
  );
}
