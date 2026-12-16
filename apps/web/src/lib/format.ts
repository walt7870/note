// 时间格式化按界面语言实现，见 src/i18n/index.ts；这里保留原有导出名。
export { relTime, fullTime } from '../i18n/index.ts';

export function uuid(): string {
  if (typeof crypto.randomUUID === 'function' && window.isSecureContext) return crypto.randomUUID();
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2);
}
