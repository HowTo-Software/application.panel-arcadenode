import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import type { Server } from '@/types'
import { WorkshopCards, WorkshopDetails } from '@/components/mods/WorkshopCatalog'
import {
  addSelection, moveValue, parseManualModIds, removeSelection, sameList, toggleModId, uniqueValues, type WorkshopItem,
} from '@/lib/mods/workshopSelection'
import { useI18n, msg, translate, formatNumber } from '@/i18n'

interface ModsState {
  supported: boolean
  game: string
  configFound?: boolean
  searchEnabled: boolean
  path?: string
  status?: string
  canEdit?: boolean
  workshopIds?: string[]
  modIds?: string[]
  revision?: string
}

interface CatalogPage { items: WorkshopItem[]; total: number; page: number; perPage: number; direct?: boolean }
interface Collection { collectionId: string; name: string; total: number; items: WorkshopItem[]; unavailableIds: string[] }
interface InstalledMod { workshopId: string; modId: string; name: string | null; require: string[] }
interface InstalledState { items: InstalledMod[]; missingRequirements: { mod: string; requires: string }[] }
interface LogMod { mod: string; occurrences: number; recommendation: 'check_dependencies' | 'update_or_remove' | 'investigate'; modId: string | null; workshopId: string | null }
interface LogState { file: string; mods: LogMod[] }

type BrowseMode = 'trending' | 'most_subscribed' | 'recent'
type CatalogMode = BrowseMode | 'installed' | 'search'

const browseTabs: [BrowseMode, string][] = [
  ['trending', msg('Mods em alta')],
  ['most_subscribed', msg('Mais inscritos')],
  ['recent', msg('Atualizados recentemente')],
]

// Steam's own tag names: they are sent to Steam as they are.
const categories = ['Build 42', 'Build 41', 'Framework', 'Map', 'Items', 'Clothing/Armor', 'Building', 'Food', 'Farming', 'Interface', 'Balance', 'Language/Translation']

const adviceLabel: Record<LogMod['recommendation'], string> = {
  check_dependencies: msg('Arquivos não encontrados: confira se as dependências deste mod estão instaladas.'),
  update_or_remove: msg('Erros em excesso: atualize o mod ou considere removê-lo.'),
  investigate: msg('Poucos erros: observe e investigue antes de remover.'),
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof AxiosError && typeof error.response?.data?.message === 'string' ? translate(error.response.data.message) : fallback

const placeholderItem = (workshopId: string, name: string): WorkshopItem =>
  ({ workshopId, name, image: null, description: '', tags: [], subscriptions: null, score: null, updatedAt: null, modIds: [], modIdSource: 'unknown' })

const card = 'rounded-xl border border-panel-border bg-panel-card p-4'
const field = 'min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm'
const chip = (active: boolean) =>
  `rounded-full border px-3 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-panel-border text-gray-300 hover:border-gray-500'}`
const warningBox = 'rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200'

export function ServerMods({ server }: { server: Server }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const base = `/servers/${server.id}/mods`
  const state = useQuery({ queryKey: ['mods', server.id], queryFn: async () => (await api.get<ModsState>(base)).data })

  const [workshopIds, setWorkshopIds] = useState<string[]>([])
  const [modIds, setModIds] = useState<string[]>([])
  const [revision, setRevision] = useState('')
  const [known, setKnown] = useState<Record<string, WorkshopItem>>({})
  const [chosenMode, setChosenMode] = useState<CatalogMode | null>(null)
  const [search, setSearch] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [selected, setSelected] = useState<Map<string, WorkshopItem>>(new Map())
  const [detail, setDetail] = useState<WorkshopItem | null>(null)
  const [collectionLink, setCollectionLink] = useState('')
  const [manualMod, setManualMod] = useState('')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')

  // The draft follows the server's file, but never loses unsaved edits: the game rewrites its ini while starting.
  const serverLists = useRef<{ workshopIds: string[]; modIds: string[] } | null>(null)
  const draft = useRef({ workshopIds, modIds })
  draft.current = { workshopIds, modIds }
  const [changedOutside, setChangedOutside] = useState(false)
  const adopt = useCallback((lists: { workshopIds: string[]; modIds: string[] }) => {
    serverLists.current = lists
    setWorkshopIds(lists.workshopIds)
    setModIds(lists.modIds)
    setChangedOutside(false)
  }, [])
  useEffect(() => {
    if (!state.data?.configFound) return
    setRevision(state.data.revision ?? '')
    const next = { workshopIds: state.data.workshopIds ?? [], modIds: state.data.modIds ?? [] }
    const previous = serverLists.current
    const same = (a: typeof next, b: typeof next) => sameList(a.workshopIds, b.workshopIds) && sameList(a.modIds, b.modIds)
    if (!previous || same(draft.current, previous) || same(draft.current, next)) adopt(next)
    else if (!same(previous, next)) { serverLists.current = next; setChangedOutside(true) }
  }, [state.data, adopt])

  const searchEnabled = state.data?.searchEnabled === true
  const canEdit = state.data?.canEdit === true
  const running = state.data?.status === 'Running'
  // Browsing needs a Steam key; without one the page opens on what the server already has.
  const mode: CatalogMode = chosenMode ?? (searchEnabled ? 'trending' : 'installed')

  const remember = useCallback((items: WorkshopItem[]) => {
    setKnown((current) => ({ ...current, ...Object.fromEntries(items.map((item) => [item.workshopId, item])) }))
  }, [])

  const catalog = useInfiniteQuery({
    queryKey: ['mods-catalog', server.id, mode, mode === 'search' ? submitted : '', mode === 'search' ? '' : tags.join('|')],
    enabled: state.data?.configFound === true && mode !== 'installed',
    initialPageParam: 1,
    retry: false,
    staleTime: 2 * 60_000,
    queryFn: async ({ pageParam }) => {
      const data = mode === 'search'
        ? (await api.get<CatalogPage>(`${base}/workshop/lookup`, { params: { q: submitted, page: pageParam } })).data
        : (await api.get<CatalogPage>(`${base}/workshop/browse`, { params: { mode, page: pageParam, tags }, paramsSerializer: { indexes: null } })).data
      remember(data.items)
      return data
    },
    getNextPageParam: (last) => (!last.direct && last.page * last.perPage < last.total ? last.page + 1 : undefined),
  })

  const installedKey = (state.data?.workshopIds ?? []).join(',')
  const details = useQuery({
    queryKey: ['mods-details', server.id, installedKey],
    enabled: !!installedKey,
    retry: false,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      // The details endpoint takes up to 100 items per request.
      const ids = state.data?.workshopIds ?? []
      const items: WorkshopItem[] = []
      for (let start = 0; start < ids.length; start += 100)
        items.push(...(await api.post<{ items: WorkshopItem[] }>(`${base}/workshop/details`, { ids: ids.slice(start, start + 100) })).data.items)
      return items
    },
  })
  useEffect(() => { if (details.data) remember(details.data) }, [details.data, remember])

  const installed = useQuery({
    queryKey: ['mods-installed', server.id],
    enabled: !!state.data?.configFound,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => (await api.get<InstalledState>(`${base}/installed`)).data,
  })
  const logAdvice = useQuery({
    queryKey: ['mods-log-advice', server.id],
    enabled: false,
    retry: false,
    queryFn: async () => (await api.get<LogState>(`/servers/${server.id}/assistant/log-report`)).data,
  })

  // Mod IDs of an item: what Steam announces plus what its downloaded mod.info files declare.
  const diskMods = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const mod of installed.data?.items ?? []) (map[mod.workshopId] ??= []).push(mod.modId)
    return map
  }, [installed.data])
  const modsOf = useCallback((id: string) => uniqueValues([...(known[id]?.modIds ?? []), ...(diskMods[id] ?? [])]), [known, diskMods])
  const nameOf = (id: string) => known[id]?.name ?? t('Item {id}', { id })

  const dirty = !!state.data?.configFound && (!sameList(workshopIds, state.data.workshopIds ?? []) || !sameList(modIds, state.data.modIds ?? []))
  const configured = useMemo(() => new Set(workshopIds), [workshopIds])
  // A Workshop item with known Mod IDs but none in the list downloads and never loads.
  const withoutModId = workshopIds.filter((id) => modsOf(id).length > 0 && !modsOf(id).some((mod) => modIds.includes(mod)))

  // Nothing is known about these yet: the game downloads them, and their mod.info then names the Mod IDs.
  const unknownModId = workshopIds.filter((id) => modsOf(id).length === 0)

  const importCollection = useMutation({
    mutationFn: async (link: string) => (await api.post<Collection>(`${base}/workshop/collection`, { link })).data,
    onSuccess: (data) => remember(data.items),
  })

  const save = useMutation({
    mutationFn: async (restart: boolean) => {
      await api.put(base, { workshopIds, modIds, revision })
      if (!restart) return { restarted: false, restartError: '' }
      try {
        const { data } = await api.post(`/servers/${server.id}/power`, { action: 'restart' }, { timeout: 145_000 })
        if (data?.success === false)
          return { restarted: false, restartError: t('A lista foi salva, mas o servidor não confirmou o reinício. Se o jogo travou, use Forçar parada e inicie de novo.') }
        return { restarted: true, restartError: '' }
      } catch (error) {
        return { restarted: false, restartError: messageOf(error, t('A lista foi salva, mas não foi possível reiniciar o servidor.')) }
      }
    },
    onSuccess: async (result) => {
      setNotice(result.restartError || (result.restarted ? t('Mods salvos; reinício solicitado.') : t('Mods salvos. Eles valem a partir do próximo início do servidor.')))
      await queryClient.invalidateQueries({ queryKey: ['mods', server.id] })
      await queryClient.invalidateQueries({ queryKey: ['mods-installed', server.id] })
    },
    onError: async (error) => {
      if (error instanceof AxiosError && error.response?.data?.code === 'revision') await queryClient.invalidateQueries({ queryKey: ['mods', server.id] })
    },
  })

  function addItems(items: WorkshopItem[]) {
    let next = { workshopIds, modIds }
    for (const item of items)
      next = addSelection(next.workshopIds, next.modIds, item.workshopId, uniqueValues([...item.modIds, ...(diskMods[item.workshopId] ?? [])]))
    remember(items)
    setNotice('')
    setWorkshopIds(next.workshopIds)
    setModIds(next.modIds)
  }

  function toggleSelected(item: WorkshopItem) {
    setSelected((current) => {
      const next = new Map(current)
      if (!next.delete(item.workshopId)) next.set(item.workshopId, item)
      return next
    })
  }

  function removeItem(id: string) {
    const next = removeSelection(workshopIds, modIds, id, modsOf)
    setNotice('')
    setWorkshopIds(next.workshopIds)
    setModIds(next.modIds)
  }

  function activateTyped(id: string) {
    const values = parseManualModIds(drafts[id] ?? '')
    if (!values.length) return
    setModIds((current) => uniqueValues([...current, ...values]))
    setDrafts((current) => ({ ...current, [id]: '' }))
  }

  function addManual(event: FormEvent) {
    event.preventDefault()
    const values = parseManualModIds(manualMod)
    if (!values.length) return
    setNotice('')
    setModIds((current) => uniqueValues([...current, ...values]))
    setManualMod('')
  }

  function runSearch(event: FormEvent) {
    event.preventDefault()
    if (!search.trim()) return
    setSubmitted(search.trim())
    setChosenMode('search')
  }

  function toggleTag(tag: string) {
    setTags((current) => toggleModId(current, tag).slice(0, 8))
    if (mode === 'installed' || mode === 'search') setChosenMode('trending')
  }

  /** Takes a mod out of the draft, and its Workshop item when nothing else of it stays. */
  function removeFromLog(mod: LogMod) {
    if (!mod.modId) return
    if (!window.confirm(t('Remover "{mod}" da lista de mods? A alteração só vale depois de salvar.', { mod: mod.mod }))) return
    setNotice('')
    const remaining = modIds.filter((value) => value !== mod.modId)
    setModIds(remaining)
    if (mod.workshopId && !(diskMods[mod.workshopId] ?? []).some((id) => remaining.includes(id)))
      setWorkshopIds((current) => current.filter((value) => value !== mod.workshopId))
  }

  if (state.isLoading) return <p className="text-sm text-gray-400">{t('Carregando mods…')}</p>
  if (state.isError) return <p role="alert" className="text-sm text-red-400">{messageOf(state.error, t('Não foi possível carregar os mods.'))}</p>
  if (!state.data?.supported) return <p className="text-sm text-gray-400">{t('O gerenciamento de mods está disponível para o Project Zomboid.')}</p>
  if (!state.data.configFound) {
    return (
      <section className={card}>
        <h3 className="font-semibold">{t('Mods do Project Zomboid')}</h3>
        <p className="mt-2 text-sm text-gray-300">{t('A configuração do servidor ainda não foi criada. Inicie o servidor uma vez para gerar o arquivo e volte aqui.')}</p>
      </section>
    )
  }

  const visible = mode === 'installed'
    ? workshopIds.map((id) => ({ ...(known[id] ?? placeholderItem(id, nameOf(id))), modIds: modsOf(id) }))
    : uniqueById(catalog.data?.pages.flatMap((page) => page.items) ?? [])
  const total = catalog.data?.pages[0]?.total ?? 0

  return (
    <div className="space-y-4">
      <header className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div className="min-w-0">
          <h3 className="font-semibold">{t('Mods do Project Zomboid')}</h3>
          <p className="truncate text-xs text-gray-400">{state.data.path}</p>
        </div>
        <span role="status" className="rounded-full border border-panel-border px-3 py-1 text-xs">
          <span className={dirty ? 'text-amber-300' : 'text-emerald-300'}>● </span>{dirty ? t('Alterações pendentes') : t('Configuração sincronizada')}
        </span>
      </header>

      {running && canEdit && <p role="status" className="text-sm text-gray-400">{t('Servidor ligado: a lista salva vale a partir do próximo reinício. Se ele acabou de ligar, espere o jogo terminar de carregar antes de salvar.')}</p>}
      {!canEdit && <p role="status" className={warningBox}>{t('Os mods não podem ser alterados agora (servidor suspenso ou em instalação).')}</p>}
      {withoutModId.length > 0 && <p role="status" className={warningBox}>
        {withoutModId.length === 1 ? t('Um item da Workshop não tem') : t('{length} itens da Workshop não têm', { length: withoutModId.length })}{' '}{t('Mod ID na lista e não será carregado pelo jogo:')}{' '}
        {withoutModId.map(nameOf).join(', ')}.
      </p>}

      {unknownModId.length > 0 && (
        <div role="status" className={`${warningBox} flex flex-wrap items-center justify-between gap-2`}>
          <span className="min-w-0 flex-1">{t('{count} item(ns) sem Mod ID. Salve e reinicie o servidor para ele baixar; depois ative o Mod ID na lista lateral.', { count: unknownModId.length })}</span>
          <button type="button" className="button button-secondary" disabled={installed.isFetching} onClick={() => void installed.refetch()}>{installed.isFetching ? t('Lendo…') : t('Reler arquivos baixados')}</button>
        </div>
      )}
      {changedOutside && (
        <div role="alert" className={`${warningBox} flex flex-wrap items-center justify-between gap-2`}>
          <span className="min-w-0 flex-1">{t('A lista no servidor mudou enquanto você editava. Suas alterações foram mantidas; salvar substitui a lista do servidor.')}</span>
          <button type="button" className="button button-secondary" onClick={() => adopt(serverLists.current!)}>{t('Descartar e carregar a do servidor')}</button>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(17rem,20rem)]">
        <main className={`${card} min-w-0 space-y-3`}>
          <nav className="flex flex-wrap gap-2" aria-label={t('Catálogo da Workshop')}>
            {browseTabs.map(([value, label]) => (
              <button key={value} type="button" className={chip(mode === value)} aria-pressed={mode === value} disabled={!searchEnabled} onClick={() => setChosenMode(value)}>{t(label)}</button>
            ))}
            <button type="button" className={chip(mode === 'installed')} aria-pressed={mode === 'installed'} onClick={() => setChosenMode('installed')}>{t('Instalados')} ({workshopIds.length})</button>
          </nav>

          {searchEnabled && (
            <div className="flex flex-wrap gap-1.5" aria-label={t('Categorias')}>
              <button type="button" className={chip(tags.length === 0)} onClick={() => setTags([])}>{t('Todos')}</button>
              {categories.map((tag) => <button key={tag} type="button" className={chip(tags.includes(tag))} aria-pressed={tags.includes(tag)} onClick={() => toggleTag(tag)}>{tag}</button>)}
            </div>
          )}

          <form className="flex flex-wrap gap-2" onSubmit={runSearch}>
            <label className="sr-only" htmlFor="workshop-search">{t('Link, número ou nome')}</label>
            <input id="workshop-search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={300} className={field}
              placeholder={searchEnabled ? t('Link, número ou nome do mod') : t('Link ou número do item da Workshop')} />
            <button className="button button-secondary" disabled={!search.trim()}>{t('Buscar')}</button>
          </form>
          {!searchEnabled && <p className="text-xs text-gray-400">{t('O catálogo e a busca por nome precisam de uma chave da Steam Web API configurada no painel. Links, números e coleções já funcionam.')}</p>}

          {canEdit && (
            <details className="rounded-lg border border-panel-border p-3">
              <summary className="cursor-pointer text-sm font-medium">{t('Importar uma coleção')}</summary>
              <form className="mt-3 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); if (collectionLink.trim()) importCollection.mutate(collectionLink.trim()) }}>
                <label className="sr-only" htmlFor="workshop-collection">{t('Link da coleção')}</label>
                <input id="workshop-collection" value={collectionLink} onChange={(event) => setCollectionLink(event.target.value)} maxLength={300} className={field} placeholder={t('Link ou número da coleção')} />
                <button className="button button-secondary" disabled={importCollection.isPending || !collectionLink.trim()}>{importCollection.isPending ? t('Lendo…') : t('Ler coleção')}</button>
              </form>
              {importCollection.isError && <p role="alert" className="mt-2 text-sm text-red-400">{messageOf(importCollection.error, t('Não foi possível ler a coleção.'))}</p>}
              {importCollection.data && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-gray-300"><strong>{importCollection.data.name}</strong> · {t('{available} de {total} itens disponíveis', { available: importCollection.data.items.length, total: importCollection.data.total })}</p>
                  <button type="button" className="button button-secondary" onClick={() => addItems(importCollection.data.items)}>{t('Adicionar todos')}</button>
                  {importCollection.data.unavailableIds.length > 0 && <p className="w-full text-xs text-gray-400">{t('Indisponíveis ou privados:')}{' '}{importCollection.data.unavailableIds.join(', ')}</p>}
                </div>
              )}
            </details>
          )}

          {details.isError && <p role="status" className="text-sm text-gray-400">{messageOf(details.error, t('Não foi possível consultar a Workshop.'))}{' '}{t('A lista configurada continua disponível.')}</p>}
          {mode !== 'installed' && catalog.isError && <p role="alert" className="text-sm text-red-400">{messageOf(catalog.error, t('Não foi possível consultar a Workshop.'))}</p>}
          {mode !== 'installed' && total > 1 && <p className="text-xs text-gray-400">{t('{count} resultados', { count: formatNumber(total) })}</p>}
          {mode !== 'installed' && catalog.isFetching && !visible.length
            ? <p className="text-sm text-gray-400">{t('Buscando…')}</p>
            : visible.length === 0
              ? !catalog.isError && <p className="text-sm text-gray-400">{mode === 'installed' ? t('Ainda não há itens da Workshop neste servidor.') : t('Nada encontrado.')}</p>
              : <WorkshopCards items={visible} selected={new Set(selected.keys())} configured={configured} canEdit={canEdit} onSelect={toggleSelected} onOpen={setDetail} />}
          {mode !== 'installed' && catalog.hasNextPage && (
            <div className="flex justify-center">
              <button type="button" className="button button-secondary" disabled={catalog.isFetchingNextPage} onClick={() => void catalog.fetchNextPage()}>
                {catalog.isFetchingNextPage ? t('Carregando…') : t('Carregar mais')}
              </button>
            </div>
          )}
        </main>

        <aside className="min-w-0 space-y-4">
          <section className={card}>
            <h4 className="font-medium">{t('Itens da Workshop ({count})', { count: workshopIds.length })}</h4>
            {workshopIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">{t('Selecione mods do catálogo para preparar a configuração.')}</p> : (
              <ul className="mt-3 max-h-[28rem] space-y-2 overflow-y-auto">
                {workshopIds.map((id) => (
                  <li key={id} className="flex gap-2 rounded-lg border border-panel-border bg-panel-dark p-2">
                    {known[id]?.image
                      ? <img src={known[id].image!} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded object-cover" />
                      : <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-black/30 text-gray-500">♟</span>}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold">{nameOf(id)}</p>
                      <p className="text-[11px] text-gray-500">{id}</p>
                      {modsOf(id).length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {modsOf(id).map((mod) => {
                            const active = modIds.includes(mod)
                            return (
                              <button key={mod} type="button" disabled={!canEdit} aria-pressed={active} className={`max-w-full truncate ${chip(active)} !px-2 !py-0 !text-[11px]`}
                                title={active ? t('Ativo no servidor. Clique para desativar.') : t('Inativo. Clique para ativar no servidor.')}
                                onClick={() => { setNotice(''); setModIds((current) => toggleModId(current, mod)) }}>
                                {active ? '✓ ' : '+ '}{mod}
                              </button>
                            )
                          })}
                        </div>
                      ) : canEdit && (
                        <div className="mt-1 flex gap-1">
                          <input value={drafts[id] ?? ''} maxLength={300} aria-label={t('Mod ID do item {id}', { id })} placeholder={t('Mod ID não detectado')}
                            className="min-w-0 flex-1 rounded border border-panel-border bg-panel-card px-2 py-0.5 text-[11px]"
                            onChange={(event) => setDrafts((current) => ({ ...current, [id]: event.target.value }))}
                            onKeyDown={(event) => { if (event.key === 'Enter') activateTyped(id) }} />
                          <button type="button" className="text-[11px] hover:underline" disabled={!drafts[id]?.trim()} onClick={() => activateTyped(id)}>{t('Ativar')}</button>
                        </div>
                      )}
                    </div>
                    {canEdit && <button type="button" className="self-start px-1 text-red-300" aria-label={t('Remover {mod}', { mod: nameOf(id) })} onClick={() => removeItem(id)}>×</button>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={card}>
            <h4 className="font-medium">{t('Mod IDs e ordem de carregamento ({count})', { count: modIds.length })}</h4>
            <p className="mt-1 text-xs text-gray-400">{t('O jogo carrega os mods nesta ordem. Coloque primeiro as bibliotecas das quais outros mods dependem.')}</p>
            {modIds.length === 0 ? <p className="mt-2 text-sm text-gray-400">{t('Nenhum mod ativo.')}</p> : (
              <ol className="mt-2 max-h-72 divide-y divide-panel-border overflow-y-auto">
                {modIds.map((mod, index) => (
                  <li key={mod} className="flex items-center justify-between gap-2 py-1 text-sm">
                    <span className="min-w-0 truncate"><span className="mr-2 text-xs text-gray-500">{index + 1}</span>{mod}</span>
                    {canEdit && (
                      <span className="flex shrink-0 gap-1">
                        <button type="button" aria-label={t('Subir {mod}', { mod })} disabled={index === 0} className="px-1 disabled:opacity-30" onClick={() => setModIds((current) => moveValue(current, index, -1))}>↑</button>
                        <button type="button" aria-label={t('Descer {mod}', { mod })} disabled={index === modIds.length - 1} className="px-1 disabled:opacity-30" onClick={() => setModIds((current) => moveValue(current, index, 1))}>↓</button>
                        <button type="button" aria-label={t('Remover {mod}', { mod })} className="px-1 text-red-300" onClick={() => setModIds((current) => current.filter((value) => value !== mod))}>×</button>
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {canEdit && (
              <form className="mt-3 flex gap-2" onSubmit={addManual}>
                <label className="sr-only" htmlFor="manual-mod">{t('Mod ID')}</label>
                <input id="manual-mod" value={manualMod} onChange={(event) => setManualMod(event.target.value)} maxLength={1000} className={field} placeholder={t('Mod ID(s), separados por ;')} />
                <button className="button button-secondary" disabled={!manualMod.trim()}>{t('Adicionar')}</button>
              </form>
            )}
          </section>

          <section className={card}>
            <h4 className="font-medium">{t('Recomendações pelo log')}</h4>
            <button type="button" className="button button-secondary mt-2" disabled={logAdvice.isFetching} onClick={() => void logAdvice.refetch()}>
              {logAdvice.isFetching ? t('Analisando…') : t('Analisar o log mais recente')}
            </button>
            {logAdvice.isError && <p role="alert" className="mt-2 text-sm text-red-400">{messageOf(logAdvice.error, t('Não foi possível analisar o log.'))}</p>}
            {logAdvice.data && logAdvice.data.mods.length === 0 && <p className="mt-2 text-sm text-emerald-300">{t('Nenhum mod com erros Lua neste log.')}</p>}
            {logAdvice.data && logAdvice.data.mods.length > 0 && (
              <ul className="mt-3 space-y-2">
                {logAdvice.data.mods.map((mod) => (
                  <li key={mod.mod} className="rounded-lg border border-panel-border p-2 text-sm">
                    <span className="block font-medium">{mod.mod} <span className="text-gray-400">· {t('{count} ocorrências', { count: formatNumber(mod.occurrences) })}</span></span>
                    <span className="block text-xs text-amber-300">{t(adviceLabel[mod.recommendation])}</span>
                    {mod.modId && modIds.includes(mod.modId)
                      ? <button type="button" className="button button-secondary mt-1" disabled={!canEdit} onClick={() => removeFromLog(mod)}>{t('Remover da lista')}</button>
                      : <span className="text-xs text-gray-400">{mod.modId ? t('Já fora da lista') : t('Mod ID não encontrado nos arquivos do servidor')}</span>}
                  </li>
                ))}
              </ul>
            )}
            {(installed.data?.missingRequirements.length ?? 0) > 0 && (
              <p role="status" className={`mt-3 ${warningBox}`}>
                {t('Dependências ausentes nos arquivos do servidor:')}{' '}{installed.data!.missingRequirements.map((item) => `${item.mod} → ${item.requires}`).join(', ')}.
              </p>
            )}
          </section>
        </aside>
      </div>

      {canEdit && (
        <footer className="sticky bottom-0 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-panel-border bg-panel-card/95 p-3 backdrop-blur">
          <div className="min-w-0 text-sm">
            <strong>{t('Selecionados: {count}', { count: selected.size })}</strong>
            {notice && !dirty && <p role="status" className="text-emerald-300">{notice}</p>}
            {save.isError && <p role="alert" className="text-red-400">{messageOf(save.error, t('Não foi possível salvar os mods.'))}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="button button-secondary" disabled={!selected.size} onClick={() => { addItems(Array.from(selected.values())); setSelected(new Map()) }}>{t('Adicionar selecionados')}</button>
            <button type="button" className={`button ${running ? 'button-secondary' : 'button-primary'}`} disabled={!dirty || save.isPending} onClick={() => { setNotice(''); save.mutate(false) }}>
              {save.isPending ? t('Salvando…') : t('Salvar alterações')}
            </button>
            {running && <button type="button" className="button button-primary" disabled={!dirty || save.isPending} onClick={() => { setNotice(''); save.mutate(true) }}>{t('Salvar e reiniciar')}</button>}
          </div>
        </footer>
      )}

      <WorkshopDetails item={detail && { ...detail, modIds: uniqueValues([...detail.modIds, ...(diskMods[detail.workshopId] ?? [])]) }}
        configured={!!detail && configured.has(detail.workshopId)} canEdit={canEdit} onClose={() => setDetail(null)}
        onSelect={(item) => { setSelected((current) => new Map(current).set(item.workshopId, item)); setDetail(null) }} />
    </div>
  )
}

const uniqueById = (items: WorkshopItem[]) => Array.from(new Map(items.map((item) => [item.workshopId, item])).values())
