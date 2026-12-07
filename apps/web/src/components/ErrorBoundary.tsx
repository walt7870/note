import { Component, type ReactNode } from 'react';
import { RotateCw, TriangleAlert } from 'lucide-react';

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
        <p className="empty-t">页面出了点问题</p>
        <p className="empty-d">重新加载后可以继续使用，已自动保存的内容不会丢失。</p>
        <div className="empty-actions">
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            <RotateCw size={15} aria-hidden />
            重新加载
          </button>
        </div>
      </div>
    );
  }
}
