import type { CapacitorConfig } from '@capacitor/cli';

// 正式资源来自 apps/web 的构建产物（Vite base 为 ./，hash 路由）。
// apps/web 尚未构建时，可用 CAP_WEB_DIR=placeholder-www 指向本目录下的占位页做构建验证。
const webDir = process.env.CAP_WEB_DIR || '../web/dist';

const config: CapacitorConfig = {
  appId: 'cn.niuwancheng.note',
  appName: '笔记',
  webDir,
  server: {
    // WebView 内页面来源为 https://localhost，与线上 HTTPS 接口同为安全上下文
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    // 未设置 webContentsDebuggingEnabled：debug 包可用 chrome://inspect 调试 WebView，release 包自动关闭
  },
  plugins: {
    // Capacitor 内置的系统栏插件：edge-to-edge 下把安全区注入为 CSS 变量
    SystemBars: {
      insetsHandling: 'css',
      // Web 页 viewport 应带 viewport-fit=cover；提前告知可避免首屏跳动
      initialViewportFitValueHint: 'cover',
      // 状态栏图标颜色跟随系统深浅色
      style: 'DEFAULT',
    },
  },
};

export default config;
