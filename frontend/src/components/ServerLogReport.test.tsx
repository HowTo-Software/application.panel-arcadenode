// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Server } from '@/types'
import { ServerLogReport } from './ServerLogReport'

const get = vi.fn()
vi.mock('@/lib/httpClient', () => ({ default: { get: (...args: unknown[]) => get(...args) } }))

const server = { id: 'srv-1' } as Server
const renderReport = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ServerLogReport server={server} />
  </QueryClientProvider>,
)

describe('ServerLogReport', () => {
  afterEach(() => { cleanup(); get.mockReset() })

  it('asks for the analysis only when the user clicks, then lists the mods with errors', async () => {
    get.mockResolvedValue({ data: {
      file: 'DebugLog.txt', linesRead: 1000, errorBlocks: 3, vanillaOccurrences: 0, loadedMods: [],
      mods: [{ mod: 'Example Mod', occurrences: 120, recommendation: 'update_or_remove', issues: [] }],
    } })
    renderReport()
    expect(get).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByText(/Example Mod/)).toBeTruthy())
    expect(get).toHaveBeenCalledWith('/servers/srv-1/assistant/log-report')
  })

  it('shows an alert when the analysis fails', async () => {
    get.mockRejectedValue(new Error('boom'))
    renderReport()
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
  })
})
