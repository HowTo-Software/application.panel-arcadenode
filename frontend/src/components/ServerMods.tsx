import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import type { Server } from '@/types'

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

const sourceLabel: Record<WorkshopItem['modIdSource'], string> = {
  steam_metadata: 'Detectado nos metadados da Steam',
  workshop_description: 'Detectado na descrição da Workshop',
  unknown: 'Não detectado',
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof AxiosError && typeof error.response?.data?.message === 'string' ? error.response.data.message : fallback

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index])

export function ServerMods({ server }: { server: Server }) {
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
      setSearchMessage(items.length ? '' : 'Nada encontrado.')
      setKnown((current) => ({ ...current, ...Object.fromEntries(items.map((item) => [item.workshopId, item])) }))
    },
    onError: (error) => { setResults([]); setSearchMessage(messageOf(error, 'Não foi possível consultar a Workshop.')) },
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
      setNotice('Mods salvos. Inicie o servidor para aplicá-los.')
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

  if (state.isLoading) return <p className="text-sm text-gray-400">Carregando mods…</p>
  if (state.isError) return <p role="alert" className="text-sm text-red-400">{messageOf(state.error, 'Não foi possível carregar os mods.')}</p>
  if (!state.data?.supported) return <p className="text-sm text-gray-400">O gerenciamento de mods está disponível para o Project Zomboid.</p>
  if (!state.data.configFound) {
    return (
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h3 className="font-semibold">Mods do Project Zomboid</h3>
        <p className="mt-2 text-sm text-gray-300">A configuração do servidor ainda não foi criada. Inicie o servidor uma vez para gerar o arquivo e volte aqui.</p>
      </section>
    )
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold">Mods do Project Zomboid</h3>
            <p className="mt-1 text-sm text-gray-400">{workshopIds.length} {workshopIds.length === 1 ? 'item' : 'itens'} da Workshop · {modIds.length} {modIds.length === 1 ? 'mod ativo' : 'mods ativos'}</p>
          </div>
          <button className="button button-primary" disabled={!dirty || !canEdit || save.isPending} onClick={() => { setNotice(''); save.mutate() }}>
            {save.isPending ? 'Salvando…' : 'Salvar alterações'}
          </button>
        </div>
        {!canEdit && <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          Pare o servidor para alterar os mods. Você pode montar a lista, mas só poderá salvá-la com o servidor parado.
        </p>}
        {withoutModId.length > 0 && <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          {withoutModId.length === 1 ? 'Um item da Workshop não tem' : `${withoutModId.length} itens da Workshop não têm`} Mod ID na lista e não será carregado pelo jogo:{' '}
          {withoutModId.map((id) => known[id]?.name ?? id).join(', ')}.
        </p>}
        {notice && !dirty && <p role="status" className="mt-3 text-sm text-emerald-300">{notice}</p>}
        {save.isError && <p role="alert" className="mt-3 text-sm text-red-400">{messageOf(save.error, 'Não foi possível salvar os mods.')}</p>}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">Adicionar da Steam Workshop</h4>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (search.trim()) lookup.mutate(search.trim()) }}>
          <label className="sr-only" htmlFor="workshop-search">Link, número ou nome</label>
          <input id="workshop-search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={300}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm"
            placeholder={state.data.searchEnabled ? 'Link, número ou nome do mod' : 'Link ou número do item da Workshop'} />
          <button className="button button-secondary" disabled={lookup.isPending || !search.trim()}>{lookup.isPending ? 'Buscando…' : 'Buscar'}</button>
        </form>
        {!state.data.searchEnabled && <p className="mt-2 text-xs text-gray-400">A busca por nome não está configurada. Cole o link da página do mod na Workshop.</p>}
        {searchMessage && <p role="status" className="mt-2 text-sm text-gray-300">{searchMessage}</p>}
        <ul className="mt-3 space-y-3">
          {results.map((item) => <ItemCard key={item.workshopId} item={item} added={workshopIds.includes(item.workshopId)} onAdd={() => addItem(item)} />)}
        </ul>
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">Importar uma coleção</h4>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (collectionLink.trim()) importCollection.mutate(collectionLink.trim()) }}>
          <label className="sr-only" htmlFor="workshop-collection">Link da coleção</label>
          <input id="workshop-collection" value={collectionLink} onChange={(event) => setCollectionLink(event.target.value)} maxLength={300}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm" placeholder="Link ou número da coleção" />
          <button className="button button-secondary" disabled={importCollection.isPending || !collectionLink.trim()}>{importCollection.isPending ? 'Lendo…' : 'Ler coleção'}</button>
        </form>
        {importCollection.isError && <p role="alert" className="mt-2 text-sm text-red-400">{messageOf(importCollection.error, 'Não foi possível ler a coleção.')}</p>}
        {collection && (
          <div className="mt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-gray-300"><strong>{collection.name}</strong> · {collection.items.length} de {collection.total} itens disponíveis</p>
              <button className="button button-secondary" onClick={() => collection.items.forEach(addItem)}>Adicionar todos</button>
            </div>
            {collection.unavailableIds.length > 0 && <p className="mt-1 text-xs text-gray-400">Indisponíveis ou privados: {collection.unavailableIds.join(', ')}</p>}
            <ul className="mt-3 space-y-3">
              {collection.items.map((item) => <ItemCard key={item.workshopId} item={item} added={workshopIds.includes(item.workshopId)} onAdd={() => addItem(item)} />)}
            </ul>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">Itens da Workshop ({workshopIds.length})</h4>
        {workshopIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">Nenhum item da Workshop.</p> : (
          <ul className="mt-3 divide-y divide-panel-border">
            {workshopIds.map((id) => (
              <li key={id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate">{known[id]?.name ?? (details.isLoading ? 'Carregando…' : `Item ${id}`)}</span>
                  <span className="text-xs text-gray-400">{id}{known[id] && known[id].modIds.length > 0 ? ` · ${known[id].modIds.join(', ')}` : ''}</span>
                </span>
                <button className="text-red-300 hover:underline" onClick={() => removeItem(id)}>Remover</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">Mod IDs e ordem de carregamento ({modIds.length})</h4>
        <p className="mt-1 text-xs text-gray-400">O jogo carrega os mods nesta ordem. Coloque primeiro as bibliotecas das quais outros mods dependem.</p>
        {modIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">Nenhum mod ativo.</p> : (
          <ol className="mt-3 divide-y divide-panel-border">
            {modIds.map((mod, index) => (
              <li key={mod} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span className="min-w-0 truncate"><span className="mr-2 text-xs text-gray-500">{index + 1}</span>{mod}</span>
                <span className="flex shrink-0 gap-2 text-xs">
                  <button aria-label={`Subir ${mod}`} disabled={index === 0} className="hover:underline disabled:opacity-30" onClick={() => move(index, -1)}>Subir</button>
                  <button aria-label={`Descer ${mod}`} disabled={index === modIds.length - 1} className="hover:underline disabled:opacity-30" onClick={() => move(index, 1)}>Descer</button>
                  <button aria-label={`Remover ${mod}`} className="text-red-300 hover:underline" onClick={() => setModIds((current) => current.filter((value) => value !== mod))}>Remover</button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={addManual}>
          <label className="sr-only" htmlFor="manual-mod">Mod ID</label>
          <input id="manual-mod" value={manualMod} onChange={(event) => setManualMod(event.target.value)} maxLength={128}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm" placeholder="Adicionar um Mod ID manualmente" />
          <button className="button button-secondary" disabled={!manualMod.trim() || manualMod.includes(';')}>Adicionar</button>
        </form>
      </section>
    </div>
  )
}

function ItemCard({ item, added, onAdd }: { item: WorkshopItem; added: boolean; onAdd: () => void }) {
  return (
    <li className="flex gap-3 rounded-lg border border-panel-border p-3">
      {item.image && <img src={item.image} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded object-cover" />}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{item.name}</p>
        <p className="text-xs text-gray-400">
          {item.workshopId}{item.subscriptions !== null ? ` · ${item.subscriptions.toLocaleString('pt-BR')} inscritos` : ''}{item.tags.length ? ` · ${item.tags.slice(0, 4).join(', ')}` : ''}
        </p>
        <p className="mt-1 line-clamp-2 text-xs text-gray-300">{item.description}</p>
        <p className={`mt-1 text-xs ${item.modIds.length ? 'text-emerald-300' : 'text-amber-300'}`}>
          {item.modIds.length ? `Mod ID: ${item.modIds.join(', ')} · ${sourceLabel[item.modIdSource]}` : 'Mod ID não detectado: adicione-o manualmente depois de incluir o item.'}
        </p>
      </div>
      <button className="button button-secondary self-start" disabled={added} onClick={onAdd}>{added ? 'Adicionado' : 'Adicionar'}</button>
    </li>
  )
}
