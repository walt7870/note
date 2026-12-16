// 图片展示：笔记里的图片网格、全屏查看（键盘左右、手机左右滑）、列表里的缩略图。
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, ImageOff, Loader2, X } from 'lucide-react';
import { errorMessage, resolveAssetUrl } from '../api/client';
import type { Attachment, ListImage } from '../api/types';
import { fmtBytes, t } from '../i18n';
import { canDownloadOriginal, downloadOriginal, fullSrc, isReady, previewSrc, thumbSrc } from '../lib/images';

/** 原图下载按钮：失败时在按钮旁显示原因。 */
function OriginalButton({ a, className }: { a: Attachment; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!canDownloadOriginal()) return null;
  return (
    <>
      <button
        type="button"
        className={className ?? 'btn btn-small'}
        disabled={busy}
        onClick={async (e) => {
          e.stopPropagation();
          setBusy(true);
          setErr(null);
          try {
            await downloadOriginal(a);
          } catch (x) {
            setErr(errorMessage(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 size={14} className="spin" aria-hidden /> : <Download size={14} aria-hidden />}
        {busy ? t('image.downloading') : t('image.downloadOriginal')}
      </button>
      {err && (
        <span className="img-err" role="alert">
          {err}
        </span>
      )}
    </>
  );
}

function Tile({ a, big, onOpen }: { a: Attachment; big?: boolean; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  if (a.state === 'pending') {
    return (
      <div className="img-tile img-tile-note" title={a.name}>
        <Loader2 size={18} className="spin" aria-hidden />
        <span>{t('image.processing')}</span>
      </div>
    );
  }
  if (!isReady(a) || broken) {
    return (
      <div className="img-tile img-tile-note" title={a.name}>
        <ImageOff size={18} aria-hidden />
        <span>{broken ? t('image.loadFailed') : t('image.noPreview')}</span>
        <span className="img-tile-name">{a.name}</span>
        {!broken && <OriginalButton a={a} className="link-btn" />}
      </div>
    );
  }
  const ratio = a.width && a.height ? `${a.width} / ${a.height}` : undefined;
  return (
    <button type="button" className="img-tile" onClick={onOpen} aria-label={t('image.view', { name: a.name })} style={big && ratio ? { aspectRatio: ratio } : undefined}>
      <img src={big ? previewSrc(a) : thumbSrc(a)} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
    </button>
  );
}

/** 笔记里的图片：1 张按原比例大图，2 张并排，3 张以上三列方格。 */
export function ImageGrid({ items }: { items: Attachment[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const viewable = items.filter(isReady);
  if (items.length === 0) return null;
  const layout = items.length === 1 ? 'one' : items.length === 2 ? 'two' : 'many';
  return (
    <>
      <div className={`img-grid img-grid-${layout}`}>
        {items.map((a) => (
          <Tile key={a.id} a={a} big={layout === 'one'} onOpen={() => setOpen(viewable.findIndex((v) => v.id === a.id))} />
        ))}
      </div>
      {open !== null && open >= 0 && <Lightbox items={viewable} index={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** 全屏查看：Esc 关闭，左右键或左右滑切换；显示预览图，可在新窗口打开完整图或下载原图。 */
export function Lightbox({
  items,
  index,
  onClose,
  caption,
}: {
  items: Attachment[];
  index: number;
  onClose: () => void;
  caption?: (a: Attachment) => React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [i, setI] = useState(index);
  const [loaded, setLoaded] = useState(false);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const a = items[i];
  const go = (d: number) => {
    if (items.length < 2) return;
    setLoaded(false);
    setI((x) => (x + d + items.length) % items.length);
  };

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => {
      if (d?.open) d.close();
    };
  }, []);
  // 预先加载前后两张
  useEffect(() => {
    for (const d of [-1, 1]) {
      const n = items[(i + d + items.length) % items.length];
      if (n && n !== a) new Image().src = previewSrc(n);
    }
  }, [i, items, a]);
  if (!a) return null;

  return (
    <dialog
      ref={ref}
      className="lightbox"
      aria-label={t('image.lightboxLabel', { index: i + 1, total: items.length })}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(-1);
        else if (e.key === 'ArrowRight') go(1);
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('lightbox-stage')) onClose();
      }}
    >
      <div className="lightbox-bar">
        <span className="lightbox-count num">
          {i + 1} / {items.length}
        </span>
        <span className="lightbox-name" title={a.name}>
          {caption ? caption(a) : a.name}
        </span>
        <span className="lightbox-meta">
          {a.width && a.height ? `${a.width}×${a.height} · ` : ''}
          {fmtBytes(a.size)}
        </span>
        <a className="icon-btn" href={fullSrc(a)} target="_blank" rel="noopener noreferrer" aria-label={t('image.openFull')} title={t('image.openFull')}>
          <ExternalLink size={18} />
        </a>
        {canDownloadOriginal() && <OriginalIcon a={a} />}
        <button className="icon-btn" aria-label={t('common.close')} title={t('image.closeEsc')} onClick={onClose} autoFocus>
          <X size={20} />
        </button>
      </div>
      <div
        className="lightbox-stage"
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse') swipe.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={(e) => {
          const s = swipe.current;
          swipe.current = null;
          if (!s) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - s.y) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        {!loaded && <Loader2 size={28} className="spin lightbox-spin" aria-hidden />}
        <img
          key={a.id}
          src={previewSrc(a)}
          alt={a.name}
          className={loaded ? 'is-loaded' : ''}
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(true)}
          draggable={false}
        />
      </div>
      {items.length > 1 && (
        <>
          <button className="lightbox-nav lightbox-prev" aria-label={t('image.prev')} onClick={() => go(-1)}>
            <ChevronLeft size={26} />
          </button>
          <button className="lightbox-nav lightbox-next" aria-label={t('image.next')} onClick={() => go(1)}>
            <ChevronRight size={26} />
          </button>
        </>
      )}
    </dialog>
  );
}

function OriginalIcon({ a }: { a: Attachment }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <button
      className="icon-btn"
      aria-label={err ? t('image.downloadOriginalFailed', { error: err }) : t('image.downloadOriginal')}
      title={err ? t('image.downloadOriginalFailed', { error: err }) : t('image.downloadOriginal')}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        setErr(null);
        try {
          await downloadOriginal(a);
        } catch (x) {
          setErr(errorMessage(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 size={18} className="spin" /> : <Download size={18} className={err ? 'text-danger' : undefined} />}
    </button>
  );
}

/** 列表行里的缩略图：最多 3 张，超出显示 +N。 */
export function ListThumbs({ images, count }: { images?: ListImage[]; count?: number }) {
  if (!images || images.length === 0) return null;
  const more = (count ?? images.length) - images.length;
  return (
    <span className="row-thumbs" aria-label={t('image.count', { count: count ?? images.length })}>
      {images.map((m, k) => (
        <span key={m.id} className="row-thumb">
          <img src={resolveAssetUrl(m.thumb_url)} alt="" loading="lazy" decoding="async" />
          {k === images.length - 1 && more > 0 && <span className="row-thumb-more num">+{more}</span>}
        </span>
      ))}
    </span>
  );
}
