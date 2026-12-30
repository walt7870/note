import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Check, CloudOff, ImagePlus, Link2, PenLine, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { api, ApiError, apiErrorFrom, errorMessage, NetworkError } from '../api/client';
import type { NewNote, Note } from '../api/types';
import { NoteRow } from '../components/NoteRow';
import { EmptyState, ListState, PaneHeader } from '../components/Split';
import { TagInput } from '../components/TagInput';
import { bumpNotes } from '../lib/data';
import { relTime, uuid } from '../lib/format';
import { enqueue, flush, remove, retry, useOutbox } from '../lib/outbox';
import { useNoteList } from '../lib/useNoteList';
import { deviceName } from '../lib/bridge';
import { findLink, LinkSaveError, saveLink } from '../lib/links';
import { href } from '../lib/router';
import { checkImage } from '../lib/images';
import { t } from '../i18n';
import { rich } from '../i18n/rich';

interface Picked {
  key: string;
  file: File;
  url: string;
}

/** 一条速记最多带几张图（与服务端每条笔记 50 张的上限留出余量） */
const MAX_MEMO_IMAGES = 20;

/** 已在速记页时，再点入口不会触发 hashchange。要在本次触摸内聚焦才能唤起软键盘。 */
export function focusMemo(event?: React.MouseEvent<HTMLAnchorElement>) {
  if (event && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
  const input = document.querySelector<HTMLTextAreaElement>('#memo-input');
  if (!input) return;
  event?.preventDefault();
  input.closest('.single-page')?.scrollTo(0, 0);
  input.focus();
}

export function MemoPage({ section }: { section: string }) {
  const active = section === 'memo';
  const [browsing, setBrowsing] = useState(false);
  // 草稿只在当前登录的 Shell 内保留。查看详情时保留列表和滚动位置，返回不抢焦点。
  useLayoutEffect(() => {
    if (active && !browsing) focusMemo();
    if (section !== 'note') setBrowsing(active);
  }, [section, active, browsing]);
  const [text, setText] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ tone: 'ok' | 'queued' | 'error'; text: string; note?: Note } | null>(null);
  // 「存为链接收藏」：同一段文本重试时沿用 client_id 和已创建的笔记，不会重复创建
  const [linkTry, setLinkTry] = useState<{ text: string; client_id: string; created: Note | null } | null>(null);
  const link = findLink(text);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const outbox = useOutbox();
  const [images, setImages] = useState<Picked[]>([]);
  // 速记已建好、但有图片没传上去：重试时沿用这条速记，只补传失败的图
  const [partial, setPartial] = useState<{ note: Note; failed: Picked[]; error: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const previews = useRef(new Set<string>());
  const release = (image: Picked) => {
    URL.revokeObjectURL(image.url);
    previews.current.delete(image.url);
  };
  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const addFiles = (files: File[]) => {
    if (saving || partial) return;
    const errors: string[] = [];
    const ok: Picked[] = [];
    for (const f of files) {
      const bad = checkImage(f);
      if (bad) errors.push(bad);
      else {
        const url = URL.createObjectURL(f);
        previews.current.add(url);
        ok.push({ key: uuid(), file: f, url });
      }
    }
    const room = MAX_MEMO_IMAGES - images.length;
    if (ok.length > room) errors.push(t('memo.tooManyImages', { max: MAX_MEMO_IMAGES, count: ok.length - room }));
    ok.slice(room).forEach(release);
    setImages([...images, ...ok.slice(0, room)]);
    setResult(errors.length ? { tone: 'error', text: errors.join(t('memo.errorSep')) } : null);
  };
  const dropImage = (image: Picked) => {
    release(image);
    setImages(images.filter((p) => p !== image));
  };

  /** 把图片逐张传到这条速记；返回没传上去的和第一条错误。 */
  const uploadAll = async (note: Note, list: Picked[]) => {
    const failed: Picked[] = [];
    let firstError: unknown = null;
    for (const p of list) {
      try {
        await api.upload(p.file, p.file.name || 'image', note.id);
        release(p);
      } catch (e) {
        failed.push(p);
        firstError ??= e;
      }
    }
    return { failed, firstError };
  };

  /** 带图的速记：需要联网。先建速记再传图；部分失败时保留失败的图，可重试。 */
  const saveWithImages = async (retryUpload: typeof partial = null) => {
    if (saving) return;
    setSaving(true);
    setResult(null);
    try {
      let note = retryUpload?.note;
      const list = retryUpload?.failed ?? images;
      if (!note) {
        const body = text.trim();
        const created = await api.createNote({
          kind: 'memo',
          body_md: body,
          ...(body ? {} : { title: t('memo.imagesTitle', { count: images.length }) }),
          tags,
          status: 'inbox',
          source: { app: 'manual', device: deviceName() },
          client_id: uuid(),
        });
        note = created.data;
        setImages([]);
        clearSubmittedText();
      }
      const { failed, firstError } = await uploadAll(note, list);
      bumpNotes();
      if (failed.length) {
        setPartial({ note, failed, error: errorMessage(firstError) });
      } else {
        setPartial(null);
        setResult({ tone: 'ok', text: t('memo.savedToInbox'), note });
      }
    } catch (e) {
      setResult({
        tone: 'error',
        text:
          e instanceof NetworkError
            ? t('memo.offlineImages')
            : t('memo.saveFailedImages', { error: errorMessage(e) }),
      });
    } finally {
      setSaving(false);
    }
  };
  const recent = useNoteList(browsing ? { kind: 'memo', limit: 20 } : null);

  const autoSize = () => {
    const el = inputRef.current;
    if (!el || !el.clientWidth) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  };

  useLayoutEffect(autoSize, [active, text]);
  // 慢请求期间继续输入的内容属于下一条，响应回来时只清除已提交的文本。
  const clearSubmittedText = () => {
    setText((current) => current.startsWith(text) ? current.slice(text.length) : current);
  };

  const save = async () => {
    if (images.length) return saveWithImages();
    const body = text.trim();
    if (!body || saving) return;
    const payload: NewNote = {
      kind: 'memo',
      body_md: body,
      tags,
      status: 'inbox',
      source: { app: 'manual', device: deviceName() },
    };
    const client_id = uuid();
    setSaving(true);
    setResult(null);
    try {
      const { data: note } = await api.createNote({ ...payload, client_id });
      clearSubmittedText();
      setResult({ tone: 'ok', text: t('memo.savedToInbox'), note });
      bumpNotes();
    } catch (e) {
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        // 没到达服务端：进入待发送队列，联网后带同一个 client_id 补传，不会重复。
        try {
          await enqueue({ client_id, payload, created_at: new Date().toISOString() });
          clearSubmittedText();
          setResult({ tone: 'queued', text: t('memo.queued') });
        } catch {
          setResult({ tone: 'error', text: t('memo.queueFailed') });
        }
      } else {
        setResult({ tone: 'error', text: t('memo.saveFailed', { error: errorMessage(e) }) });
      }
    } finally {
      setSaving(false);
    }
  };

  /** 速记框里有链接时，可以改存为链接收藏（POST /share，补全标题和封面）。需要联网，失败时保留输入。 */
  const saveAsLink = async () => {
    const body = text.trim();
    if (!body || !link || saving) return;
    const attempt = linkTry && linkTry.text === body ? linkTry : { text: body, client_id: uuid(), created: null };
    setLinkTry(attempt);
    setSaving(true);
    setResult(null);
    try {
      const note = await saveLink({ text: body, client_id: attempt.client_id, tags }, attempt.created);
      clearSubmittedText();
      setLinkTry(null);
      setResult({ tone: 'ok', text: t('memo.link.saved'), note });
      bumpNotes();
    } catch (e) {
      const err = e instanceof LinkSaveError ? e : null;
      if (err?.created) setLinkTry({ ...attempt, created: err.created });
      const cause = err ? err.reason : e;
      const offline = cause instanceof NetworkError;
      setResult({
        tone: 'error',
        text: err?.created
          ? t('memo.link.tagsFailed', { error: errorMessage(cause) })
          : offline
            ? t('memo.link.offline')
            : t('memo.link.failed', { error: errorMessage(cause) }),
      });
    } finally {
      setSaving(false);
    }
  };

  const pending = outbox.items;
  if (!active && !browsing) return null;

  return (
    <div className="single-page" hidden={!active}>
      <div className="page-wrap memo-wrap">
        <PaneHeader title={t('memo.title')} sub={t('memo.sub')} />
        <div
          className={`memo-box ${dragOver ? 'is-drop' : ''}`}
          onDragOver={(e) => {
            if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            setDragOver(false);
            const files = [...e.dataTransfer.files];
            if (files.length) {
              e.preventDefault();
              addFiles(files);
            }
          }}
        >
          <label htmlFor="memo-input" className="sr-only">
            {t('memo.inputLabel')}
          </label>
          <textarea
            id="memo-input"
            ref={inputRef}
            className="memo-input"
            placeholder={t('memo.placeholder')}
            value={text}
            rows={3}
            enterKeyHint="send"
            onChange={(e) => {
              setText(e.target.value);
              if (result?.tone !== 'error') setResult(null);
            }}
            onPaste={(e) => {
              // 粘贴截图：剪贴板里有图片文件就作为配图
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
              if (files.length) {
                e.preventDefault();
                addFiles(files);
              }
            }}
            onKeyDown={(e) => {
              // 中文输入法选词时的回车不提交；Shift+回车换行。
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void save();
              }
            }}
          />
          {images.length > 0 && (
            <ul className="memo-images" aria-label={t('memo.imagesAria')}>
              {images.map((p) => (
                <li key={p.key}>
                  <img src={p.url} alt={p.file.name} />
                  <button className="memo-image-x" aria-label={t('memo.removeImage', { name: p.file.name })} title={t('memo.remove')} onClick={() => dropImage(p)} disabled={saving}>
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="memo-foot">
            <TagInput value={tags} onChange={setTags} compact />
            <input
              ref={fileRef}
              type="file"
              accept="image/*,.heic,.heif,.avif"
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <button
              className="icon-btn"
              aria-label={t('memo.addImage')}
              title={t('memo.addImageTitle')}
              onClick={() => fileRef.current?.click()}
              disabled={saving || !!partial}
            >
              <ImagePlus size={18} />
            </button>
            <button className="btn btn-primary memo-send" onClick={() => {
              inputRef.current?.focus();
              void save();
            }} disabled={saving || (!text.trim() && images.length === 0)}>
              {saving ? <span className="spinner spinner-xs" aria-hidden /> : <Send size={15} aria-hidden />}
              {saving ? t('common.saving') : t('common.save')}
            </button>
          </div>
        </div>
        {partial && (
          <div className="memo-result memo-error" role="alert">
            <span>{t('memo.partialUpload', { count: partial.failed.length, error: partial.error })}</span>
            <a className="link-btn" href={href(`/note/${partial.note.id}`)}>{t('memo.view')}</a>
            <button className="btn btn-small" disabled={saving} onClick={() => void saveWithImages(partial)}>{t('memo.retryUpload')}</button>
            <button className="link-btn" disabled={saving} onClick={() => {
              partial.failed.forEach(release);
              setPartial(null);
            }}>{t('memo.skipUpload')}</button>
          </div>
        )}
        {link && !images.length && (
          <div className="memo-link" role="status">
            <Link2 size={15} aria-hidden />
            <span className="memo-link-text">
              {t('memo.link.hint')}
            </span>
            <button className="btn btn-small" onClick={() => void saveAsLink()} disabled={saving}>
              {t('memo.link.save')}
            </button>
          </div>
        )}
        <p className="hint memo-hint hide-xs">
          {rich('memo.keyHint', {
            enter: <kbd className="kbd">{t('memo.key.enter')}</kbd>,
            shift: <kbd className="kbd">{t('memo.key.shift')}</kbd>,
          })}
        </p>
        <p className="hint memo-hint show-compact">{t('memo.touchHint')}</p>
        <div aria-live="polite">
          {result && (
            <p className={`memo-result memo-${result.tone}`} role={result.tone === 'error' ? 'alert' : undefined}>
              {result.tone === 'ok' ? <Check size={15} aria-hidden /> : result.tone === 'queued' ? <CloudOff size={15} aria-hidden /> : <AlertCircle size={15} aria-hidden />}
              {result.text}
              {result.note && (
                <a className="link-btn" href={href(`/note/${result.note.id}`)}>
                  {t('memo.view')}
                </a>
              )}
            </p>
          )}
        </div>

        {pending.length > 0 && (
          <section className="outbox" aria-label={t('memo.outbox.aria')}>
            <div className="outbox-head">
              <CloudOff size={16} aria-hidden />
              <strong>{t('memo.outbox.count', { count: pending.length })}</strong>
              <span className="muted">{outbox.syncing ? t('memo.outbox.uploading') : t('memo.outbox.stored')}</span>
              <button className="btn btn-small push" disabled={outbox.syncing} onClick={() => void flush()}>
                <RefreshCw size={14} aria-hidden className={outbox.syncing ? 'spin' : undefined} />
                {outbox.syncing ? t('memo.outbox.uploadingShort') : t('memo.outbox.retryNow')}
              </button>
            </div>
            <ul className="outbox-list">
              {pending.map((p) => (
                <li key={p.client_id}>
                  <span className="outbox-text">{p.payload.body_md}</span>
                  <span className="muted">{relTime(p.created_at)}</span>
                  {p.error && (
                    <span className="outbox-error">
                      <AlertCircle size={14} aria-hidden />
                      {t('memo.outbox.rejected', { error: p.error_status ? apiErrorFrom(p.error_status, { error: { code: p.error_code, message: p.error } }).message : p.error })}
                      <button className="btn btn-ghost btn-small" onClick={() => void retry(p.client_id)}>
                        {t('memo.outbox.retry')}
                      </button>
                      <button className="icon-btn icon-btn-sm" aria-label={t('memo.outbox.discard')} title={t('memo.outbox.discard')} onClick={() => void remove(p.client_id)}>
                        <Trash2 size={14} />
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="memo-recent">
          <h2 className="section-title">{t('memo.recent')}</h2>
          {!recent.items || recent.items.length === 0 ? (
            <ListState
              error={recent.error}
              onRetry={recent.reload}
              loading={!recent.items && !recent.error}
              empty={<EmptyState compact icon={<PenLine size={24} />} title={t('memo.recent.emptyTitle')} desc={t('memo.recent.emptyDesc')} />}
            />
          ) : (
            <ul className="note-list">
              {recent.items.map((n) => (
                <NoteRow key={n.id} note={n} to={`/note/${n.id}`} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
