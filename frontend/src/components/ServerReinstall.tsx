import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowPathIcon, FireIcon } from '@heroicons/react/24/outline'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { Server } from '@/types'

/** Recreates the container from the approved image. The server's files are never deleted here. */
export function ServerReinstall({ server }: { server: Server }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [wiping, setWiping] = useState(false)
  const [confirm, setConfirm] = useState('')
  const stopped = server.status === 'Stopped' && !server.isSuspended
  const zomboid = /zomboid/i.test(server.dockerImage)

  const run = useMutation({
    mutationFn: () => api.post(`/servers/${server.id}/reinstall`, {}),
    onSuccess: () => {
      toast.success(zomboid ? t('Reinstalação pronta. Inicie o servidor para o jogo ser verificado e baixado.') : t('Servidor reinstalado. Os arquivos foram mantidos.'))
      void client.invalidateQueries({ queryKey: ['server', server.id] })
      void client.invalidateQueries({ queryKey: ['servers'] })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível reinstalar o servidor.'))),
  })

  const wipe = useMutation({
    mutationFn: () => api.post(`/servers/${server.id}/wipe`, { confirm: confirm.trim() }, { timeout: 310_000 }),
    onSuccess: () => {
      setWiping(false)
      setConfirm('')
      toast.success(t('Wipe concluído. O próximo início cria um mapa novo.'))
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível fazer o wipe.'))),
  })
  const busy = run.isPending || wipe.isPending

  return (
    <>
    <section className="flex flex-col rounded-xl border border-amber-500/40 bg-amber-500/5 p-4" aria-labelledby="reinstall-server-heading">
      <h3 id="reinstall-server-heading" className="font-semibold text-amber-300">{t('Reinstalar servidor')}</h3>
      <p className="mb-3 mt-1 text-sm text-gray-400">
        {zomboid
          ? t('Verifica e baixa o jogo de novo. Mapa, configurações e mods são mantidos.')
          : t('Recria o container. Os arquivos são mantidos.')}
      </p>
      <button type="button" className="button mt-auto self-start border-amber-500/50 bg-amber-500/15 text-amber-200" disabled={!stopped || busy}
        title={!stopped ? t('Pare o servidor para reinstalar.') : undefined} onClick={() => setOpen(true)}>
        <ArrowPathIcon className={run.isPending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
        {run.isPending ? t('Reinstalando...') : t('Reinstalar servidor')}
      </button>
      <ConfirmDialog
        open={open}
        pending={run.isPending}
        title={t('Reinstalar o servidor?')}
        description={t('O servidor {name} será reinstalado. Saves e configurações são mantidos.', { name: server.name })}
        confirmLabel={t('Reinstalar')}
        pendingLabel={t('Reinstalando...')}
        onCancel={() => setOpen(false)}
        onConfirm={() => { setOpen(false); run.mutate() }}
      />
    </section>
    {zomboid && (
      <section className="flex flex-col rounded-xl border border-orange-500/40 bg-orange-500/5 p-4" aria-labelledby="wipe-server-heading">
        <h3 id="wipe-server-heading" className="font-semibold text-orange-300">{t('Wipe do mundo')}</h3>
        <p className="mb-3 mt-1 text-sm text-gray-400">{t('Apaga Saves, Logs e db: mapa, personagens, contas, whitelist e banimentos. Não tem volta.')}</p>
        {!wiping
          ? <button type="button" className="button mt-auto self-start border-orange-500/50 bg-orange-500/15 text-orange-200" disabled={!stopped || busy}
              title={!stopped ? t('Pare o servidor para fazer o wipe.') : undefined} onClick={() => setWiping(true)}>
              <FireIcon className="h-4 w-4" />{t('Fazer wipe')}
            </button>
          : <form className="mt-auto space-y-2" onSubmit={(event) => { event.preventDefault(); if (stopped && confirm.trim() === server.name) wipe.mutate() }}>
              <label className="block text-xs text-gray-300" htmlFor="wipe-confirm">{t('Digite o nome do servidor para confirmar: {name}', { name: server.name })}</label>
              <input id="wipe-confirm" className="form-input" value={confirm} autoComplete="off" autoFocus onChange={(event) => setConfirm(event.target.value)} />
              <div className="flex gap-2">
                <button className="button button-danger" disabled={!stopped || busy || confirm.trim() !== server.name}>
                  {wipe.isPending ? t('Apagando...') : t('Apagar mundo')}
                </button>
                <button type="button" className="button button-secondary" disabled={wipe.isPending} onClick={() => { setWiping(false); setConfirm('') }}>{t('Cancelar')}</button>
              </div>
            </form>}
      </section>
    )}
    </>
  )
}
