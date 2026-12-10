import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle, ArrowRightLeft, ChevronRight, Copy, Download, Eye, File as FileIcon, FileArchive, FileAudio, FileImage, FileSpreadsheet,
  FileText, FileVideo, Folder, FolderInput, FolderOpen, FolderPlus, Link2, Loader2, Pencil, Presentation, RefreshCw, Search, Send, Trash2, Upload, X,
} from 'lucide-react';
import { api, errorMessage, resolveAssetUrl } from '../api/client';
import type { FileItem, FileList, FileText as FileTextData } from '../api/types';
import { ConfirmDialog, Dialog, PromptDialog } from '../components/Dialog';
import { FolderBrowser, useFolderListing } from '../components/FolderBrowser';
import { Menu, type MenuItem } from '../components/Menu';
import { EmptyState, ListSkeleton, ListState, PaneHeader } from '../components/Split';
import { useToast } from '../components/Toast';
import { StorageBar } from './settings/AccountSection';
import { fullTime, relTime } from '../lib/format';
import {
  cancelUpload, clearFinishedUploads, enqueueUploads, fileGroup, hostOf, onUploadDone, openFileUrl, retryUpload, useUploads, type UploadTask,
} from '../lib/files';
import { canShareFiles, cancelShare, shareCancelled, shareFile } from '../lib/fileShare';
import { formatBytes } from '../lib/images';
import { href, navigate, type Route } from '../lib/router';

const ICONS: Record<ReturnType<typeof fileGroup>, ReactNode> = {
  folder: <Folder size={20} aria-hidden />,
  image: <FileImage size={20} aria-hidden />,
  pdf: <FileText size={20} aria-hidden />,
  text: <FileText size={20} aria-hidden />,
  audio: <FileAudio size={20} aria-hidden />,
  video: <FileVideo size={20} aria-hidden />,
  archive: <FileArchive size={20} aria-hidden />,
  doc: <FileText size={20} aria-hidden />,
  sheet: <FileSpreadsheet size={20} aria-hidden />,
  slide: <Presentation size={20} aria-hidden />,
  other: <FileIcon size={20} aria-hidden />,
};

/** 文件：按文件夹浏览、上传、从链接转存、预览与下载。路由 #/files 或 #/files/<文件夹 id>，?q= 为按名称搜索。 */
export function FilesPage({ route }: { route: Route }) {
  const folderId = route.parts[1] ?? null;
  const q = route.query.get('q') ?? '';
  const [data, setData] = useState<FileList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(q);
  const [dialog, setDialog] = useState<
    | { kind: 'folder' }
    | { kind: 'import' }
    | { kind: 'rename'; item: FileItem }
    | { kind: 'move'; item: FileItem }
    | { kind: 'delete'; item: FileItem }
    | { kind: 'preview'; item: FileItem }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [dialogErr, setDialogErr] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState<SendState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const uploads = useUploads();
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setError(null);
    try {
      const r = await api.listFiles(q ? { q } : { parent_id: folderId });
      if (id === reqId.current) setData(r);
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    }
  }, [folderId, q]);

  useEffect(() => {
    setData(null);
    setSearch(q);
    void load();
  }, [load, q]);

  // 有转存进行中时每 2 秒刷新一次进度
  const importing = data?.items.some((f) => f.status === 'importing');
  useEffect(() => {
    if (!importing) return;
    const t = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(t);
  }, [importing, load]);

  // 上传完成：刷新当前列表
  useEffect(() => onUploadDone(() => void load()), [load]);

  const folderName = data?.path.length ? data.path[data.path.length - 1].name : '全部文件';
  const upload = (files: File[]) => {
    if (!files.length) return;
    const max = data?.usage.max_file_bytes;
    const tooBig = max ? files.filter((f) => f.size > max) : [];
    if (tooBig.length) {
      toast({ tone: 'error', text: `${tooBig.length} 个文件超过单个上限 ${formatBytes(max!)}，没有上传` });
    }
    enqueueUploads(
      files.filter((f) => !tooBig.includes(f)),
      q ? null : folderId,
      q ? '全部文件' : folderName,
    );
  };

  const closeDialog = () => {
    if (busy) return;
    setDialog(null);
    setDialogErr(null);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setDialogErr(null);
    try {
      await fn();
      setDialog(null);
    } catch (e) {
      setDialogErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const open = (f: FileItem) => {
    if (f.kind === 'folder') return navigate(`/files/${f.id}`);
    if (f.status !== 'ready') return;
    if (f.preview && f.preview !== 'pdf') setDialog({ kind: 'preview', item: f });
    else if (f.preview === 'pdf' && f.inline_url) openFileUrl(f.inline_url, true);
    else if (f.download_url) openFileUrl(f.download_url, false);
  };

  const retryImport = async (f: FileItem) => {
    if (!f.source_url) return;
    try {
      // 先建新的转存，成功后再删掉失败的那条，最后把新记录改回原名（建的时候原名还被占着，会自动加「(2)」）
      const next = await api.importFile({ url: f.source_url, parent_id: f.parent_id, name: f.name });
      await api.deleteFile(f.id);
      if (next.name !== f.name) await api.patchFile(next.id, { name: f.name }).catch(() => undefined);
      void load();
    } catch (e) {
      toast({ tone: 'error', text: errorMessage(e) });
    }
  };

  const copyLink = async (f: FileItem) => {
    if (!f.download_url) return;
    try {
      await navigator.clipboard.writeText(resolveAssetUrl(f.download_url));
      toast({ text: '已复制下载链接，7 天内有效，拿到链接的人都能下载' });
    } catch {
      toast({ tone: 'error', text: '复制失败，请在预览里长按链接复制' });
    }
  };

  // 发给其他应用（安卓 0.5.0 起）：壳先下载到手机，再打开系统分享面板
  const send = async (f: FileItem) => {
    if (sending?.phase === 'downloading') return;
    setSending({ item: f, phase: 'downloading', received: 0, total: f.size ?? 0 });
    try {
      await shareFile(f, (received, total) =>
        setSending((s) => (s && s.item.id === f.id && s.phase === 'downloading' ? { ...s, received, total: total || s.total } : s)),
      );
      setSending(null);
    } catch (e) {
      if (shareCancelled(e)) setSending(null);
      else setSending({ item: f, phase: 'error', received: 0, total: 0, error: errorMessage(e) });
    }
  };
  const canSend = canShareFiles();

  const menuFor = (f: FileItem): (MenuItem | false)[] => [
    f.kind === 'file' && f.status === 'ready' && !!f.preview && { label: '预览', icon: <Eye size={16} />, run: () => open(f) },
    f.kind === 'file' && f.status === 'ready' && { label: '下载', icon: <Download size={16} />, run: () => openFileUrl(f.download_url!, false) },
    canSend && f.kind === 'file' && f.status === 'ready' && { label: '发送到…', icon: <Send size={16} />, run: () => void send(f) },
    f.kind === 'file' && f.status === 'ready' && { label: '复制下载链接', icon: <Copy size={16} />, run: () => void copyLink(f) },
    f.kind === 'file' && f.status === 'failed' && !!f.source_url && { label: '重新转存', icon: <RefreshCw size={16} />, run: () => void retryImport(f) },
    f.status !== 'importing' && { label: '改名', icon: <Pencil size={16} />, run: () => setDialog({ kind: 'rename', item: f }) },
    f.status !== 'importing' && { label: '移动到…', icon: <ArrowRightLeft size={16} />, run: () => setDialog({ kind: 'move', item: f }) },
    { label: f.status === 'importing' ? '取消转存' : '删除', icon: <Trash2 size={16} />, danger: true, run: () => setDialog({ kind: 'delete', item: f }) },
  ];

  const submitSearch = (v: string) => {
    const t = v.trim();
    navigate(t ? `/files?q=${encodeURIComponent(t)}` : folderId ? `/files/${folderId}` : '/files', true);
  };

  const here = uploads.filter((u) => u.state !== 'done' || u.parentId === (q ? null : folderId));
  const visibleUploads = here.filter((u) => u.state !== 'done');

  return (
    <div
      className="single-page files-page"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="page-wrap page-wide">
        <PaneHeader
          title="文件"
          sub={
            data
              ? `${formatBytes(data.usage.used_bytes)} / ${formatBytes(data.usage.quota_bytes)} · ${data.usage.count} 个文件`
              : undefined
          }
        >
          <button className="btn" onClick={() => setDialog({ kind: 'import' })}>
            <Link2 size={15} aria-hidden />
            <span className="hide-xs">从链接转存</span>
            <span className="show-compact">转存</span>
          </button>
          <button className="btn" onClick={() => setDialog({ kind: 'folder' })} disabled={!!q} title={q ? '搜索结果里不能新建文件夹' : undefined}>
            <FolderPlus size={15} aria-hidden />
            <span className="hide-xs">新建文件夹</span>
            <span className="show-compact">文件夹</span>
          </button>
          <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
            <Upload size={15} aria-hidden />
            上传
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              upload(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
        </PaneHeader>

        <div className="files-bar">
          <nav className="fcrumbs" aria-label="当前位置">
            {q ? (
              <span className="fcrumb is-on">搜索「{q}」</span>
            ) : (
              <>
                <a className={`fcrumb ${!folderId ? 'is-on' : ''}`} href={href('/files')} aria-current={!folderId ? 'page' : undefined}>
                  全部文件
                </a>
                {data?.path.map((p, i) => (
                  <span key={p.id} className="fcrumb-wrap">
                    <ChevronRight size={14} aria-hidden className="fcrumb-sep" />
                    <a
                      className={`fcrumb ${i === data.path.length - 1 ? 'is-on' : ''}`}
                      href={href(`/files/${p.id}`)}
                      aria-current={i === data.path.length - 1 ? 'page' : undefined}
                    >
                      {p.name}
                    </a>
                  </span>
                ))}
              </>
            )}
          </nav>
          <form
            className="files-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              submitSearch(search);
            }}
          >
            <Search size={15} aria-hidden className="files-search-ic" />
            <input
              className="input input-sm"
              type="search"
              placeholder="按名称搜索全部文件"
              aria-label="按名称搜索全部文件"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {q && (
              <button type="button" className="icon-btn icon-btn-xs" aria-label="清除搜索" title="清除搜索" onClick={() => submitSearch('')}>
                <X size={15} />
              </button>
            )}
          </form>
        </div>

        {visibleUploads.length > 0 && <UploadPanel tasks={visibleUploads} />}

        {error ? (
          <ListState error={error} onRetry={() => void load()} />
        ) : !data ? (
          <ListSkeleton rows={6} />
        ) : data.items.length === 0 ? (
          q ? (
            <EmptyState icon={<Search size={26} />} title={`没有找到名称包含「${q}」的文件`}>
              <button className="btn" onClick={() => submitSearch('')}>
                清除搜索
              </button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={<FolderOpen size={26} />}
              title={folderId ? '这个文件夹是空的' : '还没有文件'}
              desc="上传本机文件，或粘贴一个下载链接让服务器转存过来。电脑上也可以直接把文件拖进这个页面。"
            >
              <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
                <Upload size={15} aria-hidden />
                上传文件
              </button>
              <button className="btn" onClick={() => setDialog({ kind: 'import' })}>
                <Link2 size={15} aria-hidden />
                从链接转存
              </button>
            </EmptyState>
          )
        ) : (
          <ul className="file-list" aria-label={q ? '搜索结果' : folderName}>
            {data.items.map((f) => (
              <FileRow key={f.id} f={f} onOpen={() => open(f)} menu={menuFor(f)} onRetry={() => void retryImport(f)} />
            ))}
          </ul>
        )}

        {data && (
          <div className="files-foot">
            <StorageBar s={data.usage} kind="files" />
            <p className="hint">
              单个文件最大 {formatBytes(data.usage.max_file_bytes)}。下载链接 7 天内有效，HTML、SVG 等网页类文件只能下载或按文本查看。
            </p>
          </div>
        )}
      </div>

      {dragging && (
        <div className="drop-overlay is-over" aria-hidden>
          <div className="drop-card">
            <Upload size={28} aria-hidden />
            <p className="drop-t">松手上传到「{q ? '全部文件' : folderName}」</p>
          </div>
        </div>
      )}

      <PromptDialog
        open={dialog?.kind === 'folder'}
        title="新建文件夹"
        label="名称"
        placeholder="例如：合同"
        confirmLabel="新建"
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onSubmit={(name) =>
          void run(async () => {
            await api.createFolder(name, folderId);
            await load();
          })
        }
      />
      <PromptDialog
        open={dialog?.kind === 'rename'}
        title={dialog?.kind === 'rename' && dialog.item.kind === 'folder' ? '重命名文件夹' : '重命名文件'}
        label="名称"
        initial={dialog?.kind === 'rename' ? dialog.item.name : ''}
        confirmLabel="保存"
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onSubmit={(name) =>
          void run(async () => {
            if (dialog?.kind !== 'rename') return;
            const r = await api.patchFile(dialog.item.id, { name });
            if (r.name !== name) toast({ text: `同名文件已存在，已改为「${r.name}」` });
            await load();
          })
        }
      />
      <ImportDialog
        open={dialog?.kind === 'import'}
        folderName={q ? '全部文件' : folderName}
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onSubmit={(url, name) =>
          void run(async () => {
            await api.importFile({ url, name: name || undefined, parent_id: q ? null : folderId });
            toast({ text: '已开始转存，完成后会出现在列表里' });
            await load();
          })
        }
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={dialog?.kind === 'delete' && dialog.item.kind === 'folder' ? '删除文件夹' : dialog?.kind === 'delete' && dialog.item.status === 'importing' ? '取消转存' : '删除文件'}
        message={
          dialog?.kind === 'delete'
            ? dialog.item.kind === 'folder'
              ? `「${dialog.item.name}」和里面的全部文件都会被删除，不能恢复。`
              : dialog.item.status === 'importing'
                ? `停止转存「${dialog.item.name}」，已下载的部分会被丢弃。`
                : `「${dialog.item.name}」会被删除，不能恢复。之前复制的下载链接也会失效。`
            : ''
        }
        confirmLabel={dialog?.kind === 'delete' && dialog.item.status === 'importing' ? '取消转存' : '删除'}
        danger
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onConfirm={() =>
          void run(async () => {
            if (dialog?.kind !== 'delete') return;
            await api.deleteFile(dialog.item.id);
            await load();
          })
        }
      />
      <MoveDialog
        item={dialog?.kind === 'move' ? dialog.item : null}
        onClose={() => setDialog(null)}
        onMoved={(dest) => {
          setDialog(null);
          toast({ text: `已移到「${dest}」` });
          void load();
        }}
      />
      <PreviewDialog
        item={dialog?.kind === 'preview' ? dialog.item : null}
        onClose={() => setDialog(null)}
        onSend={
          canSend
            ? (f) => {
                setDialog(null);
                void send(f);
              }
            : undefined
        }
      />
      <SendDialog
        state={sending}
        onCancel={() => void cancelShare()}
        onRetry={() => sending && void send(sending.item)}
        onClose={() => setSending(null)}
      />
    </div>
  );
}

function FileRow({ f, onOpen, menu, onRetry }: { f: FileItem; onOpen: () => void; menu: (MenuItem | false)[]; onRetry: () => void }) {
  const g = fileGroup(f);
  const host = hostOf(f.source_url);
  const label =
    f.kind === 'folder'
      ? `打开文件夹 ${f.name}`
      : f.status === 'ready'
        ? f.preview && f.preview !== 'pdf'
          ? `预览 ${f.name}`
          : f.preview === 'pdf'
            ? `打开 ${f.name}`
            : `下载 ${f.name}`
        : f.name;
  let meta: ReactNode;
  if (f.kind === 'folder') meta = <span>文件夹 · {relTime(f.updated_at)}</span>;
  else if (f.status === 'importing') {
    const p = f.progress;
    meta = (
      <span className="file-progress-text">
        <Loader2 size={13} aria-hidden className="spin" />
        正在从 {host || '链接'} 转存
        {p && p.received > 0 && (
          <span className="num">
            {' '}
            · {formatBytes(p.received)}
            {p.total ? ` / ${formatBytes(p.total)}` : ''}
          </span>
        )}
      </span>
    );
  } else if (f.status === 'failed') {
    meta = (
      <span className="text-danger file-error">
        <AlertCircle size={13} aria-hidden />
        转存失败：{f.error ?? '未知原因'}
      </span>
    );
  } else
    meta = (
      <>
        <span className="num">{formatBytes(f.size ?? 0)}</span>
        <span title={fullTime(f.updated_at)}>{relTime(f.updated_at)}</span>
        {host && <span className="file-host">来自 {host}</span>}
      </>
    );
  const p = f.status === 'importing' ? f.progress : undefined;
  const ratio = p?.total ? Math.min(p.received / p.total, 1) : null;
  return (
    <li className={`file-row ${f.status === 'failed' ? 'is-failed' : ''}`}>
      <button className="file-main" onClick={onOpen} aria-label={label} disabled={f.kind === 'file' && f.status !== 'ready'}>
        <span className={`file-ic file-ic-${g}`}>{ICONS[g]}</span>
        <span className="file-text">
          <span className="file-name" title={f.name}>
            {f.name}
          </span>
          <span className="file-meta">{meta}</span>
          {ratio !== null && (
            <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} aria-label={`${f.name} 转存进度`}>
              <span style={{ width: `${ratio * 100}%` }} />
            </span>
          )}
        </span>
        {f.kind === 'folder' && <ChevronRight size={16} aria-hidden className="card-chev" />}
      </button>
      {f.status === 'failed' && f.source_url && (
        <button className="btn btn-small hide-xs" onClick={onRetry}>
          <RefreshCw size={14} aria-hidden />
          重新转存
        </button>
      )}
      <Menu label={`「${f.name}」的操作`} items={menu} />
    </li>
  );
}

function UploadPanel({ tasks }: { tasks: UploadTask[] }) {
  const active = tasks.filter((t) => t.state === 'uploading' || t.state === 'queued');
  const failed = tasks.filter((t) => t.state === 'failed');
  return (
    <section className="upload-panel" aria-label="上传">
      <header className="upload-head">
        <strong>
          {active.length > 0 ? `正在上传 ${active.length} 个` : ''}
          {active.length > 0 && failed.length > 0 ? '，' : ''}
          {failed.length > 0 ? `${failed.length} 个失败` : ''}
        </strong>
        {active.length === 0 && (
          <button className="btn btn-ghost btn-small" onClick={clearFinishedUploads}>
            清除
          </button>
        )}
      </header>
      <ul className="upload-list">
        {tasks.map((t) => {
          const ratio = t.file.size ? Math.min(t.sent / t.file.size, 1) : t.state === 'uploading' ? 0 : 1;
          return (
            <li key={t.key} className={`upload-item is-${t.state}`}>
              <span className="upload-name" title={t.name}>
                {t.name}
              </span>
              <span className="upload-meta">
                {t.state === 'queued' && '排队中'}
                {t.state === 'uploading' && (
                  <span className="num">
                    {formatBytes(t.sent)} / {formatBytes(t.file.size)}
                  </span>
                )}
                {t.state === 'failed' && (
                  <span className="text-danger">
                    <AlertCircle size={13} aria-hidden />
                    {t.error}
                  </span>
                )}
                <span className="muted hide-xs"> → {t.folderName}</span>
              </span>
              {t.state === 'uploading' && (
                <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} aria-label={`${t.name} 上传进度`}>
                  <span style={{ width: `${ratio * 100}%` }} />
                </span>
              )}
              <span className="upload-actions">
                {t.state === 'failed' && (
                  <button className="btn btn-small" onClick={() => retryUpload(t.key)}>
                    重试
                  </button>
                )}
                <button
                  className="icon-btn icon-btn-xs"
                  aria-label={t.state === 'failed' ? `移除 ${t.name}` : `取消上传 ${t.name}`}
                  title={t.state === 'failed' ? '移除' : '取消上传'}
                  onClick={() => cancelUpload(t.key)}
                >
                  <X size={15} />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ImportDialog({
  open, folderName, busy, error, onClose, onSubmit,
}: { open: boolean; folderName: string; busy: boolean; error: string | null; onClose: () => void; onSubmit: (url: string, name: string) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setUrl('');
      setName('');
      setLocalErr(null);
    }
  }, [open]);
  const submit = () => {
    const u = url.trim();
    if (!/^https?:\/\/\S+$/i.test(u)) return setLocalErr('请填写 http:// 或 https:// 开头的下载链接');
    onSubmit(u, name.trim());
  };
  const err = localErr ?? error;
  return (
    <Dialog
      open={open}
      title="从链接转存"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? '提交中…' : '开始转存'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field-label" htmlFor="import-url">
          下载链接
        </label>
        <input
          id="import-url"
          className={`input ${err ? 'is-invalid' : ''}`}
          type="url"
          inputMode="url"
          placeholder="https://example.com/report.pdf"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setLocalErr(null);
          }}
          aria-invalid={!!err || undefined}
          aria-describedby="import-hint"
          autoFocus
        />
        <label className="field-label" htmlFor="import-name">
          保存为（可选）
        </label>
        <input id="import-name" className="input" placeholder="不填就用对方提供的文件名" value={name} onChange={(e) => setName(e.target.value)} />
        <p className="hint" id="import-hint">
          服务器在后台下载，保存到「{folderName}」，关掉页面也会继续。需要登录才能下载的链接无法转存。
        </p>
        {err && (
          <p className="field-error" role="alert">
            <AlertCircle size={15} aria-hidden />
            {err}
          </p>
        )}
      </form>
    </Dialog>
  );
}

/** 选择目标文件夹：逐级浏览，只列文件夹。 */
function MoveDialog({ item, onClose, onMoved }: { item: FileItem | null; onClose: () => void; onMoved: (dest: string) => void }) {
  const [at, setAt] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (item) {
      setAt(null);
      setErr(null);
    }
  }, [item]);
  const listing = useFolderListing(at, !!item);
  const { ready, destName } = listing;
  const same = item && (item.parent_id ?? null) === at;
  const move = async () => {
    if (!item || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.patchFile(item.id, { parent_id: at });
      onMoved(destName);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!item}
      title={item ? `移动「${item.name}」` : '移动'}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void move()} disabled={busy || !ready || !!same}>
            <FolderInput size={15} aria-hidden />
            {busy ? '移动中…' : same ? '已在这里' : `移到「${destName}」`}
          </button>
        </>
      }
    >
      <FolderBrowser at={at} onAt={setAt} listing={listing} exclude={item?.id} />
      {err && (
        <p className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          {err}
        </p>
      )}
    </Dialog>
  );
}

interface SendState {
  item: FileItem;
  phase: 'downloading' | 'error';
  received: number;
  total: number;
  error?: string;
}

/** 发送前的下载进度。下载完系统分享面板会盖在上面，这个对话框随即关闭。 */
function SendDialog({ state, onCancel, onRetry, onClose }: { state: SendState | null; onCancel: () => void; onRetry: () => void; onClose: () => void }) {
  const downloading = state?.phase === 'downloading';
  const pct = state && state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : null;
  return (
    <Dialog
      open={!!state}
      title={state ? `发送「${state.item.name}」` : '发送'}
      onClose={() => (downloading ? onCancel() : onClose())}
      footer={
        downloading ? (
          <button className="btn" onClick={onCancel}>
            取消
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              关闭
            </button>
            <button className="btn btn-primary" onClick={onRetry}>
              <RefreshCw size={15} aria-hidden />
              重试
            </button>
          </>
        )
      }
    >
      {downloading ? (
        <div className="send-progress" role="status" aria-live="polite">
          <p>先下载到手机，完成后选择要发给的应用（如微信）。</p>
          <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label="下载进度">
            <span style={{ width: `${pct ?? 0}%` }} />
          </span>
          <p className="muted num">
            {pct === null ? `已下载 ${formatBytes(state!.received)}` : `${formatBytes(state!.received)} / ${formatBytes(state!.total)} · ${pct}%`}
          </p>
        </div>
      ) : (
        state && (
          <p className="field-error" role="alert">
            <AlertCircle size={15} aria-hidden />
            {state.error}
          </p>
        )
      )}
    </Dialog>
  );
}

function PreviewDialog({ item, onClose, onSend }: { item: FileItem | null; onClose: () => void; onSend?: (f: FileItem) => void }) {
  const [text, setText] = useState<FileTextData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    setErr(null);
    if (!item || item.preview !== 'text') return;
    let live = true;
    api
      .fileText(item.id)
      .then((t) => live && setText(t))
      .catch((e) => live && setErr(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [item]);
  const src = item?.inline_url ? resolveAssetUrl(item.inline_url) : '';
  return (
    <Dialog
      open={!!item}
      title={item?.name ?? '预览'}
      wide
      onClose={onClose}
      footer={
        item && (
          <>
            <span className="muted push-right num">{formatBytes(item.size ?? 0)}</span>
            <button className="btn" onClick={onClose}>
              关闭
            </button>
            {onSend && (
              <button className="btn" onClick={() => onSend(item)}>
                <Send size={15} aria-hidden />
                发送
              </button>
            )}
            <button className="btn btn-primary" onClick={() => openFileUrl(item.download_url!, false)}>
              <Download size={15} aria-hidden />
              下载
            </button>
          </>
        )
      }
    >
      {item?.preview === 'image' && <img className="file-preview-img" src={src} alt={item.name} />}
      {item?.preview === 'video' && <video className="file-preview-media" src={src} controls preload="metadata" />}
      {item?.preview === 'audio' && <audio className="file-preview-audio" src={src} controls preload="metadata" />}
      {item?.preview === 'text' &&
        (err ? (
          <p className="field-error" role="alert">
            <AlertCircle size={15} aria-hidden />
            {err}
          </p>
        ) : !text ? (
          <ListSkeleton rows={4} />
        ) : (
          <>
            <pre className="file-preview-text">{text.text}</pre>
            {text.truncated && <p className="hint">文件较大，这里只显示开头一部分，完整内容请下载。</p>}
          </>
        ))}
    </Dialog>
  );
}
