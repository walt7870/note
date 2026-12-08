// 附件地址带短期签名（?exp=&sig=，7 天有效，每次读取笔记重新签名）。
// 正文里只保存不带签名的稳定地址；装入编辑器或渲染时，再换成本次读到的带签名地址。
import { resolveAssetUrl } from '../api/client';
import type { Attachment } from '../api/types';

const RE = /((?:https?:\/\/[^\s)"'<>]*?)?[^\s()"'<>]*?attachments\/)([0-9A-Za-z]{10,40})(\?[^\s)"'<>]*)?/g;

/** 正文 → 显示：按附件 id 替换成新签名地址。 */
export function toDisplay(md: string, atts: Map<string, string>): string {
  return md.replace(RE, (whole, _prefix, id: string) => {
    const fresh = atts.get(id);
    return fresh ? resolveAssetUrl(fresh) : whole;
  });
}

/** 显示 → 正文：去掉签名参数和来源，只留路径。 */
export function toStored(md: string, atts: Map<string, string>): string {
  return md.replace(RE, (whole, _prefix, id: string) => {
    const fresh = atts.get(id);
    if (!fresh) return whole;
    const u = new URL(resolveAssetUrl(fresh));
    return u.pathname;
  });
}

/** 正文里显示的地址：有预览图（长边 1600）时用预览图，省流量；点开大图再看完整图。 */
export function displayUrl(a: Attachment): string {
  return a.preview_url || a.url;
}

export function attachmentMap(list: Attachment[]): Map<string, string> {
  return new Map(list.map((a) => [a.id, displayUrl(a)]));
}

/** 正文里引用了哪些附件（按 id）。 */
export function referencedIds(md: string): Set<string> {
  return new Set([...md.matchAll(RE)].map((m) => m[2]));
}
