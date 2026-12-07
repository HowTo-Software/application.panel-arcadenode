import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'
import type { Server } from '@/types'

/** Recreates the container from the approved image. Deleting the files needs the server name typed in; the API checks it too. */
export function ServerReinstall({ server }: { server: Server }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [wipe, setWipe] = useState(false)
  const [confirm, setConfirm] = useState('')
  const stopped = server.status === 'Stopped' && !server.isSuspended
  const ready = stopped && (!wipe || confirm.trim() === server.name)

  const run = useMutation({
    mutationFn: () => api.post(`/servers/${server.id}/reinstall`, { wipeData: wipe, confirm: wipe ? confirm.trim() : undefined }),
    onSuccess: () => {
      toast.success(wipe ? t('Servidor reinstalado e arquivos apagados.') : t('Servidor reinstalado. Os arquivos foram mantidos.'))
      setWipe(false)
      setConfirm('')
      void client.invalidateQueries({ queryKey: ['server', server.id] })
      void client.invalidateQueries({ queryKey: ['servers'] })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível reinstalar o servidor.'))),
  })

  return (
    <div className="surface-panel server-settings">
      <div className="panel-heading"><h2>{t('Reinstalar servidor')}</h2></div>
      <p className="panel-description">{t('Recria o container a partir da imagem aprovada. Por padrão os arquivos são mantidos.')}</p>
      {!stopped && <p role="status" className="text-sm text-amber-300">{t('Pare o servidor para reinstalar.')}</p>}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={wipe} onChange={(event) => setWipe(event.target.checked)} />
        {t('Apagar também todos os arquivos do servidor (não pode ser desfeito)')}
      </label>
      {wipe && (
        <>
          <label className="field-label" htmlFor="reinstall-confirm">{t('Digite o nome do servidor para confirmar: {name}', { name: server.name })}</label>
          <input id="reinstall-confirm" className="form-input" value={confirm} autoComplete="off" onChange={(event) => setConfirm(event.target.value)} />
        </>
      )}
      <div className="form-footer">
        <span />
        <button className={wipe ? 'button button-danger' : 'button button-secondary'} disabled={!ready || run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? t('Reinstalando...') : t('Reinstalar')}
        </button>
      </div>
    </div>
  )
}
