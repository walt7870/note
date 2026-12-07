// Web 构建产物的静态文件服务：index.html 不缓存，带哈希的 assets 长缓存，其余短缓存。
import fs from 'node:fs';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function fileResponse(file: string, cacheControl: string, method: string): Response {
  const stat = fs.statSync(file);
  const headers = new Headers({
    'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': String(stat.size),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') return new Response(null, { status: 200, headers });
  return new Response(fs.readFileSync(file), { status: 200, headers });
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * 处理 BASE_PATH 下的静态请求。relPath 是去掉 BASE_PATH 后的路径（以 / 开头）。
 * 找不到文件且路径没有扩展名时回退到 index.html（前端路由）；返回 null 表示 404。
 */
export function serveWeb(webDist: string, relPath: string, method: string): Response | null {
  if (!fs.existsSync(path.join(webDist, 'index.html'))) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const root = path.resolve(webDist);
  const target = path.resolve(root, '.' + path.posix.normalize('/' + decoded));
  if (target !== root && !target.startsWith(root + path.sep)) return null;

  const index = path.join(root, 'index.html');
  if (target === root || target === index) return fileResponse(index, 'no-cache', method);
  if (isFile(target)) {
    const rel = path.relative(root, target).split(path.sep).join('/');
    const name = path.basename(target);
    let cache = 'public, max-age=3600';
    if (rel.startsWith('assets/')) cache = 'public, max-age=31536000, immutable';
    if (name === 'sw.js' || name.endsWith('.webmanifest') || name === 'manifest.json' || name.endsWith('.html')) cache = 'no-cache';
    return fileResponse(target, cache, method);
  }
  if (!path.extname(target)) return fileResponse(index, 'no-cache', method);
  return null;
}
