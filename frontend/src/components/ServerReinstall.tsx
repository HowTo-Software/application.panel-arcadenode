import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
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

  return (
    <section className="mt-5 rounded-xl border border-amber-500/40 bg-amber-500/5 p-5" aria-labelledby="reinstall-server-heading">
      <h3 id="reinstall-server-heading" className="font-semibold text-amber-300">{t('Reinstalar servidor')}</h3>
      <p className="mt-1 text-sm text-gray-400">
        {zomboid
          ? t('Reinstala os arquivos do jogo. Não é um wipe: saves, configurações (pastas Saves e Server) e mods são mantidos.')
          : t('Recria o container a partir da imagem aprovada. Não é um wipe: os arquivos são mantidos.')}
      </p>
      <button type="button" className="button mt-3 border-amber-500/50 bg-amber-500/15 text-amber-200" disabled={!stopped || run.isPending}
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
  )
}
