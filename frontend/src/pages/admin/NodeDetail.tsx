import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import clsx from 'clsx'
import api from '@/lib/httpClient'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { usePageTitle } from '@/lib/usePageTitle'
import { useI18n } from '@/i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { NodeAllocationsCard } from '@/components/NodeAllocationsCard'
import { NodeHardwareCard } from '@/components/NodeHardwareCard'
import { NodePublicAddressForm } from '@/components/NodePublicAddressForm'
import { NodeReservationForm } from '@/components/NodeReservationForm'
import type { Node, Server } from '@/types'

const tabs = ['about', 'settings', 'ports', 'servers'] as const
type Tab = (typeof tabs)[number]

export default function NodeDetail() {
  const { t } = useI18n()
  const { id = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const tab: Tab = tabs.find((name) => name === params.get('tab')) ?? 'about'
  const { data: node, isLoading, isError } = useQuery({ queryKey: ['nodes', id], queryFn: () => nodeService.getById(id) })
  usePageTitle(node?.name ?? t('Nós de hospedagem'))
  const labels: Record<Tab, string> = { about: t('Sobre'), settings: t('Configurações'), ports: t('Portas'), servers: t('Servidores') }

  if (isLoading) return <p role="status">{t('Carregando…')}</p>
  if (isError || !node) return <p role="alert" className="text-red-400">{t('Não foi possível carregar o node.')}</p>

  return (
    <div>
      <div className="page-heading">
        <div>
          <Link to="/admin/nodes" className="text-xs text-gray-400 hover:text-white">← {t('Nós de hospedagem')}</Link>
          <h1>{node.name}</h1>
          <p>{node.fqdn}</p>
        </div>
      </div>
      <nav className="mb-4 flex flex-wrap gap-1 border-b border-panel-border">
        {tabs.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? 'page' : undefined} onClick={() => setParams({ tab: name }, { replace: true })}
            className={clsx('border-b-2 px-4 py-2 text-sm', tab === name ? 'border-primary-500 text-white' : 'border-transparent text-gray-400 hover:text-white')}>
            {labels[name]}
          </button>
        ))}
      </nav>

      {tab === 'about' && <About node={node} />}
      {tab === 'settings' && <NodeSettings node={node} />}
      {tab === 'ports' && <NodeAllocationsCard nodeId={node.id} bindAddress={node.bindAddress} publicAddress={node.publicAddress} />}
      {tab === 'servers' && <NodeServers nodeId={node.id} />}
    </div>
  )
}

function About({ node }: { node: Node }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const test = useMutation({
    mutationFn: () => nodeService.testNodeConnection(node.id),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ['nodes'] })
      if (result.success) toast.success(t('Node is online! Docker {dockerVersion}', { dockerVersion: result.dockerVersion ?? '' }))
      else toast.error(result.message)
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível testar a conexão'))),
  })
  const rows: [string, string][] = [
    [t('Status'), node.isOnline ? t('Online') : t('Offline')],
    [t('Endereço interno'), node.bindAddress ?? '—'],
    [t('Endereço público'), node.publicAddress || node.fqdn],
    [t('Servidores'), String(node.serverCount)],
    [t('Memória'), `${node.allocatedMemory} / ${node.totalMemory || '∞'} MB`],
    [t('Disco'), `${node.allocatedDisk} / ${node.totalDisk || '∞'} MB`],
    [t('Porta do agente'), String(node.daemonPort)],
  ]
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <dl className="rounded-xl border border-panel-border bg-panel-card p-4 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3 py-1.5">
            <dt className="text-gray-400">{label}</dt>
            <dd className="text-gray-200">{value}</dd>
          </div>
        ))}
        <button type="button" className="button button-secondary mt-3" disabled={test.isPending} onClick={() => test.mutate()}>{t('Testar conexão')}</button>
      </dl>
      <section className="rounded-xl border border-panel-border bg-panel-card p-4">
        <h2 className="mb-2 text-sm font-semibold text-white">{t('Hardware real do nó')}</h2>
        <NodeHardwareCard nodeId={node.id} />
      </section>
    </div>
  )
}

function NodeSettings({ node }: { node: Node }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [name, setName] = useState(node.name)
  const [description, setDescription] = useState(node.description ?? '')
  const save = useMutation({
    mutationFn: (request: Parameters<typeof nodeService.update>[1]) => nodeService.update(node.id, request),
    onSuccess: () => { toast.success(t('Node atualizado')); void client.invalidateQueries({ queryKey: ['nodes'] }) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar o node'))),
  })
  const navigate = useNavigate()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const remove = useMutation({
    mutationFn: () => nodeService.delete(node.id),
    onSuccess: () => { toast.success(t('Nó excluído')); void client.invalidateQueries({ queryKey: ['nodes'], exact: true }); navigate('/admin/nodes') },
    onError: (error) => { setConfirmDelete(false); toast.error(getErrorMessage(error, t('Não foi possível excluir o nó'))) },
  })
  function submit(event: FormEvent) { event.preventDefault(); if (name.trim()) save.mutate({ name: name.trim(), description: description.trim() }) }
  const card = 'rounded-xl border border-panel-border bg-panel-card p-4'
  const title = 'mb-3 text-sm font-semibold text-white'
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <form className={clsx(card, 'space-y-3 text-sm')} onSubmit={submit}>
        <h2 className={title}>{t('Identificação')}</h2>
        <label className="block text-xs text-gray-400">{t('Nome')}
          <input className="form-input w-full" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="block text-xs text-gray-400">{t('Descrição')}
          <textarea className="form-input w-full" rows={2} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
        <button className="button button-secondary" disabled={!name.trim() || save.isPending}>{t('Salvar')}</button>
      </form>
      <section className={card}>
        <h2 className={title}>{t('Endereço público')}</h2>
        <NodePublicAddressForm key={node.publicAddress ?? ''} nodeId={node.id} fqdn={node.fqdn} value={node.publicAddress} />
      </section>
      <section className={card}>
        <h2 className={title}>{t('Reserva da máquina')}</h2>
        <NodeReservationForm key={`${node.reservedMemory}:${node.reservedDisk}`} nodeId={node.id} memory={node.reservedMemory ?? 0} disk={node.reservedDisk ?? 0} />
      </section>
      <section className={card}>
        <h2 className={title}>{t('Manutenção')}</h2>
        <p className="mb-3 text-xs text-gray-400">{node.isMaintenanceMode ? t('Node em manutenção: novos servidores não serão criados nele.') : t('Node liberado para novos servidores.')}</p>
        <button type="button" className="button button-secondary" disabled={save.isPending} onClick={() => save.mutate({ isMaintenanceMode: !node.isMaintenanceMode })}>
          {node.isMaintenanceMode ? t('Liberar node') : t('Colocar em manutenção')}
        </button>
      </section>
      <section className={card}>
        <h2 className={title}>{t('Excluir nó')}</h2>
        {node.serverCount > 0 && <p className="mb-3 text-xs text-gray-400">{t('Cannot delete node with servers')}</p>}
        <button type="button" className="button button-danger" disabled={node.serverCount > 0} onClick={() => setConfirmDelete(true)}>{t('Excluir nó')}</button>
        <ConfirmDialog open={confirmDelete} title={t('Excluir nó')} description={t('Deseja excluir este nó? Esta ação não pode ser desfeita.')}
          pending={remove.isPending} confirmLabel={t('Excluir nó')} requireText={node.name} onCancel={() => setConfirmDelete(false)} onConfirm={() => remove.mutate()} />
      </section>
    </div>
  )
}

function NodeServers({ nodeId }: { nodeId: string }) {
  const { t } = useI18n()
  // The list is paged; 200 is the API's largest page.
  const { data, isLoading, isError } = useQuery({
    queryKey: ['servers', 'by-node', nodeId],
    queryFn: async () => (await api.get<Server[]>('/servers', { params: { pageSize: 200 } })).data.filter((server) => server.nodeId === nodeId),
  })
  if (isLoading) return <p role="status">{t('Carregando…')}</p>
  if (isError) return <p role="alert" className="text-red-400">{t('Não foi possível carregar os servidores.')}</p>
  if (!data?.length) return <p className="text-sm text-gray-400">{t('Nenhum servidor neste node.')}</p>
  return (
    <ul className="divide-y divide-panel-border rounded-xl border border-panel-border bg-panel-card text-sm">
      {data.map((server) => (
        <li key={server.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
          <Link className="text-blue-300 hover:underline" to={`/servers/${server.id}`}>{server.name}</Link>
          <span className="text-gray-400">{server.ownerUsername}</span>
          <span className="font-mono text-gray-300">{server.port}</span>
        </li>
      ))}
    </ul>
  )
}
