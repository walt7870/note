import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { mockApi } from './dev/mock/plugin.ts';

// 同一份 dist 既部署在 https://www.niuwancheng.cn/note/ 下，也放进 Capacitor，所以用相对 base。
// 开发时默认挂载 dev/mock 下的模拟接口；设置 NOTE_API_PROXY=http://127.0.0.1:端口/note/api/v1 时改为代理到真实服务。
export default defineConfig(({ command }) => {
  const proxyTarget = process.env.NOTE_API_PROXY;
  return {
    base: './',
    plugins: [react(), command === 'serve' && !proxyTarget ? mockApi() : null],
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: proxyTarget
        ? { '/api/v1': { target: proxyTarget, changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/v1/, '') } }
        : undefined,
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
  };
});
