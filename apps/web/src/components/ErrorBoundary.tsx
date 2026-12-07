import { Component, type ReactNode } from 'react';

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
      <div className="pane-state">
        <p className="state-title">页面出了点问题</p>
        <p className="muted">重新加载后可以继续使用。</p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </div>
    );
  }
}
