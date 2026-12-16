import { Component, type ReactNode } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';
import { t } from '../i18n';

/** 渲染出错时保留可恢复的界面，而不是整页空白。未保存的编辑在出错前已按自动保存提交。 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error(err);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="empty-state error-page" role="alert">
        <span className="empty-ic">
          <TriangleAlert size={26} aria-hidden />
        </span>
        <p className="empty-t">{t('shell.error.title')}</p>
        <p className="empty-d">{t('shell.error.desc')}</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            <RotateCw size={15} aria-hidden />
            {t('shell.error.reload')}
          </button>
        </div>
      </div>
    );
  }
}
