import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { formatDateTime, useI18n } from '@/i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { Server } from '@/types'

interface Row { id: string; databaseName: string; username: string; createdAt: string; passwordChangedAt: string | null }
interface Listing { configured: boolean; host: string | null; port: number; maximum: number; items: Row[] }
interface Credentials { id: string; databaseName: string; username: string; password: string; host: string; port: number }

/** Databases of one server. The password is shown once, right after it is set, and cannot be read again. */
export function ServerDatabases({ server }: { server: Server }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const key = ['server-databases', server.id]
  const [shown, setShown] = useState<Credentials | null>(null)
  const [removing, setRemoving] = useState<Row | null>(null)
  const list = useQuery({ queryKey: key, queryFn: async () => (await api.get<Listing>(`/servers/${server.id}/databases`)).data })
  const refresh = () => client.invalidateQueries({ queryKey: key })

  const create = useMutation({
    mutationFn: async () => (await api.post<Credentials>(`/servers/${server.id}/databases`)).data,
    onSuccess: (data) => { setShown(data); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível criar o banco de dados.'))),
  })
  const rotate = useMutation({
    mutationFn: async (id: string) => (await api.post<Credentials>(`/servers/${server.id}/databases/${id}/rotate-password`)).data,
    onSuccess: (data) => { setShown(data); void refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível trocar a senha.'))),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/servers/${server.id}/databases/${id}`),
    onSuccess: () => { setRemoving(null); toast.success(t('Banco de dados excluído.')); void refresh() },
    onError: (error) => { setRemoving(null); toast.error(getErrorMessage(error, t('Não foi possível excluir o banco de dados.'))) },
  })

  const data = list.data
  return (
    <div className="space-y-5">
      <section className="surface-panel">
        <div className="panel-heading flex items-center justify-between">
          <h2>{t('Bancos de dados')}</h2>
          <button className="button button-secondary" disabled={!data?.configured || create.isPending || (data?.items.length ?? 0) >= (data?.maximum ?? 0)}
            onClick={() => create.mutate()}>
            {create.isPending ? t('Criando…') : t('Novo banco de dados')}
          </button>
        </div>
        {list.isLoading && <p role="status" className="text-sm text-gray-400">{t('Carregando…')}</p>}
        {list.isError && <p role="alert" className="text-sm text-red-400">{t('Não foi possível carregar os bancos de dados.')}</p>}
        {data && !data.configured && <p className="text-sm text-amber-300">{t('O administrador ainda não configurou um servidor de banco de dados.')}</p>}
        {data?.configured && <p className="panel-description">{t('Conexão: {host}:{port}. Limite de {maximum} por servidor.', { host: data.host ?? '', port: data.port, maximum: data.maximum })}</p>}
        {data?.configured && data.items.length === 0 && <p className="text-sm text-gray-400">{t('Nenhum banco de dados criado.')}</p>}
        <ul className="divide-y divide-panel-border text-sm">
          {data?.items.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-mono">{row.databaseName}</span> · <span className="font-mono">{row.username}</span>
                <span className="block text-xs text-gray-400">
                  {t('Criado em {date}', { date: formatDateTime(row.createdAt) })}
                  {row.passwordChangedAt ? ` · ${t('Senha trocada em {date}', { date: formatDateTime(row.passwordChangedAt) })}` : ''}
                </span>
              </span>
              <span className="flex gap-2">
                <button className="button button-secondary" disabled={rotate.isPending} onClick={() => rotate.mutate(row.id)}>{t('Trocar senha')}</button>
                <button className="button button-danger" onClick={() => setRemoving(row)}>{t('Excluir')}</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      {shown && (
        <section className="surface-panel" role="status">
          <h3 className="font-semibold">{t('Guarde a senha agora: ela não será mostrada de novo.')}</h3>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-sm">
            <dt>{t('Servidor')}</dt><dd>{shown.host}:{shown.port}</dd>
            <dt>{t('Banco')}</dt><dd>{shown.databaseName}</dd>
            <dt>{t('Usuário')}</dt><dd>{shown.username}</dd>
            <dt>{t('Senha')}</dt><dd>{shown.password}</dd>
          </dl>
          <button className="button button-secondary mt-3" onClick={() => setShown(null)}>{t('Já guardei')}</button>
        </section>
      )}
      <ConfirmDialog open={removing !== null} title={t('Excluir banco de dados?')}
        description={t('O banco {name} e todos os seus dados serão apagados. Não pode ser desfeito.', { name: removing?.databaseName ?? '' })}
        pending={remove.isPending} confirmLabel={t('Excluir')} pendingLabel={t('Excluindo...')}
        onCancel={() => setRemoving(null)} onConfirm={() => removing && remove.mutate(removing.id)} />
    </div>
  )
}
