import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { serverService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useI18n } from '@/i18n'
import type { Server } from '@/types'

const lineBreak = String.fromCharCode(10)
const toText = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key}=${value}`).join(lineBreak)

/** One KEY=VALUE per line. Returns null when a line is not in that form. */
const parseEnvironment = (text: string): Record<string, string> | null => {
  const result: Record<string, string> = {}
  for (const line of text.split(lineBreak)) {
    if (!line.trim()) continue
    const at = line.indexOf('=')
    if (at < 1 || !/^[A-Za-z0-9_]+$/.test(line.slice(0, at).trim())) return null
    result[line.slice(0, at).trim()] = line.slice(at + 1).replace(/\r$/, '')
  }
  return result
}

const parsePorts = (text: string): number[] | null => {
  const items = text.split(/[\s,;]+/).filter(Boolean)
  const ports = items.map(Number)
  return ports.every((port) => Number.isInteger(port) && port >= 1024 && port <= 65535) ? ports : null
}

/**
 * Administrator-only resources and network editor. The panel only shows the form: the API decides what is allowed
 * (capacity of the node, port conflicts, server stopped) and answers with the reason when it refuses.
 */
export function ServerResourcesPanel({ server }: { server: Server }) {
  const { t } = useI18n()
  const client = useQueryClient()
  const [memory, setMemory] = useState(String(server.memoryLimit))
  const [cpu, setCpu] = useState(String(server.cpuLimit))
  const [port, setPort] = useState(String(server.port))
  const [extra, setExtra] = useState((server.additionalPorts ?? []).join(', '))
  const [confirming, setConfirming] = useState(false)
  const configuration = useQuery({ queryKey: ['server-configuration', server.id], queryFn: () => serverService.getConfiguration(server.id) })
  const [image, setImage] = useState<string | null>(null)
  const [environment, setEnvironment] = useState<string | null>(null)
  const currentImage = image ?? configuration.data?.dockerImage ?? server.dockerImage
  const currentEnvironment = environment ?? toText(configuration.data?.environmentVariables ?? {})
  const parsedEnvironment = parseEnvironment(currentEnvironment)
  const imageChanged = configuration.data !== undefined && currentImage !== configuration.data.dockerImage
  const environmentChanged = configuration.data !== undefined && parsedEnvironment !== null &&
    JSON.stringify(Object.entries(parsedEnvironment).sort()) !== JSON.stringify(Object.entries(configuration.data.environmentVariables).sort())

  const stopped = server.status === 'Stopped' || server.status === 'Error'
  const extraPorts = parsePorts(extra)
  const valid = parsedEnvironment !== null && Number(memory) >= 128 && Number(cpu) >= 1 && Number(port) >= 1024 && Number(port) <= 65535 && extraPorts !== null
  const changed = imageChanged || environmentChanged || Number(memory) !== server.memoryLimit || Number(cpu) !== server.cpuLimit || Number(port) !== server.port ||
    (extraPorts ?? []).join(',') !== (server.additionalPorts ?? []).join(',')

  const apply = useMutation({
    mutationFn: () => serverService.reconfigure(server.id, {
      memoryLimit: Number(memory), cpuLimit: Number(cpu), port: Number(port), additionalPorts: extraPorts ?? [],
      ...(imageChanged ? { dockerImage: currentImage } : {}),
      ...(environmentChanged && parsedEnvironment ? { environmentVariables: parsedEnvironment } : {}),
    }),
    onSuccess: () => {
      setConfirming(false)
      toast.success(t('Configuração aplicada. O container foi recriado e os dados foram mantidos.'))
      setImage(null)
      setEnvironment(null)
      void client.invalidateQueries({ queryKey: ['server-configuration', server.id] })
      void client.invalidateQueries({ queryKey: ['server', server.id] })
      void client.invalidateQueries({ queryKey: ['servers'] })
    },
    onError: (error) => {
      setConfirming(false)
      toast.error(getErrorMessage(error, t('Não foi possível aplicar a configuração.')))
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    if (valid && changed && stopped) setConfirming(true)
  }

  return (
    <div className="surface-panel server-settings">
      <div className="panel-heading"><h2>{t('Recursos e rede (administração)')}</h2></div>
      <p className="panel-description">
        {t('Altera memória, CPU e portas. O container é recriado com os mesmos dados. O servidor precisa estar parado.')}
      </p>
      {!stopped && <p role="status" className="text-sm text-amber-300">{t('Pare o servidor para alterar a configuração.')}</p>}
      <form onSubmit={submit}>
        <label className="field-label" htmlFor="res-memory">{t('Memória (MiB)')}</label>
        <input id="res-memory" className="form-input" type="number" min={128} value={memory} onChange={(event) => setMemory(event.target.value)} />
        <label className="field-label" htmlFor="res-cpu">{t('CPU (100 = 1 núcleo)')}</label>
        <input id="res-cpu" className="form-input" type="number" min={1} max={6400} value={cpu} onChange={(event) => setCpu(event.target.value)} />
        <label className="field-label" htmlFor="res-port">{t('Porta principal')}</label>
        <input id="res-port" className="form-input" type="number" min={1024} max={65535} value={port} onChange={(event) => setPort(event.target.value)} />
        <label className="field-label" htmlFor="res-extra">{t('Portas extras (separadas por vírgula)')}</label>
        <input id="res-extra" className="form-input" value={extra} onChange={(event) => setExtra(event.target.value)}
          aria-invalid={extraPorts === null} />
        {extraPorts === null && <p role="alert" className="text-sm text-red-400">{t('Use portas entre 1024 e 65535.')}</p>}
        <label className="field-label" htmlFor="res-image">{t('Imagem')}</label>
        <select id="res-image" className="form-input" value={currentImage} onChange={(event) => setImage(event.target.value)}>
          {[...new Set([configuration.data?.dockerImage ?? server.dockerImage, ...(configuration.data?.approvedImages ?? [])])].map((name) => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
        <label className="field-label" htmlFor="res-env">{t('Variáveis de ambiente (uma CHAVE=valor por linha)')}</label>
        <textarea id="res-env" className="form-input font-mono" rows={6} spellCheck={false} value={currentEnvironment}
          aria-invalid={parsedEnvironment === null} onChange={(event) => setEnvironment(event.target.value)} />
        {parsedEnvironment === null && <p role="alert" className="text-sm text-red-400">{t('Use o formato CHAVE=valor, com letras, números e _ na chave.')}</p>}
        <p className="text-xs text-gray-400">{t('O disco não é alterado aqui: a cota é definida quando o volume é criado.')}</p>
        <div className="form-footer">
          <span>{t('O node recusa o que não cabe na capacidade real ou que conflita com outra porta.')}</span>
          <button className="button button-primary" disabled={!valid || !changed || !stopped || apply.isPending}>
            {apply.isPending ? t('Aplicando...') : t('Aplicar')}
          </button>
        </div>
      </form>
      <ConfirmDialog open={confirming} title={t('Recriar o container?')}
        description={t('O container será recriado com os novos limites. Os dados do servidor são mantidos. Se algo falhar, o container anterior é restaurado.')}
        pending={apply.isPending} confirmLabel={t('Aplicar')} pendingLabel={t('Aplicando...')}
        onCancel={() => setConfirming(false)} onConfirm={() => apply.mutate()} />
    </div>
  )
}
