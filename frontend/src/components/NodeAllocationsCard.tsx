import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'
import type { Allocation } from '@/types'

const pageSize = 50

/** The ports a node can hand to servers: add a range, remove free ones. The API refuses invalid ranges and assigned ports. */
export function NodeAllocationsCard({ nodeId, defaultAddress }: { nodeId: string; defaultAddress?: string }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [page, setPage] = useState(1)
  const [address, setAddress] = useState(defaultAddress ?? '0.0.0.0')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')

  const list = useQuery({
    queryKey: ['node-allocations', nodeId, page],
    queryFn: async () => {
      const response = await api.get<Allocation[]>(`/nodes/${nodeId}/allocations`, { params: { page, pageSize } })
      return { items: response.data, total: Number(response.headers['x-total-count'] ?? response.data.length) }
    },
    placeholderData: (previous) => previous,
  })
  const refresh = () => client.invalidateQueries({ queryKey: ['node-allocations', nodeId] })
  const first = Number(start)
  const last = end ? Number(end) : first
  const valid = address.trim() !== '' && Number.isInteger(first) && first >= 1024 && Number.isInteger(last) && last >= first && last <= 65535 && last - first < 100

  const add = useMutation({
    mutationFn: () => nodeService.createAllocations(nodeId, address.trim(), first, last),
    onSuccess: () => { toast.success(t('Portas adicionadas')); setStart(''); setEnd(''); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível adicionar as portas'))),
  })
  const remove = useMutation({
    mutationFn: (id: string) => nodeService.deleteAllocation(id),
    onSuccess: () => { toast.success(t('Porta removida')); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível remover a porta'))),
  })

  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  function submit(event: FormEvent) { event.preventDefault(); if (valid) add.mutate() }

  return (
    <div className="space-y-3 text-sm">
      <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
        <label className="text-xs text-gray-400">{t('Endereço IP')}
          <input className="form-input" value={address} onChange={(event) => setAddress(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">{t('Porta inicial')}
          <input className="form-input w-28" inputMode="numeric" value={start} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">{t('Porta final (opcional)')}
          <input className="form-input w-28" inputMode="numeric" value={end} onChange={(event) => setEnd(event.target.value)} />
        </label>
        <button className="button button-secondary" disabled={!valid || add.isPending}>{add.isPending ? t('Adicionando…') : t('Adicionar')}</button>
      </form>
      <p className="text-xs text-gray-400">{t('De 1 a 100 portas por vez, entre 1024 e 65535.')}</p>
      {list.isError && <p role="alert" className="text-red-400">{t('Não foi possível carregar as portas.')}</p>}
      {list.data && list.data.items.length === 0 && <p className="text-gray-400">{t('Nenhuma porta cadastrada neste node.')}</p>}
      <ul className="divide-y divide-panel-border">
        {list.data?.items.map((allocation) => (
          <li key={allocation.id} className="flex items-center justify-between gap-2 py-1.5">
            <span>{allocation.ipAddress}:{allocation.port}{allocation.alias ? ` (${allocation.alias})` : ''}</span>
            <span className="flex items-center gap-2">
              <span className={allocation.isAssigned ? 'text-amber-300' : 'text-gray-400'}>
                {allocation.isAssigned ? t('Em uso: {name}', { name: allocation.serverName ?? '' }) : t('Livre')}
              </span>
              <button className="button button-secondary" disabled={allocation.isAssigned || remove.isPending} onClick={() => remove.mutate(allocation.id)}>
                {t('Remover')}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {total > pageSize && (
        <div className="flex items-center justify-between">
          <button className="button button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Página anterior')}</button>
          <span className="text-gray-400">{page} / {lastPage}</span>
          <button className="button button-secondary" disabled={page >= lastPage} onClick={() => setPage(page + 1)}>{t('Próxima página')}</button>
        </div>
      )}
    </div>
  )
}
