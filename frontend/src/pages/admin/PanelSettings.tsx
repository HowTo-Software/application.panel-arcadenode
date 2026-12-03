import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { formatDateTime, msg, useI18n } from '@/i18n'
import { usePageTitle } from '@/lib/usePageTitle'

interface Setting { key: string; value: number; default: number; min: number; max: number; updatedAt: string | null }

// Names and units of the settings the backend declares. A setting the backend adds later still shows, under its key.
const meta: Record<string, { title: string; help: string; unit: string }> = {
  'audit.retentionDays': {
    title: msg('Retenção do log de auditoria'),
    help: msg('Registros mais antigos que isto são apagados automaticamente, uma vez por dia.'),
    unit: msg('dias'),
  },
  'session.minutes': {
    title: msg('Duração da sessão'),
    help: msg('Vale para os próximos logins. Sessões já abertas mantêm a duração com que foram criadas.'),
    unit: msg('minutos'),
  },
}

function SettingRow({ setting }: { setting: Setting }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [text, setText] = useState(String(setting.value))
  const info = meta[setting.key]
  const number = Number(text)
  const valid = Number.isInteger(number) && number >= setting.min && number <= setting.max
  const save = useMutation({
    mutationFn: () => api.put(`/admin/settings/${setting.key}`, { value: number }),
    onSuccess: () => {
      toast.success(t('Configuração salva'))
      void client.invalidateQueries({ queryKey: ['panel-settings'] })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar a configuração'))),
  })
  return (
    <form className="surface-panel" onSubmit={(event) => { event.preventDefault(); if (valid) save.mutate() }}>
      <h2 className="font-semibold">{info ? t(info.title) : setting.key}</h2>
      {info && <p className="panel-description">{t(info.help)}</p>}
      <label className="field-label" htmlFor={`setting-${setting.key}`}>
        {info ? t(info.unit) : t('Valor')} ({t('de {min} a {max}', { min: setting.min, max: setting.max })})
      </label>
      <input id={`setting-${setting.key}`} className="form-input" inputMode="numeric" value={text} aria-invalid={!valid}
        onChange={(event) => setText(event.target.value)} />
      <div className="form-footer">
        <span>
          {t('Padrão: {value}', { value: setting.default })}
          {setting.updatedAt ? ` · ${t('Alterado em {date}', { date: formatDateTime(setting.updatedAt) })}` : ''}
        </span>
        <button className="button button-primary" disabled={!valid || number === setting.value || save.isPending}>
          {save.isPending ? t('Salvando...') : t('Salvar alterações')}
        </button>
      </div>
    </form>
  )
}

export default function PanelSettings() {
  const { t } = useI18n()
  usePageTitle(t('Configurações do painel'))
  const settings = useQuery({
    queryKey: ['panel-settings'],
    queryFn: async () => (await api.get<{ items: Setting[] }>('/admin/settings')).data.items,
  })
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">{t('Configurações do painel')}</h1>
        <p className="mt-1 text-gray-400">{t('Valores que valem para todo o painel. O backend recusa o que estiver fora dos limites.')}</p>
      </div>
      {settings.isLoading && <p role="status" className="text-sm text-gray-400">{t('Carregando…')}</p>}
      {settings.isError && <p role="alert" className="text-sm text-red-400">{t('Não foi possível carregar as configurações.')}</p>}
      {settings.data?.map((setting) => <SettingRow key={`${setting.key}:${setting.value}`} setting={setting} />)}
    </div>
  )
}
