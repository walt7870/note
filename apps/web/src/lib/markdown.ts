import DOMPurify from 'dompurify';
import { Marked } from 'marked';

// 独立实例：编辑器的 markdown 扩展会在全局 marked 上注册自定义 token，不能共用。
const md = new Marked({ gfm: true, async: false });

/** 编辑器之外渲染 Markdown：先转 HTML，再用 DOMPurify 净化。 */
export function renderMarkdownSafe(src: string): string {
  const html = md.parse(src) as string;
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'button', 'iframe', 'textarea', 'select'],
    FORBID_ATTR: ['style'],
  });
  // 外链统一新窗口打开，图片不带来源页。
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  tpl.content.querySelectorAll('a[href]').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer nofollow');
  });
  tpl.content.querySelectorAll('img').forEach((img) => {
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.setAttribute('loading', 'lazy');
  });
  return tpl.innerHTML;
}

/** 搜索片段只保留 <mark>，其余一律作为文本。 */
export function sanitizeSnippet(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: ['mark'], ALLOWED_ATTR: [] });
}
