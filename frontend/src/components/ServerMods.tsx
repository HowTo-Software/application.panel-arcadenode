import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import type { Server } from '@/types'

import { useI18n, msg, translate, formatNumber } from '@/i18n'
interface WorkshopItem {
  workshopId: string
  name: string
  image: string | null
  description: string
  tags: string[]
  subscriptions: number | null
  modIds: string[]
  modIdSource: 'steam_metadata' | 'workshop_description' | 'unknown'
}

interface ModsState {
  supported: boolean
  game: string
  configFound?: boolean
  searchEnabled: boolean
  status?: string
  canEdit?: boolean
  workshopIds?: string[]
  modIds?: string[]
  revision?: string
}

interface Collection {
  collectionId: string
  name: string
  total: number
  items: WorkshopItem[]
  unavailableIds: string[]
}

interface InstalledMod { workshopId: string; modId: string; name: string | null; require: string[] }
interface InstalledState { items: InstalledMod[]; missingRequirements: { mod: string; requires: string }[] }
interface LogMod { mod: string; occurrences: number; recommendation: 'check_dependencies' | 'update_or_remove' | 'investigate'; modId: string | null; workshopId: string | null }
interface LogState { file: string; mods: LogMod[] }

const adviceLabel: Record<LogMod['recommendation'], string> = {
  check_dependencies: msg('Arquivos não encontrados: confira se as dependências deste mod estão instaladas.'),
  update_or_remove: msg('Erros em excesso: atualize o mod ou considere removê-lo.'),
  investigate: msg('Poucos erros: observe e investigue antes de remover.'),
}

const sourceLabel: Record<WorkshopItem['modIdSource'], string> = {
  steam_metadata: msg('Detectado nos metadados da Steam'),
  workshop_description: msg('Detectado na descrição da Workshop'),
  unknown: msg('Não detectado'),
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof AxiosError && typeof error.response?.data?.message === 'string' ? translate(error.response.data.message) : fallback

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index])

export function ServerMods({ server }: { server: Server }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const base = `/servers/${server.id}/mods`
  const state = useQuery({ queryKey: ['mods', server.id], queryFn: async () => (await api.get<ModsState>(base)).data })
  const [workshopIds, setWorkshopIds] = useState<string[]>([])
  const [modIds, setModIds] = useState<string[]>([])
  const [known, setKnown] = useState<Record<string, WorkshopItem>>({})
  const [revision, setRevision] = useState('')
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<WorkshopItem[]>([])
  const [searchMessage, setSearchMessage] = useState('')
  const [collectionLink, setCollectionLink] = useState('')
  const [collection, setCollection] = useState<Collection | null>(null)
  const [manualMod, setManualMod] = useState('')
  const [notice, setNotice] = useState('')

  // Start the editable draft from what the server's file currently says.
  useEffect(() => {
    if (!state.data?.configFound) return
    setWorkshopIds(state.data.workshopIds ?? [])
    setModIds(state.data.modIds ?? [])
    setRevision(state.data.revision ?? '')
  }, [state.data])

  const installedKey = (state.data?.workshopIds ?? []).join(',')
  const details = useQuery({
    queryKey: ['mods-details', server.id, installedKey],
    enabled: !!installedKey,
    queryFn: async () => (await api.post<{ items: WorkshopItem[] }>(`${base}/workshop/details`, { ids: state.data?.workshopIds ?? [] })).data.items,
    staleTime: 10 * 60_000,
  })
  useEffect(() => {
    if (!details.data) return
    setKnown((current) => ({ ...current, ...Object.fromEntries(details.data.map((item) => [item.workshopId, item])) }))
  }, [details.data])

  const installed = useQuery({
    queryKey: ['mods-installed', server.id],
    enabled: !!state.data?.configFound,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: async () => (await api.get<InstalledState>(`${base}/installed`)).data,
  })
  const logAdvice = useQuery({
    queryKey: ['mods-log-advice', server.id],
    enabled: false,
    retry: false,
    queryFn: async () => (await api.get<LogState>(`/servers/${server.id}/assistant/log-report`)).data,
  })

  const canEdit = state.data?.canEdit === true
  const dirty = !!state.data?.configFound && (!sameList(workshopIds, state.data.workshopIds ?? []) || !sameList(modIds, state.data.modIds ?? []))
  // A Workshop item without a Mod ID in the list downloads but never loads.
  const withoutModId = useMemo(() => workshopIds.filter((id) => {
    const item = known[id]
    return item && item.modIds.length > 0 && !item.modIds.some((mod) => modIds.includes(mod))
  }), [workshopIds, known, modIds])

  const lookup = useMutation({
    mutationFn: async (query: string) => (await api.get<{ items: WorkshopItem[] }>(`${base}/workshop/lookup`, { params: { q: query, page: 1 } })).data.items,
    onSuccess: (items) => {
      setResults(items)
      setSearchMessage(items.length ? '' : t('Nada encontrado.'))
      setKnown((current) => ({ ...current, ...Object.fromEntries(items.map((item) => [item.workshopId, item])) }))
    },
    onError: (error) => { setResults([]); setSearchMessage(messageOf(error, t('Não foi possível consultar a Workshop.'))) },
  })
  const importCollection = useMutation({
    mutationFn: async (link: string) => (await api.post<Collection>(`${base}/workshop/collection`, { link })).data,
    onSuccess: (data) => {
      setCollection(data)
      setKnown((current) => ({ ...current, ...Object.fromEntries(data.items.map((item) => [item.workshopId, item])) }))
    },
    onError: () => setCollection(null),
  })
  const save = useMutation({
    mutationFn: async () => (await api.put<{ workshopIds: string[]; modIds: string[]; revision: string }>(base, { workshopIds, modIds, revision })).data,
    onSuccess: async () => {
      setNotice(t('Mods salvos. Inicie o servidor para aplicá-los.'))
      await queryClient.invalidateQueries({ queryKey: ['mods', server.id] })
    },
    onError: async (error) => {
      if (error instanceof AxiosError && error.response?.data?.code === 'revision') await queryClient.invalidateQueries({ queryKey: ['mods', server.id] })
    },
  })

  function addItem(item: WorkshopItem) {
    setNotice('')
    setWorkshopIds((current) => current.includes(item.workshopId) ? current : [...current, item.workshopId])
    setModIds((current) => [...current, ...item.modIds.filter((mod) => !current.includes(mod))])
  }

  function removeItem(id: string) {
    setNotice('')
    setWorkshopIds((current) => current.filter((value) => value !== id))
    // Remove only the Mod IDs this item brought, unless another installed item also provides them.
    const mine = known[id]?.modIds ?? []
    const others = new Set(workshopIds.filter((value) => value !== id).flatMap((value) => known[value]?.modIds ?? []))
    setModIds((current) => current.filter((mod) => !mine.includes(mod) || others.has(mod)))
  }

  /** Takes a mod out of the draft (it is only saved when the owner saves), and its Workshop item when nothing else of it stays. */
  function removeFromLog(mod: LogMod) {
    if (!mod.modId) return
    if (!window.confirm(t('Remover "{mod}" da lista de mods? A alteração só vale depois de salvar, com o servidor parado.', { mod: mod.mod }))) return
    setNotice('')
    const remaining = modIds.filter((value) => value !== mod.modId)
    setModIds(remaining)
    const siblings = (installed.data?.items ?? []).filter((item) => item.workshopId === mod.workshopId).map((item) => item.modId)
    if (mod.workshopId && !siblings.some((id) => remaining.includes(id))) setWorkshopIds((current) => current.filter((value) => value !== mod.workshopId))
  }

  function move(index: number, direction: -1 | 1) {
    setModIds((current) => {
      const target = index + direction
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  function addManual(event: FormEvent) {
    event.preventDefault()
    const value = manualMod.trim()
    if (!value || value.includes(';') || value.length > 128) return
    setModIds((current) => current.includes(value) ? current : [...current, value])
    setManualMod('')
  }

  if (state.isLoading) return <p className="text-sm text-gray-400">{t('Carregando mods…')}</p>
  if (state.isError) return <p role="alert" className="text-sm text-red-400">{messageOf(state.error, t('Não foi possível carregar os mods.'))}</p>
  if (!state.data?.supported) return <p className="text-sm text-gray-400">{t('O gerenciamento de mods está disponível para o Project Zomboid.')}</p>
  if (!state.data.configFound) {
    return (
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h3 className="font-semibold">{t('Mods do Project Zomboid')}</h3>
        <p className="mt-2 text-sm text-gray-300">{t('A configuração do servidor ainda não foi criada. Inicie o servidor uma vez para gerar o arquivo e volte aqui.')}</p>
      </section>
    )
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold">{t('Mods do Project Zomboid')}</h3>
            <p className="mt-1 text-sm text-gray-400">{t('{items} da Workshop · {mods}', { items: workshopIds.length === 1 ? t('1 item') : t('{count} itens', { count: workshopIds.length }), mods: modIds.length === 1 ? t('1 mod ativo') : t('{count} mods ativos', { count: modIds.length }) })}</p>
          </div>
          <button className="button button-primary" disabled={!dirty || !canEdit || save.isPending} onClick={() => { setNotice(''); save.mutate() }}>
            {save.isPending ? t('Salvando…') : t('Salvar alterações')}
          </button>
        </div>
        {canEdit && state.data?.status === 'Running' && <p role="status" className="mt-3 text-sm text-gray-400">{t('Servidor ligado: a lista salva vale a partir do próximo reinício. Se ele acabou de ligar, espere o jogo terminar de carregar antes de salvar.')}</p>}
        {!canEdit && <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{t('Os mods não podem ser alterados agora (servidor suspenso ou em instalação).')}</p>}
        {withoutModId.length > 0 && <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          {withoutModId.length === 1 ? t('Um item da Workshop não tem') : t('{length} itens da Workshop não têm', { length: withoutModId.length })}{' '}{t('Mod ID na lista e não será carregado pelo jogo:')}{' '}
          {withoutModId.map((id) => known[id]?.name ?? id).join(', ')}.
        </p>}
        {notice && !dirty && <p role="status" className="mt-3 text-sm text-emerald-300">{notice}</p>}
        {save.isError && <p role="alert" className="mt-3 text-sm text-red-400">{messageOf(save.error, t('Não foi possível salvar os mods.'))}</p>}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-medium">{t('Recomendações pelo log')}</h4>
          <button className="button button-secondary" disabled={logAdvice.isFetching} onClick={() => void logAdvice.refetch()}>
            {logAdvice.isFetching ? t('Analisando…') : t('Analisar o log mais recente')}
          </button>
        </div>
        {logAdvice.isError && <p role="alert" className="mt-2 text-sm text-red-400">{messageOf(logAdvice.error, t('Não foi possível analisar o log.'))}</p>}
        {logAdvice.data && logAdvice.data.mods.length === 0 && <p className="mt-2 text-sm text-emerald-300">{t('Nenhum mod com erros Lua neste log.')}</p>}
        {logAdvice.data && logAdvice.data.mods.length > 0 && (
          <ul className="mt-3 space-y-2">
            {logAdvice.data.mods.map((mod) => (
              <li key={mod.mod} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-panel-border p-3 text-sm">
                <span className="min-w-0">
                  <span className="block font-medium">{mod.mod} <span className="text-gray-400">· {t('{count} ocorrências', { count: formatNumber(mod.occurrences) })}</span></span>
                  <span className="text-xs text-amber-300">{t(adviceLabel[mod.recommendation])}</span>
                </span>
                {mod.modId && modIds.includes(mod.modId)
                  ? <button className="button button-secondary" disabled={!canEdit} title={canEdit ? undefined : t('Os mods não podem ser alterados agora (servidor suspenso ou em instalação).')} onClick={() => removeFromLog(mod)}>{t('Remover da lista')}</button>
                  : <span className="text-xs text-gray-400">{mod.modId ? t('Já fora da lista') : t('Mod ID não encontrado nos arquivos do servidor')}</span>}
              </li>
            ))}
          </ul>
        )}
        {(installed.data?.missingRequirements.length ?? 0) > 0 && (
          <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            {t('Dependências ausentes nos arquivos do servidor:')}{' '}{installed.data!.missingRequirements.map((item) => `${item.mod} → ${item.requires}`).join(', ')}.
          </p>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">{t('Adicionar da Steam Workshop')}</h4>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (search.trim()) lookup.mutate(search.trim()) }}>
          <label className="sr-only" htmlFor="workshop-search">{t('Link, número ou nome')}</label>
          <input id="workshop-search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={300}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm"
            placeholder={state.data.searchEnabled ? t('Link, número ou nome do mod') : t('Link ou número do item da Workshop')} />
          <button className="button button-secondary" disabled={lookup.isPending || !search.trim()}>{lookup.isPending ? t('Buscando…') : t('Buscar')}</button>
        </form>
        {!state.data.searchEnabled && <p className="mt-2 text-xs text-gray-400">{t('A busca por nome não está configurada. Cole o link da página do mod na Workshop.')}</p>}
        {searchMessage && <p role="status" className="mt-2 text-sm text-gray-300">{searchMessage}</p>}
        <ul className="mt-3 space-y-3">
          {results.map((item) => <ItemCard key={item.workshopId} item={item} added={workshopIds.includes(item.workshopId)} onAdd={() => addItem(item)} />)}
        </ul>
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">{t('Importar uma coleção')}</h4>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (collectionLink.trim()) importCollection.mutate(collectionLink.trim()) }}>
          <label className="sr-only" htmlFor="workshop-collection">{t('Link da coleção')}</label>
          <input id="workshop-collection" value={collectionLink} onChange={(event) => setCollectionLink(event.target.value)} maxLength={300}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm" placeholder={t('Link ou número da coleção')} />
          <button className="button button-secondary" disabled={importCollection.isPending || !collectionLink.trim()}>{importCollection.isPending ? t('Lendo…') : t('Ler coleção')}</button>
        </form>
        {importCollection.isError && <p role="alert" className="mt-2 text-sm text-red-400">{messageOf(importCollection.error, t('Não foi possível ler a coleção.'))}</p>}
        {collection && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-gray-300"><strong>{collection.name}</strong> · {t('{available} de {total} itens disponíveis', { available: collection.items.length, total: collection.total })}</p>
              <button className="button button-secondary" onClick={() => collection.items.forEach(addItem)}>{t('Adicionar todos')}</button>
            </div>
            {collection.unavailableIds.length > 0 && <p className="mt-1 text-xs text-gray-400">{t('Indisponíveis ou privados:')}{' '}{collection.unavailableIds.join(', ')}</p>}
            <ul className="mt-3 space-y-3">
              {collection.items.map((item) => <ItemCard key={item.workshopId} item={item} added={workshopIds.includes(item.workshopId)} onAdd={() => addItem(item)} />)}
            </ul>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">{t('Itens da Workshop ({count})', { count: workshopIds.length })}</h4>
        {workshopIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">{t('Nenhum item da Workshop.')}</p> : (
          <ul className="mt-3 divide-y divide-panel-border">
            {workshopIds.map((id) => (
              <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate">{known[id]?.name ?? (details.isLoading ? t('Carregando…') : t('Item {id}', { id }))}</span>
                  <span className="text-xs text-gray-400">{id}{known[id] && known[id].modIds.length > 0 ? ` · ${known[id].modIds.join(', ')}` : ''}</span>
                </span>
                <button className="text-red-300 hover:underline" onClick={() => removeItem(id)}>{t('Remover')}</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">{t('Mod IDs e ordem de carregamento ({count})', { count: modIds.length })}</h4>
        <p className="mt-1 text-xs text-gray-400">{t('O jogo carrega os mods nesta ordem. Coloque primeiro as bibliotecas das quais outros mods dependem.')}</p>
        {modIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">{t('Nenhum mod ativo.')}</p> : (
          <ol className="mt-3 divide-y divide-panel-border">
            {modIds.map((mod, index) => (
              <li key={mod} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span className="min-w-0 truncate"><span className="mr-2 text-xs text-gray-500">{index + 1}</span>{mod}</span>
                <span className="flex shrink-0 gap-2 text-xs">
                  <button aria-label={t('Subir {mod}', { mod })} disabled={index === 0} className="hover:underline disabled:opacity-30" onClick={() => move(index, -1)}>{t('Subir')}</button>
                  <button aria-label={t('Descer {mod}', { mod })} disabled={index === modIds.length - 1} className="hover:underline disabled:opacity-30" onClick={() => move(index, 1)}>{t('Descer')}</button>
                  <button aria-label={t('Remover {mod}', { mod })} className="text-red-300 hover:underline" onClick={() => setModIds((current) => current.filter((value) => value !== mod))}>{t('Remover')}</button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={addManual}>
          <label className="sr-only" htmlFor="manual-mod">{t('Mod ID')}</label>
          <input id="manual-mod" value={manualMod} onChange={(event) => setManualMod(event.target.value)} maxLength={128}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm" placeholder={t('Adicionar um Mod ID manualmente')} />
          <button className="button button-secondary" disabled={!manualMod.trim() || manualMod.includes(';')}>{t('Adicionar')}</button>
        </form>
      </section>
    </div>
  )
}

function ItemCard({ item, added, onAdd }: { item: WorkshopItem; added: boolean; onAdd: () => void }) {
  const { t } = useI18n()
  return (
    <li className="flex gap-3 rounded-lg border border-panel-border p-3">
      {item.image && <img src={item.image} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded object-cover" />}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{item.name}</p>
        <p className="text-xs text-gray-400">
          {item.workshopId}{item.subscriptions !== null ? ` · ${t('{count} inscritos', { count: formatNumber(item.subscriptions) })}` : ''}{item.tags.length ? ` · ${item.tags.slice(0, 4).join(', ')}` : ''}
        </p>
        <p className="mt-1 line-clamp-2 text-xs text-gray-300">{item.description}</p>
        <p className={`mt-1 text-xs ${item.modIds.length ? 'text-emerald-300' : 'text-amber-300'}`}>
          {item.modIds.length ? t('Mod ID: {v1} · {v2}', { v1: item.modIds.join(', '), v2: t(sourceLabel[item.modIdSource]) }) : t('Mod ID não detectado: adicione-o manualmente depois de incluir o item.')}
        </p>
      </div>
      <button className="button button-secondary self-start" disabled={added} onClick={onAdd}>{added ? t('Adicionado') : t('Adicionar')}</button>
    </li>
  )
}
