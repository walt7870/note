import type { ReactNode } from 'react';

/** 列表 + 详情。宽屏并排；窄屏只显示其一，有详情时显示详情。 */
export function Split({ list, detail, hasDetail, empty }: { list: ReactNode; detail: ReactNode; hasDetail: boolean; empty?: ReactNode }) {
  return (
    <div className={`split ${hasDetail ? 'has-detail' : ''}`}>
      <section className="split-list">{list}</section>
      <section className="split-detail">{hasDetail ? detail : <div className="pane-state pane-empty">{empty ?? '选择左侧一条笔记查看'}</div>}</section>
    </div>
  );
}

export function PaneHeader({ title, children, sub }: { title: ReactNode; children?: ReactNode; sub?: ReactNode }) {
  return (
    <header className="pane-head">
      <div className="pane-head-main">
        <h1 className="pane-title">{title}</h1>
        {sub && <div className="pane-sub">{sub}</div>}
      </div>
      {children && <div className="pane-head-actions">{children}</div>}
    </header>
  );
}

export function ListState({ error, onRetry, loading, empty }: { error?: string | null; onRetry?: () => void; loading?: boolean; empty?: ReactNode }) {
  if (error)
    return (
      <div className="list-state" role="alert">
        <p>加载失败：{error}</p>
        {onRetry && (
          <button className="btn btn-small" onClick={onRetry}>
            重试
          </button>
        )}
      </div>
    );
  if (loading)
    return (
      <div className="list-state" aria-busy="true">
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
      </div>
    );
  return <div className="list-state">{empty}</div>;
}
