import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ChevronRight, Folder } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { FileList } from '../api/types';
import { t } from '../i18n';
import { ListSkeleton } from './Split';

export interface FolderListing {
  list: FileList | null;
  err: string | null;
  /** 列表已对应当前选中的文件夹（切换后、新列表回来前为 false） */
  ready: boolean;
  /** 当前选中文件夹的名称 */
  destName: string;
  reload: () => void;
}

/** 读取某个文件夹的内容，用于选择目标位置。enabled 为 false 时不请求。 */
export function useFolderListing(at: string | null, enabled: boolean): FolderListing {
  const [list, setList] = useState<FileList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setList(null);
    setErr(null);
    api
      .listFiles({ parent_id: at })
      .then((r) => live && setList(r))
      .catch((e) => live && setErr(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [at, enabled, tick]);
  const ready = !!list && (list.folder ?? null) === at;
  const destName = ready && list.path.length ? list.path[list.path.length - 1].name : t('files.all');
  return { list, err, ready, destName, reload: () => setTick((t) => t + 1) };
}

/** 逐级浏览文件夹：面包屑 + 子文件夹列表。exclude 为不能选的文件夹（移动文件夹时是它自己）。 */
export function FolderBrowser({ at, onAt, listing, exclude }: { at: string | null; onAt: (id: string | null) => void; listing: FolderListing; exclude?: string }) {
  const { list, err } = listing;
  const folders = useMemo(() => list?.items.filter((f) => f.kind === 'folder' && f.id !== exclude) ?? [], [list, exclude]);
  return (
    <>
      <nav className="fcrumbs fcrumbs-sm" aria-label={t('files.browser.label')}>
        <button type="button" className={`fcrumb ${at === null ? 'is-on' : ''}`} onClick={() => onAt(null)}>
          {t('files.all')}
        </button>
        {list?.path.map((p) => (
          <span key={p.id} className="fcrumb-wrap">
            <ChevronRight size={14} aria-hidden className="fcrumb-sep" />
            <button type="button" className={`fcrumb ${p.id === at ? 'is-on' : ''}`} onClick={() => onAt(p.id)}>
              {p.name}
            </button>
          </span>
        ))}
      </nav>
      {!list && !err && <ListSkeleton rows={3} />}
      {list && folders.length === 0 && <p className="muted move-empty">{t('files.browser.noSubfolders')}</p>}
      {folders.length > 0 && (
        <ul className="move-folders">
          {folders.map((f) => (
            <li key={f.id}>
              <button type="button" className="move-folder" onClick={() => onAt(f.id)}>
                <Folder size={16} aria-hidden />
                <span className="file-name">{f.name}</span>
                <ChevronRight size={15} aria-hidden className="card-chev" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {err && (
        <p className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          {err}
          <button type="button" className="btn btn-sm" onClick={listing.reload}>
            {t('common.retry')}
          </button>
        </p>
      )}
    </>
  );
}
