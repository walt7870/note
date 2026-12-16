import { useEffect, useRef, useState } from 'react';
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { Check, ChevronDown, Copy } from 'lucide-react';
import { CODE_LANGUAGES } from './codeLanguages';
import { t } from '../i18n';

/**
 * 代码块：标题栏显示语言（可编辑时可改）和「复制」。标题栏 contentEditable=false，
 * 复制不产生事务；只有改语言会修改文档（这是用户编辑，应当保存）。
 */
export function CodeBlockView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const lang = (node.attrs.language as string | null) ?? '';
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const known = CODE_LANGUAGES.find((l) => l.id === lang.toLowerCase());
  const label = known?.label ?? (lang || t('code.plain'));

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      setCopied('ok');
    } catch {
      setCopied('fail');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 1600);
  };

  return (
    <NodeViewWrapper className="codeblock" data-language={lang || undefined}>
      <div className="code-h" contentEditable={false}>
        {editor.isEditable ? (
          <label className="code-lang">
            <span className="sr-only">{t('code.lang')}</span>
            <select value={known ? known.id : lang} onChange={(e) => updateAttributes({ language: e.target.value || null })}>
              <option value="">{t('code.plain')}</option>
              {!known && lang && <option value={lang}>{lang}</option>}
              {CODE_LANGUAGES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
            <span aria-hidden>{label}</span>
            <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
          </label>
        ) : (
          <span className="code-lang">{label}</span>
        )}
        <button type="button" className="code-copy" onClick={() => void copy()} aria-label={t('code.copy')}>
          {copied === 'ok' ? <Check size={14} strokeWidth={1.75} aria-hidden /> : <Copy size={14} strokeWidth={1.75} aria-hidden />}
          <span aria-live="polite">{copied === 'ok' ? t('common.copied') : copied === 'fail' ? t('code.copyFailed') : t('common.copy')}</span>
        </button>
      </div>
      <pre>
        <NodeViewContent<'code'> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}
