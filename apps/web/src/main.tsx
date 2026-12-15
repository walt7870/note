import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import 'virtual:theme-default.css';
import './styles.css';
import { consumeSsoHandoff } from './lib/sso';

// 统一账号登录回跳：先取走会话再渲染，App 首屏就是已登录状态
consumeSsoHandoff();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
