import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, File as FileIcon, FileImage, FolderInput, ImageIcon, Link2 } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import type { Note } from '../api/types';
import { LocationPicker, type Location } from '../components/LocationPicker';
import { PaneHeader } from '../components/Split';
import { TagInput } from '../components/TagInput';
import { FolderBrowser, useFolderListing } from '../components/FolderBrowser';
import { EmptyState } from '../components/Split';
import { useToast } from '../components/Toast';
import {
  addShares, deviceName, fileSrc, hasShareBridge, isImageFile, releaseSharedFiles, removeShare, skippedText, useShares, type PendingShare,
} from '../lib/bridge';
import { bumpNotes, useData } from '../lib/data';
import { enqueueUploads, onUploadDone } from '../lib/files';
import { formatBytes } from '../lib/images';
import { href, navigate } from '../lib/router';
import { Segmented } from './settings/parts';

// 分享进来的文件上传完成后，删掉壳缓存里的副本
const releaseAfterUpload = new Map<string, string>();
onUploadDone((t) => {
  const path = releaseAfterUpload.get(t.key);
  if (!path) return;
  releaseAfterUpload.delete(t.key);
  releaseSharedFiles([path]);
});

type Step = { state: 'idle' } | { state: 'busy'; text: string } | { state: 'error'; text: string } | { state: 'done'; note: Note; where: string; warn?: string };

/** 分享接收页：安卓壳送来的分享逐条确认；浏览器里手动粘贴链接或文本，走同一个保存流程。 */
export function SharePage() {
  const shares = useShares();
  const native = hasShareBridge();
  const current = shares[0];
  return (
    <div className="single-page">
      <div className="page-wrap share-wrap">
        <PaneHeader title="保存分享" sub={shares.length > 1 ? `还有 ${shares.length - 1} 条待确认` : '把其他应用里的链接、文字或文件存进笔记'} />
        {current ? (
          <ShareItem key={current.key} item={current} onDone={() => removeShare(current.key)} />
        ) : (
          <ManualShare native={native} />
        )}
      </div>
    </div>
  );
}

function ManualShare({ native }: { native: boolean }) {
  const [text, setText] = useState('');
  return (
    <div className="share-manual">
      <p className="lead">
        {native ? '没有待处理的分享。也可以在这里粘贴链接或文字。' : '粘贴从其他 App 复制的链接或文字，保存后进入收件箱，链接会自动补全标题和摘要。'}
      </p>
      <label className="field">
        <span className="field-label">链接或文字</span>
        <textarea
          className="input textarea share-text"
          rows={5}
          value={text}
          placeholder="例如：【标题】https://b23.tv/xxxx"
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
        下一步：确认内容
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
      <EmptyState icon={<AlertCircle size={26} />} title="没有收到可保存的文件" desc={skipped.length ? skippedText(skipped) : '分享的内容是空的。'}>
        <button className="btn btn-primary" onClick={finish}>
          知道了
        </button>
      </EmptyState>
    );
  }
  return (
    <>
      {skipped.length > 0 && (
        <p className="banner banner-warn" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">有 {skipped.length} 个文件没有收下：{skippedText(skipped)}。</span>
        </p>
      )}
      {onlyImages && !committed && (
        <div className="share-mode">
          <Segmented
            label="保存方式"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'note', label: '存为笔记' },
              { value: 'files', label: '存到文件' },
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
        if (!res.ok) throw new Error(`读取「${f.name}」失败，请重新分享`);
        files.push(new File([await res.blob()], f.name, { type: f.mime }));
      }
      const keys = enqueueUploads(files, at, listing.destName);
      keys.forEach((k, i) => releaseAfterUpload.set(k, ok[i].path));
      toast({ text: `已开始上传到「${listing.destName}」` });
      onSaved();
      navigate(at ? `/files/${at}` : '/files');
    } catch (e) {
      setErr(e instanceof Error && e.message.startsWith('读取') ? e.message : `读取文件失败：${errorMessage(e)}。请重新分享。`);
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
        <span className="field-label">文件 {item.files.length} 个</span>
        <ul className="share-files">
          {item.files.map((f) => (
            <li key={f.path} className={tooBig(f.size) ? 'is-bad' : ''}>
              {isImageFile(f) ? <FileImage size={18} aria-hidden /> : <FileIcon size={18} aria-hidden />}
              <span className="file-name">{f.name}</span>
              <span className="muted num">{tooBig(f.size) ? `超过单个上限 ${formatBytes(usage!.max_file_bytes)}` : f.size !== undefined ? formatBytes(f.size) : ''}</span>
            </li>
          ))}
        </ul>
      </div>
      {text && <p className="hint">附带的文字不会保存：{text.length > 80 ? `${text.slice(0, 80)}…` : text}</p>}
      <div className="field">
        <span className="field-label">保存到</span>
        <FolderBrowser at={at} onAt={setAt} listing={listing} />
      </div>
      {overQuota && (
        <p className="banner banner-warn" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">
            文件空间不够：已用 {formatBytes(usage!.used_bytes)} / {formatBytes(usage!.quota_bytes)}，这次要 {formatBytes(total)}。可以先删掉一些文件，或请管理员调高空间。
          </span>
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
          放弃
        </button>
        <button type="submit" className="btn btn-primary" disabled={!ok.length || !listing.ready || overQuota} aria-disabled={busy}>
          {busy ? <span className="spinner spinner-xs" aria-hidden /> : <FolderInput size={15} aria-hidden />}
          {busy ? '正在读取…' : `存到「${listing.destName}」`}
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
  const link = text.match(/https?:\/\/[^\s<>"'，。）]+/)?.[0];

  useEffect(() => {
    if (step.state === 'done') window.scrollTo({ top: 0 });
  }, [step.state]);

  const save = async () => {
    try {
      let note = created;
      if (!note) {
        setStep({ state: 'busy', text: '正在保存…' });
        const body = text.trim();
        note = await api.share({
          text: body || undefined,
          subject: subject.trim() || (body ? undefined : `图片 ${new Date().toLocaleString('zh-CN')}`),
          device: deviceName(),
          client_id: item.key,
        });
        setCreated(note);
        onCommitted?.();
      }
      // POST /share 不接收标题和标签：按需补一次 PATCH，补全任务可能已改版本号，冲突时取最新版本再试。
      const wantTitle = subject.trim();
      const needTitle = wantTitle && wantTitle !== note.title;
      const missingTags = tags.filter((t) => !note!.tags.includes(t));
      if (needTitle || missingTags.length) {
        setStep({ state: 'busy', text: '正在写入标题和标签…' });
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
        setStep({ state: 'busy', text: '正在归入知识库…' });
        note = await api.moveNote(note.id, loc);
        setCreated(note);
      }
      const failedImgs: string[] = [];
      const done = new Set(uploaded);
      for (let i = 0; i < images.length; i++) {
        const f = images[i];
        if (done.has(f.path)) continue;
        setStep({ state: 'busy', text: `正在上传图片 ${i + 1}/${images.length}…` });
        try {
          const blob = await (await fetch(fileSrc(f.path))).blob();
          await api.upload(blob, f.name || `image-${i + 1}`, note.id);
          done.add(f.path);
          setUploaded(new Set(done));
        } catch (e) {
          failedImgs.push(`${f.name}：${errorMessage(e)}`);
        }
      }
      bumpNotes();
      const where = loc.space_id ? `「${spaces?.find((s) => s.id === loc.space_id)?.name ?? '知识库'}」` : '收件箱';
      if (failedImgs.length) {
        setStep({ state: 'error', text: `内容已保存到${where}，但有 ${failedImgs.length} 张图片上传失败：${failedImgs.join('；')}。可重试上传。` });
        return;
      }
      setStep({ state: 'done', note, where });
    } catch (e) {
      setStep({ state: 'error', text: `保存失败：${errorMessage(e)}。内容仍保留在本页，可重试。` });
    }
  };

  if (step.state === 'done') {
    return (
      <div className="empty-state share-done" role="status">
        <span className="empty-ic empty-ic-ok">
          <CheckCircle2 size={26} aria-hidden />
        </span>
        <p className="empty-t">已保存到{step.where}</p>
        <p className="empty-d share-done-title">{step.note.title}</p>
        <div className="empty-actions empty-actions-row">
          <a
            className="btn"
            href={href(step.note.space_id ? `/space/${step.note.space_id}/${step.note.id}` : `/inbox/${step.note.id}`)}
            onClick={onDone}
          >
            查看
          </a>
          <button className="btn btn-primary" onClick={onDone}>
            完成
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
            <span className="field-label">识别到的链接</span>
            <span className="mono-break">{link}</span>
          </div>
        </div>
      )}
      <label className="field">
        <span className="field-label">标题</span>
        <input
          className="input"
          value={subject}
          placeholder="留空时自动从链接补全或取第一行"
          onChange={(e) => setSubject(e.target.value)}
          disabled={busy}
        />
      </label>
      <label className="field">
        <span className="field-label">内容</span>
        <textarea className="input textarea share-text" rows={5} value={text} onChange={(e) => setText(e.target.value)} disabled={busy || !!created} />
      </label>
      {created && <p className="hint">内容已提交，修改正文请保存后到笔记里编辑。</p>}
      {images.length > 0 && (
        <div className="field">
          <span className="field-label">图片 {images.length} 张</span>
          <div className="share-images">
            {images.map((f) => (
              <figure key={f.path} className="share-image">
                {broken.has(f.path) ? (
                  <div className="share-image-broken">
                    <ImageIcon size={20} aria-hidden />
                    <span>无法预览</span>
                  </div>
                ) : (
                  <img src={fileSrc(f.path)} alt={f.name} onError={() => setBroken((b) => new Set([...b, f.path]))} />
                )}
                <figcaption>{uploaded.has(f.path) ? '已上传' : f.name}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
      <div className="field">
        <span className="field-label">标签</span>
        <TagInput value={tags} onChange={setTags} />
      </div>
      <LocationPicker value={loc} onChange={setLoc} allowNone noneLabel="先放进收件箱" />
      {step.state === 'error' && (
        <p className="banner banner-error" role="alert">
          <AlertCircle size={16} aria-hidden />
          <span className="banner-text">{step.text}</span>
        </p>
      )}
      <div className="share-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          {created ? '跳过剩余步骤' : '放弃'}
        </button>
        <button type="submit" className="btn btn-primary" disabled={!busy && !text.trim() && !images.length && !created} aria-disabled={busy}>
          {busy && <span className="spinner spinner-xs" aria-hidden />}
          {busy ? step.text : step.state === 'error' ? '重试' : loc.space_id ? '保存到知识库' : '保存到收件箱'}
        </button>
      </div>
    </form>
  );
}

