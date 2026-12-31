import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { XMarkIcon } from '@heroicons/react/24/outline'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { usePageTitle } from '@/lib/usePageTitle'
import { useI18n } from '@/i18n'

interface MountServer { id: string; name: string; stopped: boolean }
interface Mount { nodeId: string; nodeName: string; name: string; source: string; target: string; readOnly: boolean; servers: MountServer[] }
interface Candidate { id: string; name: string; status: string }

export default function Mounts() {
  const { t } = useI18n()
  usePageTitle(t('Mounts'))
  const client = useQueryClient()
  const list = useQuery({ queryKey: ['mounts'], queryFn: async () => (await api.get<Mount[]>('/admin/mounts')).data })
  // A server's mounts are set all at once, so the change is computed from every mount of its node.
  const change = useMutation({
    mutationFn: async ({ serverId, nodeId, name, add }: { serverId: string; nodeId: string; name: string; add: boolean }) => {
      const current = (list.data ?? []).filter((mount) => mount.nodeId === nodeId && mount.servers.some((server) => server.id === serverId)).map((mount) => mount.name)
      const mounts = add ? [...current, name] : current.filter((item) => item !== name)
      await api.put(`/admin/mounts/servers/${serverId}`, { mounts })
    },
    onSuccess: () => toast.success(t('Mounts do servidor atualizados')),
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível alterar os mounts'))),
    onSettled: () => void client.invalidateQueries({ queryKey: ['mounts'] }),
  })

  return (
    <div>
      <div className="page-heading">
        <div>
          <h1>{t('Mounts')}</h1>
          <p>{t('Pastas extras do node dentro de um servidor.')}</p>
        </div>
      </div>
      <p className="mb-3 text-xs text-gray-400">{t('As pastas disponíveis são definidas pelo operador na configuração do node. O servidor precisa estar parado e é recriado. Elas não aparecem no gerenciador de arquivos nem no SFTP.')}</p>
      {list.isLoading && <p role="status">{t('Carregando…')}</p>}
      {list.isError && <p role="alert" className="text-red-400">{t('Não foi possível carregar os mounts.')}</p>}
      {list.data?.length === 0 && <p className="rounded-xl border border-panel-border bg-panel-card px-4 py-6 text-center text-sm text-gray-400">{t('Nenhum node tem pastas liberadas para mounts.')}</p>}
      <div className="space-y-3">
        {list.data?.map((mount) => (
          <section key={`${mount.nodeId}:${mount.name}`} className="rounded-xl border border-panel-border bg-panel-card p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-white">{mount.name} <span className="text-xs font-normal text-gray-400">{mount.nodeName}</span></h2>
              <span className="text-xs text-gray-400">{mount.readOnly ? t('Somente leitura') : t('Leitura e escrita')}</span>
            </div>
            <p className="mt-1 break-all font-mono text-xs text-gray-400">{mount.source} → {mount.target}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {mount.servers.map((server) => (
                <span key={server.id} className="flex items-center gap-1 rounded-full border border-panel-border px-3 py-1">
                  <Link className="text-blue-300 hover:underline" to={`/servers/${server.id}`}>{server.name}</Link>
                  <button type="button" className="text-gray-400 hover:text-red-400 disabled:opacity-30" disabled={!server.stopped || change.isPending}
                    aria-label={t('Remover de {name}', { name: server.name })} title={server.stopped ? undefined : t('Pare o servidor para alterar')}
                    onClick={() => change.mutate({ serverId: server.id, nodeId: mount.nodeId, name: mount.name, add: false })}>
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </span>
              ))}
              <AddServer mount={mount} disabled={change.isPending}
                onAdd={(serverId) => change.mutate({ serverId, nodeId: mount.nodeId, name: mount.name, add: true })} />
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

/** Only stopped servers of the mount's node that do not have it yet. */
function AddServer({ mount, disabled, onAdd }: { mount: Mount; disabled: boolean; onAdd: (serverId: string) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const candidates = useQuery({
    queryKey: ['admin', 'servers', 'mount-candidates', mount.nodeId],
    queryFn: async () => (await api.get<Candidate[]>('/admin/servers', { params: { nodeId: mount.nodeId, pageSize: 200 } })).data,
    enabled: open,
  })
  if (!open) return <button type="button" className="button button-secondary" onClick={() => setOpen(true)}>{t('Adicionar servidor')}</button>
  const free = (candidates.data ?? []).filter((server) => (server.status === 'Stopped' || server.status === 'Error') && !mount.servers.some((item) => item.id === server.id))
  return (
    <select className="form-input form-input-compact [--input-width:16rem]" aria-label={t('Adicionar servidor')} disabled={disabled || candidates.isLoading}
      value="" onChange={(event) => { if (event.target.value) { onAdd(event.target.value); setOpen(false) } }}>
      <option value="">{free.length ? t('Escolha um servidor parado') : t('Nenhum servidor parado disponível')}</option>
      {free.map((server) => <option key={server.id} value={server.id}>{server.name}</option>)}
    </select>
  )
}
