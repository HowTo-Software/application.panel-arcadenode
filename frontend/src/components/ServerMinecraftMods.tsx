import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import { formatNumber, msg, translate, useI18n } from '@/i18n'
import type { Server } from '@/types'

interface CurseForgeMod {
  id: number
  name: string
  slug: string
  summary: string
  logo: string | null
  downloads: number
  authors: string[]
  url: string | null
}

interface CurseForgeFile {
  id: number
  displayName: string
  fileName: string
  release: 'release' | 'beta' | 'alpha'
  date: string | null
  length: number
  installable: boolean
}

interface State {
  supported: boolean
  reason?: string
  game: string
  version?: string
  loader?: string
  configured: boolean
}

const reasons: Record<string, string> = {
  not_minecraft: msg('As mods do CurseForge estão disponíveis só para servidores Minecraft.'),
  bedrock: msg('Este é um servidor Minecraft Bedrock. O instalador cobre apenas mods do Java.'),
  not_configured: msg('O CurseForge ainda não foi configurado pelo administrador.'),
  version_unknown: msg('Não foi possível ler a versão do Minecraft deste servidor. Defina uma versão exata, como 1.20.1.'),
  loader_unknown: msg('Não foi possível ler o carregador de mods deste servidor. Defina o tipo como Forge, Fabric, Quilt ou NeoForge.'),
  loader_plugins: msg('Este servidor usa plugins (Paper, Spigot ou similar), não mods. Mods do CurseForge exigem Forge, Fabric, Quilt ou NeoForge.'),
  loader_vanilla: msg('Este servidor é Vanilla. Mods do CurseForge exigem Forge, Fabric, Quilt ou NeoForge.'),
}

const messageOf = (error: unknown, fallback: string) =>
  error instanceof AxiosError && typeof error.response?.data?.message === 'string' ? translate(error.response.data.message) : fallback

const formatSize = (bytes: number) => `${formatNumber(bytes / 1024 ** 2, { maximumFractionDigits: 1 })} MiB`

/** Minecraft Java mods from CurseForge, for the server's own version and mod loader. The node downloads the file. */
export function ServerMinecraftMods({ server }: { server: Server }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const base = `/servers/${server.id}/mods/curseforge`
  const state = useQuery({ queryKey: ['cf-state', server.id], queryFn: async () => (await api.get<State>(base)).data })
  const installed = useQuery({
    queryKey: ['cf-installed', server.id],
    queryFn: async () => (await api.get<{ items: string[] }>(`${base}/installed`)).data.items,
    enabled: state.data?.supported === true,
  })
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('downloads')
  const [submitted, setSubmitted] = useState<{ q: string; sort: string } | null>(null)
  const [index, setIndex] = useState(0)
  const [openMod, setOpenMod] = useState<number | null>(null)
  const [notice, setNotice] = useState('')

  const results = useQuery({
    queryKey: ['cf-search', server.id, submitted, index],
    queryFn: async () => (await api.get<{ items: CurseForgeMod[]; index: number; pageSize: number; total: number }>(`${base}/search`,
      { params: { q: submitted?.q, sort: submitted?.sort, index } })).data,
    enabled: state.data?.supported === true && submitted !== null,
  })
  const files = useQuery({
    queryKey: ['cf-files', server.id, openMod],
    queryFn: async () => (await api.get<{ items: CurseForgeFile[] }>(`${base}/${openMod}/files`)).data.items,
    enabled: openMod !== null,
  })
  const install = useMutation({
    mutationFn: async (input: { modId: number; fileId: number }) => (await api.post<{ fileName: string }>(`${base}/install`, input, { timeout: 330_000 })).data,
    onSuccess: async (result) => {
      setNotice(t('{name} instalado. Reinicie o servidor para carregar o mod.', { name: result.fileName }))
      await queryClient.invalidateQueries({ queryKey: ['cf-installed', server.id] })
    },
    onError: () => setNotice(''),
  })

  function search(event: FormEvent) {
    event.preventDefault()
    setIndex(0)
    setOpenMod(null)
    setSubmitted({ q: query.trim(), sort })
  }

  if (state.isLoading) return <p className="text-sm text-gray-400">{t('Carregando mods…')}</p>
  if (state.isError) return <p role="alert" className="text-sm text-red-400">{messageOf(state.error, t('Não foi possível carregar os mods.'))}</p>
  if (!state.data?.supported) {
    return (
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h3 className="font-semibold">{t('Mods do Minecraft (CurseForge)')}</h3>
        <p className="mt-2 text-sm text-gray-300">{t(reasons[state.data?.reason ?? 'not_minecraft'] ?? reasons.not_minecraft)}</p>
      </section>
    )
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h3 className="font-semibold">{t('Mods do Minecraft (CurseForge)')}</h3>
        <p className="mt-1 text-sm text-gray-400">
          {t('Minecraft {version} · {loader}. Só aparecem arquivos feitos para exatamente esta versão e este carregador.',
            { version: state.data.version ?? '', loader: state.data.loader ?? '' })}
        </p>
        <form className="mt-4 flex flex-wrap gap-2" onSubmit={search}>
          <label className="sr-only" htmlFor="cf-query">{t('Buscar mods')}</label>
          <input id="cf-query" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm" placeholder={t('Nome do mod (deixe vazio para ver os mais baixados)')} />
          <label className="sr-only" htmlFor="cf-sort">{t('Ordenar por')}</label>
          <select id="cf-sort" value={sort} onChange={(event) => setSort(event.target.value)} className="rounded-lg border border-panel-border bg-panel-dark px-2 py-2 text-sm">
            <option value="downloads">{t('Mais baixados')}</option>
            <option value="popularity">{t('Popularidade')}</option>
            <option value="updated">{t('Atualizados')}</option>
            <option value="name">{t('Nome')}</option>
          </select>
          <button className="button button-secondary" disabled={results.isFetching}>{results.isFetching ? t('Buscando…') : t('Buscar')}</button>
        </form>
        {notice && <p role="status" className="mt-3 text-sm text-emerald-300">{notice}</p>}
        {install.isError && <p role="alert" className="mt-3 text-sm text-red-400">{messageOf(install.error, t('Não foi possível instalar o mod.'))}</p>}
        {results.isError && <p role="alert" className="mt-3 text-sm text-red-400">{messageOf(results.error, t('Não foi possível consultar o CurseForge.'))}</p>}

        <ul className="mt-4 space-y-3">
          {results.data?.items.map((mod) => (
            <li key={mod.id} className="rounded-lg border border-panel-border p-3">
              <div className="flex gap-3">
                {mod.logo && <img src={mod.logo} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded object-cover" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{mod.name}</p>
                  <p className="text-xs text-gray-400">
                    {mod.authors.join(', ')}{mod.authors.length ? ' · ' : ''}{t('{count} downloads', { count: formatNumber(mod.downloads) })}
                  </p>
                  <p className="mt-1 line-clamp-2 text-xs text-gray-300">{mod.summary}</p>
                </div>
                <button className="button button-secondary self-start" onClick={() => { setNotice(''); install.reset(); setOpenMod(openMod === mod.id ? null : mod.id) }}>
                  {openMod === mod.id ? t('Fechar') : t('Ver arquivos')}
                </button>
              </div>
              {openMod === mod.id && (
                <div className="mt-3 border-t border-panel-border pt-3">
                  {files.isLoading && <p className="text-sm text-gray-400">{t('Carregando arquivos…')}</p>}
                  {files.isError && <p role="alert" className="text-sm text-red-400">{messageOf(files.error, t('Não foi possível carregar os arquivos.'))}</p>}
                  {files.data && files.data.length === 0 && <p className="text-sm text-gray-400">{t('Nenhum arquivo compatível com este servidor.')}</p>}
                  <ul className="space-y-2">
                    {files.data?.map((file) => (
                      <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="min-w-0">
                          <span className="block truncate">{file.displayName}</span>
                          <span className="text-xs text-gray-400">{file.fileName} · {formatSize(file.length)} · {t(file.release === 'release' ? 'Estável' : file.release === 'beta' ? 'Beta' : 'Alfa')}</span>
                        </span>
                        <button className="button button-secondary" disabled={!file.installable || install.isPending || (installed.data ?? []).some((name) => name.toLowerCase() === file.fileName.toLowerCase())}
                          onClick={() => { setNotice(''); install.mutate({ modId: mod.id, fileId: file.id }) }}>
                          {(installed.data ?? []).some((name) => name.toLowerCase() === file.fileName.toLowerCase()) ? t('Instalado')
                            : install.isPending && install.variables?.fileId === file.id ? t('Instalando…') : t('Instalar')}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </li>
          ))}
        </ul>
        {results.data && results.data.items.length === 0 && <p className="mt-3 text-sm text-gray-400">{t('Nada encontrado.')}</p>}
        {results.data && results.data.total > results.data.pageSize && (
          <div className="mt-3 flex items-center justify-between text-sm">
            <button className="button button-secondary" disabled={index === 0} onClick={() => { setOpenMod(null); setIndex(Math.max(0, index - results.data.pageSize)) }}>{t('Página anterior')}</button>
            <span className="text-gray-400">{t('{from}–{to} de {total}', { from: index + 1, to: Math.min(index + results.data.pageSize, results.data.total), total: results.data.total })}</span>
            <button className="button button-secondary" disabled={index + results.data.pageSize >= results.data.total} onClick={() => { setOpenMod(null); setIndex(index + results.data.pageSize) }}>{t('Próxima página')}</button>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-panel-border bg-panel-card p-5">
        <h4 className="font-medium">{t('Mods instalados ({count})', { count: installed.data?.length ?? 0 })}</h4>
        <p className="mt-1 text-xs text-gray-400">{t('Para remover um mod, exclua o arquivo na aba Arquivos, na pasta mods, com o servidor parado.')}</p>
        {installed.isLoading && <p className="mt-2 text-sm text-gray-400">{t('Carregando…')}</p>}
        {installed.data && installed.data.length === 0 && <p className="mt-2 text-sm text-gray-400">{t('Nenhum mod instalado.')}</p>}
        <ul className="mt-2 divide-y divide-panel-border text-sm">
          {installed.data?.map((name) => <li key={name} className="py-1.5">{name}</li>)}
        </ul>
      </section>
    </div>
  )
}
