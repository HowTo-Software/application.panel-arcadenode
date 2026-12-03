import { useQuery } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import { formatNumber, msg, translate, useI18n } from '@/i18n'
import type { Server } from '@/types'

interface Issue { kind: string; message: string; file: string | null; line: number | null; function: string | null; count: number }
interface ModReport { mod: string; occurrences: number; recommendation: 'check_dependencies' | 'update_or_remove' | 'investigate'; issues: Issue[] }
interface Report { file: string; linesRead: number; errorBlocks: number; mods: ModReport[]; vanillaOccurrences: number; loadedMods: string[] }

const advice: Record<ModReport['recommendation'], string> = {
  check_dependencies: msg('Arquivos não encontrados: confira se as dependências deste mod estão instaladas.'),
  update_or_remove: msg('Erros em excesso: atualize o mod ou considere removê-lo.'),
  investigate: msg('Poucos erros: observe e investigue antes de remover.'),
}

/** Which mods raise Lua errors in the newest DebugLog. The counts come from the panel, not from the AI model. */
export function ServerLogReport({ server }: { server: Server }) {
  const { t } = useI18n()
  const report = useQuery({
    queryKey: ['zomboid-log-report', server.id],
    queryFn: async () => (await api.get<Report>(`/servers/${server.id}/assistant/log-report`)).data,
    enabled: false,
    retry: false,
  })
  const failure = report.error instanceof AxiosError && typeof report.error.response?.data?.message === 'string'
    ? translate(report.error.response.data.message) : t('Não foi possível analisar o log.')

  return (
    <section className="rounded-xl border border-panel-border bg-panel-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{t('Erros de mods no log')}</h3>
        <button className="button button-secondary" disabled={report.isFetching} onClick={() => void report.refetch()}>
          {report.isFetching ? t('Analisando…') : t('Analisar o log mais recente')}
        </button>
      </div>
      {report.isError && <p role="alert" className="mt-3 text-sm text-red-400">{failure}</p>}
      {report.data && (
        <div className="mt-3 space-y-3 text-sm">
          <p className="text-gray-400">
            {t('{file}: {errors} erros em {lines} linhas.', { file: report.data.file, errors: formatNumber(report.data.errorBlocks), lines: formatNumber(report.data.linesRead) })}
          </p>
          {report.data.mods.length === 0 && <p className="text-emerald-300">{t('Nenhum mod com erros Lua neste log.')}</p>}
          <ul className="space-y-3">
            {report.data.mods.map((mod) => (
              <li key={mod.mod} className="rounded-lg border border-panel-border p-3">
                <p className="font-medium">{mod.mod} <span className="text-gray-400">· {t('{count} ocorrências', { count: formatNumber(mod.occurrences) })}</span></p>
                <p className="text-xs text-amber-300">{t(advice[mod.recommendation])}</p>
                <ul className="mt-1 text-xs text-gray-300">
                  {mod.issues.map((issue) => (
                    <li key={`${issue.file}:${issue.line}:${issue.message}`}>
                      ×{formatNumber(issue.count)} {issue.file}{issue.line ? `:${issue.line}` : ''} {issue.function} — {issue.message}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {report.data.vanillaOccurrences > 0 && (
            <p className="text-xs text-gray-400">{t('{count} erros só do jogo base, sem relação com mods.', { count: formatNumber(report.data.vanillaOccurrences) })}</p>
          )}
        </div>
      )}
    </section>
  )
}
