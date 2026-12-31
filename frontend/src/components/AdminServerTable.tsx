import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import api from '@/lib/httpClient'
import { useI18n } from '@/i18n'
import { StatusBadge } from '@/components/ui/StatusBadge'
import type { ServerStatus } from '@/types'

interface ServerRow {
  id: string; name: string; identifier: string; ownerUsername: string; nodeId: string; nodeName: string
  status: ServerStatus; isSuspended: boolean; memoryLimit: number; diskLimit: number; port: number
}

const pageSize = 25

/** Every server matching the filters, one page at a time. Remount it (with a key) when the filters change. */
export function AdminServerTable({ search, nodeId }: { search?: string; nodeId?: string }) {
  const { t } = useI18n()
  const [page, setPage] = useState(1)
  const list = useQuery({
    queryKey: ['admin', 'servers', search ?? '', nodeId ?? '', page],
    queryFn: async () => {
      const response = await api.get<ServerRow[]>('/admin/servers', { params: { search: search || undefined, nodeId, page, pageSize } })
      return { items: response.data, total: Number(response.headers['x-total-count'] ?? response.data.length) }
    },
    placeholderData: (previous) => previous,
  })
  if (list.isLoading) return <p role="status">{t('Carregando…')}</p>
  if (list.isError) return <p role="alert" className="text-red-400">{t('Não foi possível carregar os servidores.')}</p>
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  if (total === 0) return <p className="text-sm text-gray-400">{t('Nenhum servidor encontrado.')}</p>
  return (
    <section className="rounded-xl border border-panel-border bg-panel-card text-sm">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-left">
          <thead className="text-xs text-gray-400">
            <tr className="border-b border-panel-border">
              <th className="px-4 py-2">{t('Nome')}</th>
              <th className="px-2 py-2">{t('Dono')}</th>
              <th className="px-2 py-2">{t('Node')}</th>
              <th className="px-2 py-2">{t('Porta')}</th>
              <th className="px-2 py-2">{t('Memória')}</th>
              <th className="px-2 py-2">{t('Disco')}</th>
              <th className="px-4 py-2">{t('Status')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((server) => (
              <tr key={server.id} className="border-b border-panel-border last:border-0 hover:bg-panel-dark">
                <td className="px-4 py-2"><Link className="font-medium text-blue-300 hover:underline" to={`/servers/${server.id}`}>{server.name}</Link>
                  <span className="ml-2 font-mono text-xs text-gray-500">{server.identifier}</span></td>
                <td className="px-2 py-2 text-gray-300">{server.ownerUsername}</td>
                <td className="px-2 py-2"><Link className="text-gray-300 hover:underline" to={`/admin/nodes/${server.nodeId}`}>{server.nodeName}</Link></td>
                <td className="px-2 py-2 font-mono text-gray-300">{server.port}</td>
                <td className="px-2 py-2 text-gray-300">{server.memoryLimit} MB</td>
                <td className="px-2 py-2 text-gray-300">{server.diskLimit} MB</td>
                <td className="px-4 py-2"><StatusBadge status={server.isSuspended ? 'Suspended' : server.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between border-t border-panel-border px-4 py-2 text-xs text-gray-400">
        <span>{t('{count} servidores', { count: String(total) })}</span>
        {total > pageSize && (
          <span className="flex items-center gap-2">
            <button className="button button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Página anterior')}</button>
            {page} / {lastPage}
            <button className="button button-secondary" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>{t('Próxima página')}</button>
          </span>
        )}
      </div>
    </section>
  )
}
