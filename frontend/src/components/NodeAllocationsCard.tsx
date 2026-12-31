import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { TrashIcon } from '@heroicons/react/24/outline'
import api from '@/lib/httpClient'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { countPorts, parsePortRanges } from '@/lib/portRanges'
import { useI18n } from '@/i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { Allocation } from '@/types'

const pageSize = 50
type Status = 'all' | 'free' | 'assigned'

/** An IP or domain without scheme, path, port or spaces. The API checks it again; this only spares a round trip. */
function validAddress(value: string) {
  const text = value.trim()
  if (text === '') return true
  if (text.length > 253) return false
  return /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(text) || (/^[0-9A-Fa-f:]+$/.test(text) && text.includes(':'))
}

/**
 * The ports of a node, as in Pterodactyl's Allocation tab: the existing ones with an editable IP alias on the left, and
 * the form that adds new ones on the right. The alias is what players see instead of the machine's own address.
 */
export function NodeAllocationsCard({ nodeId, bindAddress, publicAddress }: { nodeId: string; bindAddress?: string | null; publicAddress?: string | null }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<Status>('all')
  const [selected, setSelected] = useState<Record<string, Allocation>>({})
  const [massAlias, setMassAlias] = useState('')
  const [ports, setPorts] = useState('')
  const [alias, setAlias] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  const list = useQuery({
    queryKey: ['node-allocations', nodeId, page, status],
    queryFn: async () => {
      const response = await api.get<Allocation[]>(`/nodes/${nodeId}/allocations`, {
        params: { page, pageSize, status: status === 'all' ? undefined : status },
      })
      return { items: response.data, total: Number(response.headers['x-total-count'] ?? response.data.length) }
    },
    placeholderData: (previous) => previous,
  })
  const refresh = () => client.invalidateQueries({ queryKey: ['node-allocations', nodeId] })

  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  const chosen = Object.values(selected)
  const chosenFree = chosen.filter((a) => !a.isAssigned)
  const allChosen = items.length > 0 && items.every((a) => selected[a.id])
  const goTo = (next: number) => { setPage(next); setSelected({}) }

  const ranges = parsePortRanges(ports)
  const add = useMutation({
    mutationFn: async () => {
      // One request per block of up to 1000 ports; ports that already exist are skipped by the API.
      for (const range of ranges ?? []) await nodeService.createAllocations(nodeId, range.start, range.end, alias.trim())
    },
    onSuccess: () => { toast.success(t('Portas adicionadas')); setPorts(''); goTo(1) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível adicionar as portas'))),
    onSettled: () => void refresh(),
  })
  const remove = useMutation({
    mutationFn: async (targets: Allocation[]) => {
      for (const target of targets) await nodeService.deleteAllocation(target.id)
      return targets.length
    },
    onSuccess: (count) => { toast.success(t('{count} portas livres removidas', { count: String(count) })); goTo(1) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível remover a porta'))),
    onSettled: () => { setConfirmRemove(false); setSelected({}); void refresh() },
  })
  const applyAlias = useMutation({
    mutationFn: async () => {
      for (const target of chosen) await nodeService.updateAllocationAlias(target.id, massAlias.trim())
    },
    onSuccess: () => { toast.success(t('Endereço da porta atualizado')); setSelected({}); setMassAlias('') },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível atualizar o endereço'))),
    onSettled: () => void refresh(),
  })
  const busy = remove.isPending || applyAlias.isPending

  function submit(event: FormEvent) { event.preventDefault(); if (ranges && validAddress(alias)) add.mutate() }

  return (
    <div className="grid items-start gap-4 text-sm xl:grid-cols-[minmax(0,1fr)_20rem]">
      <section className="rounded-xl border border-panel-border bg-panel-card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-panel-border px-4 py-3">
          <h2 className="font-semibold text-white">{t('Portas existentes')} <span className="text-xs font-normal text-gray-400">{t('{count} portas', { count: String(total) })}</span></h2>
          <select className="form-input form-input-compact [--input-width:12rem]" aria-label={t('Mostrar')} value={status} onChange={(event) => { setStatus(event.target.value as Status); goTo(1) }}>
            <option value="all">{t('Todas as portas')}</option>
            <option value="free">{t('Livres')}</option>
            <option value="assigned">{t('Em uso')}</option>
          </select>
        </header>

        {chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-panel-border bg-panel-dark px-4 py-2">
            <span className="text-xs text-gray-300">{t('{count} selecionadas', { count: String(chosen.length) })}</span>
            <input className="form-input form-input-compact [--input-width:14rem]" aria-label={t('IP alias das selecionadas')} placeholder={t('IP alias (vazio limpa)')} value={massAlias} onChange={(event) => setMassAlias(event.target.value)} />
            <button className="button button-secondary" disabled={busy || !validAddress(massAlias)} onClick={() => applyAlias.mutate()}>{t('Aplicar alias')}</button>
            <button className="button button-danger ml-auto" disabled={busy || chosenFree.length === 0} onClick={() => setConfirmRemove(true)}>
              <TrashIcon className="h-4 w-4" />{t('Remover {count} livres', { count: String(chosenFree.length) })}
            </button>
          </div>
        )}

        {list.isError && <p role="alert" className="px-4 py-3 text-red-400">{t('Não foi possível carregar as portas.')}</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-left">
            <thead className="text-xs text-gray-400">
              <tr className="border-b border-panel-border">
                <th className="w-10 px-4 py-2">
                  <input type="checkbox" aria-label={t('Marcar tudo')} checked={allChosen} disabled={items.length === 0}
                    onChange={() => setSelected(allChosen ? {} : Object.fromEntries(items.map((a) => [a.id, a])))} />
                </th>
                <th className="px-2 py-2">{t('Endereço IP')}</th>
                <th className="px-2 py-2">{t('IP alias')}</th>
                <th className="px-2 py-2">{t('Porta')}</th>
                <th className="px-2 py-2">{t('Em uso por')}</th>
                <th className="w-10 px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {items.map((allocation) => (
                <tr key={`${allocation.id}:${allocation.alias ?? ''}`} className="border-b border-panel-border last:border-0">
                  <td className="px-4 py-1.5">
                    <input type="checkbox" aria-label={t('Selecionar porta {port}', { port: String(allocation.port) })} checked={!!selected[allocation.id]}
                      onChange={() => setSelected((current) => {
                        const next = { ...current }
                        if (next[allocation.id]) delete next[allocation.id]
                        else next[allocation.id] = allocation
                        return next
                      })} />
                  </td>
                  <td className="px-2 py-1.5 font-mono text-gray-300">{allocation.ipAddress}</td>
                  <td className="px-2 py-1.5"><AliasInput allocation={allocation} placeholder={publicAddress ?? ''} onSaved={() => void refresh()} /></td>
                  <td className="px-2 py-1.5 font-mono text-white">{allocation.port}</td>
                  <td className="px-2 py-1.5">
                    {allocation.serverId
                      ? <Link className="text-blue-300 hover:underline" to={`/servers/${allocation.serverId}`}>{allocation.serverName}</Link>
                      : <span className="text-gray-500">{allocation.isAssigned ? t('Em uso') : t('Livre')}</span>}
                  </td>
                  <td className="px-2 py-1.5">
                    <button className="p-1 text-gray-400 hover:text-red-400 disabled:opacity-30" aria-label={t('Remover porta {port}', { port: String(allocation.port) })}
                      disabled={allocation.isAssigned || busy} onClick={() => remove.mutate([allocation])}>
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list.data && items.length === 0 && <p className="px-4 py-6 text-center text-gray-400">{t('Nenhuma porta cadastrada neste node.')}</p>}
        {total > pageSize && (
          <div className="flex items-center justify-between border-t border-panel-border px-4 py-2">
            <button className="button button-secondary" disabled={page <= 1} onClick={() => goTo(page - 1)}>{t('Página anterior')}</button>
            <span className="text-gray-400">{page} / {lastPage}</span>
            <button className="button button-secondary" disabled={page >= lastPage} onClick={() => goTo(page + 1)}>{t('Próxima página')}</button>
          </div>
        )}
      </section>

      <form className="space-y-3 rounded-xl border border-panel-border bg-panel-card p-4" onSubmit={submit}>
        <h2 className="font-semibold text-white">{t('Adicionar portas')}</h2>
        <label className="block text-xs text-gray-400">{t('Endereço IP')}
          <input className="form-input w-full" value={bindAddress ?? '—'} readOnly />
          <span className="mt-1 block">{t('As portas abrem no endereço interno do node. Os jogadores veem o IP alias.')}</span>
        </label>
        <label className="block text-xs text-gray-400">{t('IP alias')}
          <input className="form-input w-full" placeholder={publicAddress || t('jogar.exemplo.com ou 203.0.113.10')} value={alias} onChange={(event) => setAlias(event.target.value)} />
          <span className="mt-1 block">{t('Vazio usa o endereço público do node.')}</span>
        </label>
        <label className="block text-xs text-gray-400">{t('Portas')}
          <input className="form-input w-full" placeholder="7101, 7103, 7110-7130" value={ports} onChange={(event) => setPorts(event.target.value)} />
          <span className="mt-1 block">{t('Portas ou intervalos separados por vírgula ou espaço, de 1024 a 65535.')}</span>
        </label>
        {ports.trim() !== '' && (ranges
          ? <p className="text-xs text-gray-300">{t('{count} portas', { count: String(countPorts(ranges)) })}</p>
          : <p role="alert" className="text-xs text-red-400">{t('Lista de portas inválida (máximo de 5000 por vez).')}</p>)}
        {!validAddress(alias) && <p role="alert" className="text-xs text-red-400">{t('Informe só um IP ou domínio, sem http://, caminho, porta ou espaços.')}</p>}
        <button className="button button-primary w-full justify-center" disabled={!ranges || !validAddress(alias) || add.isPending}>
          {add.isPending ? t('Adicionando…') : t('Adicionar')}
        </button>
      </form>

      <ConfirmDialog
        open={confirmRemove}
        title={t('Remover portas livres')}
        description={t('{count} portas livres selecionadas serão removidas. Portas em uso não são afetadas.', { count: String(chosenFree.length) })}
        pending={remove.isPending}
        confirmLabel={t('Remover')}
        pendingLabel={t('Removendo…')}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => remove.mutate(chosenFree)}
      />
    </div>
  )
}

/** Saved on Enter or when the field loses focus; Escape restores the stored value. */
function AliasInput({ allocation, placeholder, onSaved }: { allocation: Allocation; placeholder: string; onSaved: () => void }) {
  const { t } = useI18n()
  const stored = allocation.alias ?? ''
  const [value, setValue] = useState(stored)
  const save = useMutation({
    mutationFn: () => nodeService.updateAllocationAlias(allocation.id, value.trim()),
    onSuccess: () => { toast.success(t('Endereço da porta atualizado')); onSaved() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível atualizar o endereço'))),
  })
  const commit = () => { if (validAddress(value) && value.trim() !== stored && !save.isPending) save.mutate() }
  return (
    <input className={`form-input form-input-compact${validAddress(value) ? '' : ' border-red-500'}`} aria-label={t('IP alias da porta {port}', { port: String(allocation.port) })}
      aria-invalid={!validAddress(value)} placeholder={placeholder} value={value} onChange={(event) => setValue(event.target.value)}
      onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') commit(); if (event.key === 'Escape') setValue(stored) }} />
  )
}
