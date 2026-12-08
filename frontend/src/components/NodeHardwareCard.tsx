import { useQuery } from '@tanstack/react-query'
import { nodeHardwareService } from '@/services/api'
import { formatNumber, useI18n } from '@/i18n'
import type { NodeHardware } from '@/types'

const gib = (bytes: number) => bytes / 1024 ** 3
const mibToGib = (mib: number) => mib / 1024

function Meter({ label, used, total, unit, warn }: { label: string; used: number; total: number; unit: string; warn: boolean }) {
  const percent = total > 0 ? Math.min(100, (used / total) * 100) : 0
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span className="text-gray-300">{label}</span>
        <span className={warn ? 'text-amber-300' : 'text-gray-400'}>{formatNumber(used, { maximumFractionDigits: 1 })} / {formatNumber(total, { maximumFractionDigits: 1 })} {unit}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded bg-panel-dark" role="img" aria-label={`${label}: ${Math.round(percent)}%`}>
        <div className={`h-full ${warn ? 'bg-amber-400' : 'bg-primary-500'}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

/**
 * The real machine behind a node (what its kernel reports) next to what the panel has reserved on it. When a server is
 * being set up, `requested` adds that server's memory and disk to the reservation so an impossible choice shows up
 * before it is made. These are warnings: the API still decides what is allowed.
 */
export function NodeHardwareCard({ nodeId, requested }: { nodeId: string; requested?: { memoryMiB: number; diskMiB: number } }) {
  const { t } = useI18n()
  const query = useQuery({
    queryKey: ['node-hardware', nodeId],
    queryFn: ({ signal }) => nodeHardwareService.get(nodeId, signal),
    enabled: !!nodeId,
    refetchInterval: 30_000,
  })
  if (query.isLoading) return <p role="status" className="text-sm text-gray-400">{t('Consultando o hardware do nó…')}</p>
  if (query.isError || !query.data) return <p role="alert" className="text-sm text-red-400">{t('Não foi possível consultar o hardware do nó.')}</p>
  const hardware: NodeHardware = query.data

  const reservedMemory = mibToGib(hardware.memoryReservedMiB + (requested?.memoryMiB ?? 0))
  const reservedDisk = mibToGib(hardware.diskReservedMiB + (requested?.diskMiB ?? 0))
  const memoryTotal = hardware.memoryTotalBytes ? gib(hardware.memoryTotalBytes) : null
  const diskTotal = hardware.diskTotalBytes ? gib(hardware.diskTotalBytes) : null
  const memoryOver = memoryTotal !== null && reservedMemory > memoryTotal
  const diskOver = diskTotal !== null && reservedDisk > diskTotal
  const memoryAvailable = hardware.memoryAvailableBytes !== null ? gib(hardware.memoryAvailableBytes) : null
  const memoryTight = requested !== undefined && memoryAvailable !== null && mibToGib(requested.memoryMiB) > memoryAvailable
  const diskFree = hardware.diskFreeBytes !== null ? gib(hardware.diskFreeBytes) : null
  const diskTight = requested !== undefined && diskFree !== null && mibToGib(requested.diskMiB) > diskFree
  const cpuTopology = [
    hardware.physicalCores !== null ? t('{count} núcleos físicos', { count: hardware.physicalCores }) : null,
    hardware.logicalCores !== null ? t('{count} threads', { count: hardware.logicalCores }) : null,
    hardware.sockets !== null ? t('{count} soquete(s)', { count: hardware.sockets }) : null,
    hardware.cpuMhz !== null ? `${formatNumber(hardware.cpuMhz / 1000, { maximumFractionDigits: 2 })} GHz` : null,
  ].filter(Boolean).join(' · ')

  return (
    <section className="rounded-xl border border-panel-border bg-panel-card p-4" aria-label={t('Hardware do nó')}>
      <h3 className="text-sm font-semibold text-gray-100">{t('Hardware real do nó')}</h3>
      {!hardware.agentAvailable && (
        <p className="mt-1 text-xs text-gray-400">{t('O agente de arquivos deste nó não está configurado: não há dados reais de CPU e disco, só o que o Docker informa.')}</p>
      )}
      <dl className="mt-3 space-y-3 text-sm">
        {(hardware.cpuModel || cpuTopology) && (
          <div>
            <dt className="text-gray-400">{t('Processador')}</dt>
            <dd className="text-gray-100">{hardware.cpuModel ?? t('Desconhecido')}</dd>
            {cpuTopology && <dd className="text-xs text-gray-400">{cpuTopology}</dd>}
            {hardware.cpuReservedPercent > 0 && hardware.logicalCores !== null && (
              <dd className={`text-xs ${hardware.cpuReservedPercent > hardware.logicalCores * 100 ? 'text-amber-300' : 'text-gray-400'}`}>
                {t('{reserved}% de CPU reservados de {capacity}% possíveis', { reserved: hardware.cpuReservedPercent, capacity: hardware.logicalCores * 100 })}
              </dd>
            )}
          </div>
        )}
        {memoryTotal !== null && <Meter label={t('Memória reservada')} used={reservedMemory} total={memoryTotal} unit="GiB" warn={memoryOver || memoryTight} />}
        {memoryAvailable !== null && <p className="text-xs text-gray-400">{t('Livre agora: {amount} GiB', { amount: formatNumber(memoryAvailable, { maximumFractionDigits: 1 }) })}</p>}
        {diskTotal !== null && <Meter label={t('Disco reservado')} used={reservedDisk} total={diskTotal} unit="GiB" warn={diskOver || diskTight} />}
        {diskFree !== null && <p className="text-xs text-gray-400">{t('Livre agora: {amount} GiB', { amount: formatNumber(diskFree, { maximumFractionDigits: 1 }) })}</p>}
        {hardware.load1 !== null && (
          <div>
            <dt className="text-gray-400">{t('Carga (1, 5, 15 min)')}</dt>
            <dd className="text-gray-100">{[hardware.load1, hardware.load5, hardware.load15].map((value) => formatNumber(value ?? 0, { maximumFractionDigits: 2 })).join(' · ')}</dd>
          </div>
        )}
        {(hardware.operatingSystem || hardware.dockerVersion) && (
          <div>
            <dt className="text-gray-400">{t('Sistema')}</dt>
            <dd className="text-xs text-gray-300">
              {[hardware.operatingSystem, hardware.kernel, hardware.dockerVersion ? `Docker ${hardware.dockerVersion}` : null].filter(Boolean).join(' · ')}
            </dd>
          </div>
        )}
      </dl>
      {(memoryOver || diskOver || memoryTight || diskTight) && (
        <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {memoryOver || diskOver
            ? t('A soma das reservas passa da capacidade real do nó.')
            : t('O que você pediu é maior do que o nó tem livre agora. O servidor pode não iniciar.')}
        </p>
      )}
    </section>
  )
}
