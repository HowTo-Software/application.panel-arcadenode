import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'

/** Memory and disk the machine keeps for itself. They are subtracted from what servers can be placed on. The API validates the limits. */
export function NodeReservationForm({ nodeId, memory, disk }: { nodeId: string; memory: number; disk: number }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [memoryText, setMemoryText] = useState(String(memory))
  const [diskText, setDiskText] = useState(String(disk))
  const m = Number(memoryText)
  const d = Number(diskText)
  const valid = Number.isInteger(m) && m >= 0 && Number.isInteger(d) && d >= 0
  const save = useMutation({
    mutationFn: () => nodeService.update(nodeId, { reservedMemory: m, reservedDisk: d }),
    onSuccess: () => { toast.success(t('Reserva salva')); void client.invalidateQueries({ queryKey: ['nodes'] }) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar a reserva'))),
  })
  function submit(event: FormEvent) { event.preventDefault(); if (valid) save.mutate() }
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={submit}>
      <label className="text-xs text-gray-400">{t('Memória reservada (MB)')}
        <input className="form-input w-32" inputMode="numeric" value={memoryText} onChange={(event) => setMemoryText(event.target.value)} />
      </label>
      <label className="text-xs text-gray-400">{t('Disco reservado (MB)')}
        <input className="form-input w-32" inputMode="numeric" value={diskText} onChange={(event) => setDiskText(event.target.value)} />
      </label>
      <button className="button button-secondary" disabled={!valid || save.isPending || (m === memory && d === disk)}>
        {save.isPending ? t('Salvando...') : t('Salvar')}
      </button>
      <p className="w-full text-xs text-gray-400">{t('Reservado para o próprio sistema da máquina: não é oferecido aos servidores.')}</p>
    </form>
  )
}
