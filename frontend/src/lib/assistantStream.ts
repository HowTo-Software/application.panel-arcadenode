import { useAuthStore } from '@/stores/authStore'

export interface AssistantMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AssistantAskOptions {
  serverId: string
  question: string
  history: AssistantMessage[]
  includeRuntime: boolean
  includeLogAnalysis?: boolean
  section?: string
  signal: AbortSignal
  onDelta: (text: string) => void
}

export class AssistantError extends Error {
  constructor(public readonly status: number) {
    super(`assistant-${status}`)
  }
}

const base = import.meta.env.VITE_API_URL || '/api'

/**
 * Sends a question and reads the reply as it is produced (newline-delimited JSON events). Axios cannot stream in
 * the browser, so this uses fetch with the same explicit Bearer header as the rest of the app.
 */
export async function askAssistant(options: AssistantAskOptions): Promise<{ answer: string; runtimeIncluded: boolean; model: string | null }> {
  const token = useAuthStore.getState().token
  const response = await fetch(`${base}/servers/${options.serverId}/assistant/stream`, {
    method: 'POST',
    signal: options.signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({
      question: options.question,
      includeRuntime: options.includeRuntime,
      includeLogAnalysis: options.includeLogAnalysis || undefined,
      history: options.history.slice(-10),
      section: options.section,
    }),
  })
  if (response.status === 401) {
    useAuthStore.getState().logout()
    window.location.href = '/login'
  }
  if (!response.ok || !response.body) throw new AssistantError(response.status)

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let answer = ''
  let runtimeIncluded = false
  let model: string | null = null
  const handle = (line: string) => {
    if (!line.trim()) return
    let event: { type?: string; text?: string; status?: number; runtimeIncluded?: boolean; model?: string }
    try { event = JSON.parse(line) } catch { return }
    if (event.type === 'delta' && typeof event.text === 'string') {
      answer += event.text
      options.onDelta(answer)
    } else if (event.type === 'done') {
      runtimeIncluded = event.runtimeIncluded === true
      model = typeof event.model === 'string' ? event.model : null
    } else if (event.type === 'error') {
      throw new AssistantError(typeof event.status === 'number' ? event.status : 502)
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += value
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      handle(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
  handle(buffer)
  return { answer, runtimeIncluded, model }
}
