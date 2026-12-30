import { execFileSync } from 'node:child_process';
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

/**
 * 界面版本：构建时间（毫秒，用于比较新旧）+ git 短哈希。写进 dist/build-info.json 供安卓壳读取内置版本，
 * 也注入为 __BUILD_ID__ / __BUILD_AT__ 供界面显示和上报「启动成功」。
 */
const builtAt = Date.now();
let gitSha = 'nogit';
try {
  gitSha = execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  /* 不在 git 仓库里构建时忽略 */
}
const buildId = `${builtAt}-${gitSha}`;
/**
 * 这份界面需要的安卓壳原生能力版本（对应 AppUpdatePlugin.SHELL_API）。界面开始依赖新的原生插件或接口时调高，
 * 旧壳就不会下载这份界面包，而是提示安装新 APK。
 */
const MIN_SHELL_API = 5; // 快传扫码需要 APK 声明相机权限。
function buildInfo(): Plugin {
  return {
    name: 'note-build-info',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'build-info.json', source: JSON.stringify({ id: buildId, built_at: builtAt, version: release.version, min_shell_api: MIN_SHELL_API, min_desktop_api: 1 }) });
    },
  };
}

// 同一份 dist 既部署在 https://www.niuwancheng.cn/note/ 下，也放进 Capacitor，所以用相对 base。
// 开发时默认挂载 dev/mock 下的模拟接口；设置 NOTE_API_PROXY=http://127.0.0.1:端口/note/api/v1 时改为代理到真实服务。
export default defineConfig(({ command }) => {
  const proxyTarget = process.env.NOTE_API_PROXY;
  return {
    base: './',
    plugins: [react(), themeDefault(), buildInfo(), command === 'serve' && !proxyTarget ? mockApi() : null],
    resolve: { alias: { '@note/theme': themeSrc } },
    define: { __APP_VERSION__: JSON.stringify(release.version), __BUILD_ID__: JSON.stringify(buildId), __BUILD_AT__: String(builtAt) },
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
