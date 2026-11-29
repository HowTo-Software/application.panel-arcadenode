import { ApiKeysPanel } from '@/components/ApiKeysPanel'
import { useI18n } from '@/i18n'
import { usePageTitle } from '@/lib/usePageTitle'

export default function ApiKeys() {
  const { t } = useI18n()
  usePageTitle(t('API'))
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">{t('API')}</h1>
        <p className="mt-1 text-gray-400">{t('Gere chaves para integrar o painel a outros sistemas, com acesso limitado por recurso.')}</p>
      </div>
      <ApiKeysPanel kind="application" />
    </div>
  )
}
