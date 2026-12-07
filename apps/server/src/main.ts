// 服务入口：读取配置、打开数据库、启动 HTTP 服务。
import path from 'node:path';
import { serve } from '@hono/node-server';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { createApp } from './app.ts';

const config = loadConfig();
const db = openDb(path.join(config.dataDir, 'note.db'));
const { app, enricher } = createApp({ db, config });
enricher.resumePending();

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(
    `[note-server] v${config.version} 监听 http://${info.address}:${info.port}${config.basePath}/  数据目录 ${config.dataDir}` +
      (config.passwordHash ? '' : '（未配置 NOTE_PASSWORD_HASH，Web 登录不可用）'),
  );
});

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`[note-server] 收到 ${signal}，正在退出`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => {
    try {
      db.close();
    } catch {
      // 已关闭
    }
    process.exit(0);
  }, 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
