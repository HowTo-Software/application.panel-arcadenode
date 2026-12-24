import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { Allocation } from '@/types'

const pageSize = 50
const maxRange = 1000
type Status = 'all' | 'free' | 'assigned'

/** An IP or domain without scheme, path, port or spaces. The API checks it again; this only spares a round trip. */
function validAddress(value: string) {
  const text = value.trim()
  if (text === '') return true
  if (text.length > 253) return false
  return /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(text) || (/^[0-9A-Fa-f:]+$/.test(text) && text.includes(':'))
}

/**
 * The ports a node can hand to servers. Ports are added by range (up to 1000 at a time) on the node's own address;
 * each one may carry the IP or domain players see, which takes precedence over the node's public address.
 */
export function NodeAllocationsCard({ nodeId, bindAddress, publicAddress }: { nodeId: string; bindAddress?: string | null; publicAddress?: string | null }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState<Status>('all')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [alias, setAlias] = useState('')
  const [clearStart, setClearStart] = useState('')
  const [clearEnd, setClearEnd] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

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

  const first = Number(start)
  const last = end ? Number(end) : first
  const validRange = (a: number, b: number) => Number.isInteger(a) && a >= 1024 && Number.isInteger(b) && b >= a && b <= 65535
  const valid = validRange(first, last) && last - first < maxRange && validAddress(alias)
  const clearFirst = Number(clearStart)
  const clearLast = clearEnd ? Number(clearEnd) : clearFirst
  const validClear = validRange(clearFirst, clearLast)

  const add = useMutation({
    mutationFn: () => nodeService.createAllocations(nodeId, first, last, alias.trim()),
    onSuccess: () => { toast.success(t('Portas adicionadas')); setStart(''); setEnd(''); setPage(1); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível adicionar as portas'))),
  })
  const remove = useMutation({
    mutationFn: (id: string) => nodeService.deleteAllocation(id),
    onSuccess: () => { toast.success(t('Porta removida')); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível remover a porta'))),
  })
  const clear = useMutation({
    mutationFn: () => nodeService.deleteFreeAllocations(nodeId, clearFirst, clearLast),
    onSuccess: (removed) => { toast.success(t('{count} portas livres removidas', { count: String(removed) })); setConfirmClear(false); setClearStart(''); setClearEnd(''); setPage(1); void refresh() },
    onError: (error) => { setConfirmClear(false); toast.error(getErrorMessage(error, t('Não foi possível remover as portas'))) },
  })

  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  function submit(event: FormEvent) { event.preventDefault(); if (valid) add.mutate() }

  return (
    <div className="space-y-4 text-sm">
      <div className="rounded-lg border border-panel-border px-3 py-2 text-xs text-gray-400">
        <p>{t('Endereço do nó (interno): {address}', { address: bindAddress ?? '—' })}</p>
        <p>{publicAddress ? t('Endereço público do nó: {address}', { address: publicAddress }) : t('O nó ainda não tem endereço público: os jogadores veem o domínio cadastrado.')}</p>
      </div>

      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <label className="text-xs text-gray-400">{t('Porta inicial')}
          <input className="form-input w-28" inputMode="numeric" value={start} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">{t('Porta final (opcional)')}
          <input className="form-input w-28" inputMode="numeric" value={end} onChange={(event) => setEnd(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">{t('Endereço público (opcional)')}
          <input className="form-input w-56" placeholder={t('jogar.exemplo.com ou 203.0.113.10')} value={alias} onChange={(event) => setAlias(event.target.value)} />
        </label>
        <button className="button button-secondary" disabled={!valid || add.isPending}>{add.isPending ? t('Adicionando…') : t('Adicionar')}</button>
      </form>
      <p className="text-xs text-gray-400">{t('Até {max} portas por vez, entre 1024 e 65535. Use o endereço público para mostrar um domínio ou IP diferente do da máquina.', { max: String(maxRange) })}</p>
      {!validAddress(alias) && <p role="alert" className="text-xs text-red-400">{t('Informe só um IP ou domínio, sem http://, caminho, porta ou espaços.')}</p>}

      <div className="flex flex-wrap items-end justify-between gap-2">
        <label className="text-xs text-gray-400">{t('Mostrar')}
          <select className="form-input" value={status} onChange={(event) => { setStatus(event.target.value as Status); setPage(1) }}>
            <option value="all">{t('Todas as portas')}</option>
            <option value="free">{t('Livres')}</option>
            <option value="assigned">{t('Em uso')}</option>
          </select>
        </label>
        <span className="text-xs text-gray-400">{t('{count} portas', { count: String(total) })}</span>
      </div>

      {list.isError && <p role="alert" className="text-red-400">{t('Não foi possível carregar as portas.')}</p>}
      {list.data && list.data.items.length === 0 && <p className="text-gray-400">{t('Nenhuma porta cadastrada neste node.')}</p>}
      <ul className="divide-y divide-panel-border">
        {list.data?.items.map((allocation) => (
          <AllocationRow key={`${allocation.id}:${allocation.alias ?? ''}`} allocation={allocation}
            removing={remove.isPending} onRemove={() => remove.mutate(allocation.id)} onSaved={() => void refresh()} />
        ))}
      </ul>
      {total > pageSize && (
        <div className="flex items-center justify-between">
          <button className="button button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Página anterior')}</button>
          <span className="text-gray-400">{page} / {lastPage}</span>
          <button className="button button-secondary" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>{t('Próxima página')}</button>
        </div>
      )}

      <form className="flex flex-wrap items-end gap-2 border-t border-panel-border pt-3" onSubmit={(event) => { event.preventDefault(); if (validClear) setConfirmClear(true) }}>
        <label className="text-xs text-gray-400">{t('Remover livres: de')}
          <input className="form-input w-28" inputMode="numeric" value={clearStart} onChange={(event) => setClearStart(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">{t('até')}
          <input className="form-input w-28" inputMode="numeric" value={clearEnd} onChange={(event) => setClearEnd(event.target.value)} />
        </label>
        <button className="button button-secondary" disabled={!validClear || clear.isPending}>{t('Remover portas livres')}</button>
      </form>
      <ConfirmDialog
        open={confirmClear}
        title={t('Remover portas livres')}
        description={t('As portas livres de {from} a {to} serão removidas. Portas em uso não são afetadas.', { from: String(clearFirst), to: String(clearLast) })}
        pending={clear.isPending}
        confirmLabel={t('Remover')}
        pendingLabel={t('Removendo…')}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => clear.mutate()}
      />
    </div>
  )
}

function AllocationRow({ allocation, removing, onRemove, onSaved }: { allocation: Allocation; removing: boolean; onRemove: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(allocation.alias ?? '')
  const save = useMutation({
    mutationFn: () => nodeService.updateAllocationAlias(allocation.id, value.trim()),
    onSuccess: () => { toast.success(t('Endereço da porta atualizado')); setEditing(false); onSaved() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível atualizar o endereço'))),
  })
  const valid = validAddress(value)
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-1.5">
      <span className="font-mono">{allocation.ipAddress}:{allocation.port}</span>
      <span className="min-w-[10rem] flex-1 text-gray-300">
        {editing ? (
          <span className="flex items-center gap-2">
            <input className="form-input" aria-label={t('Endereço público')} value={value} onChange={(event) => setValue(event.target.value)} />
            <button className="button button-secondary" disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t('Salvar')}</button>
            <button className="button button-secondary" onClick={() => { setValue(allocation.alias ?? ''); setEditing(false) }}>{t('Cancelar')}</button>
          </span>
        ) : (
          <button className="text-left hover:underline" onClick={() => setEditing(true)}>
            {allocation.alias || <span className="text-gray-500">{t('(padrão do nó)')}</span>}
          </button>
        )}
      </span>
      <span className="flex items-center gap-2">
        <span className={allocation.isAssigned ? 'text-amber-300' : 'text-gray-400'}>
          {allocation.isAssigned ? t('Em uso: {name}', { name: allocation.serverName ?? '' }) : t('Livre')}
        </span>
        <button className="button button-secondary" disabled={allocation.isAssigned || removing} onClick={onRemove}>{t('Remover')}</button>
      </span>
    </li>
  )
}
