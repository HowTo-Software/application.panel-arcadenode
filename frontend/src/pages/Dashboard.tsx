import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { PlusIcon } from '@heroicons/react/24/outline'
import { serverService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { usePageTitle } from '@/lib/usePageTitle'
import ServerBrowser from '@/components/ServerBrowser'

import { useI18n } from '@/i18n'
export default function Dashboard() {
  const { t } = useI18n()
  usePageTitle(t('Visão geral'))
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
      <ServerBrowser
        servers={servers}
        loading={loading}
        error={unavailable}
        refreshing={serversQuery.isFetching}
        onRefresh={() => {
          void serversQuery.refetch()
        }}
        action={
          isAdmin && (
            <Link className="button button-primary" to="/admin/deploy">
              <PlusIcon />{t('Criar servidor')}</Link>
          )
        }
      />
    </div>
  )
}
