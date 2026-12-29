import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle, BriefcaseBusiness, ArrowRightLeft, ChevronRight, Copy, Download, Eye, File as FileIcon, FileArchive, FileAudio, FileImage, FileSpreadsheet,
  FileText, FileVideo, Folder, FolderInput, FolderOpen, FolderPlus, Link2, Loader2, Pencil, Presentation, RefreshCw, Search, Send, Share2, Trash2, Upload, X,
} from 'lucide-react';
import { api, errorMessage, resolveAssetUrl } from '../api/client';
import { WorkDialog } from '../components/WorkDialog';
import { RelocateDialog } from '../components/RelocateDialog';
import { locationName, useStorageLocation } from '../components/StorageLocation';
import { TransferDialog } from '../components/TransferDialog';
import { ShareDialog } from '../components/ShareDialog';
import { fileViews } from '../api/types';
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
import { canShareFiles, cancelShare, shareCancelled, shareErrorMessage, shareFile } from '../lib/fileShare';
import { fmtBytes, fmtNumber, t } from '../i18n';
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
  const view = fileViews.find(value => value === route.query.get('view'));
  const routeFolder = view ? null : route.parts[1] ?? null;
  const requested = Number(route.query.get('page'));
  const page = view && Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const q = route.query.get('q') ?? '';
  const [data, setData] = useState<FileList | null>(null);
  const focus = !view && !q ? route.query.get('file') : null;
  const folderId = focus ? data?.folder ?? null : routeFolder;
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(q);
  const [dialog, setDialog] = useState<
    | { kind: 'relocate'; item: FileItem }
    | { kind: 'work'; item: FileItem }
    | { kind: 'transfer' }
    | { kind: 'folder' }
    | { kind: 'import' }
    | { kind: 'rename'; item: FileItem }
    | { kind: 'move'; item: FileItem }
    | { kind: 'delete'; item: FileItem }
    | { kind: 'preview'; item: FileItem }
    | { kind: 'share'; item: FileItem }
    | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [dialogErr, setDialogErr] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState<SendState | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const uploads = useUploads();
  const location = useStorageLocation(data?.usage);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setError(null);
    try {
      const r = await api.listFiles(view ? { view, q, offset: (page - 1) * 100 }
        : q ? { q } : focus ? { file: focus } : { parent_id: routeFolder });
      if (id === reqId.current) setData(r);
    } catch (e) {
      if (id === reqId.current) setError(errorMessage(e));
    }
  }, [routeFolder, focus, q, view, page]);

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

  const folderName = data?.path.length ? data.path[data.path.length - 1].name : t('files.all');
  const upload = (files: File[]) => {
    if (!files.length) return;
    if (!data || !location.ready) return toast({ tone: 'error', text: t('storage.unavailable') });
    const max = data?.usage.max_file_bytes;
    const tooBig = max ? files.filter((f) => f.size > max) : [];
    if (tooBig.length) {
      toast({ tone: 'error', text: t('files.tooBig', { count: tooBig.length, max: fmtBytes(max!) }) });
    }
    enqueueUploads(
      files.filter((f) => !tooBig.includes(f)),
      q ? null : folderId,
      q ? t('files.all') : folderName,
      location.node,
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
      const next = await api.importFile({ url: f.source_url, node: f.node ?? undefined, parent_id: f.parent_id, name: f.name });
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
      toast({ text: t('files.copiedLink') });
    } catch {
      toast({ tone: 'error', text: t('files.copyFailed') });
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
      else setSending({ item: f, phase: 'error', received: 0, total: 0, error: shareErrorMessage(e) });
    }
  };
  const canSend = canShareFiles();

  const menuFor = (f: FileItem): (MenuItem | false)[] => [
    !!(view || q) && f.kind === 'file' && {
      label: t('storage.locate'),
      icon: <FolderOpen size={16} />,
      run: () => navigate('/files?file=' + encodeURIComponent(f.id)),
    },
    f.kind === 'file' && f.status === 'ready' && !!f.preview && { label: t('files.menu.preview'), icon: <Eye size={16} />, run: () => open(f) },
    f.kind === 'file' && f.status === 'ready' && { label: t('common.download'), icon: <Download size={16} />, run: () => openFileUrl(f.download_url!, false) },
    canSend && f.kind === 'file' && f.status === 'ready' && { label: t('files.menu.send'), icon: <Send size={16} />, run: () => void send(f) },
    f.kind === 'file' && f.status === 'ready' && { label: t('work.title'), icon: <BriefcaseBusiness size={16} />, run: () => setDialog({ kind: 'work', item: f }) },
    f.kind === 'file' && f.status === 'ready' && { label: t('files.menu.copyLink'), icon: <Copy size={16} />, run: () => void copyLink(f) },
    f.kind === 'file' && f.status === 'ready' && { label: t('files.menu.share'), icon: <Share2 size={16} />, run: () => setDialog({ kind: 'share', item: f }) },
    f.kind === 'file' && f.status === 'failed' && !!f.source_url && { label: t('files.menu.reimport'), icon: <RefreshCw size={16} />, run: () => void retryImport(f) },
    f.status !== 'importing' && { label: t('files.menu.rename'), icon: <Pencil size={16} />, run: () => setDialog({ kind: 'rename', item: f }) },
    f.kind === 'file' && f.status === 'ready' && location.destinations.length > 1 &&
      location.destinations.some(d => d.id === f.node) && {
        label: t('storage.relocate'), icon: <ArrowRightLeft size={16} />, run: () => setDialog({ kind: 'relocate', item: f }),
      },
    f.status !== 'importing' && { label: t('files.menu.move'), icon: <ArrowRightLeft size={16} />, run: () => setDialog({ kind: 'move', item: f }) },
    { label: f.status === 'importing' ? t('files.menu.cancelImport') : t('common.delete'), icon: <Trash2 size={16} />, danger: true, run: () => setDialog({ kind: 'delete', item: f }) },
  ];

  const submitSearch = (v: string) => {
    const term = v.trim();
    if (view) return navigate(fileViewPath(1, term), true);
    navigate(term ? `/files?q=${encodeURIComponent(term)}` : folderId ? `/files/${folderId}` : '/files', true);
  };

  function fileViewPath(target: number, term = q) {
    if (!view) return '/files';
    const params = new URLSearchParams({ view });
    if (term) params.set('q', term);
    if (target > 1) params.set('page', String(target));
    return '/files?' + params.toString();
  }

  const here = uploads.filter((u) => u.state !== 'done' || u.parentId === (q ? null : folderId));
  const visibleUploads = here.filter((u) => u.state !== 'done');

  return (
    <div
      className={view ? 'single-page files-page files-filtered' : 'single-page files-page'}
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
        if (!dialog) upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="page-wrap page-wide">
        <PaneHeader
          title={t('files.title')}
          sub={
            data
              ? t('files.sub', { used: fmtBytes(data.usage.used_bytes), quota: fmtBytes(data.usage.quota_bytes), count: data.usage.count })
              : undefined
          }
        >
          <button className="btn transfer-open" onClick={() => setDialog({ kind: 'transfer' })}>
            <ArrowRightLeft size={15} aria-hidden />
            {t('transfer.title')}
          </button>
          <button className="btn" disabled={!data} onClick={() => setDialog({ kind: 'import' })}>
            <Link2 size={15} aria-hidden />
            <span className="hide-xs">{t('files.import')}</span>
            <span className="show-compact">{t('files.importShort')}</span>
          </button>
          {!view && <button className="btn" onClick={() => setDialog({ kind: 'folder' })} disabled={!data || !!q} title={q ? t('files.newFolderNoSearch') : undefined}>
            <FolderPlus size={15} aria-hidden />
            <span className="hide-xs">{t('files.newFolder')}</span>
            <span className="show-compact">{t('files.newFolderShort')}</span>
          </button>}
          <button className="btn btn-primary" disabled={!data || !location.ready} onClick={() => fileInput.current?.click()}>
            <Upload size={15} aria-hidden />
            {t('files.upload')}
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

        <div className="file-tools">
          <select className="input input-sm" aria-label={t('storage.views')} value={view ?? ''}
            onChange={e => navigate(e.target.value ? '/files?view=' + e.target.value : '/files')}>
            <option value="">{t('files.all')}</option>
            {fileViews.map(item => <option key={item} value={item}>{t(`storage.${item}`)}</option>)}
          </select>
          <nav aria-label={t('storage.views')}>
            <a className={view ? 'chip-tab' : 'chip-tab is-on'} href="#/files" aria-current={!view ? 'page' : undefined}>{t('files.all')}</a>
            {fileViews.map(item => (
              <a key={item} className={view === item ? 'chip-tab is-on' : 'chip-tab'}
                href={href('/files?view=' + item)} aria-current={view === item ? 'page' : undefined}>
                {t(`storage.${item}`)}
              </a>
            ))}
          </nav>
          <a className="text-link" href="#/settings/storage">{t('profile.storage')}</a>
        </div>
        <div className="files-bar">
          <nav className="fcrumbs" aria-label={t('files.crumbs')}>
            {view && !q ? <span className="fcrumb is-on">{t(`storage.${view}`)}</span> : q ? (
              <span className="fcrumb is-on">{t('files.searchCrumb', { q })}</span>
            ) : (
              <>
                <a className={`fcrumb ${!folderId ? 'is-on' : ''}`} href={href('/files')} aria-current={!folderId ? 'page' : undefined}>
                  {t('files.all')}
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
          {location.picker}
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
              placeholder={t(view ? 'storage.search' : 'files.searchPlaceholder')}
              aria-label={t(view ? 'storage.search' : 'files.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {q && (
              <button type="button" className="icon-btn icon-btn-xs" aria-label={t('files.clearSearch')} title={t('files.clearSearch')} onClick={() => submitSearch('')}>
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
          view && !q ? (
            <EmptyState icon={<FolderOpen size={26} />} title={t('storage.empty')}>
              <a href="#/files" className="btn">{t('files.all')}</a>
            </EmptyState>
          ) : q ? (
            <EmptyState icon={<Search size={26} />} title={t('files.noMatch', { q })}>
              <button className="btn" onClick={() => submitSearch('')}>
                {t('files.clearSearch')}
              </button>
            </EmptyState>
          ) : (
            <EmptyState
              icon={<FolderOpen size={26} />}
              title={folderId ? t('files.emptyFolder') : t('files.empty')}
              desc={t('files.emptyDesc')}
            >
              <button className="btn btn-primary" onClick={() => fileInput.current?.click()}>
                <Upload size={15} aria-hidden />
                {t('files.uploadFiles')}
              </button>
              <button className="btn" onClick={() => setDialog({ kind: 'import' })}>
                <Link2 size={15} aria-hidden />
                {t('files.import')}
              </button>
            </EmptyState>
          )
        ) : (
          <ul className="file-list" aria-label={q ? t('files.results') : folderName}>
            {data.items.map((f) => (
              <FileRow key={f.id} f={f} focused={focus === f.id} onOpen={() => open(f)} menu={menuFor(f)} onRetry={() => void retryImport(f)} />
            ))}
          </ul>
        )}

        {data && view && (page > 1 || data.more) && (
          <div className="file-paging">
            {page > 1 && <a className="btn" href={href(fileViewPath(page - 1))}>{t('storage.prev')}</a>}
            {data.more && <a className="btn" href={href(fileViewPath(page + 1))}>{t('storage.next')}</a>}
          </div>
        )}
        {data && (
          <div className="files-foot">
            <StorageBar s={data.usage} kind="files" />
            <p className="hint">{t('files.footHint', { max: fmtBytes(data.usage.max_file_bytes) })}</p>
          </div>
        )}
      </div>

      {dragging && (
        <div className="drop-overlay is-over" aria-hidden>
          <div className="drop-card">
            <Upload size={28} aria-hidden />
            <p className="drop-t">{t('files.dropTo', { name: q ? t('files.all') : folderName })}</p>
          </div>
        </div>
      )}

      <PromptDialog
        open={dialog?.kind === 'folder'}
        title={t('files.newFolder')}
        label={t('files.nameLabel')}
        placeholder={t('files.newFolderPlaceholder')}
        confirmLabel={t('files.create')}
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
      {dialog?.kind === 'work' && <WorkDialog file={dialog.item} close={() => setDialog(null)} />}
      {dialog?.kind === 'transfer' && <TransferDialog onStored={load} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'share' && <ShareDialog open type="file" id={dialog.item.id} title={dialog.item.name} onClose={() => setDialog(null)} />}
      <PromptDialog
        open={dialog?.kind === 'rename'}
        title={dialog?.kind === 'rename' && dialog.item.kind === 'folder' ? t('files.renameFolder') : t('files.renameFile')}
        label={t('files.nameLabel')}
        initial={dialog?.kind === 'rename' ? dialog.item.name : ''}
        confirmLabel={t('common.save')}
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onSubmit={(name) =>
          void run(async () => {
            if (dialog?.kind !== 'rename') return;
            const r = await api.patchFile(dialog.item.id, { name });
            if (r.name !== name) toast({ text: t('files.renamedDup', { name: r.name }) });
            await load();
          })
        }
      />
      <ImportDialog
        open={dialog?.kind === 'import'}
        location={location}
        folderName={q ? t('files.all') : folderName}
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onSubmit={(url, name) =>
          void run(async () => {
            await api.importFile({ url, node: location.node, name: name || undefined, parent_id: q ? null : folderId });
            toast({ text: t('files.importStarted') });
            await load();
          })
        }
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        title={dialog?.kind === 'delete' && dialog.item.kind === 'folder' ? t('files.delete.folderTitle') : dialog?.kind === 'delete' && dialog.item.status === 'importing' ? t('files.menu.cancelImport') : t('files.delete.fileTitle')}
        message={
          dialog?.kind === 'delete'
            ? dialog.item.kind === 'folder'
              ? t('files.delete.folderMsg', { name: dialog.item.name })
              : dialog.item.status === 'importing'
                ? t('files.delete.importMsg', { name: dialog.item.name })
                : t('files.delete.fileMsg', { name: dialog.item.name })
            : ''
        }
        confirmLabel={dialog?.kind === 'delete' && dialog.item.status === 'importing' ? t('files.menu.cancelImport') : t('common.delete')}
        danger
        busy={busy}
        error={dialogErr}
        onClose={closeDialog}
        onConfirm={() =>
          void run(async () => {
            if (dialog?.kind !== 'delete') return;
            await api.deleteFile(dialog.item.id);
            if (focus === dialog.item.id) navigate(folderId ? '/files/' + folderId : '/files', true);
            else await load();
          })
        }
      />
      {dialog?.kind === 'relocate' && <RelocateDialog file={dialog.item} destinations={location.destinations}
        close={closeDialog} onDone={(item, copy) => {
          setDialog(null);
          toast({ text: t(copy ? 'storage.copied' : 'storage.moved', { name: item.name }) });
          void load();
        }} />}
      <MoveDialog
        item={dialog?.kind === 'move' ? dialog.item : null}
        onClose={() => setDialog(null)}
        onMoved={(dest) => {
          setDialog(null);
          toast({ text: t('files.movedTo', { name: dest }) });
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

function FileRow({ f, focused, onOpen, menu, onRetry }: { f: FileItem; focused: boolean; onOpen: () => void; menu: (MenuItem | false)[]; onRetry: () => void }) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) row.current?.scrollIntoView({ block: 'center' });
  }, [focused]);
  const g = fileGroup(f);
  const host = hostOf(f.source_url);
  const label =
    f.kind === 'folder'
      ? t('files.row.openFolder', { name: f.name })
      : f.status === 'ready'
        ? f.preview && f.preview !== 'pdf'
          ? t('files.row.preview', { name: f.name })
          : f.preview === 'pdf'
            ? t('files.row.open', { name: f.name })
            : t('files.row.download', { name: f.name })
        : f.name;
  let meta: ReactNode;
  if (f.kind === 'folder') meta = <span>{t('files.row.folder', { time: relTime(f.updated_at) })}</span>;
  else if (f.status === 'importing') {
    const p = f.progress;
    meta = (
      <span className="file-progress-text">
        <Loader2 size={13} aria-hidden className="spin" />
        {host ? t('files.row.importingFrom', { host }) : t('files.row.importingLink')}
        {p && p.received > 0 && (
          <span className="num">
            {' '}
            · {fmtBytes(p.received)}
            {p.total ? ` / ${fmtBytes(p.total)}` : ''}
          </span>
        )}
      </span>
    );
  } else if (f.status === 'failed') {
    meta = (
      <span className="text-danger file-error">
        <AlertCircle size={13} aria-hidden />
        {t('files.row.importFailed', { error: f.error ?? t('files.row.unknownReason') })}
      </span>
    );
  } else
    meta = (
      <>
        <span className="num">{fmtBytes(f.size ?? 0)}</span>
        <span title={fullTime(f.updated_at)}>{relTime(f.updated_at)}</span>
        {host && <span className="file-host">{t('files.row.from', { host })}</span>}
      </>
    );
  const p = f.status === 'importing' ? f.progress : undefined;
  const ratio = p?.total ? Math.min(p.received / p.total, 1) : null;
  return (
    <li ref={row} aria-current={focused || undefined} className={`file-row ${f.status === 'failed' ? 'is-failed' : ''}`}>
      <button className="file-main" onClick={onOpen} aria-label={label} disabled={f.kind === 'file' && f.status !== 'ready'}>
        <span className={`file-ic file-ic-${g}`}>{ICONS[g]}</span>
        <span className="file-text">
          <span className="file-name" title={f.name}>
            {f.name}
          </span>
          <span className="file-meta">
            {f.node && <span>{locationName(f.node, f.node_name)}</span>}
            {meta}
          </span>
          {ratio !== null && (
            <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} aria-label={t('files.row.importProgress', { name: f.name })}>
              <span style={{ width: `${ratio * 100}%` }} />
            </span>
          )}
        </span>
        {f.kind === 'folder' && <ChevronRight size={16} aria-hidden className="card-chev" />}
      </button>
      {f.status === 'failed' && f.source_url && (
        <button className="btn btn-small hide-xs" onClick={onRetry}>
          <RefreshCw size={14} aria-hidden />
          {t('files.menu.reimport')}
        </button>
      )}
      <Menu label={t('files.actionsOf', { name: f.name })} items={menu} />
    </li>
  );
}

function UploadPanel({ tasks }: { tasks: UploadTask[] }) {
  const active = tasks.filter((u) => u.state === 'uploading' || u.state === 'queued');
  const failed = tasks.filter((u) => u.state === 'failed');
  return (
    <section className="upload-panel" aria-label={t('files.upload.label')}>
      <header className="upload-head">
        <strong>
          {active.length > 0 && failed.length > 0
            ? t('files.upload.activeAndFailed', { active: active.length, failed: failed.length })
            : active.length > 0
              ? t('files.upload.active', { count: active.length })
              : failed.length > 0
                ? t('files.upload.failedCount', { count: failed.length })
                : ''}
        </strong>
        {active.length === 0 && (
          <button className="btn btn-ghost btn-small" onClick={clearFinishedUploads}>
            {t('files.upload.clear')}
          </button>
        )}
      </header>
      <ul className="upload-list">
        {tasks.map((u) => {
          const ratio = u.file.size ? Math.min(u.sent / u.file.size, 1) : u.state === 'uploading' ? 0 : 1;
          return (
            <li key={u.key} className={`upload-item is-${u.state}`}>
              <span className="upload-name" title={u.name}>
                {u.name}
              </span>
              <span className="upload-meta">
                {u.state === 'queued' && t('files.upload.queued')}
                {u.state === 'uploading' && (
                  <span className="num">
                    {fmtBytes(u.sent)} / {fmtBytes(u.file.size)}
                  </span>
                )}
                {u.state === 'failed' && (
                  <span className="text-danger">
                    <AlertCircle size={13} aria-hidden />
                    {u.error}
                  </span>
                )}
                <span className="muted hide-xs"> → {u.folderName}</span>
              </span>
              {u.state === 'uploading' && (
                <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} aria-label={t('files.upload.progress', { name: u.name })}>
                  <span style={{ width: `${ratio * 100}%` }} />
                </span>
              )}
              <span className="upload-actions">
                {u.state === 'failed' && (
                  <button className="btn btn-small" onClick={() => retryUpload(u.key)}>
                    {t('common.retry')}
                  </button>
                )}
                <button
                  className="icon-btn icon-btn-xs"
                  aria-label={u.state === 'failed' ? t('files.upload.removeName', { name: u.name }) : t('files.upload.cancelName', { name: u.name })}
                  title={u.state === 'failed' ? t('files.upload.remove') : t('files.upload.cancel')}
                  onClick={() => cancelUpload(u.key)}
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
  open, folderName, location, busy, error, onClose, onSubmit,
}: { open: boolean; location: ReturnType<typeof useStorageLocation>; folderName: string; busy: boolean; error: string | null; onClose: () => void; onSubmit: (url: string, name: string) => void }) {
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
    if (busy || !location.ready) return;
    const u = url.trim();
    if (!/^https?:\/\/\S+$/i.test(u)) return setLocalErr(t('files.import.badUrl'));
    onSubmit(u, name.trim());
  };
  const err = localErr ?? error;
  return (
    <Dialog
      open={open}
      title={t('files.import')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !location.ready}>
            {busy ? t('files.import.submitting') : t('files.import.start')}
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
          {t('files.import.url')}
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
          {t('files.import.saveAs')}
        </label>
        <input id="import-name" className="input" placeholder={t('files.import.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
        {location.picker}
        <p className="hint" id="import-hint">
          {t('files.import.hint', { folder: folderName })}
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
      title={item ? t('files.move.title', { name: item.name }) : t('files.move.titleShort')}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={() => void move()} disabled={busy || !ready || !!same}>
            <FolderInput size={15} aria-hidden />
            {busy ? t('files.move.moving') : same ? t('files.move.here') : t('files.move.to', { name: destName })}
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
      title={state ? t('files.send.title', { name: state.item.name }) : t('files.send.short')}
      onClose={() => (downloading ? onCancel() : onClose())}
      footer={
        downloading ? (
          <button className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              {t('common.close')}
            </button>
            <button className="btn btn-primary" onClick={onRetry}>
              <RefreshCw size={15} aria-hidden />
              {t('common.retry')}
            </button>
          </>
        )
      }
    >
      {downloading ? (
        <div className="send-progress" role="status" aria-live="polite">
          <p>{t('files.send.intro')}</p>
          <span className="file-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label={t('files.send.progress')}>
            <span style={{ width: `${pct ?? 0}%` }} />
          </span>
          <p className="muted num">
            {pct === null ? t('files.send.received', { size: fmtBytes(state!.received) }) : `${fmtBytes(state!.received)} / ${fmtBytes(state!.total)} · ${fmtNumber(pct)}%`}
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

/** 文件预览（图片、音视频、文本）。需求附件的读者不能用 /files/:id/text，由 loadText 改走需求接口。 */
export function PreviewDialog({
  item,
  onClose,
  onSend,
  loadText = (f) => api.fileText(f.id),
}: {
  item: FileItem | null;
  onClose: () => void;
  onSend?: (f: FileItem) => void;
  loadText?: (f: FileItem) => Promise<FileTextData>;
}) {
  const [text, setText] = useState<FileTextData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    setErr(null);
    if (!item || item.preview !== 'text') return;
    let live = true;
    loadText(item)
      .then((r) => live && setText(r))
      .catch((e) => live && setErr(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [item]);
  const src = item?.inline_url ? resolveAssetUrl(item.inline_url) : '';
  return (
    <Dialog
      open={!!item}
      title={item?.name ?? t('files.preview.title')}
      wide
      onClose={onClose}
      footer={
        item && (
          <>
            <span className="muted push-right num">{fmtBytes(item.size ?? 0)}</span>
            <button className="btn" onClick={onClose}>
              {t('common.close')}
            </button>
            {onSend && (
              <button className="btn" onClick={() => onSend(item)}>
                <Send size={15} aria-hidden />
                {t('files.send.short')}
              </button>
            )}
            <button className="btn btn-primary" onClick={() => openFileUrl(item.download_url!, false)}>
              <Download size={15} aria-hidden />
              {t('common.download')}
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
            {text.truncated && <p className="hint">{t('files.preview.truncated')}</p>}
          </>
        ))}
    </Dialog>
  );
}
