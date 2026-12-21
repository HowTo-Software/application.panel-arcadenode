import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'

/** The IP or domain players see for this node, instead of the machine's own address. Empty goes back to the node's domain. */
export function NodePublicAddressForm({ nodeId, fqdn, value }: { nodeId: string; fqdn: string; value: string | null | undefined }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [text, setText] = useState(value ?? '')
  const trimmed = text.trim()
  const valid = trimmed === '' || (trimmed.length <= 253 && (/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(trimmed) || (/^[0-9A-Fa-f:]+$/.test(trimmed) && trimmed.includes(':'))))
  const save = useMutation({
    // An empty string is how the API clears the address.
    mutationFn: () => nodeService.update(nodeId, { publicAddress: trimmed }),
    onSuccess: () => { toast.success(t('Endereço público salvo')); void client.invalidateQueries({ queryKey: ['nodes'] }) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar o endereço público'))),
  })
  function submit(event: FormEvent) { event.preventDefault(); if (valid) save.mutate() }
  return (
    <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={submit}>
      <label className="text-xs text-gray-400">{t('Endereço público')}
        <input className="form-input w-72" placeholder={fqdn} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <button className="button button-secondary" disabled={!valid || save.isPending || trimmed === (value ?? '')}>
        {save.isPending ? t('Salvando...') : t('Salvar')}
      </button>
      {!valid && <p role="alert" className="w-full text-xs text-red-400">{t('Informe só um IP ou domínio, sem http://, caminho, porta ou espaços.')}</p>}
      <p className="w-full text-xs text-gray-400">{t('É o que os jogadores veem no lugar do endereço da máquina. Cada porta pode ter o seu próprio endereço.')}</p>
    </form>
  )
}
