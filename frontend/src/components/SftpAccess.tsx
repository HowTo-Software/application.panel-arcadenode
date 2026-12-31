import { useQuery } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { ClipboardIcon } from '@heroicons/react/24/outline'
import api from '@/lib/httpClient'
import { useI18n } from '@/i18n'

interface SftpAddress { enabled: boolean; host: string; port: number; username: string; twoFactorBlocked: boolean }

/** Address and user name for FileZilla and similar programs. Hidden while the panel has SFTP turned off. */
export function SftpAccess({ serverId }: { serverId: string }) {
  const { t } = useI18n()
  const { data } = useQuery({
    queryKey: ['server-sftp', serverId],
    queryFn: async () => (await api.get<SftpAddress>(`/servers/${serverId}/sftp`)).data,
    retry: false,
  })
  if (!data?.enabled) return null
  const copy = (text: string) => { void navigator.clipboard.writeText(text).then(() => toast.success(t('Copiado'))) }
  return (
    <details className="mb-3 rounded-xl border border-panel-border bg-panel-card px-4 py-2 text-sm">
      <summary className="cursor-pointer text-gray-300">{t('Acesso por SFTP (FileZilla)')}</summary>
      {data.twoFactorBlocked ? (
        <p className="mt-2 text-amber-300">{t('Sua conta usa verificação em duas etapas, e o SFTP ainda não aceita o código. Use o gerenciador de arquivos.')}</p>
      ) : (
        <>
          <dl className="mt-2 grid gap-1 sm:grid-cols-[auto_1fr] sm:gap-x-4">
            {([[t('Servidor'), `sftp://${data.host}`], [t('Porta'), String(data.port)], [t('Usuário'), data.username]] as const).map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-gray-400">{label}</dt>
                <dd className="flex items-center gap-2 font-mono text-white">
                  <span className="break-all">{value}</span>
                  <button type="button" className="text-gray-400 hover:text-white" aria-label={t('Copiar {name}', { name: label })} onClick={() => copy(value)}>
                    <ClipboardIcon className="h-4 w-4" />
                  </button>
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-gray-400">{t('A senha é a mesma do painel.')}</p>
        </>
      )}
    </details>
  )
}
