import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useRoute } from '../lib/router';
import { t } from '../i18n';

interface ToastItem {
  id: number;
  text: string;
  tone?: 'ok' | 'error';
  action?: { label: string; run: () => void };
}
type Show = (t: Omit<ToastItem, 'id'>) => void;
const Ctx = createContext<Show>(() => {});
export const useToast = () => useContext(Ctx);

/** 轻提示：只用于已完成的结果或可撤销的动作；关键错误在页面内常驻显示。 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const route = useRoute();
  const show = useCallback<Show>((next) => {
    window.clearTimeout(timer.current);
    const item = { ...next, id: Date.now() };
    setToast(item);
    timer.current = window.setTimeout(() => setToast((cur) => (cur?.id === item.id ? null : cur)), next.action ? 7000 : 3500);
  }, []);
  // 切换页面后关掉上一任务的提示，避免旧结果覆盖新页面。
  useEffect(() => setToast((cur) => (cur?.action ? cur : null)), [route.path]);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toast && (
          <div className={`toast ${toast.tone === 'error' ? 'toast-error' : ''}`}>
            {toast.tone === 'error' ? <AlertCircle size={16} aria-hidden className="toast-ic" /> : <CheckCircle2 size={16} aria-hidden className="toast-ic" />}
            <span className="toast-text">{toast.text}</span>
            {toast.action && (
              <button
                className="btn btn-text toast-action"
                onClick={() => {
                  toast.action!.run();
                  setToast(null);
                }}
              >
                {toast.action.label}
              </button>
            )}
            <button className="icon-btn icon-btn-sm toast-x" aria-label={t('shell.toast.dismiss')} onClick={() => setToast(null)}>
              <X size={15} />
            </button>
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}
