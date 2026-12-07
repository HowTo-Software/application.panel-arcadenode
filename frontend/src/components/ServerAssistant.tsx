import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import { useAuthStore } from '@/stores/authStore'
import { askAssistant, AssistantError, type AssistantMessage } from '@/lib/assistantStream'
import { SafeMarkdown } from '@/components/SafeMarkdown'
import type { Server } from '@/types'

import { useI18n, translate, msg } from '@/i18n'
const preview = import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true'
const maximumStored = 50

type Game = 'zomboid' | 'minecraft' | 'reforger' | 'other'

function detectGame(image: string): Game {
  const value = image.toLowerCase()
  if (value.includes('zomboid')) return 'zomboid'
  if (value.includes('minecraft')) return 'minecraft'
  if (value.includes('reforger') || value.includes('arma')) return 'reforger'
  return 'other'
}

const suggestions: Record<Game, string[]> = {
  zomboid: [
    msg('Como adiciono mods da Workshop ao meu servidor?'),
    msg('Meu servidor demora para iniciar. O que verifico?'),
    msg('Como reduzo o uso de memória sem perder jogadores?'),
    msg('Os mods carregaram? Como confiro?'),
  ],
  minecraft: [
    msg('Como reduzo o lag do servidor?'),
    msg('Quanta memória preciso para esses mods ou plugins?'),
    msg('Como troco a versão do Minecraft com segurança?'),
    msg('Como libero a whitelist para meus amigos?'),
  ],
  reforger: [
    msg('Como adiciono mods ao servidor?'),
    msg('O servidor não aparece na lista. O que verifico?'),
    msg('Quanta memória e CPU esse servidor precisa?'),
  ],
  other: [
    msg('Como reduzo o uso de memória deste servidor?'),
    msg('Por que meu servidor reiniciou sozinho?'),
    msg('Como faço um backup antes de mudar algo?'),
  ],
}

function readStored(serverId: string): AssistantMessage[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(`assistant:${serverId}`) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is AssistantMessage =>
      !!item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.length <= 12000
    ).slice(-maximumStored)
  } catch {
    return []
  }
}

const errorText = (error: unknown) => {
  const status = error instanceof AssistantError ? error.status : error instanceof AxiosError ? error.response?.status : undefined
  if (status === 503) return translate('O assistente local ainda não está configurado ou o modelo não está disponível.')
  if (status === 429) return translate('O assistente está ocupado. Tente novamente em instantes.')
  if (status === 504) return translate('O modelo local atingiu o limite de tempo.')
  if (status === 403) return translate('Você não tem permissão para usar o assistente neste servidor.')
  return translate('O assistente local não conseguiu responder.')
}

function ModelPicker() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: ['assistant-admin'],
    queryFn: async () => (await api.get<{ enabled: boolean; connected: boolean; model: string | null; canChangeModel: boolean; models: string[] }>('/admin/assistant')).data,
    staleTime: 30_000,
  })
  const select = useMutation({
    mutationFn: async (model: string) => { await api.put('/admin/assistant/model', { model }) },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['assistant-admin'] }),
      queryClient.invalidateQueries({ queryKey: ['assistant-status'] }),
    ]),
  })
  const refresh = useMutation({
    mutationFn: async () => (await api.get('/admin/assistant', { params: { refresh: true } })).data,
    onSuccess: (data) => queryClient.setQueryData(['assistant-admin'], data),
  })
  if (!status.data?.enabled) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm">
      <label htmlFor="assistant-model" className="text-gray-400">{t('Modelo do assistente')}</label>
      <select id="assistant-model" className="rounded border border-panel-border bg-panel-card px-2 py-1"
        value={status.data.model ?? ''} disabled={!status.data.canChangeModel || select.isPending || !status.data.connected}
        onChange={(event) => select.mutate(event.target.value)}>
        {!status.data.model && <option value="">{t('Selecione…')}</option>}
        {status.data.model && !status.data.models.includes(status.data.model) && <option value={status.data.model}>{status.data.model}{' '}{t('(indisponível)')}</option>}
        {status.data.models.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
      <button type="button" className="text-primary-300 hover:underline" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
        {refresh.isPending ? t('Atualizando…') : t('Atualizar lista')}
      </button>
      {!status.data.canChangeModel && <span className="text-xs text-gray-400">{t('Defina LocalAssistant:SettingsPath para trocar o modelo sem reiniciar.')}</span>}
      {!status.data.connected && <span className="text-xs text-red-400">{t('Sem conexão com o servidor de modelos.')}</span>}
      {select.isError && <span role="alert" className="text-xs text-red-400">{t('Não foi possível trocar o modelo.')}</span>}
    </div>
  )
}

export function ServerAssistant({ server }: { server: Server }) {
  const { t } = useI18n()
  const serverId = server.id
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'Admin' || user?.role === 'SuperAdmin'
  const game = detectGame(server.dockerImage)
  const [messages, setMessages] = useState<AssistantMessage[]>(() => readStored(serverId))
  const [question, setQuestion] = useState('')
  const [includeRuntime, setIncludeRuntime] = useState(false)
  const [includeLogs, setIncludeLogs] = useState(false)
  // The panel reads the log only for the owner and administrators, and only on Project Zomboid servers.
  const canAnalyzeLogs = game === 'zomboid' && (isAdmin || user?.id === server.ownerId)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [runtimeNote, setRuntimeNote] = useState<string | null>(null)
  const conversation = useRef<HTMLDivElement>(null)
  const controller = useRef<AbortController | null>(null)
  const keepAtBottom = useRef(true)

  const status = useQuery({
    queryKey: ['assistant-status', serverId],
    queryFn: async () => (await api.get<{ enabled: boolean; connected: boolean; model: string | null }>(`/servers/${serverId}/assistant/status`)).data,
    enabled: !preview,
    refetchInterval: 60_000,
  })

  useEffect(() => {
    try { sessionStorage.setItem(`assistant:${serverId}`, JSON.stringify(messages.slice(-maximumStored))) } catch { /* storage may be unavailable */ }
  }, [messages, serverId])
  useEffect(() => {
    if (!keepAtBottom.current || !conversation.current) return
    const frame = requestAnimationFrame(() => {
      if (conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [messages, draft, pending])
  useEffect(() => () => controller.current?.abort(), [])

  async function send(text: string, history = messages) {
    const content = text.trim()
    if (!content || pending || preview) return
    const abort = new AbortController()
    controller.current = abort
    keepAtBottom.current = true
    setMessages([...history, { role: 'user', content }])
    setQuestion('')
    setDraft('')
    setError('')
    setRuntimeNote(null)
    setPending(true)
    try {
      const result = await askAssistant({
        serverId, question: content, history, includeRuntime, includeLogAnalysis: canAnalyzeLogs && includeLogs, section: 'assistant', signal: abort.signal, onDelta: setDraft,
      })
      setMessages((current) => [...current, { role: 'assistant', content: result.answer }])
      if (includeRuntime) setRuntimeNote(result.runtimeIncluded ? t('Amostra de execução incluída.') : t('Amostra indisponível. A resposta usa a configuração do painel.'))
    } catch (failure) {
      if (!abort.signal.aborted) setError(errorText(failure))
    } finally {
      if (controller.current === abort) controller.current = null
      setDraft('')
      setPending(false)
    }
  }

  function stop() {
    controller.current?.abort()
    // Keep what was already written so the customer does not lose a useful partial answer.
    setMessages((current) => draft.trim() ? [...current, { role: 'assistant', content: `${draft}\n\n*(resposta interrompida)*` }] : current)
    setDraft('')
    setPending(false)
  }

  function clear() {
    controller.current?.abort()
    setMessages([])
    setDraft('')
    setError('')
    setRuntimeNote(null)
    setPending(false)
  }

  function regenerate() {
    const lastQuestion = [...messages].reverse().find((message) => message.role === 'user')
    if (!lastQuestion || pending) return
    const index = messages.lastIndexOf(lastQuestion)
    void send(lastQuestion.content, messages.slice(0, index))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void send(question)
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void send(question)
    }
  }

  const available = preview || (status.data?.enabled === true && status.data.connected)
  const statusLabel = preview ? t('Prévia') : status.isLoading ? t('Verificando…')
    : !status.data?.enabled ? t('Não configurado') : status.data.connected ? t('Disponível') : t('Sem conexão')
  const lastIsAssistant = messages.length > 0 && messages[messages.length - 1].role === 'assistant'

  return (
    <section className="flex flex-col overflow-hidden rounded-xl border border-panel-border bg-panel-card" aria-labelledby="server-assistant-title">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-panel-border px-5 py-4">
        <div>
          <h3 id="server-assistant-title" className="font-semibold">{t('Assistente local')}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-gray-400">
            <span>{server.name}</span>
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1.5">
              <i className={`inline-block h-2 w-2 rounded-full ${available ? 'bg-emerald-400' : 'bg-gray-500'}`} />
              {statusLabel}
            </span>
            {status.data?.model && <><span aria-hidden>·</span><span>{status.data.model}</span></>}
          </p>
        </div>
        {messages.length > 0 && <button type="button" className="button button-secondary" onClick={clear}>{t('Limpar conversa')}</button>}
      </header>

      <div ref={conversation} aria-live="polite" className="flex max-h-[34rem] min-h-[18rem] flex-1 flex-col gap-5 overflow-y-auto px-5 py-5"
        onScroll={(event) => {
          const element = event.currentTarget
          keepAtBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 96
        }}>
        {messages.length === 0 && !pending && (
          <div className="m-auto max-w-xl text-center">
            <p className="text-sm text-gray-300">{t('Tire dúvidas sobre configuração, desempenho, mods e operação deste servidor.')}</p>
            <p className="mt-1 text-xs text-gray-400">{t('O assistente só orienta. Ele não executa ações nem acessa arquivos ou senhas.')}</p>
            {available && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {suggestions[game].map((text) => (
                  <button key={text} type="button" disabled={pending}
                    className="rounded-full border border-panel-border px-3 py-1.5 text-left text-xs text-gray-300 hover:border-primary-500 hover:text-gray-100"
                    onClick={() => void send(t(text))}>{t(text)}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {messages.map((message, position) => (
          <article key={position} className={`flex max-w-3xl flex-col gap-1 ${message.role === 'user' ? 'items-end self-end' : 'items-start self-start'}`}>
            <span className="text-[0.7rem] font-semibold uppercase tracking-wide text-gray-400">{message.role === 'user' ? t('Você') : t('Assistente')}</span>
            {message.role === 'user'
              ? <p className="whitespace-pre-wrap break-words rounded-lg border border-primary-500/30 bg-primary-500/10 px-3 py-2 text-sm">{message.content}</p>
              : <SafeMarkdown content={message.content} />}
          </article>
        ))}
        {pending && (
          <article className="flex max-w-3xl flex-col items-start gap-1 self-start">
            <span className="text-[0.7rem] font-semibold uppercase tracking-wide text-gray-400">{t('Assistente')}</span>
            {draft ? <SafeMarkdown content={draft} /> : <span className="text-sm text-gray-400">{t('Pensando…')}</span>}
          </article>
        )}
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        {runtimeNote && !pending && <p className="text-xs text-gray-400">{runtimeNote}</p>}
      </div>

      <form className="border-t border-panel-border px-5 py-4" onSubmit={submit}>
        <label className="sr-only" htmlFor="assistant-question">{t('Sua pergunta')}</label>
        <textarea id="assistant-question" rows={3} maxLength={2000}
          className="w-full resize-y rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm"
          placeholder={available ? t('Escreva sua pergunta. Enter envia e Shift+Enter quebra a linha.') : t('O assistente não está disponível no momento.')}
          value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={keyDown}
          disabled={preview || pending || !available} />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" checked={includeRuntime} onChange={(event) => setIncludeRuntime(event.target.checked)}
              disabled={preview || pending} className="accent-primary-500" />{t('Incluir estado, CPU e memória atuais')}</label>
          {canAnalyzeLogs && (
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={includeLogs} onChange={(event) => setIncludeLogs(event.target.checked)}
                disabled={preview || pending} className="accent-primary-500" />{t('Incluir a análise dos erros de mods no log')}</label>
          )}
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">{question.length}/2000</span>
            {!pending && lastIsAssistant && <button type="button" className="button button-secondary" onClick={regenerate}>{t('Gerar de novo')}</button>}
            {pending
              ? <button type="button" className="button button-secondary" onClick={stop}>{t('Parar')}</button>
              : <button className="button button-primary" disabled={preview || !available || !question.trim()}>{t('Perguntar')}</button>}
          </div>
        </div>
        {preview && <p className="mt-2 text-sm text-gray-400">{t('As respostas ficam disponíveis no painel conectado.')}</p>}
      </form>
      {isAdmin && !preview && <div className="border-t border-panel-border px-5 pb-4"><ModelPicker /></div>}
    </section>
  )
}
