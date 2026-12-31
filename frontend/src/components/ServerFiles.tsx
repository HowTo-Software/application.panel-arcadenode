import { useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import {
  ArchiveBoxArrowDownIcon, ArrowDownTrayIcon, ArrowRightCircleIcon, DocumentDuplicateIcon, DocumentIcon,
  EllipsisHorizontalIcon, FolderIcon, LockClosedIcon, MagnifyingGlassIcon, PencilSquareIcon, TrashIcon,
  ArchiveBoxIcon, ArrowPathIcon,
} from '@heroicons/react/24/outline'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { hasServerPermission } from '@/lib/serverPermissions'
import { serverService } from '@/services/api'
import { downloadServerFile } from '@/services/downloads'
import { isAbort, maximumUploadBytes, uploadServerFile, UploadUnsupportedError, type UploadResult, type UploadStats } from '@/lib/upload/chunkedUpload'

import { getLocale, useI18n, msg } from '@/i18n'
const isPreview = import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true'
const editableFile = /\.(cfg|conf|ini|json|lua|properties|toml|txt|xml|ya?ml)$/i
const archiveFile = /\.(?:tar\.gz|tgz|tar|zip)$/i
const permissionMode = /^0?[0-7]{3}$/
const maximumSelection = 40
const maximumTextBytes = 512 * 1024
const filenameBytes = new TextEncoder()
type EntryChange = { kind: 'directory' | 'move' | 'copy' | 'extract'; source: string; destination: string }
type FileSelection = { directory: string; entries: string[] }
type PermissionDraft = { directory: string; entries: string[]; mode: string }
type FileDraft = { path: string; text: string; savedText: string; digest: string; crlf: boolean }
type Entry = { name: string; isDirectory: boolean; mode?: string | null; size?: number | null; modified?: string | null }
const entryActions = {
  directory: { title: msg('Criar pasta'), notice: msg('Pasta criada.') },
  move: { title: msg('Renomear ou mover'), notice: msg('Item movido.') },
  copy: { title: msg('Copiar arquivo'), notice: msg('Arquivo copiado.') },
  extract: { title: msg('Extrair arquivo'), notice: msg('Arquivos extraídos em') },
}

function formatBytes(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
  return `${value.toLocaleString(getLocale(), { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]}`
}

function formatDuration(seconds: number) {
  const total = Math.max(1, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return hours > 0 ? `${hours} h ${minutes} min` : minutes > 0 ? `${minutes} min ${total % 60} s` : `${total} s`
}

/** Recent changes read as "9 hours ago"; older ones as a date, like the Pterodactyl file list. */
function formatModified(value: string) {
  const date = new Date(value)
  const seconds = (Date.now() - date.getTime()) / 1000
  if (seconds >= 0 && seconds < 48 * 3600) {
    const relative = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'always' })
    return seconds < 3600 ? relative.format(-Math.max(1, Math.round(seconds / 60)), 'minute') : relative.format(-Math.round(seconds / 3600), 'hour')
  }
  return date.toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}

function joinPath(directory: string, name: string) {
  return directory ? `${directory}/${name}` : name
}

function suggestCopyPath(directory: string, name: string) {
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot) : ''
  const basename = dot > 0 ? name.slice(0, dot) : name
  return joinPath(directory, `${basename}-copia${extension}`)
}

function validEntryName(name: string) {
  return !!name.trim() && name !== '.' && name !== '..' && !/[\\/]/.test(name) && filenameBytes.encode(name).length <= 255
}

function validSelection(entries: string[]) {
  return entries.length >= 1 && entries.length <= maximumSelection && new Set(entries).size === entries.length &&
    entries.every(validEntryName)
}

function validGamePath(path: string) {
  return !!path.trim() && !path.includes('\\') && path.split('/').every((part) => !!part && part !== '.' && part !== '..')
}

async function fileDigest(bytes: BufferSource) {
  const checksum = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(checksum), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const inputClass = 'mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2'

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal?.() }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose() }}
      className="w-full max-w-lg rounded-xl border border-panel-border bg-panel-card p-5 text-gray-100 backdrop:bg-black/60">
      <h4 className="mb-3 text-lg font-semibold">{title}</h4>
      {children}
    </dialog>
  )
}

export default function ServerFiles({ serverId, suspended, stopped, visible, permissions }: {
  serverId: string; suspended: boolean; stopped: boolean; visible: boolean; permissions?: string[] | null
}) {
  const { t } = useI18n()
  const canList = hasServerPermission(permissions, 'file.read')
  const canDownload = hasServerPermission(permissions, 'file.read-content')
  const canCreate = hasServerPermission(permissions, 'file.create')
  const canMove = hasServerPermission(permissions, 'file.update')
  const canArchive = hasServerPermission(permissions, 'file.archive')
  const canDelete = hasServerPermission(permissions, 'file.delete')
  const client = useQueryClient()
  const [directory, setDirectory] = useState('')
  const [searchDraft, setSearchDraft] = useState('')
  const [filter, setFilter] = useState('')
  const [pageCursors, setPageCursors] = useState<(string | null)[]>([null])
  const cursor = pageCursors[pageCursors.length - 1]
  const [queue, setQueue] = useState<{ index: number; total: number; name: string } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [uploadNotice, setUploadNotice] = useState('')
  const [uploadStats, setUploadStats] = useState<UploadStats | null>(null)
  const [entryChange, setEntryChange] = useState<EntryChange | null>(null)
  const [permissionDraft, setPermissionDraft] = useState<PermissionDraft | null>(null)
  const [archiveDraft, setArchiveDraft] = useState<{ entries: string[]; name: string } | null>(null)
  const [newFile, setNewFile] = useState<{ name: string; text: string } | null>(null)
  const [changeNotice, setChangeNotice] = useState('')
  const [selectedEntries, setSelectedEntries] = useState<string[]>([])
  const [menu, setMenu] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<FileSelection | null>(null)
  const [editor, setEditor] = useState<FileDraft | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const editorContent = editor?.crlf ? editor.text.replace(/\n/g, '\r\n') : editor?.text ?? ''
  const editorBytes = editor ? filenameBytes.encode(editorContent).length : 0
  const unsaved = !!editor && editor.text !== editor.savedText
  const uploadInput = useRef<HTMLInputElement>(null)
  const uploadAbort = useRef<AbortController | null>(null)
  // Leaving the page keeps the partial upload on the node so it can be resumed; only "Cancelar" discards it.
  const discardUpload = useRef(false)
  useEffect(() => () => uploadAbort.current?.abort(), [])
  useEffect(() => {
    if (!unsaved) return
    function warnBeforeLeaving(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [unsaved])
  useEffect(() => {
    if (menu === null) return
    function close(event: Event) {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !(event.target as Element).closest('[data-file-menu]')) setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close) }
  }, [menu])
  // The filter applies as you type, like the Pterodactyl one; the short wait avoids a request per key.
  useEffect(() => {
    const text = searchDraft.trim()
    if (text === filter) return
    const timer = window.setTimeout(() => { setFilter(text); setPageCursors([null]) }, 350)
    return () => window.clearTimeout(timer)
  }, [searchDraft, filter])
  const listing = useQuery({
    queryKey: ['server-files', serverId, directory, filter, cursor],
    queryFn: ({ signal }) => serverService.listFiles(serverId, directory, signal, cursor, filter),
    enabled: visible && !suspended && canList,
    staleTime: 0,
    retry: false,
  })
  const showDirectoryPage = !listing.isError && (cursor === null || !listing.isFetching)
  const nextDirectoryPage = showDirectoryPage ? listing.data?.nextCursor : undefined
  const canSearchDirectory = cursor !== null || filter !== '' || searchDraft !== '' || (listing.data && 'nextCursor' in listing.data)
  const directoryChanged = listing.error instanceof AxiosError && listing.error.response?.status === 409
  const entries: Entry[] = canList && showDirectoryPage
    ? [...(listing.data?.entries ?? [])].sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    : []

  function refreshListing() {
    setPageCursors([null])
    setSelectedEntries([])
    return client.invalidateQueries({ queryKey: ['server-files', serverId], refetchType: cursor === null ? 'active' : 'none' })
  }

  const download = useMutation({
    mutationFn: (relativePath: string) => downloadServerFile(serverId, relativePath),
  })
  const upload = useMutation({
    mutationFn: ({ file, destination }: { file: File; destination: string }): Promise<UploadResult> => {
      const controller = new AbortController()
      uploadAbort.current = controller
      discardUpload.current = false
      setUploadStats(null)
      return uploadServerFile(serverId, joinPath(destination, file.name), file, {
        signal: controller.signal,
        discardOnAbort: () => discardUpload.current,
        onProgress: (stats) => { if (uploadAbort.current === controller) setUploadStats(stats) },
      })
    },
    onSettled: () => { uploadAbort.current = null },
  })
  const openEditor = useMutation({
    mutationFn: async (filePath: string): Promise<FileDraft> => {
      const blob = await serverService.downloadFile(serverId, filePath)
      if (blob.size > maximumTextBytes) throw new Error(t('Arquivo acima de 512 KiB.'))
      const bytes = await blob.arrayBuffer()
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (content.includes('\0')) throw new Error(t('Arquivo fora do formato UTF-8.'))
      const crlf = content.includes('\r\n')
      const text = content.replace(/\r\n?/g, '\n')
      return { path: filePath, text, savedText: text, digest: await fileDigest(bytes), crlf }
    },
    onSuccess: setEditor,
  })
  const saveEditor = useMutation({
    mutationFn: async ({ file, content }: { file: FileDraft; content: string }) => {
      const nextDigest = await fileDigest(filenameBytes.encode(content))
      await serverService.editTextFile(serverId, file.path, content, file.digest)
      return nextDigest
    },
    onSuccess: (digest, { file }) => {
      setEditor((current) => current?.path === file.path ? { ...current, digest, savedText: file.text } : current)
      if (canList) return refreshListing()
    },
  })
  const changeEntry = useMutation({
    mutationFn: ({ kind, source, destination }: EntryChange) => {
      switch (kind) {
        case 'directory': return serverService.createDirectory(serverId, joinPath(source, destination))
        case 'move': return serverService.moveFile(serverId, source, destination)
        case 'copy': return serverService.copyFile(serverId, source, destination)
        case 'extract': return serverService.extractArchive(serverId, source, destination)
      }
    },
    onSuccess: (_, change) => {
      const notice = t(entryActions[change.kind].notice)
      setChangeNotice(change.kind === 'extract' ? `${notice} ${change.destination}.` : notice)
      setEntryChange(null)
      if (canList) return refreshListing()
    },
  })
  const archive = useMutation({
    mutationFn: (input: { directory: string; entries: string[]; name: string }) =>
      serverService.compressFiles(serverId, input.directory, input.entries, input.name),
    onSuccess: (_, input) => {
      setArchiveDraft(null)
      setChangeNotice(t('Arquivo {name} criado.', { name: input.name }))
      if (canList) return refreshListing()
    },
  })
  const remove = useMutation({
    mutationFn: (selection: FileSelection) => serverService.deleteFileEntries(serverId, selection.directory, selection.entries),
    onSuccess: (_, input) => {
      setChangeNotice(input.entries.length === 1 ? t('Item excluído.') : t('{length} itens excluídos.', { length: input.entries.length }))
    },
    onSettled: () => {
      setDeleteTarget(null)
      setSelectedEntries([])
      if (canList) return refreshListing()
    },
  })
  const changePermissions = useMutation({
    mutationFn: ({ directory, entries, mode }: PermissionDraft) =>
      serverService.changeFilePermissions(serverId, directory, entries, mode),
    onSuccess: () => {
      setPermissionDraft(null)
      setChangeNotice(t('Permissões atualizadas.'))
    },
    onSettled: () => {
      if (canList) return refreshListing()
    },
  })

  const permissionStatus = changePermissions.error instanceof AxiosError ? changePermissions.error.response?.status : undefined
  const permissionError = permissionStatus === 409 ? t('O servidor não aceita alterações de arquivos agora.')
    : permissionStatus === 405 ? t('A gravação está desativada neste node.')
      : permissionStatus === 404 ? t('Confira os itens selecionados e se o node oferece esse recurso.')
        : t('Não foi possível concluir a alteração. Confira as permissões na pasta.')
  const archiveStatus = archive.error instanceof AxiosError ? archive.error.response?.status : undefined
  const archiveError = archiveStatus === 409 ? t('O nome já existe ou o servidor não aceita alterações agora.')
    : archiveStatus === 413 ? t('A seleção excede 512 MiB ou 20 mil entradas.')
      : archiveStatus === 404 ? t('Confira se a pasta e os itens selecionados ainda existem.')
        : archiveStatus === 405 ? t('A gravação está desativada neste node.')
          : archiveStatus === 504 ? t('A compactação excedeu o tempo limite. Tente com menos arquivos.')
            : t('Não foi possível compactar. Confira o nome de destino e os itens selecionados.')
  const entryStatus = changeEntry.error instanceof AxiosError ? changeEntry.error.response?.status : undefined
  const deleteStatus = remove.error instanceof AxiosError ? remove.error.response?.status : undefined
  const deleteError = deleteStatus === 409 ? t('O servidor não aceita alterações de arquivos agora.')
    : deleteStatus === 404 ? t('Confira se a pasta e os itens selecionados ainda existem.')
      : deleteStatus === 405 ? t('A gravação está desativada neste node.')
        : deleteStatus === 413 ? t('A seleção excede o limite de itens ou de profundidade.')
          : deleteStatus === 403 ? t('Você não tem permissão para excluir arquivos deste servidor.')
            : t('A exclusão não foi concluída. Confira o conteúdo da pasta.')
  const extraction = entryChange?.kind === 'extract'
  const entryError = entryStatus === 409 ? t('O destino já existe ou o servidor não aceita alterações agora.')
    : entryStatus === 404 ? t('A origem ou a pasta de destino está indisponível.')
      : entryStatus === 405 ? t('A gravação está desativada neste node.')
        : entryStatus === 413 ? (extraction ? t('O arquivo excede os limites de extração.') : t('O arquivo excede o limite de cópia de 512 MiB.'))
          : extraction && entryStatus === 422 ? t('O arquivo está inválido ou contém uma entrada não permitida.')
            : entryStatus === 400 ? t('Confira o nome ou o caminho informado.')
              : t('Não foi possível concluir a operação no volume do jogo.')
  const filesChanging = upload.isPending || queue !== null || changeEntry.isPending || archive.isPending || remove.isPending || saveEditor.isPending || changePermissions.isPending
  // Files may change while the game runs; it reads them again on the next start.
  const canChangeEntries = !isPreview && !suspended && !directoryChanged && !openEditor.isPending && !filesChanging
  const canUpload = !isPreview && canCreate && !suspended
  const validDestination = entryChange && validGamePath(entryChange.destination) && (entryChange.kind === 'directory'
    ? !entryChange.destination.includes('/') : entryChange.source !== entryChange.destination)
  const saveStatus = saveEditor.error instanceof AxiosError ? saveEditor.error.response?.status : undefined
  const uploadStatus = upload.error instanceof AxiosError ? upload.error.response?.status : undefined
  const uploadCanceled = isAbort(upload.error)
  const uploadError = upload.error instanceof UploadUnsupportedError ? t('Este node só aceita arquivos acima de 512 MiB com o serviço de arquivos atualizado.')
    : uploadStatus === 409 ? t('Já existe um arquivo com esse nome.')
    : uploadStatus === 405 ? t('O upload está desativado neste node.')
      : uploadStatus === 413 ? t('O arquivo excede o limite de envio para este servidor.')
        : uploadStatus === 404 ? t('A sessão de envio foi perdida no node. Envie o arquivo novamente para retomar.')
          : uploadStatus === 422 ? t('O node recusou o arquivo por falha de integridade. Tente novamente.')
            : uploadStatus === 429 ? t('O node está recebendo outros arquivos. Tente novamente.')
              : uploadStatus === 504 ? t('O envio excedeu o tempo limite.')
                : t('Não foi possível enviar o arquivo.')
  const status = download.error instanceof AxiosError ? download.error.response?.status : undefined
  const errorMessage = status === 404
    ? t('Arquivo indisponível. Confira o caminho.')
    : status === 413
      ? t('O arquivo excede o limite de 512 MiB.')
      : status === 503
        ? t('O node deste servidor ainda não oferece acesso a arquivos.')
        : status === 429 ? t('Há outros downloads em andamento. Tente novamente.') : t('Não foi possível baixar o arquivo.')

  /** Sends the files one after another; stops at the first failure so the error is not lost. */
  async function uploadFiles(files: File[]) {
    if (!files.length || !canUpload || filesChanging) return
    upload.reset()
    setUploadNotice('')
    const destination = directory
    const tooLarge = files.find((file) => file.size > maximumUploadBytes)
    if (tooLarge) { setUploadNotice(t('O arquivo excede 10 GiB.')); return }
    let sent = 0
    try {
      for (const file of files) {
        setQueue({ index: sent + 1, total: files.length, name: file.name })
        await upload.mutateAsync({ file, destination })
        sent += 1
      }
      setUploadNotice(sent === 1 ? t('Arquivo enviado.') : t('{count} arquivos enviados.', { count: sent }))
    } catch {
      // The mutation keeps the error; it is shown below the toolbar.
    } finally {
      setQueue(null)
      if (uploadInput.current) uploadInput.current.value = ''
      if (canList && sent > 0) await refreshListing()
    }
  }

  function dropFiles(event: DragEvent) {
    event.preventDefault()
    setDragging(false)
    void uploadFiles(Array.from(event.dataTransfer.files))
  }

  function resetFeedback() {
    changeEntry.reset()
    changePermissions.reset()
    archive.reset()
    remove.reset()
    download.reset()
    openEditor.reset()
    saveEditor.reset()
    setChangeNotice('')
    setUploadNotice('')
    setMenu(null)
  }

  function navigateDirectory(destination: string) {
    resetFeedback()
    setSelectedEntries([])
    setSearchDraft('')
    setFilter('')
    setPageCursors([null])
    setDirectory(destination)
  }

  function openEntry(entry: Entry) {
    const relative = joinPath(directory, entry.name)
    if (entry.isDirectory) { if (!filesChanging) navigateDirectory(relative); return }
    if (isPreview || !canDownload) return
    resetFeedback()
    if (editableFile.test(entry.name) && (entry.size ?? 0) <= maximumTextBytes) openEditor.mutate(relative)
    else download.mutate(relative)
  }

  function toggle(name: string, checked: boolean) {
    setChangeNotice('')
    setSelectedEntries((previous) => checked ? [...previous, name] : previous.filter((item) => item !== name))
  }

  function createFile(event: FormEvent) {
    event.preventDefault()
    if (!newFile || !validEntryName(newFile.name)) return
    const file = new File([newFile.text], newFile.name, { type: 'text/plain' })
    setNewFile(null)
    void uploadFiles([file])
  }

  function closeEditor() {
    saveEditor.reset()
    setEditor(null)
    setConfirmDiscard(false)
  }

  const crumbs = directory ? directory.split('/') : []
  const selectable = canArchive || canDelete || canMove
  const allSelected = entries.length > 0 && entries.slice(0, maximumSelection).every((entry) => selectedEntries.includes(entry.name))

  function menuItem(label: string, icon: typeof TrashIcon, action: () => void, disabled = false, danger = false) {
    const Icon = icon
    return (
      <button type="button" role="menuitem" disabled={disabled}
        className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-40 ${danger ? 'text-red-400' : ''}`}
        onClick={() => { resetFeedback(); action() }}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />{label}
      </button>
    )
  }

  return (
    <section aria-labelledby="server-file-heading">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="server-file-heading" className="text-xl font-semibold">{t('Arquivos do servidor')}</h3>
          <p className="mt-1 text-sm text-gray-400">{t('Navegue, gerencie e edite os arquivos do seu servidor.')}</p>
        </div>
        {!editor && !suspended && <div className="flex flex-wrap gap-2">
          {canCreate && <>
            <input ref={uploadInput} type="file" multiple hidden aria-label={t('Enviar arquivo')}
              onChange={(event) => void uploadFiles(Array.from(event.target.files ?? []))} />
            <button type="button" className="button button-primary" disabled={!canUpload || filesChanging}
              onClick={() => uploadInput.current?.click()}>{t('Upload')}</button>
            <button type="button" className="button button-secondary" disabled={!canChangeEntries}
              onClick={() => { resetFeedback(); setEntryChange({ kind: 'directory', source: directory, destination: '' }) }}>{t('Criar pasta')}</button>
            <button type="button" className="button button-primary" disabled={!canUpload || filesChanging}
              onClick={() => { resetFeedback(); setNewFile({ name: '', text: '' }) }}>{t('Novo arquivo')}</button>
          </>}
        </div>}
      </div>

      {suspended && <p className="mb-3 text-sm text-gray-400">{t('O servidor está suspenso.')}</p>}
      {isPreview && <p className="mb-3 text-sm text-gray-400">{t('Downloads ficam disponíveis no painel conectado.')}</p>}
      {!isPreview && !suspended && !stopped && (canCreate || canMove || canDelete) && (
        <p className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          <ArrowPathIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          {t('Servidor ligado: as alterações nos arquivos valem a partir do próximo reinício. Se ele acabou de ligar, espere o jogo terminar de carregar antes de salvar o .ini.')}
        </p>
      )}
      <div aria-live="polite">
        {changeNotice && <p className="mb-2 text-sm text-gray-300" role="status">{changeNotice}</p>}
        {uploadNotice && <p className="mb-2 text-sm text-gray-300" role="status">{uploadNotice}</p>}
        {uploadCanceled && <p role="status" className="mb-2 text-sm text-gray-300">{t('Envio cancelado.')}</p>}
        {upload.isError && !uploadCanceled && <p role="alert" className="mb-2 text-sm text-red-400">{uploadError}</p>}
        {download.isPending && <p className="mb-2 text-sm text-gray-300" role="status">{t('Preparando…')}</p>}
        {download.isError && <p className="mb-2 text-sm text-red-400" role="alert">{errorMessage}</p>}
        {openEditor.isPending && <p className="mb-2 text-sm text-gray-300" role="status">{t('Abrindo arquivo…')}</p>}
        {openEditor.isError && <p className="mb-2 text-sm text-red-400" role="alert">{t('Não foi possível abrir o arquivo UTF-8.')}</p>}
        {remove.isError && <p className="mb-2 text-sm text-red-400" role="alert">{deleteError}</p>}
      </div>

      {queue && (
        <div className="mb-3 rounded-lg border border-panel-border bg-panel-card p-3 text-sm text-gray-300">
          <div className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 break-all">{queue.total > 1 ? `${queue.index}/${queue.total} · ` : ''}{queue.name}</span>
            {uploadStats && <span>{uploadStats.loaded >= uploadStats.total ? t('Aguardando confirmação do node…')
              : `${Math.floor(100 * uploadStats.loaded / Math.max(1, uploadStats.total))}%`}</span>}
            <button type="button" className="button button-secondary" onClick={() => {
              discardUpload.current = true
              uploadAbort.current?.abort()
            }}>{t('Cancelar envio')}</button>
          </div>
          {uploadStats && <>
            <progress className="mt-2 w-full" aria-label={t('Progresso do envio')} value={uploadStats.loaded} max={uploadStats.total || 1} />
            <p className="text-gray-400">
              {t('{loaded} de {total}', { loaded: formatBytes(uploadStats.loaded), total: formatBytes(uploadStats.total) })}
              {uploadStats.speed > 0 && ` · ${formatBytes(uploadStats.speed)}/s`}
              {uploadStats.etaSeconds !== null && uploadStats.loaded < uploadStats.total && ` · ${t('faltam {time}', { time: formatDuration(uploadStats.etaSeconds) })}`}
              {uploadStats.resumedBytes > 0 && ` · ${t('Retomado: {bytes} já estavam no servidor.', { bytes: formatBytes(uploadStats.resumedBytes) })}`}
            </p>
          </>}
        </div>
      )}

      {editor ? (
        <form className="space-y-3 rounded-xl border border-panel-border bg-panel-card p-4" onSubmit={(event) => {
          event.preventDefault()
          if (canCreate && !suspended && !filesChanging && unsaved && editorBytes <= maximumTextBytes)
            saveEditor.mutate({ file: editor, content: editorContent })
        }}>
          <label htmlFor="server-file-editor" className="block break-all font-mono text-sm text-gray-300">/ {editor.path}{unsaved && ' •'}</label>
          <textarea id="server-file-editor" value={editor.text} rows={24} spellCheck={false} readOnly={!canCreate}
            disabled={saveEditor.isPending} onChange={(event) => setEditor({ ...editor, text: event.target.value })}
            className="w-full resize-y rounded-lg border border-panel-border bg-panel-dark p-3 font-mono text-sm" />
          {editorBytes > maximumTextBytes && <p role="alert" className="text-sm text-red-400">{t('O conteúdo excede 512 KiB em UTF-8.')}</p>}
          {saveEditor.isSuccess && !unsaved && <p className="text-sm text-gray-300" role="status">{t('Alterações salvas.')}</p>}
          {saveEditor.isError && <p role="alert" className="text-sm text-red-400">
            {saveStatus === 412 ? t('O arquivo mudou no node. Copie o rascunho antes de reabrir o arquivo.')
              : saveStatus === 409 ? t('O servidor não aceita alterações de arquivos agora.')
                : saveStatus === 405 ? t('A gravação está desativada no node.') : t('Não foi possível salvar o arquivo.')}
          </p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="button button-secondary" disabled={saveEditor.isPending}
              onClick={() => unsaved ? setConfirmDiscard(true) : closeEditor()}>{t('Voltar aos arquivos')}</button>
            {canCreate && <button className="button button-primary" disabled={suspended || filesChanging || !unsaved || editorBytes > maximumTextBytes}>
              {saveEditor.isPending ? t('Salvando…') : t('Salvar arquivo')}
            </button>}
          </div>
        </form>
      ) : !suspended && (
        <div className={`rounded-xl border bg-panel-card ${dragging ? 'border-primary-500' : 'border-panel-border'}`}
          onDragOver={(event) => { if (canUpload && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
          onDrop={dropFiles}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-panel-border px-4 py-3">
            <h4 className="font-medium">{t('Explorador de arquivos')}</h4>
            <div className="flex items-center gap-3 text-sm text-gray-400">
              {canList && listing.data && <span>{t('{count} itens', { count: `${entries.length}${nextDirectoryPage ? '+' : ''}` })}</span>}
              {canList && <button type="button" title={t('Atualizar')} aria-label={t('Atualizar')} className="rounded p-1 hover:bg-white/5"
                disabled={listing.isFetching || filesChanging} onClick={() => void refreshListing()}>
                <ArrowPathIcon className={`h-4 w-4 ${listing.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>}
            </div>
          </div>

          {selectedEntries.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-panel-border bg-primary-500/10 px-4 py-2 text-sm">
              <input type="checkbox" checked={allSelected} aria-label={t('Limpar seleção')} onChange={() => setSelectedEntries([])} />
              <span className="mr-auto">{selectedEntries.length === 1 ? t('1 item selecionado') : t('{count} itens selecionados', { count: selectedEntries.length })}</span>
              {canArchive && <button type="button" className="button button-secondary" disabled={!canChangeEntries}
                onClick={() => { resetFeedback(); setArchiveDraft({ entries: selectedEntries, name: 'arquivos.tar.gz' }) }}>{t('Compactar')}</button>}
              {canMove && <button type="button" className="button button-secondary" disabled={!canChangeEntries}
                onClick={() => { resetFeedback(); setPermissionDraft({ directory, entries: selectedEntries, mode: '' }) }}>{t('Permissões')}</button>}
              {canDelete && <button type="button" className="button button-danger" disabled={!canChangeEntries || !validSelection(selectedEntries)}
                onClick={() => { resetFeedback(); setDeleteTarget({ directory, entries: selectedEntries }) }}>{t('Excluir')}</button>}
              <button type="button" className="button button-secondary" onClick={() => setSelectedEntries([])}>{t('Cancelar')}</button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 border-b border-panel-border px-4 py-2 text-sm">
              {selectable && <input type="checkbox" checked={false} disabled={!entries.length || filesChanging} aria-label={t('Selecionar tudo')}
                onChange={() => setSelectedEntries(entries.slice(0, maximumSelection).map((entry) => entry.name))} />}
              <nav aria-label={t('Caminho atual')} className="flex min-w-0 flex-wrap items-center gap-1 text-gray-400">
                <span>/</span>
                <button type="button" className="rounded px-1 hover:text-white" disabled={filesChanging} onClick={() => navigateDirectory('')}>{t('Pasta do jogo')}</button>
                {crumbs.map((part, index) => (
                  <span key={index} className="flex items-center gap-1">
                    <span>/</span>
                    <button type="button" className={`break-all rounded px-1 hover:text-white ${index === crumbs.length - 1 ? 'text-white' : ''}`}
                      disabled={filesChanging} onClick={() => navigateDirectory(crumbs.slice(0, index + 1).join('/'))}>{part}</button>
                  </span>
                ))}
                <span>/</span>
              </nav>
            </div>
          )}

          {canList && canSearchDirectory && (
            <div className="border-b border-panel-border px-4 py-3">
              <label className="relative block">
                <span className="sr-only">{t('Buscar nesta pasta')}</span>
                <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
                <input type="search" value={searchDraft} maxLength={128} placeholder={t('Filtrar esta pasta…')}
                  onChange={(event) => setSearchDraft(event.target.value)}
                  className="w-full rounded-lg border border-panel-border bg-panel-dark py-2 pl-9 pr-3 text-sm" />
              </label>
            </div>
          )}

          {!canList && <p className="px-4 py-6 text-sm text-gray-400">{t('Você não tem permissão para listar os arquivos deste servidor.')}</p>}
          {canList && (listing.isPending || (cursor !== null && listing.isFetching)) &&
            <p role="status" className="px-4 py-6 text-sm text-gray-400">{t('Carregando arquivos…')}</p>}
          {canList && listing.isError && <p role="alert" className="px-4 py-6 text-sm text-red-400">
            {directoryChanged ? t('A pasta mudou. Atualize a lista para voltar à primeira página.') : t('Não foi possível listar esta pasta.')}
          </p>}
          {canList && listing.data && showDirectoryPage && entries.length === 0 && <p className="px-4 py-6 text-center text-sm text-gray-400">
            {nextDirectoryPage ? t('Nenhuma entrada encontrada nesta página.') : filter ? t('Nenhuma entrada encontrada.') : t('Nenhum arquivo ou pasta disponível.')}
          </p>}

          <ul>
            {entries.map((entry) => {
              const relative = joinPath(directory, entry.name)
              const selected = selectedEntries.includes(entry.name)
              const Icon = entry.isDirectory ? FolderIcon : archiveFile.test(entry.name) ? ArchiveBoxIcon : DocumentIcon
              const clickable = entry.isDirectory || (!isPreview && canDownload)
              return (
                <li key={entry.name} className={`flex items-center gap-3 border-b border-panel-border/60 px-4 py-2 last:border-b-0 hover:bg-white/5 ${selected ? 'bg-primary-500/10' : ''}`}
                  onContextMenu={(event) => { event.preventDefault(); setMenu(entry.name) }}>
                  {selectable && <input type="checkbox" aria-label={t('Selecionar {name}', { name: entry.name })} checked={selected}
                    disabled={filesChanging || (!selected && selectedEntries.length >= maximumSelection)}
                    onChange={(event) => toggle(entry.name, event.target.checked)} />}
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
                    disabled={!clickable || (entry.isDirectory && filesChanging)} onClick={() => openEntry(entry)}>
                    <Icon className={`h-5 w-5 shrink-0 ${entry.isDirectory ? 'text-sky-300' : 'text-gray-400'}`} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block break-all text-sm">{entry.name}</span>
                      <span className="block text-xs text-gray-500">
                        {entry.modified ? formatModified(entry.modified) : entry.isDirectory ? t('Pasta') : t('Arquivo')}
                      </span>
                    </span>
                  </button>
                  <span className="hidden w-24 text-right text-xs text-gray-400 sm:block">{!entry.isDirectory && entry.size != null ? formatBytes(entry.size) : ''}</span>
                  <div className="relative" data-file-menu>
                    <button type="button" className="rounded p-2 text-gray-400 hover:bg-white/10 hover:text-white" aria-haspopup="menu"
                      aria-expanded={menu === entry.name} aria-label={t('Ações de {name}', { name: entry.name })}
                      onClick={() => setMenu(menu === entry.name ? null : entry.name)}>
                      <EllipsisHorizontalIcon className="h-5 w-5" aria-hidden="true" />
                    </button>
                    {menu === entry.name && (
                      <div role="menu" className="absolute right-0 z-20 mt-1 w-52 overflow-hidden rounded-lg border border-panel-border bg-panel-dark py-1 shadow-xl">
                        {canDownload && canCreate && !entry.isDirectory && editableFile.test(entry.name) &&
                          menuItem(t('Editar'), PencilSquareIcon, () => openEditor.mutate(relative), isPreview || filesChanging)}
                        {canMove && menuItem(t('Renomear ou mover'), ArrowRightCircleIcon,
                          () => setEntryChange({ kind: 'move', source: relative, destination: relative }), !canChangeEntries)}
                        {canCreate && !entry.isDirectory && menuItem(t('Copiar'), DocumentDuplicateIcon,
                          () => setEntryChange({ kind: 'copy', source: relative, destination: suggestCopyPath(directory, entry.name) }), !canChangeEntries)}
                        {canCreate && !entry.isDirectory && archiveFile.test(entry.name) && menuItem(t('Extrair'), ArchiveBoxArrowDownIcon,
                          () => setEntryChange({ kind: 'extract', source: relative, destination: joinPath(directory, entry.name.replace(archiveFile, '') || 'arquivos-extraidos') }), !canChangeEntries)}
                        {canArchive && menuItem(t('Compactar'), ArchiveBoxIcon,
                          () => setArchiveDraft({ entries: [entry.name], name: `${entry.name.slice(0, 200)}.tar.gz` }), !canChangeEntries || !validEntryName(entry.name))}
                        {canMove && entry.mode != null && menuItem(t('Permissões'), LockClosedIcon,
                          () => setPermissionDraft({ directory, entries: [entry.name], mode: entry.mode ?? '' }), !canChangeEntries || !validEntryName(entry.name))}
                        {canDownload && !entry.isDirectory && menuItem(t('Baixar'), ArrowDownTrayIcon,
                          () => download.mutate(relative), isPreview || download.isPending)}
                        {canDelete && menuItem(t('Excluir'), TrashIcon,
                          () => setDeleteTarget({ directory, entries: [entry.name] }), !canChangeEntries || !validEntryName(entry.name), true)}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
          {canList && listing.data?.truncated && !nextDirectoryPage && showDirectoryPage && <p className="px-4 py-2 text-sm text-gray-400">{t('Listagem parcial desta pasta.')}</p>}
          {canList && (cursor !== null || nextDirectoryPage) && (
            <nav className="flex flex-wrap items-center justify-center gap-2 border-t border-panel-border px-4 py-3" aria-label={t('Páginas da pasta')}>
              <button type="button" className="button button-secondary" disabled={cursor === null || listing.isFetching || filesChanging}
                onClick={() => { setSelectedEntries([]); setPageCursors((pages) => pages.length > 1 ? pages.slice(0, -1) : pages) }}>{t('Página anterior')}</button>
              <span className="text-sm text-gray-400" aria-live="polite">{t('Página')}{' '}{pageCursors.length}</span>
              <button type="button" className="button button-secondary" disabled={!nextDirectoryPage || listing.isFetching || filesChanging}
                onClick={() => {
                  setSelectedEntries([])
                  if (nextDirectoryPage) setPageCursors((pages) => pages[pages.length - 1] === cursor ? [...pages, nextDirectoryPage] : pages)
                }}>{t('Próxima página')}</button>
            </nav>
          )}
        </div>
      )}

      {visible && entryChange && (
        <Modal title={t(entryActions[entryChange.kind].title)} onClose={() => { if (!changeEntry.isPending) setEntryChange(null) }}>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault()
            if (canChangeEntries && validDestination) changeEntry.mutate(entryChange)
          }}>
            {entryChange.kind !== 'directory' && <p className="break-all text-sm text-gray-400">{t('Origem')}{' '}<strong>{entryChange.source}</strong></p>}
            <label className="block text-sm font-medium">
              {entryChange.kind === 'directory' ? t('Nome da pasta') : extraction ? t('Pasta nova de destino') : t('Caminho de destino')}
              <input value={entryChange.destination} maxLength={entryChange.kind === 'directory' ? 255 : 1024} className={inputClass}
                autoFocus required onChange={(event) => { changeEntry.reset(); setEntryChange({ ...entryChange, destination: event.target.value }) }} />
            </label>
            {entryChange.kind !== 'directory' && <p className="text-sm text-gray-400">{t('Use um caminho a partir da pasta principal do jogo.')}</p>}
            {extraction && <p className="text-sm text-gray-400">{t('Aceita ZIP, TAR, TAR.GZ e TGZ. Escolha uma pasta que ainda não existe.')}</p>}
            {changeEntry.isError && <p role="alert" className="text-sm text-red-400">{entryError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="button button-secondary" disabled={changeEntry.isPending} onClick={() => setEntryChange(null)}>{t('Cancelar')}</button>
              <button className="button button-primary" disabled={!canChangeEntries || !validDestination}>
                {changeEntry.isPending ? t('Salvando…') : t(entryActions[entryChange.kind].title)}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {visible && permissionDraft && (
        <Modal title={t('Permissões')} onClose={() => { if (!changePermissions.isPending) setPermissionDraft(null) }}>
          <form className="space-y-3" onSubmit={(event) => {
            event.preventDefault()
            if (canChangeEntries && validSelection(permissionDraft.entries) && permissionMode.test(permissionDraft.mode))
              changePermissions.mutate(permissionDraft)
          }}>
            <p className="break-all text-sm text-gray-400">{permissionDraft.entries.join(', ')}</p>
            <label className="block text-sm">{t('Modo octal')}
              <input className={`${inputClass} font-mono`} value={permissionDraft.mode} placeholder="644" maxLength={4} inputMode="numeric"
                pattern="0?[0-7]{3}" autoFocus required onChange={(event) => { changePermissions.reset(); setPermissionDraft({ ...permissionDraft, mode: event.target.value }) }} />
            </label>
            {changePermissions.isError && <p role="alert" className="text-sm text-red-400">{permissionError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="button button-secondary" disabled={changePermissions.isPending} onClick={() => setPermissionDraft(null)}>{t('Cancelar')}</button>
              <button className="button button-primary" disabled={!canChangeEntries || !permissionMode.test(permissionDraft.mode)}>
                {changePermissions.isPending ? t('Aplicando…') : t('Aplicar permissões')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {visible && archiveDraft && (() => {
        const valid = validSelection(archiveDraft.entries) && !archiveDraft.entries.includes(archiveDraft.name) &&
          validEntryName(archiveDraft.name) && /\.tar\.gz$/i.test(archiveDraft.name)
        return (
          <Modal title={t('Compactar')} onClose={() => { if (!archive.isPending) setArchiveDraft(null) }}>
            <form className="space-y-3" onSubmit={(event) => {
              event.preventDefault()
              if (canChangeEntries && valid) archive.mutate({ directory, entries: archiveDraft.entries, name: archiveDraft.name })
            }}>
              <label className="block text-sm">{t('Nome do arquivo compactado')}
                <input className={inputClass} value={archiveDraft.name} maxLength={255} autoFocus required
                  onChange={(event) => { archive.reset(); setArchiveDraft({ ...archiveDraft, name: event.target.value }) }} />
              </label>
              <p className="text-sm text-gray-400">{t('Use um nome novo terminado em .tar.gz. Selecione até 40 itens na mesma pasta.')}</p>
              {archive.isError && <p role="alert" className="text-sm text-red-400">{archiveError}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" className="button button-secondary" disabled={archive.isPending} onClick={() => setArchiveDraft(null)}>{t('Cancelar')}</button>
                <button className="button button-primary" disabled={!canChangeEntries || !valid}>{archive.isPending ? t('Compactando…') : t('Compactar')}</button>
              </div>
            </form>
          </Modal>
        )
      })()}

      {visible && newFile && (
        <Modal title={t('Novo arquivo')} onClose={() => setNewFile(null)}>
          <form className="space-y-3" onSubmit={createFile}>
            <label className="block text-sm">{t('Nome do arquivo')}
              <input className={inputClass} value={newFile.name} maxLength={255} autoFocus required onChange={(event) => setNewFile({ ...newFile, name: event.target.value })} />
            </label>
            <label className="block text-sm">{t('Conteúdo')}
              <textarea className={`${inputClass} font-mono`} rows={12} spellCheck={false} value={newFile.text} maxLength={maximumTextBytes}
                onChange={(event) => setNewFile({ ...newFile, text: event.target.value })} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="button button-secondary" onClick={() => setNewFile(null)}>{t('Cancelar')}</button>
              <button className="button button-primary" disabled={!validEntryName(newFile.name)}>{t('Criar arquivo')}</button>
            </div>
          </form>
        </Modal>
      )}

      <ConfirmDialog open={visible && confirmDiscard} pending={false} title={t('Descartar alterações?')}
        description={t('As alterações em {v1} serão perdidas.', { v1: editor?.path ?? '' })} confirmLabel={t('Descartar alterações')}
        onCancel={() => setConfirmDiscard(false)} onConfirm={closeEditor} />
      <ConfirmDialog open={visible && deleteTarget !== null} pending={remove.isPending} title={deleteTarget?.entries.length === 1
        ? t('Excluir {v1}?', { v1: deleteTarget.entries[0] }) : t('Excluir {v1} itens?', { v1: deleteTarget?.entries.length ?? 0 })}
        description={t('Os itens selecionados em “{v1}” serão excluídos permanentemente. Pastas selecionadas serão excluídas com todo o conteúdo.', { v1: deleteTarget?.directory || t('Pasta do jogo') })}
        confirmLabel={t('Excluir itens')} pendingLabel={t('Excluindo...')} onCancel={() => setDeleteTarget(null)}
        onConfirm={() => { if (deleteTarget && canChangeEntries && canDelete) remove.mutate(deleteTarget); else setDeleteTarget(null) }} />
    </section>
  )
}
