import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import api from '@/lib/httpClient'
import { formatDateTime, msg, translate, useI18n } from '@/i18n'

interface Entry { id: string; timestamp: string; username: string | null; method: string; action: string; statusCode: number; ipAddress: string | null }
interface Page { items: Entry[]; page: number; pageSize: number; totalCount?: number; total?: number; totalPages?: number }

// Known routes in plain words. Anything else is shown as the method and route, which is still accurate.
const labels: [RegExp, string][] = [
  [/^PUT \/$/, msg('Alterou o nome ou a descrição')],
  [/^PUT \/configuration$/, msg('Alterou recursos, portas ou variáveis')],
  [/^POST \/power$/, msg('Executou uma ação de energia')],
  [/^POST \/command$/, msg('Enviou um comando ao console')],
  [/^\w+ \/files\/upload-sessions/, msg('Enviou um arquivo')],
  [/^\w+ \/files/, msg('Alterou arquivos')],
  [/^\w+ \/backups/, msg('Alterou backups')],
  [/^\w+ \/schedules/, msg('Alterou agendamentos')],
  [/^\w+ \/members/, msg('Alterou membros')],
  [/^\w+ \/mods/, msg('Alterou mods')],
]

const describe = (entry: Entry) => {
  const key = `${entry.method} ${entry.action}`
  const known = labels.find(([pattern]) => pattern.test(key))
  return known ? translate(known[1]) : key
}

/** The audit trail of one server: who changed what, and whether the panel accepted it. */
export function ServerActivity({ serverId, isAdmin }: { serverId: string; isAdmin: boolean }) {
  const { t } = useI18n()
  const [page, setPage] = useState(1)
  const activity = useQuery({
    queryKey: ['server-activity', serverId, page],
    queryFn: async () => (await api.get<Page>(`/servers/${serverId}/activity`, { params: { page, pageSize: 25 } })).data,
    placeholderData: (previous) => previous,
  })
  const total = activity.data?.totalCount ?? activity.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / 25))

  return (
    <section className="surface-panel">
      <div className="panel-heading"><h2>{t('Atividade do servidor')}</h2></div>
      <p className="panel-description">{t('Alterações feitas neste servidor, da mais recente para a mais antiga.')}</p>
      {activity.isLoading && <p role="status" className="text-sm text-gray-400">{t('Carregando…')}</p>}
      {activity.isError && <p role="alert" className="text-sm text-red-400">{t('Não foi possível carregar a atividade.')}</p>}
      {activity.data && activity.data.items.length === 0 && <p className="text-sm text-gray-400">{t('Nenhuma atividade registrada.')}</p>}
      <ul className="divide-y divide-panel-border text-sm">
        {activity.data?.items.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <span>
              <span className="font-medium">{entry.username || t('Sistema')}</span> · {describe(entry)}
              {entry.statusCode >= 400 && <span className="ml-2 text-xs text-red-400">{t('Recusado ({status})', { status: entry.statusCode })}</span>}
            </span>
            <span className="text-xs text-gray-400">
              {formatDateTime(entry.timestamp)}{isAdmin && entry.ipAddress ? ` · ${entry.ipAddress}` : ''}
            </span>
          </li>
        ))}
      </ul>
      {total > 25 && (
        <div className="mt-3 flex items-center justify-between text-sm">
          <button className="button button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Página anterior')}</button>
          <span className="text-gray-400">{page} / {lastPage}</span>
          <button className="button button-secondary" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>{t('Próxima página')}</button>
        </div>
      )}
    </section>
  )
}
