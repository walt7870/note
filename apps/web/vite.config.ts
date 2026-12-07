import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { mockApi } from './dev/mock/plugin.ts';
import { buildCss, resolveTheme } from '../../packages/theme/src/index.ts';

const themeSrc = fileURLToPath(new URL('../../packages/theme/src/index.ts', import.meta.url));
const themeDir = fileURLToPath(new URL('../../packages/theme/', import.meta.url));
const release = JSON.parse(readFileSync(new URL('../../release.json', import.meta.url), 'utf8')) as { version: string };

/**
 * `virtual:theme-default.css`：默认主题（crisp）的静态变量，打进首屏样式表，
 * 首次访问没有缓存、脚本还没执行时也有完整的样式。与 packages/theme/dist/theme-crisp.css 同源。
 */
function themeDefault(): Plugin {
  const id = 'virtual:theme-default.css';
  return {
    name: 'note-theme-default',
    resolveId: (s) => (s === id ? '\0' + id : null),
    load: (s) => (s === '\0' + id ? buildCss(resolveTheme()) : null),
  };
}

// 同一份 dist 既部署在 https://www.niuwancheng.cn/note/ 下，也放进 Capacitor，所以用相对 base。
// 开发时默认挂载 dev/mock 下的模拟接口；设置 NOTE_API_PROXY=http://127.0.0.1:端口/note/api/v1 时改为代理到真实服务。
export default defineConfig(({ command }) => {
  const proxyTarget = process.env.NOTE_API_PROXY;
  return {
    base: './',
    plugins: [react(), themeDefault(), command === 'serve' && !proxyTarget ? mockApi() : null],
    resolve: { alias: { '@note/theme': themeSrc } },
    define: { __APP_VERSION__: JSON.stringify(release.version) },
    server: {
      host: '127.0.0.1',
      port: 5173,
      fs: { allow: ['.', themeDir] },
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
