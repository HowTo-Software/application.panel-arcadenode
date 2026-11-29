import { languages, useI18n } from '@/i18n'

/** Two-state language toggle (Português / English). The choice is remembered in this browser. */
export function LanguageSwitcher({ className = '' }: { className?: string }) {
  const { language, setLanguage, t } = useI18n()
  return (
    <div role="group" aria-label={t('Idioma')} className={`inline-flex overflow-hidden rounded-md border border-panel-border text-xs ${className}`}>
      {languages.map((item) => (
        <button key={item.id} type="button" lang={item.id} title={item.label} aria-label={item.label} aria-pressed={language === item.id}
          className={`px-2 py-1 font-medium ${language === item.id ? 'bg-primary-500/20 text-gray-100' : 'text-gray-400 hover:text-gray-100'}`}
          onClick={() => setLanguage(item.id)}>{item.short}</button>
      ))}
    </div>
  )
}
