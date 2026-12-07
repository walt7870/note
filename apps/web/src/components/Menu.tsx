import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

interface Props {
  items: (MenuItem | false | null | undefined)[];
  label: string;
  trigger?: ReactNode;
  className?: string;
  /** 小号触发按钮（文档树、侧栏行内）。 */
  small?: boolean;
}

/** 下拉菜单：点击打开，点外部或 Esc 关闭，方向键在项之间移动。 */
export function Menu({ items, label, trigger, className, small }: Props) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const list = items.filter(Boolean) as MenuItem[];
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc);
    requestAnimationFrame(() => wrap.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus());
    return () => document.removeEventListener('pointerdown', onDoc);
  }, [open]);
  const toggle = () => {
    if (!open && btn.current) {
      const r = btn.current.getBoundingClientRect();
      setUp(window.innerHeight - r.bottom < Math.min(320, list.length * 44 + 16) && r.top > window.innerHeight / 2);
    }
    setOpen((o) => !o);
  };
  return (
    <div
      className={`menu ${open ? 'is-open' : ''} ${className ?? ''}`}
      ref={wrap}
      onKeyDown={(e) => {
        // 所有项都不可用时焦点停在触发按钮上，这里兜底让 Esc 仍能关闭
        if (open && e.key === 'Escape') {
          e.stopPropagation();
          setOpen(false);
          btn.current?.focus();
        }
      }}
    >
      <button
        ref={btn}
        type="button"
        className={`icon-btn ${small ? 'icon-btn-xs' : ''}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={(e) => {
          e.stopPropagation();
          toggle();
        }}
      >
        {trigger ?? <MoreHorizontal size={small ? 15 : 18} />}
      </button>
      {open && (
        <div
          id={id}
          role="menu"
          className={`menu-list ${up ? 'menu-up' : ''}`}
          onKeyDown={(e) => {
            const els = [...(wrap.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])];
            const i = els.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              els[(i + 1) % els.length]?.focus();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              els[(i - 1 + els.length) % els.length]?.focus();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
              btn.current?.focus();
            }
          }}
        >
          {list.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={`menu-item ${it.danger ? 'is-danger' : ''}`}
              disabled={it.disabled}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                it.run();
              }}
            >
              {it.icon}
              <span>{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
