import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { listLocations, type Location } from '@/lib/locations'
import { getErrorMessage } from '@/lib/errorHandler'
import { usePageTitle } from '@/lib/usePageTitle'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useI18n } from '@/i18n'

export default function Locations() {
  const { t } = useI18n()
  usePageTitle(t('Localizações'))
  const client = useQueryClient()
  const list = useQuery({ queryKey: ['locations'], queryFn: listLocations })
  const [editing, setEditing] = useState<Location | null>(null)
  const [deleting, setDeleting] = useState<Location | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const reset = () => { setEditing(null); setName(''); setDescription('') }
  const refresh = () => void client.invalidateQueries({ queryKey: ['locations'] })

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), description: description.trim() }
      if (editing) await api.put(`/admin/locations/${editing.id}`, body)
      else await api.post('/admin/locations', body)
    },
    onSuccess: () => { toast.success(t('Localização salva')); reset(); refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar a localização'))),
  })
  const remove = useMutation({
    mutationFn: async (location: Location) => { await api.delete(`/admin/locations/${location.id}`) },
    onSuccess: () => { toast.success(t('Localização excluída')); refresh() },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível excluir a localização'))),
    onSettled: () => setDeleting(null),
  })
  function submit(event: FormEvent) { event.preventDefault(); if (name.trim()) save.mutate() }

  return (
    <div>
      <div className="page-heading">
        <div>
          <h1>{t('Localizações')}</h1>
          <p>{t('Agrupe os nodes por onde eles estão.')}</p>
        </div>
      </div>
      <div className="grid items-start gap-4 text-sm xl:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="rounded-xl border border-panel-border bg-panel-card">
          {list.isError && <p role="alert" className="px-4 py-3 text-red-400">{t('Não foi possível carregar as localizações.')}</p>}
          {list.data?.length === 0 && <p className="px-4 py-6 text-center text-gray-400">{t('Nenhuma localização cadastrada.')}</p>}
          <ul className="divide-y divide-panel-border">
            {list.data?.map((location) => (
              <li key={location.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span><span className="font-medium text-white">{location.name}</span>
                  {location.description && <span className="ml-2 text-gray-400">{location.description}</span>}</span>
                <span className="flex items-center gap-2">
                  <span className="text-xs text-gray-400">{t('{count} nodes', { count: String(location.nodeIds.length) })}</span>
                  <button className="button button-secondary" onClick={() => { setEditing(location); setName(location.name); setDescription(location.description) }}>{t('Editar')}</button>
                  <button className="button button-danger" disabled={location.nodeIds.length > 0} onClick={() => setDeleting(location)}>{t('Excluir')}</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
        <form className="space-y-3 rounded-xl border border-panel-border bg-panel-card p-4" onSubmit={submit}>
          <h2 className="font-semibold text-white">{editing ? t('Editar localização') : t('Nova localização')}</h2>
          <label className="block text-xs text-gray-400">{t('Nome')}
            <input className="form-input" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="block text-xs text-gray-400">{t('Descrição')}
            <input className="form-input" maxLength={200} value={description} onChange={(event) => setDescription(event.target.value)} />
          </label>
          <div className="flex gap-2">
            <button className="button button-primary" disabled={!name.trim() || save.isPending}>{t('Salvar')}</button>
            {editing && <button type="button" className="button button-secondary" onClick={reset}>{t('Cancelar')}</button>}
          </div>
          <p className="text-xs text-gray-400">{t('Cada node escolhe a sua localização em Nodes, na aba Configurações.')}</p>
        </form>
      </div>
      <ConfirmDialog open={!!deleting} title={t('Excluir localização')} description={t('Deseja excluir a localização {name}?', { name: deleting?.name ?? '' })}
        pending={remove.isPending} confirmLabel={t('Excluir')} onCancel={() => setDeleting(null)} onConfirm={() => { if (deleting) remove.mutate(deleting) }} />
    </div>
  )
}
