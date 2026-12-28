import { useStorageLocation } from '../components/StorageLocation';
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, File as FileIcon, FileImage, FolderInput, ImageIcon, Link2, X } from 'lucide-react';
import { ConfirmDialog } from '../components/Dialog';
import { api, ApiError, errorMessage } from '../api/client';
import type { Note } from '../api/types';
import { LocationPicker, type Location } from '../components/LocationPicker';
import { PaneHeader } from '../components/Split';
import { TagInput } from '../components/TagInput';
import { FolderBrowser, useFolderListing } from '../components/FolderBrowser';
import { EmptyState } from '../components/Split';
import { useToast } from '../components/Toast';
import {
  addShares, deviceName, discardAllShares, fileSrc, hasShareBridge, isImageFile, releaseSharedFiles, removeShare, skippedText, useShares, type PendingShare,
} from '../lib/bridge';
import { bumpNotes, useData } from '../lib/data';
import { enqueueUploads, onUploadDone } from '../lib/files';
import { fmtBytes, fmtDateTime, t } from '../i18n';
import { href, navigate } from '../lib/router';
import { Segmented } from './settings/parts';

// 分享进来的文件上传完成后，删掉壳缓存里的副本
const releaseAfterUpload = new Map<string, string>();
onUploadDone((task) => {
  const path = releaseAfterUpload.get(task.key);
  if (!path) return;
  releaseAfterUpload.delete(task.key);
  releaseSharedFiles([path]);
});

/** done.spaceName 为 null 表示存进了收件箱。 */
type Step = { state: 'idle' } | { state: 'busy'; text: string } | { state: 'error'; text: string } | { state: 'done'; note: Note; spaceName: string | null; warn?: string };

/** 读取壳缓存里某个文件失败（文案已是完整句子，直接显示）。 */
class ReadFileError extends Error {}

/** 分享接收页：安卓壳送来的分享逐条确认；浏览器里手动粘贴链接或文本，走同一个保存流程。 */
export function SharePage() {
  const shares = useShares();
  const native = hasShareBridge();
  const current = shares[0];
  const [total, setTotal] = useState(shares.length);
  const [confirmAll, setConfirmAll] = useState(false);
  // 本轮一共几条：处理掉一条总数不变，中途又有新分享进来就加上
  useEffect(() => setTotal((n) => (shares.length > n || shares.length === 0 ? shares.length : n)), [shares.length]);
  const index = total - shares.length + 1;
  // 这一轮分享处理完（保存、放弃或全部放弃）就回到笔记列表；点了「查看」已经跳走的不再拉回
  const had = useRef(shares.length > 0);
  useEffect(() => {
    if (shares.length) had.current = true;
    else if (had.current && window.location.hash.startsWith('#/share')) navigate('/recent', true);
  }, [shares.length]);
  return (
    <div className="single-page">
      <div className="page-wrap share-wrap">
        <div className="share-top">
          <a className="icon-btn" href="#/recent" title={t('share.close')} aria-label={t('share.close')}>
            <X size={20} aria-hidden />
          </a>
          {shares.length > 1 && (
            <button type="button" className="btn btn-ghost btn-small share-discard-all" onClick={() => setConfirmAll(true)}>
              {t('share.discardAll')}
            </button>
          )}
        </div>
        <PaneHeader title={t('nav.share')} sub={total > 1 && current ? t('share.progress', { n: index, total }) : t('share.sub')} />
        {current ? (
          <ShareItem key={current.key} item={current} onDone={() => removeShare(current.key)} />
        ) : (
          <ManualShare native={native} />
        )}
      </div>
      <ConfirmDialog
        open={confirmAll}
        title={t('share.discardAllTitle', { count: shares.length })}
        message={t('share.discardAllMessage')}
        confirmLabel={t('share.discardAll')}
        danger
        onConfirm={() => {
          discardAllShares();
          setConfirmAll(false);
        }}
        onClose={() => setConfirmAll(false)}
      />
    </div>
  );
}

function ManualShare({ native }: { native: boolean }) {
  const [text, setText] = useState('');
  return (
    <div className="share-manual">
      <p className="lead">
        {native ? t('share.manual.native') : t('share.manual.web')}
      </p>
      <label className="field">
        <span className="field-label">{t('share.manual.label')}</span>
        <textarea
          className="input textarea share-text"
          rows={5}
          value={text}
          placeholder={t('share.manual.placeholder')}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button
        className="btn btn-primary btn-lg"
        disabled={!text.trim()}
        onClick={() => {
          addShares([{ text: text.trim(), files: [] }]);
          setText('');
        }}
      >
        {t('share.manual.next')}
      </button>
    </div>
  );
}

/**
 * 一条分享：只有文字和图片时默认存成笔记（纯图片可改存到「文件」）；
 * 有其他类型的文件（PDF、Word、压缩包……）时存进「文件」。
 */
function ShareItem({ item, onDone }: { item: PendingShare; onDone: () => void }) {
  const hasOther = item.files.some((f) => !isImageFile(f));
  const onlyImages = item.files.length > 0 && !hasOther && !item.text?.trim();
  const [mode, setMode] = useState<'note' | 'files'>(hasOther ? 'files' : 'note');
  const skipped = item.skipped ?? [];
  // 笔记已经建好后不能再改存到「文件」
  const [committed, setCommitted] = useState(false);
  // 放弃、或存成笔记（图片已上传）后，壳缓存里的副本就没用了；存到「文件」的等上传完再删
  const finish = () => {
    releaseSharedFiles(item.files.map((f) => f.path));
    onDone();
  };

  if (!item.files.length && !item.text?.trim() && !item.subject?.trim()) {
    return (
      <EmptyState icon={<AlertCircle size={26} />} title={t('share.empty.title')} desc={skipped.length ? skippedText(skipped) : t('share.empty.desc')}>
        <button className="btn btn-primary" onClick={finish}>
          {t('share.empty.ok')}
        </button>
      </EmptyState>
    );
  }
  return (
    <>
      {skipped.length > 0 && (
        <p className="banner banner-warn" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{t('share.skipped.banner', { count: skipped.length, list: skippedText(skipped) })}</span>
        </p>
      )}
      {onlyImages && !committed && (
        <div className="share-mode">
          <Segmented
            label={t('share.mode.label')}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'note', label: t('share.mode.note') },
              { value: 'files', label: t('share.mode.files') },
            ]}
          />
        </div>
      )}
      {mode === 'files' ? <FileSaveForm item={item} onSaved={onDone} onDiscard={finish} /> : <ShareForm item={item} onDone={finish} onCommitted={() => setCommitted(true)} />}
    </>
  );
}

/** 把分享进来的文件存进「文件」：选文件夹后交给上传队列，跳到该文件夹看进度。 */
function FileSaveForm({ item, onSaved, onDiscard }: { item: PendingShare; onSaved: () => void; onDiscard: () => void }) {
  const [at, setAt] = useState<string | null>(null);
  const listing = useFolderListing(at, true);
  const location = useStorageLocation(listing.list?.usage);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const usage = listing.list?.usage;
  const tooBig = (size?: number) => !!usage && size !== undefined && size > usage.max_file_bytes;
  const ok = item.files.filter((f) => !tooBig(f.size));
  const total = ok.reduce((n, f) => n + (f.size ?? 0), 0);
  const overQuota = !!usage && usage.used_bytes + total > usage.quota_bytes;
  const text = item.text?.trim();

  const save = async () => {
    if (busy || !ok.length) return;
    setBusy(true);
    setErr(null);
    try {
      const files: File[] = [];
      for (const f of ok) {
        const res = await fetch(fileSrc(f.path));
        if (!res.ok) throw new ReadFileError(t('share.file.readFailed', { name: f.name }));
        files.push(new File([await res.blob()], f.name, { type: f.mime }));
      }
      const keys = enqueueUploads(files, at, listing.destName, location.node);
      keys.forEach((k, i) => releaseAfterUpload.set(k, ok[i].path));
      toast({ text: t('share.file.uploading', { name: listing.destName }) });
      onSaved();
      navigate(at ? `/files/${at}` : '/files');
    } catch (e) {
      setErr(e instanceof ReadFileError ? e.message : t('share.file.readFailedAny', { error: errorMessage(e) }));
      setBusy(false);
    }
  };

  return (
    <form
      className="share-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="field">
        <span className="field-label">{t('share.file.count', { count: item.files.length })}</span>
        <ul className="share-files">
          {item.files.map((f) => (
            <li key={f.path} className={tooBig(f.size) ? 'is-bad' : ''}>
              {isImageFile(f) ? <FileImage size={18} aria-hidden /> : <FileIcon size={18} aria-hidden />}
              <span className="file-name">{f.name}</span>
              <span className="muted num">{tooBig(f.size) ? t('share.file.overLimit', { size: fmtBytes(usage!.max_file_bytes) }) : f.size !== undefined ? fmtBytes(f.size) : ''}</span>
            </li>
          ))}
        </ul>
      </div>
      {text && <p className="hint">{t('share.file.textDropped', { text: text.length > 80 ? `${text.slice(0, 80)}…` : text })}</p>}
      <div className="field">
        <span className="field-label">{t('share.file.saveTo')}</span>
        <FolderBrowser at={at} onAt={setAt} listing={listing} />
        {location.picker}
      </div>
      {overQuota && (
        <p className="banner banner-warn" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{t('share.file.quota', { used: fmtBytes(usage!.used_bytes), quota: fmtBytes(usage!.quota_bytes), need: fmtBytes(total) })}</span>
        </p>
      )}
      {err && (
        <p className="banner banner-error" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{err}</span>
        </p>
      )}
      <div className="share-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDiscard}>
          {t('share.discard')}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!ok.length || !listing.ready || !location.ready || overQuota} aria-disabled={busy}>
          {busy ? <span className="spinner spinner-xs" aria-hidden /> : <FolderInput size={15} aria-hidden />}
          {busy ? t('share.file.reading') : t('share.file.submit', { name: listing.destName })}
        </button>
      </div>
    </form>
  );
}

function ShareForm({ item, onDone, onCommitted }: { item: PendingShare; onDone: () => void; onCommitted?: () => void }) {
  const { spaces } = useData();
  const [subject, setSubject] = useState(item.subject ?? '');
  const [text, setText] = useState(item.text ?? '');
  const [tags, setTags] = useState<string[]>([]);
  const [loc, setLoc] = useState<Location>({ space_id: null, parent_id: null });
  const [step, setStep] = useState<Step>({ state: 'idle' });
  // 已完成的步骤：重试时跳过，配合 client_id 不会重复创建。
  const [created, setCreated] = useState<Note | null>(null);
  const [uploaded, setUploaded] = useState<Set<string>>(new Set());
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const images = item.files.filter((f) => f.mime.startsWith('image/'));
  const link = text.match(/https?:\/\/[^\s<>"'，。）]+/)?.[0]; // i18n-ok 链接后的中文标点不算链接

  useEffect(() => {
    if (step.state === 'done') window.scrollTo({ top: 0 });
  }, [step.state]);

  const save = async () => {
    try {
      let note = created;
      if (!note) {
        setStep({ state: 'busy', text: t('common.saving') });
        const body = text.trim();
        note = await api.share({
          text: body || undefined,
          subject: subject.trim() || (body ? undefined : t('share.imageSubject', { time: fmtDateTime(new Date()) })),
          device: deviceName(),
          client_id: item.key,
        });
        setCreated(note);
        onCommitted?.();
      }
      // POST /share 不接收标题和标签：按需补一次 PATCH，补全任务可能已改版本号，冲突时取最新版本再试。
      const wantTitle = subject.trim();
      const needTitle = wantTitle && wantTitle !== note.title;
      const missingTags = tags.filter((tag) => !note!.tags.includes(tag));
      if (needTitle || missingTags.length) {
        setStep({ state: 'busy', text: t('share.step.meta') });
        const patch = (cur: Note) =>
          api.patchNote(cur.id, {
            ...(needTitle ? { title: wantTitle } : {}),
            tags: [...new Set([...cur.tags, ...tags])],
            version: cur.version,
          });
        try {
          note = await patch(note);
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          note = await patch((e.body as { current?: Note })?.current ?? (await api.getNote(note.id)));
        }
        setCreated(note);
      }
      if (loc.space_id && note.space_id !== loc.space_id) {
        setStep({ state: 'busy', text: t('share.step.move') });
        note = await api.moveNote(note.id, loc);
        setCreated(note);
      }
      const failedImgs: string[] = [];
      const done = new Set(uploaded);
      for (let i = 0; i < images.length; i++) {
        const f = images[i];
        if (done.has(f.path)) continue;
        setStep({ state: 'busy', text: t('share.step.image', { n: i + 1, total: images.length }) });
        try {
          const blob = await (await fetch(fileSrc(f.path))).blob();
          await api.upload(blob, f.name || `image-${i + 1}`, note.id);
          done.add(f.path);
          setUploaded(new Set(done));
        } catch (e) {
          failedImgs.push(t('share.imageFailed', { name: f.name, error: errorMessage(e) }));
        }
      }
      bumpNotes();
      const spaceName = loc.space_id ? spaces?.find((s) => s.id === loc.space_id)?.name ?? t('share.spaceFallback') : null;
      if (failedImgs.length) {
        const p = { count: failedImgs.length, list: failedImgs.join(t('share.imageSep')) };
        setStep({ state: 'error', text: spaceName === null ? t('share.partialInbox', p) : t('share.partialSpace', { ...p, name: spaceName }) });
        return;
      }
      setStep({ state: 'done', note, spaceName });
    } catch (e) {
      setStep({ state: 'error', text: t('share.saveFailed', { error: errorMessage(e) }) });
    }
  };

  if (step.state === 'done') {
    return (
      <div className="empty-state share-done" role="status">
        <span className="empty-ic empty-ic-ok">
          <CheckCircle2 size={26} aria-hidden />
        </span>
        <p className="empty-t">{step.spaceName === null ? t('share.doneInbox') : t('share.doneSpace', { name: step.spaceName })}</p>
        <p className="empty-d share-done-title">{step.note.title}</p>
        <div className="empty-actions empty-actions-row">
          <a
            className="btn"
            href={href(step.note.space_id ? `/space/${step.note.space_id}/${step.note.id}` : `/recent/${step.note.id}`)}
            onClick={onDone}
          >
            {t('share.view')}
          </a>
          <button className="btn btn-primary" onClick={onDone}>
            {t('share.done')}
          </button>
        </div>
      </div>
    );
  }

  const busy = step.state === 'busy';
  return (
    <form
      className="share-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void save();
      }}
    >
      {link && (
        <div className="share-link">
          <Link2 size={16} aria-hidden />
          <div>
            <span className="field-label">{t('share.detectedLink')}</span>
            <span className="mono-break">{link}</span>
          </div>
        </div>
      )}
      <label className="field">
        <span className="field-label">{t('share.subject')}</span>
        <input
          className="input"
          value={subject}
          placeholder={t('share.subjectPlaceholder')}
          onChange={(e) => setSubject(e.target.value)}
          disabled={busy}
        />
      </label>
      <label className="field">
        <span className="field-label">{t('share.content')}</span>
        <textarea className="input textarea share-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} disabled={busy || !!created} />
      </label>
      {created && <p className="hint">{t('share.committed')}</p>}
      {images.length > 0 && (
        <div className="field">
          <span className="field-label">{t('share.images', { count: images.length })}</span>
          <div className="share-images">
            {images.map((f) => (
              <figure key={f.path} className="share-image">
                {broken.has(f.path) ? (
                  <div className="share-image-broken">
                    <ImageIcon size={20} aria-hidden />
                    <span>{t('share.noPreview')}</span>
                  </div>
                ) : (
                  <img src={fileSrc(f.path)} alt={f.name} onError={() => setBroken((b) => new Set([...b, f.path]))} />
                )}
                <figcaption>{uploaded.has(f.path) ? t('share.uploaded') : f.name}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <span className="field-label">{t('share.tags')}</span>
        <TagInput value={tags} onChange={setTags} />
      </div>
      <LocationPicker value={loc} onChange={setLoc} allowNone noneLabel={t('share.keepInInbox')} />
      {step.state === 'error' && (
        <p className="banner banner-error" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{step.text}</span>
        </p>
      )}
      <div className="share-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          {created ? t('share.skipRest') : t('share.discard')}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!busy && !text.trim() && !images.length && !created} aria-disabled={busy}>
          {busy && <span className="spinner spinner-xs" aria-hidden />}
          {busy ? step.text : step.state === 'error' ? t('common.retry') : loc.space_id ? t('share.saveToSpace') : t('share.saveToInbox')}
        </button>
      </div>
    </form>
  );
}

