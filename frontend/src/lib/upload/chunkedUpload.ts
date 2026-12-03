import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import { serverService } from '@/services/api'
import { AdaptiveConcurrency } from './adaptive'

export const maximumUploadBytes = 10 * 1024 * 1024 * 1024
export const singleRequestUploadBytes = 512 * 1024 * 1024
// Small files are not worth a session: they use the single-request upload.
const chunkedThresholdBytes = 8 * 1024 * 1024
const maximumChunkAttempts = 5

export interface UploadStats {
  loaded: number
  total: number
  /** Bytes per second over the last few seconds. */
  speed: number
  etaSeconds: number | null
  connections: number
  /** Bytes that were already on the node from an earlier attempt. */
  resumedBytes: number
  chunked: boolean
}

export interface UploadOptions {
  signal: AbortSignal
  onProgress: (stats: UploadStats) => void
  /** When the upload is aborted: discard the partial data on the node instead of keeping it for a later resume. */
  discardOnAbort?: () => boolean
}

export interface UploadResult {
  /** SHA-256 of the whole file as stored by the node. Only chunked uploads report it. */
  sha256: string | null
  resumedBytes: number
}

/** The node cannot do chunked uploads, or this browser cannot hash. */
export class UploadUnsupportedError extends Error {}

interface Session {
  sessionId: string
  chunkBytes: number
  maxParallelChunks: number
  completed: number[]
}

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')

const abortError = () => new DOMException('Upload cancelled', 'AbortError')

function sleep(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError())
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, milliseconds)
    const onAbort = () => { clearTimeout(timer); reject(abortError()) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export const isAbort = (error: unknown) =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof AxiosError && error.code === 'ERR_CANCELED')

function retryable(error: unknown) {
  if (!(error instanceof AxiosError)) return false
  const status = error.response?.status
  // No response (network drop), a timeout, overload, a checksum mismatch or a transient node error.
  return status === undefined || status === 408 || status === 422 || status === 429 || status >= 500
}

/**
 * Uploads a file to a server. Files of 8 MiB or more use chunked, parallel, resumable upload sessions when the
 * node supports them; everything else (or an older node) falls back to the single-request upload.
 */
export async function uploadServerFile(serverId: string, path: string, file: File, options: UploadOptions): Promise<UploadResult> {
  if (file.size > maximumUploadBytes) throw new RangeError('The file exceeds the 10 GiB limit.')
  if (file.size >= chunkedThresholdBytes && globalThis.crypto?.subtle) {
    try {
      return await uploadChunked(serverId, path, file, options)
    } catch (error) {
      if (!(error instanceof UploadUnsupportedError)) throw error
    }
  }
  if (file.size > singleRequestUploadBytes) {
    throw new UploadUnsupportedError('This node accepts files above 512 MiB only through chunked uploads.')
  }
  const started = performance.now()
  await serverService.uploadFile(serverId, path, file, options.signal, (percent) => {
    const loaded = Math.floor(file.size * percent / 100)
    const seconds = Math.max(0.001, (performance.now() - started) / 1000)
    const speed = loaded / seconds
    options.onProgress({
      loaded, total: file.size, speed, etaSeconds: speed > 0 ? (file.size - loaded) / speed : null,
      connections: 1, resumedBytes: 0, chunked: false,
    })
  })
  return { sha256: null, resumedBytes: 0 }
}

async function uploadChunked(serverId: string, path: string, file: File, options: UploadOptions): Promise<UploadResult> {
  const { signal } = options
  const base = `/servers/${serverId}/files/upload-sessions`
  const identity = { path, size: file.size, modified: file.lastModified }

  let session: Session
  try {
    const response = await api.post<Session>(base, identity, { signal })
    session = response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response?.status === 501) throw new UploadUnsupportedError()
    throw error
  }

  const chunkBytes = session.chunkBytes
  const chunkCount = Math.max(1, Math.ceil(file.size / chunkBytes))
  const lengthOf = (index: number) => Math.min(chunkBytes, file.size - index * chunkBytes)
  const done = new Set(session.completed)
  const resumedBytes = [...done].reduce((sum, index) => sum + lengthOf(index), 0)
  const pending: number[] = []
  for (let index = 0; index < chunkCount; index += 1) if (!done.has(index)) pending.push(index)

  const control = new AdaptiveConcurrency(Math.max(1, session.maxParallelChunks))
  const inFlight = new Map<number, number>()
  let completedBytes = resumedBytes
  const samples: { time: number; loaded: number }[] = []
  let lastReport = 0

  const report = (force = false) => {
    const now = performance.now()
    if (!force && now - lastReport < 150) return
    lastReport = now
    const loaded = Math.min(file.size, completedBytes + [...inFlight.values()].reduce((sum, value) => sum + value, 0))
    samples.push({ time: now, loaded })
    while (samples.length > 2 && now - samples[0].time > 8000) samples.shift()
    const first = samples[0]
    const seconds = (now - first.time) / 1000
    const speed = seconds > 0.5 ? Math.max(0, (loaded - first.loaded) / seconds) : 0
    options.onProgress({
      loaded, total: file.size, speed, etaSeconds: speed > 0 ? (file.size - loaded) / speed : null,
      connections: control.current, resumedBytes, chunked: true,
    })
  }

  const sendChunk = async (index: number) => {
    const start = index * chunkBytes
    for (let attempt = 1; ; attempt += 1) {
      if (signal.aborted) throw abortError()
      try {
        const body = await file.slice(start, start + lengthOf(index)).arrayBuffer()
        const digest = toHex(await crypto.subtle.digest('SHA-256', body))
        await api.put(`${base}/${session.sessionId}/chunks/${index}`, body, {
          params: identity, signal, timeout: 130_000,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-Sha256': digest },
          onUploadProgress: ({ loaded }) => { inFlight.set(index, Math.min(loaded, body.byteLength)); report() },
        })
        return
      } catch (error) {
        inFlight.set(index, 0)
        if (isAbort(error) || signal.aborted) throw error
        control.recordError()
        if (!retryable(error) || attempt >= maximumChunkAttempts) throw error
        await sleep(Math.min(8000, 500 * 2 ** (attempt - 1)), signal)
      }
    }
  }

  const running = new Set<Promise<void>>()
  let failure: unknown
  report(true)
  try {
    while ((pending.length > 0 || running.size > 0) && !failure) {
      while (pending.length > 0 && running.size < control.current && !failure) {
        const index = pending.shift() as number
        inFlight.set(index, 0)
        const task: Promise<void> = sendChunk(index).then(
          () => {
            inFlight.delete(index)
            completedBytes += lengthOf(index)
            control.recordChunk(lengthOf(index))
            report()
          },
          (error) => { inFlight.delete(index); failure ??= error },
        ).finally(() => { running.delete(task) })
        running.add(task)
      }
      if (running.size > 0) await Promise.race(running)
    }
    await Promise.allSettled(running)
    if (failure) throw failure
    report(true)
    const finished = await api.post<{ sha256: string }>(`${base}/${session.sessionId}/complete`, null, {
      params: identity, signal, timeout: 16 * 60 * 1000,
    })
    return { sha256: finished.data.sha256, resumedBytes }
  } catch (error) {
    await Promise.allSettled(running)
    if (isAbort(error) && options.discardOnAbort?.()) {
      // Best effort: a stale partial upload only costs disk space until the same file is chosen again.
      await api.delete(`${base}/${session.sessionId}`, { params: identity }).catch(() => undefined)
    }
    throw error
  }
}
