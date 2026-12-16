import { Languages } from 'lucide-react';
import { LANGS, lang, setLang, t, type Lang } from '../i18n/index.ts';

const NAMES: Record<Lang, 'lang.zh' | 'lang.en'> = { zh: 'lang.zh', en: 'lang.en' };

/**
 * 「中文 / English」切换。选项名始终用各自语言书写，切换后重新加载页面。
 * compact：登录页等处的小号版本（带地球图标，无外框）。
 */
export function LangSwitch({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? 'lang-switch is-compact' : 'segmented lang-switch'} role="radiogroup" aria-label={t('lang.label')}>
      {compact && <Languages size={15} aria-hidden />}
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          lang={l === 'zh' ? 'zh-CN' : 'en'}
          aria-checked={lang === l}
          className={lang === l ? 'is-on' : ''}
          onClick={() => setLang(l)}
        >
          {t(NAMES[l])}
        </button>
      ))}
    </div>
  );
}
