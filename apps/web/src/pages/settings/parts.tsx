import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { t } from '../../i18n';

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'is-on' : ''} onClick={() => onChange(o.value)}>
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Row({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="set-row">
      <div className="set-label">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
        {hint && <p className="hint">{hint}</p>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  );
}


/** 复制按钮：成功后短暂显示「已复制」，失败时提示手动复制。 */
export function CopyButton({ text, label = t('common.copy'), className = 'btn', copiedLabel = t('common.copied'), ariaLabel }: { text: string; label?: string; className?: string; copiedLabel?: string; ariaLabel?: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className={className}
      aria-label={ariaLabel}
      title={ariaLabel}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => {
            setState('ok');
            setTimeout(() => setState('idle'), 1600);
          },
          () => setState('fail'),
        )
      }
    >
      {state === 'ok' ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
      <span aria-live="polite">{state === 'ok' ? copiedLabel : state === 'fail' ? t('settings.copyFailed') : label}</span>
    </button>
  );
}

/** 小节标题 + 说明。 */
export function SectionHead({ id, title, children, actions }: { id: string; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="section-head">
      <div className="section-head-main">
        <h2 id={id}>{title}</h2>
        {children && <p className="muted">{children}</p>}
      </div>
      {actions && <div className="section-actions">{actions}</div>}
    </div>
  );
}
