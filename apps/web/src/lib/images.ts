// 图片：上传前检查、原图下载、大小显示。
import { ApiError, buildUrl, NetworkError, resolveAssetUrl } from '../api/client';
import type { Attachment } from '../api/types';
import { getToken } from './settings';
import { shellKind } from './update';

/** 与服务端一致：单张最大 20 MB */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp)$/i;

/** 上传前的检查，返回错误说明；没问题返回 null。 */
export function checkImage(file: File): string | null {
  if (!(file.type.startsWith('image/') || IMAGE_EXT.test(file.name))) {
    return `「${file.name}」不是图片，只能添加 JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP`;
  }
  if (file.size > MAX_IMAGE_BYTES) return `「${file.name}」有 ${formatBytes(file.size)}，单张图片最大 20 MB`;
  if (file.size === 0) return `「${file.name}」是空文件`;
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export const isReady = (a: Pick<Attachment, 'state'>) => (a.state ?? 'ready') === 'ready';

/** 显示用地址：缩略图、预览图、完整图（旧接口没有这些字段时都退回 url）。 */
export const thumbSrc = (a: Attachment) => resolveAssetUrl(a.thumb_url || a.url);
export const previewSrc = (a: Attachment) => resolveAssetUrl(a.preview_url || a.url);
export const fullSrc = (a: Attachment) => resolveAssetUrl(a.url);

/** 安卓客户端的 WebView 不能保存下载的文件，原图下载只在浏览器和 Windows 客户端提供。 */
export const canDownloadOriginal = () => shellKind() !== 'android';

/** 用登录令牌下载原图（签名地址拿不到原图）。 */
export async function downloadOriginal(a: Attachment): Promise<void> {
  let res: Response;
  try {
    res = await fetch(buildUrl(`/attachments/${encodeURIComponent(a.id)}`, { v: 'orig' }), {
      headers: { Authorization: `Bearer ${getToken() ?? ''}` },
    });
  } catch {
    throw new NetworkError();
  }
  if (!res.ok) throw new ApiError(res.status, String(res.status), res.status === 404 ? '原图不存在或已被删除' : '下载失败，请重试', null);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const ext = (a.original_mime || a.mime).split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
  link.download = a.name.replace(/\.[^.]+$/, '') + '.' + ext;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
