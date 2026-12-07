// 分享接收：从分享文本中提取链接、按域名识别来源 app、推导标题。
import type { App } from './types.ts';
import { collapseSpaces, truncate } from './text.ts';

// 链接在空白、引号、尖括号和常见中文标点处结束
const URL_RE = /https?:\/\/[^\s<>"'`，。！？、；：（）【】「」『』《》“”‘’　]+/i;
const TRAILING = /[.,;:!?)\]}>'"]+$/;

export function extractFirstUrl(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = text.match(URL_RE);
  if (!m) return null;
  let url = m[0].replace(TRAILING, '');
  // 括号成对出现时保留结尾的右括号（例如维基百科链接）
  if (m[0].length > url.length && m[0][url.length] === ')' && url.includes('(')) url += ')';
  try {
    return new URL(url).toString();
  } catch {
    return null;
  }
}

const DOMAIN_APPS: [string, App][] = [
  ['mp.weixin.qq.com', 'wechat'],
  ['xhslink.com', 'xhs'],
  ['xiaohongshu.com', 'xhs'],
  ['b23.tv', 'bilibili'],
  ['bilibili.com', 'bilibili'],
  ['zhihu.com', 'zhihu'],
  ['douyin.com', 'douyin'],
  ['weibo.com', 'weibo'],
  ['weibo.cn', 'weibo'],
];

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

/** 按域名识别来源 app；无链接为 manual，未知域名为 web。 */
export function detectApp(url: string | null): App {
  if (!url) return 'manual';
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'web';
  }
  for (const [domain, app] of DOMAIN_APPS) if (hostMatches(host, domain)) return app;
  return 'web';
}

// 各 app 分享文案里常见的套话，推导标题时去掉
const BOILERPLATE = [
  /复制本条信息.*$/s,
  /复制后打开.*$/s,
  /打开【?[^】\s]*】?\s*App\s*查看.*$/is,
  /发布了一篇小红书笔记，快来看吧！?/g,
  /😆\s*\w{6,}\s*😆/g,
  /【哔哩哔哩】|【小红书】|【知乎】|【微博】/g,
];

/** 从分享文本推导标题：优先 subject，否则去掉链接和套话后的文本，最多 60 字。 */
export function deriveShareTitle(subject: string | null | undefined, text: string | null | undefined, url: string | null): string {
  const sub = collapseSpaces(subject ?? '');
  if (sub && sub !== url) return truncate(sub, 60);
  let t = text ?? '';
  t = t.replace(new RegExp(URL_RE.source, 'gi'), ' ');
  for (const re of BOILERPLATE) t = t.replace(re, ' ');
  t = collapseSpaces(t).replace(/^[\s,，:：\-—|]+|[\s,，:：\-—|]+$/g, '');
  const wrapped = t.match(/^【([^【】]+)】$/);
  if (wrapped) t = wrapped[1].trim();
  if (t) return truncate(t, 60);
  if (url) {
    try {
      const u = new URL(url);
      return truncate(u.hostname + (u.pathname === '/' ? '' : u.pathname), 60);
    } catch {
      return truncate(url, 60);
    }
  }
  return '';
}
