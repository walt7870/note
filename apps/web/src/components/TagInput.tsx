import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { useData } from '../lib/data';
import { t } from '../i18n';

interface Props {
  value: string[];
  onChange: (tags: string[]) => void;
  label?: string;
  compact?: boolean;
}

/** 标签输入：回车或逗号添加，可从已有标签中补全。 */
export function TagInput({ value, onChange, label = t('tag.input.label'), compact }: Props) {
  const [text, setText] = useState('');
  const { tags } = useData();
  const listId = useId();
  const add = (raw: string) => {
    const parts = raw.split(/[,，\s]+/).map((s) => s.trim().replace(/^#/, '')).filter(Boolean); // i18n-ok 中英文逗号都能分隔标签
    if (!parts.length) return;
    onChange([...new Set([...value, ...parts])]);
    setText('');
  };
  return (
    <div className={`tag-input ${compact ? 'tag-input-compact' : ''}`}>
      {value.map((tg) => (
        <span key={tg} className="chip chip-accent chip-removable">
          <span className="chip-text">{tg}</span>
          <button type="button" className="chip-x" aria-label={t('tag.input.remove', { tag: tg })} onClick={() => onChange(value.filter((x) => x !== tg))}>
            <X size={12} />
          </button>
        </span>
      ))}
      <input
        className="tag-input-field"
        aria-label={label}
        placeholder={compact || value.length ? t('tag.input.more') : t('tag.input.placeholder')}
        value={text}
        list={listId}
        onChange={(e) => {
          const v = e.target.value;
          if (/[,，]$/.test(v)) add(v); // i18n-ok 中文逗号也触发添加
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
        {(tags ?? []).filter((tg) => !value.includes(tg.name)).map((tg) => (
          <option key={tg.name} value={tg.name} />
        ))}
      </datalist>
    </div>
  );
}
