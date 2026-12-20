import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { t } from '../i18n';

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** 必须作出选择的对话框：不显示关闭按钮，Esc 与点遮罩也不关闭。 */
  required?: boolean;
}

/** 基于原生 <dialog>：模态、Esc 关闭、焦点进入与返回由浏览器处理。手机上从底部弹出。 */
export function Dialog({ open, title, onClose, children, footer, wide, required }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? 'dialog-wide' : ''}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!required) onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !required) onClose();
      }}
      aria-labelledby={titleId}
    >
      {open && (
        <div className="dialog-inner">
          <header className="dialog-head">
            <h2 id={titleId}>{title}</h2>
            {!required && (
              <button type="button" className="icon-btn icon-btn-sm" aria-label={t('common.close')} onClick={onClose}>
                <X size={17} />
              </button>
            )}
          </header>
          <div className="dialog-body">{children}</div>
          {footer && <footer className="dialog-foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

interface ConfirmProps {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({ open, title, message, confirmLabel, danger, busy, error, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy} onClick={onConfirm}>
            {busy ? t('shell.dialog.working') : confirmLabel}
          </button>
        </>
      }
    >
      <div className="dialog-message">{message}</div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}

interface PromptProps {
  open: boolean;
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
  placeholder?: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (v: string) => void;
  onClose: () => void;
}

export function PromptDialog({ open, title, label, initial = '', confirmLabel, placeholder, busy, error, onSubmit, onClose }: PromptProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [open]);
  const submit = () => {
    const v = inputRef.current?.value.trim() ?? '';
    if (v) onSubmit(v);
  };
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>
            {busy ? t('shell.dialog.working') : confirmLabel}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">{label}</span>
        <input
          key={open ? 'open' : 'closed'}
          ref={inputRef}
          defaultValue={initial}
          className="input"
          placeholder={placeholder}
          maxLength={120}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
    </Dialog>
  );
}
