import { useEffect, useState } from 'react';
import { ArrowUpCircle, Download, X } from 'lucide-react';
import { DOWNLOAD_PAGE, checkForUpdate, dismissUpdate, openDownloadPage, type UpdateInfo } from '../lib/update';

/** 原生壳里有新版本时出现；每个版本关闭一次后不再出现。浏览器里永远不渲染。 */
export function UpdateBanner() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);

  useEffect(() => {
    let alive = true;
    // 稍晚一点检查，不和首屏数据请求抢网络
    const t = window.setTimeout(() => {
      // 开发时可设 localStorage note.debugUpdate=1 预览横幅（生产构建里这段条件恒为假）
      if (import.meta.env.DEV && localStorage.getItem('note.debugUpdate')) {
        setInfo({ kind: 'android', current: '0.1.0', latest: '0.2.0', notes: ['文档树支持拖拽排序，外观可自定义'] });
        return;
      }
      void checkForUpdate().then((r) => alive && setInfo(r));
    }, 1500);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, []);

  if (!info) return null;
  const close = () => {
    dismissUpdate(info.latest);
    setInfo(null);
  };
  return (
    <aside className="update-banner" role="status" aria-label="新版本提示">
      <ArrowUpCircle size={18} aria-hidden className="update-ic" />
      <div className="update-banner-text">
        <strong>
          笔记 {info.latest} 可以更新了
        </strong>
        <span className="update-sub">
          当前 {info.current}
          {info.notes.length > 0 && `。${info.notes[0]}`}
        </span>
      </div>
      <a
        className="btn btn-primary btn-small"
        href={DOWNLOAD_PAGE}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (info.kind === 'tauri') {
            e.preventDefault();
            void openDownloadPage(info.kind);
          }
        }}
      >
        <Download size={16} aria-hidden />
        去下载
      </a>
      <button className="icon-btn icon-btn-sm" aria-label="关闭，这个版本不再提示" title="这个版本不再提示" onClick={close}>
        <X size={18} />
      </button>
    </aside>
  );
}
