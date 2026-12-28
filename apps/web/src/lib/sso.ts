import type { User } from '../api/types';
import { defaultBaseUrl, saveSession } from './settings';

const COOKIE = 'note_sso';

/**
 * 统一账号登录落地：服务端 /auth/sso 验证后把会话令牌放进一个 2 分钟有效的 note_sso cookie 并跳回网页。
 * 这里在界面渲染前取走它、写入本机会话，并立刻删除 cookie；解析失败也照样删除，当作没有登录。
 * 普通邮箱登录不涉及 cookie，行为不变。
 */
export function consumeSsoHandoff() {
  const m = document.cookie.split('; ').find((c) => c.startsWith(`${COOKIE}=`));
  if (!m) return;
  const path = new URL('./', window.location.href).pathname;
  document.cookie = `${COOKIE}=; Path=${path}; Max-Age=0; SameSite=Lax`;
  restoreSession(m.slice(COOKIE.length + 1));
}

export function restoreSession(payload: string) {
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as {
      token?: string;
      scopes?: string;
      user?: User;
    };
    if (typeof p.token === 'string' && p.token) {
      saveSession(defaultBaseUrl().replace(/\/+$/, ''), p.token, p.scopes ?? '', p.user);
      return true;
    }
  } catch {
    /* 载荷损坏：忽略，回到登录页 */
  }
  return false;
}
