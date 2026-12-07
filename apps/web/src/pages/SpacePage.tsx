import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, FilePlus2, FolderInput, FolderPlus, Pencil, Trash2,
} from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { Kind, TreeNode } from '../api/types';
import { ConfirmDialog, PromptDialog } from '../components/Dialog';
import { Menu } from '../components/Menu';
import { MoveDialog } from '../components/MoveDialog';
import { KindIcon } from '../components/NoteRow';
import { NoteView } from '../components/NoteView';
import { ListState, PaneHeader, Split } from '../components/Split';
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
  const toast = useToast();
  const { spaces, rev } = useData();
  const space = spaces?.find((s) => s.id === spaceId);
  const actions = useSpaceActions();

  const [tree, setTree] = useState<TreeNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('note.expanded') ?? '[]')));
  const [creating, setCreating] = useState<{ kind: Kind; parent: string | null } | null>(null);
  const [renaming, setRenaming] = useState<TreeNode | null>(null);
  const [moving, setMoving] = useState<TreeNode | null>(null);
  const [deleting, setDeleting] = useState<TreeNode | null>(null);
  const [busy, setBusy] = useState(false);
  const [dlgError, setDlgError] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over?: string; pos?: DropPos } | null>(null);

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
          const rename = (nodes: TreeNode[]): TreeNode[] => nodes.map((x) => ({ ...x, title: x.id === n.id ? n.title : x.title, children: rename(x.children) }));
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
      setOpError('移动失败：' + errorMessage(e));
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
        toast({ text: `已移到「${name}」`, action: { label: '打开', run: () => navigate(`/space/${loc.space_id}`) } });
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
      toast({ text: '已移到回收站' });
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

  const renderNodes = (nodes: TreeNode[], depth: number) => (
    <ul className="tree" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? '文档树' : undefined}>
      {nodes.map((n, i) => {
        const isFolder = n.kind === 'folder';
        const open = expanded.has(n.id);
        const over = drag?.over === n.id ? drag.pos : undefined;
        return (
          <li key={n.id} role="treeitem" aria-expanded={isFolder ? open : undefined} aria-selected={n.id === openId}>
            <div
              className={`tree-row ${n.id === openId ? 'is-active' : ''} ${over ? 'drop-' + over : ''}`}
              style={{ paddingLeft: 4 + depth * 16 }}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', n.id);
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
                <button className="icon-btn tree-toggle" aria-label={open ? `折叠「${n.title}」` : `展开「${n.title}」`} onClick={() => toggle(n.id)}>
                  {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                </button>
              ) : (
                <span className="tree-toggle-spacer" />
              )}
              {isFolder ? (
                <button className="tree-label" onClick={() => toggle(n.id)}>
                  <KindIcon kind={n.kind} />
                  <span className="tree-title">{n.title}</span>
                  {n.children.length > 0 && <span className="muted tree-count">{n.children.length}</span>}
                </button>
              ) : (
                <a className="tree-label" href={href(`/space/${spaceId}/${n.id}`)} aria-current={n.id === openId ? 'page' : undefined}>
                  <KindIcon kind={n.kind} />
                  <span className="tree-title">{n.title || '无标题'}</span>
                </a>
              )}
              <Menu
                className="tree-menu"
                label={`「${n.title}」的操作`}
                items={[
                  isFolder && { label: '新建文档', icon: <FilePlus2 size={16} />, run: () => setCreating({ kind: 'doc', parent: n.id }) },
                  isFolder && { label: '新建子目录', icon: <FolderPlus size={16} />, run: () => setCreating({ kind: 'folder', parent: n.id }) },
                  { label: '重命名', icon: <Pencil size={16} />, run: () => setRenaming(n) },
                  { label: '上移', icon: <ArrowUp size={16} />, disabled: i === 0, run: () => shift(n, -1) },
                  { label: '下移', icon: <ArrowDown size={16} />, disabled: i === nodes.length - 1, run: () => shift(n, 1) },
                  { label: '移动到…', icon: <FolderInput size={16} />, run: () => setMoving(n) },
                  { label: '移到回收站', icon: <Trash2 size={16} />, danger: true, run: () => setDeleting(n) },
                ]}
              />
            </div>
            {isFolder && open && n.children.length > 0 && renderNodes(n.children, depth + 1)}
            {isFolder && open && n.children.length === 0 && (
              <div className="tree-empty muted" style={{ paddingLeft: 36 + depth * 16 }}>
                空目录
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );

  const folderNotEmpty = !!deleting && deleting.kind === 'folder' && deleting.children.length > 0;

  if (spaces && !space) {
    return (
      <div className="pane-state">
        <p className="state-title">知识库不存在或已被删除</p>
        <a className="btn" href="#/spaces">
          查看全部知识库
        </a>
      </div>
    );
  }

  const listPane = (
    <>
      <PaneHeader title={space?.name ?? '知识库'} sub={space?.description || undefined}>
        <Menu
          label="知识库操作"
          items={
            space
              ? [
                  { label: '改名', icon: <Pencil size={16} />, run: () => actions.rename(space) },
                  { label: '删除知识库', icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(space) },
                ]
              : []
          }
        />
      </PaneHeader>
      <div className="tree-toolbar">
        <button className="btn btn-small" onClick={() => setCreating({ kind: 'doc', parent: null })}>
          <FilePlus2 size={16} aria-hidden />
          新建文档
        </button>
        <button className="btn btn-small" onClick={() => setCreating({ kind: 'folder', parent: null })}>
          <FolderPlus size={16} aria-hidden />
          新建目录
        </button>
      </div>
      {opError && (
        <div className="banner banner-error" role="alert">
          <span>{opError}</span>
          <button className="btn btn-small" onClick={() => setOpError(null)}>
            知道了
          </button>
        </div>
      )}
      <div
        className="list-scroll tree-scroll"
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
              <>
                <p className="state-title">这个知识库还是空的</p>
                <p className="muted">新建一篇文档，或从收件箱把内容归入这里。</p>
                <button className="btn btn-small btn-primary" onClick={() => setCreating({ kind: 'doc', parent: null })}>
                  新建文档
                </button>
              </>
            }
          />
        ) : (
          renderNodes(tree, 0)
        )}
      </div>
      <p className="field-hint tree-hint hide-touch">可以拖动调整顺序，拖到目录中间放入目录。</p>

      <PromptDialog
        open={!!creating}
        title={creating?.kind === 'folder' ? '新建目录' : '新建文档'}
        label={creating?.kind === 'folder' ? '目录名称' : '文档标题'}
        confirmLabel="新建"
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(v) => void create(v)}
      />
      <PromptDialog
        open={!!renaming}
        title="重命名"
        label="名称"
        initial={renaming?.title}
        confirmLabel="保存"
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(v) => void rename(v)}
      />
      <MoveDialog
        open={!!moving}
        title={`移动「${moving?.title ?? ''}」`}
        initial={{ space_id: spaceId, parent_id: null }}
        excludeId={moving?.id}
        confirmLabel="移动"
        busy={busy}
        error={dlgError}
        onClose={closeDlg}
        onSubmit={(loc) => void moveTo(loc)}
      />
      <ConfirmDialog
        open={!!deleting}
        title="移到回收站？"
        message={
          folderNotEmpty
            ? `目录「${deleting!.title}」里还有 ${deleting!.children.length} 项，请先把里面的内容移走或删除。`
            : `「${deleting?.title ?? ''}」将移到回收站，不再出现在文档树和搜索结果中。`
        }
        confirmLabel={folderNotEmpty ? '知道了' : '移到回收站'}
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
      hasDetail={!!openId}
      list={listPane}
      empty={<p className="muted">从左侧文档树打开一篇文档</p>}
      detail={openId && <NoteView id={openId} onBack={() => navigate(`/space/${spaceId}`)} backLabel={space?.name ?? '文档树'} />}
    />
  );
}
