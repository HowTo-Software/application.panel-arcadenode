import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import api from '@/lib/httpClient'
import { nodeService } from '@/services/api'
import { usePageTitle } from '@/lib/usePageTitle'
import { useI18n } from '@/i18n'
import type { DashboardStats } from '@/types'

export default function Overview() {
  const { t } = useI18n()
  usePageTitle(t('Visão geral'))
  const stats = useQuery({ queryKey: ['admin', 'dashboard'], queryFn: async () => (await api.get<DashboardStats>('/admin/dashboard')).data })
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: nodeService.getAll })
  const data = stats.data
  const sum = (pick: (node: NonNullable<typeof nodes.data>[number]) => number) => (nodes.data ?? []).reduce((total, node) => total + pick(node), 0)
  const unlimited = (nodes.data ?? []).some((node) => !node.totalMemory || !node.totalDisk)
  const gib = (mb: number) => `${(mb / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} GiB`

  const cards: [string, string, string][] = data ? [
    [t('Nodes'), `${data.onlineNodes} / ${data.totalNodes}`, '/admin/nodes'],
    [t('Servidores em execução'), `${data.runningServers} / ${data.totalServers}`, '/admin/servers'],
    [t('Usuários'), String(data.totalUsers), '/admin/users'],
    [t('Memória alocada'), `${gib(data.totalAllocatedMemory)}${unlimited ? '' : ` / ${gib(sum((node) => node.totalMemory))}`}`, '/admin/nodes'],
    [t('Disco alocado'), `${gib(data.totalAllocatedDisk)}${unlimited ? '' : ` / ${gib(sum((node) => node.totalDisk))}`}`, '/admin/nodes'],
  ] : []

  return (
    <div>
      <div className="page-heading">
        <div>
          <h1>{t('Visão geral')}</h1>
          <p>{t('Um resumo do painel.')}</p>
        </div>
      </div>
      {stats.isLoading && <p role="status">{t('Carregando…')}</p>}
      {stats.isError && <p role="alert" className="text-red-400">{t('Não foi possível carregar o resumo.')}</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(([label, value, to]) => (
          <Link key={label} to={to} className="rounded-xl border border-panel-border bg-panel-card p-4 hover:border-primary-500">
            <p className="text-xs text-gray-400">{label}</p>
            <p className="mt-1 text-xl font-semibold text-white">{value}</p>
          </Link>
        ))}
      </div>
    </div>
  )
}
