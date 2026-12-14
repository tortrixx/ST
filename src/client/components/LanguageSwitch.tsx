import { setLocale, useLocale, useT, type Locale } from '@/client/i18n';

const OPTIONS: Array<{ locale: Locale; shortKey: 'language.shortEn' | 'language.shortZh'; labelKey: 'language.switchToEn' | 'language.switchToZh' }> = [
  { locale: 'en', shortKey: 'language.shortEn', labelKey: 'language.switchToEn' },
  { locale: 'zh', shortKey: 'language.shortZh', labelKey: 'language.switchToZh' },
];

/** Compact two-state language toggle (EN / 中文). Persists to localStorage. */
export function LanguageSwitch({ className }: { className?: string }) {
  const locale = useLocale();
  const t = useT();

  return (
    <div
      className={['st-lang', className].filter(Boolean).join(' ')}
      role="group"
      aria-label={t('language.label')}
    >
      {OPTIONS.map((option) => {
        const active = locale === option.locale;
        return (
          <button
            key={option.locale}
            type="button"
            className="st-lang__btn"
            data-locale={option.locale}
            aria-pressed={active}
            aria-label={t(option.labelKey)}
            title={t(option.labelKey)}
            lang={option.locale === 'zh' ? 'zh-CN' : 'en'}
            onClick={() => {
              if (!active) setLocale(option.locale);
            }}
          >
            {t(option.shortKey)}
          </button>
        );
      })}
    </div>
  );
}
