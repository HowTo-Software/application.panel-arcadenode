import type { ServerStatus } from '@/types'

import { msg, useI18n } from '@/i18n'
const statuses: Record<ServerStatus, { label: string; tone: string }> = {
  Running: { label: msg('Online'), tone: 'online' },
  Stopped: { label: msg('Offline'), tone: 'offline' },
  Starting: { label: msg('Iniciando'), tone: 'pending' },
  Stopping: { label: msg('Desligando'), tone: 'pending' },
  Installing: { label: msg('Instalando'), tone: 'pending' },
  Error: { label: msg('Com erro'), tone: 'error' },
  Suspended: { label: msg('Suspenso'), tone: 'pending' },
  Paused: { label: msg('Pausado'), tone: 'pending' },
}
export function StatusBadge({ status }: { status: ServerStatus }) {
  const { t } = useI18n()
  const { label, tone } = statuses[status] || { label: status, tone: 'offline' }
  return (
    <span className={`status-badge ${tone}`}>
      <span className="status-dot" />
      {t(label)}
    </span>
  )
}
