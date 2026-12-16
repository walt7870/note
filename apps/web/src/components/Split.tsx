import type { ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { t } from '../i18n';

/** 列表 + 详情。宽屏并排；窄屏只显示其一，有详情时显示详情。 */
export function Split({ list, detail, hasDetail, empty, wide }: { list: ReactNode; detail: ReactNode; hasDetail: boolean; empty?: ReactNode; wide?: boolean }) {
  return (
    <div className={`split ${hasDetail ? 'has-detail' : ''} ${wide ? 'split-wide' : ''}`}>
      <section className="split-list">{list}</section>
      <section className="split-detail">{hasDetail ? detail : <div className="detail-empty">{empty ?? <p className="muted">{t('shell.split.empty')}</p>}</div>}</section>
    </div>
  );
}

export function PaneHeader({ title, children, sub }: { title: ReactNode; children?: ReactNode; sub?: ReactNode }) {
  return (
    <header className="pane-head">
      <div className="pane-head-row">
        <div className="pane-head-main">
          <h1 className="pane-title">{title}</h1>
          {sub && <p className="pane-sub">{sub}</p>}
        </div>
        {children && <div className="pane-head-actions">{children}</div>}
      </div>
    </header>
  );
}

/** 空状态：图标块、一句标题、一句说明、主操作。 */
export function EmptyState({ icon, title, desc, children, compact }: { icon?: ReactNode; title: ReactNode; desc?: ReactNode; children?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty-state ${compact ? 'empty-compact' : ''}`}>
      {icon && <span className="empty-ic">{icon}</span>}
      <p className="empty-t">{title}</p>
      {desc && <p className="empty-d">{desc}</p>}
      {children && <div className="empty-actions">{children}</div>}
    </div>
  );
}

/** 列表加载骨架：形状接近真实行，避免加载完成时跳动。 */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="list-skeleton" aria-busy="true" aria-label={t('common.loading')}>
      {Array.from({ length: rows }, (_, i) => (
        <div className="sk-row" key={i}>
          <span className="skeleton sk-icon" />
          <span className="sk-main">
            <span className="skeleton sk-title" style={{ width: `${88 - ((i * 17) % 35)}%` }} />
            <span className="skeleton sk-meta" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function ListState({ error, onRetry, loading, empty }: { error?: string | null; onRetry?: () => void; loading?: boolean; empty?: ReactNode }) {
  if (error)
    return (
      <div className="list-error" role="alert">
        <AlertCircle size={18} aria-hidden />
        <div>
          <p className="list-error-t">{t('common.loadFailed')}</p>
          <p className="muted">{error}</p>
        </div>
        {onRetry && (
          <button className="btn btn-small" onClick={onRetry}>
            <RefreshCw size={14} aria-hidden />
            {t('common.retry')}
          </button>
        )}
      </div>
    );
  if (loading) return <ListSkeleton />;
  return <>{empty}</>;
}
