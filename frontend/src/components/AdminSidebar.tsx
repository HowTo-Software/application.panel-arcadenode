import { NavLink } from 'react-router-dom'
import {
  ArrowsRightLeftIcon, Cog6ToothIcon, CubeIcon, DocumentTextIcon, GlobeAmericasIcon, HomeIcon, KeyIcon,
  FolderPlusIcon, PlusIcon, ServerStackIcon, TagIcon, UsersIcon,
} from '@heroicons/react/24/outline'
import { useAuthStore } from '@/stores/authStore'
import { useI18n } from '@/i18n'

/** The administration menu, grouped as in Pterodactyl. SuperAdmin entries are not shown to other administrators. */
export function AdminSidebar() {
  const { t } = useI18n()
  const superAdmin = useAuthStore((state) => state.user?.role === 'SuperAdmin')
  const groups = [
    {
      title: t('Administração básica'),
      links: [
        { to: '/admin', label: t('Visão geral'), icon: HomeIcon, end: true, show: true },
        { to: '/admin/settings', label: t('Configurações do painel'), icon: Cog6ToothIcon, show: superAdmin },
        { to: '/admin/api', label: t('API'), icon: KeyIcon, show: superAdmin },
      ],
    },
    {
      title: t('Gerenciamento'),
      links: [
        { to: '/admin/locations', label: t('Localizações'), icon: GlobeAmericasIcon, show: true },
        { to: '/admin/nodes', label: t('Nodes'), icon: CubeIcon, show: true },
        { to: '/admin/servers', label: t('Servidores'), icon: ServerStackIcon, show: true },
        { to: '/admin/users', label: t('Usuários e convites'), icon: UsersIcon, show: true },
      ],
    },
    {
      title: t('Serviços'),
      links: [
        { to: '/admin/mounts', label: t('Mounts'), icon: FolderPlusIcon, show: superAdmin },
        { to: '/admin/eggs', label: t('Eggs e categorias'), icon: DocumentTextIcon, show: true },
        { to: '/admin/deploy', label: t('Criar servidor'), icon: PlusIcon, show: true },
        { to: '/admin/plans', label: t('Planos'), icon: TagIcon, show: superAdmin },
        { to: '/admin/migrations', label: t('Migrações'), icon: ArrowsRightLeftIcon, show: true },
      ],
    },
  ]
  return (
    <nav className="admin-sidebar" aria-label={t('Administração')}>
      {groups.map((group) => (
        <div key={group.title}>
          <p>{group.title}</p>
          {group.links.filter((link) => link.show).map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end}><Icon />{label}</NavLink>
          ))}
        </div>
      ))}
    </nav>
  )
}
