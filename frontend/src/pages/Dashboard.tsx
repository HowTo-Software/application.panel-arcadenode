import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { PlusIcon } from '@heroicons/react/24/outline'
import { serverService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { usePageTitle } from '@/lib/usePageTitle'
import ServerBrowser from '@/components/ServerBrowser'

export default function Dashboard() {
  usePageTitle('Visão geral')
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'Admin' || user?.role === 'SuperAdmin'
  const serversQuery = useQuery({
    queryKey: ['servers'],
    queryFn: serverService.getAll,
    refetchInterval: 15000,
  })
  const servers = serversQuery.data ?? []
  const loading = serversQuery.isLoading
  const unavailable = serversQuery.isError
  return (
    <div className="overview-page">
      <div className="page-heading">
        <div>
          <div className="page-eyebrow">Seu centro de operações</div>
          <h1>Visão geral</h1>
          <p>
            Tudo pronto para o próximo mundo. Seus servidores, em um só lugar.
          </p>
        </div>
        {isAdmin && (
          <Link className="button button-primary" to="/admin/deploy">
            <PlusIcon />
            Criar servidor
          </Link>
        )}
      </div>
      <ServerBrowser
        servers={servers}
        loading={loading}
        error={unavailable}
        refreshing={serversQuery.isFetching}
        onRefresh={() => {
          void serversQuery.refetch()
        }}
      />
    </div>
  )
}
