// 知识库图库：该库所有笔记里的图片，按上传时间倒序；点开全屏查看，可跳到所在笔记。
import { useCallback, useEffect, useState } from 'react';
import { Images } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { GalleryImage } from '../api/types';
import { thumbSrc } from '../lib/images';
import { href } from '../lib/router';
import { Lightbox } from './Gallery';
import { BackButton } from './NoteView';
import { EmptyState, ListState } from './Split';

export function SpaceGallery({ spaceId, spaceName, onBack }: { spaceId: string; spaceName: string; onBack: () => void }) {
  const [items, setItems] = useState<GalleryImage[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setItems(null);
    try {
      const r = await api.spaceImages(spaceId);
      setItems(r.items);
      setNext(r.next_cursor);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [spaceId]);
  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!next || more) return;
    setMore(true);
    try {
      const r = await api.spaceImages(spaceId, next);
      setItems((old) => [...(old ?? []), ...r.items]);
      setNext(r.next_cursor);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMore(false);
    }
  };

  return (
    <div className="note-view">
      <div className="doc-bar">
        <BackButton onBack={onBack} label={spaceName} />
        <h2 className="gallery-title">图库</h2>
        {items && <span className="muted num">{items.length}{next ? '+' : ''} 张</span>}
      </div>
      <div className="doc-scroll">
        <div className="gallery-wrap">
          {!items || items.length === 0 ? (
            <ListState
              error={error}
              onRetry={() => void load()}
              loading={!items && !error}
              empty={<EmptyState icon={<Images size={26} />} title="这个知识库里还没有图片" desc="在文档里插入图片，或把带图的收藏归入这里，图片会集中显示在图库。" />}
            />
          ) : (
            <>
              <ul className="gallery-grid">
                {items.map((a, i) => (
                  <li key={a.id}>
                    <button type="button" className="img-tile" onClick={() => setOpen(i)} aria-label={`查看图片，来自「${a.note_title || '无标题'}」`}>
                      <img src={thumbSrc(a)} alt="" loading="lazy" decoding="async" />
                    </button>
                  </li>
                ))}
              </ul>
              {error && (
                <p className="list-error-inline" role="alert">
                  {error}
                </p>
              )}
              {next && (
                <div className="gallery-more">
                  <button className="btn" onClick={() => void loadMore()} disabled={more}>
                    {more ? '加载中…' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {open !== null && items && (
        <Lightbox
          items={items}
          index={open}
          onClose={() => setOpen(null)}
          caption={(a) => {
            const g = a as GalleryImage;
            return (
              <a href={href(`/space/${spaceId}/${g.note_id}`)} onClick={() => setOpen(null)}>
                {g.note_title || '无标题'}
              </a>
            );
          }}
        />
      )}
    </div>
  );
}
