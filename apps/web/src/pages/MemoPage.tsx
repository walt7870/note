import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, CloudOff, ImagePlus, Link2, PenLine, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { api, ApiError, errorMessage, NetworkError } from '../api/client';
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

interface Picked {
  key: string;
  file: File;
  url: string;
}

/** 一条速记最多带几张图（与服务端每条笔记 50 张的上限留出余量） */
const MAX_MEMO_IMAGES = 20;

export function MemoPage() {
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
  const [partial, setPartial] = useState<{ note: Note; failed: Picked[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  const addFiles = (files: File[]) => {
    const errors: string[] = [];
    const ok: Picked[] = [];
    for (const f of files) {
      const bad = checkImage(f);
      if (bad) errors.push(bad);
      else ok.push({ key: uuid(), file: f, url: URL.createObjectURL(f) });
    }
    setImages((old) => {
      const room = MAX_MEMO_IMAGES - old.length;
      if (ok.length > room) errors.push(`一条速记最多 ${MAX_MEMO_IMAGES} 张图片，多出的 ${ok.length - room} 张没有添加`);
      ok.slice(Math.max(room, 0)).forEach((p) => URL.revokeObjectURL(p.url));
      return [...old, ...ok.slice(0, Math.max(room, 0))];
    });
    setResult(errors.length ? { tone: 'error', text: errors.join('；') } : null);
  };
  const dropImage = (key: string) =>
    setImages((old) => {
      old.filter((p) => p.key === key).forEach((p) => URL.revokeObjectURL(p.url));
      return old.filter((p) => p.key !== key);
    });
  useEffect(() => () => images.forEach((p) => URL.revokeObjectURL(p.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 把图片逐张传到这条速记；返回没传上去的和第一条错误。 */
  const uploadAll = async (note: Note, list: Picked[]) => {
    const failed: Picked[] = [];
    let firstError: unknown = null;
    for (const p of list) {
      try {
        await api.upload(p.file, p.file.name || 'image', note.id);
      } catch (e) {
        failed.push(p);
        firstError ??= e;
      }
    }
    return { failed, firstError };
  };

  /** 带图的速记：需要联网。先建速记再传图；部分失败时保留失败的图，可重试。 */
  const saveWithImages = async () => {
    if (saving) return;
    setSaving(true);
    setResult(null);
    try {
      let note = partial?.note ?? null;
      let list = partial ? partial.failed : images;
      if (!note) {
        const body = text.trim();
        const created = await api.createNote({
          kind: 'memo',
          body_md: body,
          ...(body ? {} : { title: `${images.length} 张图片` }),
          tags,
          status: 'inbox',
          source: { app: 'manual', device: deviceName() },
          client_id: uuid(),
        });
        note = created.data;
        list = images;
        setText('');
      }
      const { failed, firstError } = await uploadAll(note, list);
      bumpNotes();
      if (failed.length) {
        setPartial({ note, failed });
        setImages(failed);
        setResult({
          tone: 'error',
          text: `速记已保存，但有 ${failed.length} 张图片没传上去：${errorMessage(firstError)}。图片还在下面，可以再点「保存」补传。`,
          note,
        });
      } else {
        images.forEach((p) => URL.revokeObjectURL(p.url));
        setImages([]);
        setPartial(null);
        setResult({ tone: 'ok', text: '已保存到收件箱', note });
      }
    } catch (e) {
      setResult({
        tone: 'error',
        text:
          e instanceof NetworkError
            ? '暂时连不上服务器，带图片的速记需要联网。内容和图片仍在这里，可以稍后再存。'
            : `保存失败：${errorMessage(e)}。内容和图片仍在这里。`,
      });
    } finally {
      setSaving(false);
    }
  };
  const recent = useNoteList({ kind: 'memo', limit: 20 });

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const autoSize = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  };

  const save = async () => {
    if (images.length || partial) return saveWithImages();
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
      await api.createNote({ ...payload, client_id });
      setText('');
      setResult({ tone: 'ok', text: '已保存到收件箱' });
      bumpNotes();
    } catch (e) {
      if (e instanceof NetworkError || (e instanceof ApiError && e.status >= 500)) {
        // 没到达服务端：进入待发送队列，联网后带同一个 client_id 补传，不会重复。
        await enqueue({ client_id, payload, created_at: new Date().toISOString() });
        setText('');
        setResult({ tone: 'queued', text: '暂时连不上服务器，已存到本机，联网后自动上传' });
      } else {
        setResult({ tone: 'error', text: `保存失败：${errorMessage(e)}。内容仍在输入框里。` });
      }
    } finally {
      setSaving(false);
      requestAnimationFrame(() => {
        autoSize();
        inputRef.current?.focus();
      });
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
      setText('');
      setLinkTry(null);
      setResult({ tone: 'ok', text: '已存为链接收藏，正在获取标题和封面', note });
      bumpNotes();
    } catch (e) {
      const err = e instanceof LinkSaveError ? e : null;
      if (err?.created) setLinkTry({ ...attempt, created: err.created });
      const cause = err ? err.reason : e;
      const offline = cause instanceof NetworkError;
      setResult({
        tone: 'error',
        text: err?.created
          ? `链接已保存，但标签没写上：${errorMessage(cause)}。可以再点一次「存为链接收藏」补上。`
          : offline
            ? '暂时连不上服务器，链接收藏需要联网。内容仍在输入框里，可以稍后再存，或按「保存」先存为速记。'
            : `存为链接收藏失败：${errorMessage(cause)}。内容仍在输入框里。`,
      });
    } finally {
      setSaving(false);
    }
  };

  const pending = outbox.items;

  return (
    <div className="single-page">
      <div className="page-wrap memo-wrap">
        <PaneHeader title="速记" sub="记下的内容先进收件箱，稍后再整理。" />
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
            速记内容
          </label>
          <textarea
            id="memo-input"
            ref={inputRef}
            className="memo-input"
            placeholder="想到什么，记下来…"
            value={text}
            rows={3}
            enterKeyHint="send"
            readOnly={!!partial}
            onChange={(e) => {
              setText(e.target.value);
              autoSize();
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
            <ul className="memo-images" aria-label="配图">
              {images.map((p) => (
                <li key={p.key}>
                  <img src={p.url} alt={p.file.name} />
                  {!partial && (
                    <button className="memo-image-x" aria-label={`移除 ${p.file.name}`} title="移除" onClick={() => dropImage(p.key)} disabled={saving}>
                      <X size={13} />
                    </button>
                  )}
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
              aria-label="添加图片"
              title="添加图片（也可以直接粘贴或拖进来）"
              onClick={() => fileRef.current?.click()}
              disabled={saving || !!partial}
            >
              <ImagePlus size={18} />
            </button>
            <button className="btn btn-primary memo-send" onClick={() => void save()} disabled={!text.trim() && images.length === 0} aria-disabled={saving}>
              {saving ? <span className="spinner spinner-xs" aria-hidden /> : <Send size={15} aria-hidden />}
              {saving ? '保存中…' : partial ? '补传图片' : '保存'}
            </button>
          </div>
        </div>
        {link && (
          <div className="memo-link" role="status">
            <Link2 size={15} aria-hidden />
            <span className="memo-link-text">
              内容里有链接。存为链接收藏，会自动获取标题、摘要和封面。
            </span>
            <button className="btn btn-small" onClick={() => void saveAsLink()} disabled={saving}>
              存为链接收藏
            </button>
          </div>
        )}
        <p className="hint memo-hint">
          <kbd className="kbd">回车</kbd> 保存，<kbd className="kbd">Shift</kbd> + <kbd className="kbd">回车</kbd> 换行。可以直接粘贴截图。标签会保留给下一条。
        </p>
        <div aria-live="polite">
          {result && (
            <p className={`memo-result memo-${result.tone}`} role={result.tone === 'error' ? 'alert' : undefined}>
              {result.tone === 'ok' ? <Check size={15} aria-hidden /> : result.tone === 'queued' ? <CloudOff size={15} aria-hidden /> : <AlertCircle size={15} aria-hidden />}
              {result.text}
              {result.note && (
                <a className="link-btn" href={href(`/note/${result.note.id}`)}>
                  查看
                </a>
              )}
              {partial && (
                <button
                  className="link-btn"
                  onClick={() => {
                    images.forEach((p) => URL.revokeObjectURL(p.url));
                    setImages([]);
                    setPartial(null);
                    setResult(null);
                  }}
                >
                  不传了
                </button>
              )}
            </p>
          )}
        </div>

        {pending.length > 0 && (
          <section className="outbox" aria-label="待同步">
            <div className="outbox-head">
              <CloudOff size={16} aria-hidden />
              <strong>待同步 {pending.length} 条</strong>
              <span className="muted">{outbox.syncing ? '正在上传…' : '已存在本机，联网后自动上传'}</span>
              <button className="btn btn-small push" disabled={outbox.syncing} onClick={() => void flush()}>
                <RefreshCw size={14} aria-hidden className={outbox.syncing ? 'spin' : undefined} />
                {outbox.syncing ? '上传中' : '立即重试'}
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
                      服务器拒绝：{p.error}
                      <button className="btn btn-ghost btn-small" onClick={() => void retry(p.client_id)}>
                        再试
                      </button>
                      <button className="icon-btn icon-btn-sm" aria-label="丢弃这条" title="丢弃这条" onClick={() => void remove(p.client_id)}>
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
          <h2 className="section-title">最近的速记</h2>
          {!recent.items || recent.items.length === 0 ? (
            <ListState
              error={recent.error}
              onRetry={recent.reload}
              loading={!recent.items && !recent.error}
              empty={<EmptyState compact icon={<PenLine size={24} />} title="还没有速记" desc="在上面的输入框里写下第一条。" />}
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
