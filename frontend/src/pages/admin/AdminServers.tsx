import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { nodeService } from '@/services/api'
import { AdminServerTable } from '@/components/AdminServerTable'
import { usePageTitle } from '@/lib/usePageTitle'
import { useI18n } from '@/i18n'

export default function AdminServers() {
  const { t } = useI18n()
  usePageTitle(t('Servidores'))
  const [search, setSearch] = useState('')
  const [nodeId, setNodeId] = useState('')
  const nodes = useQuery({ queryKey: ['nodes'], queryFn: nodeService.getAll })
  return (
    <div>
      <div className="page-heading">
        <div>
          <h1>{t('Servidores')}</h1>
          <p>{t('Todos os servidores do painel.')}</p>
        </div>
        <Link to="/admin/deploy" className="button button-primary">{t('Criar servidor')}</Link>
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <input type="search" className="form-input form-input-compact [--input-width:18rem]" maxLength={100} aria-label={t('Buscar servidor')}
          placeholder={t('Buscar por nome, identificador ou dono')} value={search} onChange={(event) => setSearch(event.target.value)} />
        <select className="form-input form-input-compact [--input-width:14rem]" aria-label={t('Node')} value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
          <option value="">{t('Todos os nodes')}</option>
          {nodes.data?.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
        </select>
      </div>
      <AdminServerTable key={`${search}|${nodeId}`} search={search.trim()} nodeId={nodeId || undefined} />
    </div>
  )
}
