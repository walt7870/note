import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { useData } from '../lib/data';

interface Props {
  value: string[];
  onChange: (tags: string[]) => void;
  label?: string;
  compact?: boolean;
}

/** 标签输入：回车或逗号添加，可从已有标签中补全。 */
export function TagInput({ value, onChange, label = '标签', compact }: Props) {
  const [text, setText] = useState('');
  const { tags } = useData();
  const listId = useId();
  const add = (raw: string) => {
    const parts = raw.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, '')).filter(Boolean);
    if (!parts.length) return;
    onChange([...new Set([...value, ...parts])]);
    setText('');
  };
  return (
    <div className={`tag-input ${compact ? 'tag-input-compact' : ''}`}>
      {value.map((t) => (
        <span key={t} className="chip chip-accent chip-removable">
          <span className="chip-text">{t}</span>
          <button type="button" className="chip-x" aria-label={`移除标签 ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        className="tag-input-field"
        aria-label={label}
        placeholder={value.length ? '+ 标签' : '添加标签，回车确认'}
        value={text}
        list={listId}
        onChange={(e) => {
          const v = e.target.value;
          if (/[,，]$/.test(v)) add(v);
          else setText(v);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            add(text);
          } else if (e.key === 'Backspace' && !text && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => add(text)}
      />
      <datalist id={listId}>
        {(tags ?? []).filter((t) => !value.includes(t.name)).map((t) => (
          <option key={t.name} value={t.name} />
        ))}
      </datalist>
    </div>
  );
}
