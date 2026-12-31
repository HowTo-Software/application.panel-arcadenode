import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AxiosError } from 'axios'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { hasServerPermission } from '@/lib/serverPermissions'
import { fromCron, toCron, toLocalSlot, toggleWeekday, type ScheduleFrequency } from '@/lib/scheduleDraft'
import { useI18n, msg, translate, formatDateTime } from '@/i18n'

type Task = { action: 'Power' | 'Command' | 'Backup'; payload: string; timeOffset: number; continueOnFailure: boolean }
type Draft = { name: string; cronExpression: string; onlyWhenOnline: boolean; isActive: boolean; tasks: Task[] }
type Schedule = Draft & { id: string; revision: string; isProcessing: boolean; waitingForBackup: boolean; nextRunAt: string | null; lastRunAt: string | null }
type Choice = { id: string; action: Task['action']; payload: string; label: string; detail: string; permission: string }

// One card per thing a schedule can do; power actions carry their payload.
const choices: Choice[] = [
  { id: 'restart', action: 'Power', payload: 'restart', label: msg('Reiniciar'), detail: msg('Reinicia o servidor.'), permission: 'control.restart' },
  { id: 'start', action: 'Power', payload: 'start', label: msg('Iniciar'), detail: msg('Liga o servidor.'), permission: 'control.start' },
  { id: 'stop', action: 'Power', payload: 'stop', label: msg('Parar'), detail: msg('Desliga o servidor com segurança.'), permission: 'control.stop' },
  { id: 'kill', action: 'Power', payload: 'kill', label: msg('Forçar parada'), detail: msg('Encerra na hora, sem salvar.'), permission: 'control.stop' },
  { id: 'command', action: 'Command', payload: '', label: msg('Comando de console'), detail: msg('Envia um comando ao jogo.'), permission: 'control.console' },
  { id: 'backup', action: 'Backup', payload: '', label: msg('Backup do volume'), detail: msg('Cria um backup com o servidor parado.'), permission: 'backup.create' },
]
const weekdayNames = [msg('Domingo'), msg('Segunda'), msg('Terça'), msg('Quarta'), msg('Quinta'), msg('Sexta'), msg('Sábado')]
const preview = import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true'

const field = 'w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2'
const select = 'rounded-lg border border-panel-border bg-panel-dark px-3 py-2'
const pick = (active: boolean) =>
  `rounded-lg border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'border-emerald-400 bg-emerald-400/10 text-emerald-100' : 'border-panel-border text-gray-300 hover:border-gray-500'}`
const pad = (value: number) => String(value).padStart(2, '0')
const range = (length: number) => Array.from({ length }, (_, index) => index)

const choiceOf = (task: Task) => choices.find((choice) => choice.action === task.action && (task.action !== 'Power' || choice.payload === task.payload))
const newTask = (choice: Choice): Task => ({ action: choice.action, payload: choice.payload, timeOffset: 0, continueOnFailure: false })

const dayNames = (weekdays: 'all' | number[]) =>
  weekdays === 'all' ? translate('Todos os dias') : weekdays.map((day) => translate(weekdayNames[day])).join(', ')

function frequencyText(cron: string): string {
  const frequency = fromCron(cron)
  if (frequency.type === 'interval') return frequency.minutes === 1 ? translate('A cada minuto') : translate('A cada {count} minutos', { count: frequency.minutes })
  if (frequency.type === 'hourly') return translate('A cada hora, no minuto {minute}', { minute: pad(frequency.minute) })
  if (frequency.type === 'custom') return translate('Cron {cron} (UTC)', { cron })
  // The cron is in UTC; show the same slot on this computer's clock, including the day when it differs.
  const local = toLocalSlot(frequency.weekdays, frequency.hour, frequency.minute, -new Date().getTimezoneOffset())
  const otherDays = frequency.weekdays !== 'all' && dayNames(local.weekdays) !== dayNames(frequency.weekdays)
  const clock = `${pad(local.hour)}:${pad(local.minute)}`
  return translate('{days} às {time} UTC ({local} no seu horário)', {
    days: dayNames(frequency.weekdays), time: `${pad(frequency.hour)}:${pad(frequency.minute)}`,
    local: otherDays ? `${dayNames(local.weekdays)} ${clock}` : clock,
  })
}

export function ServerSchedules({ serverId, permissions }: { serverId: string; permissions?: string[] | null }) {
  const { t } = useI18n()
  const can = (name: string) => hasServerPermission(permissions, name)
  const canRead = can('schedule.read')
  const allowed = choices.filter((choice) => can(choice.permission))
  const canCreate = can('schedule.create') && allowed.length > 0
  const canUpdate = can('schedule.update') && allowed.length > 0
  const canRunTask = (task: Task) => { const choice = choiceOf(task); return !!choice && can(choice.permission) }
  const path = `/servers/${serverId}/schedules`
  const cache = useQueryClient()
  const queryKey = ['server-schedules', serverId]
  const [editor, setEditor] = useState<{ schedule: Schedule | null } | null>(null)
  const [selected, setSelected] = useState<Schedule | null>(null)
  const [notice, setNotice] = useState('')

  const schedules = useQuery({
    queryKey,
    enabled: canRead,
    queryFn: async ({ signal }) => (await api.get<Schedule[]>(path, { signal })).data,
    refetchInterval: (query) => preview ? false : query.state.data?.some((schedule) => schedule.isProcessing) ? 5000 : 15000,
  })
  const changes = useMutation({
    mutationFn: async ({ type, schedule }: { type: 'toggle' | 'delete' | 'run'; schedule: Schedule }) => {
      if (type === 'toggle') await api.put(`${path}/${schedule.id}/activity`, { isActive: !schedule.isActive })
      else if (type === 'run') await api.post(`${path}/${schedule.id}/run`)
      else await api.delete(`${path}/${schedule.id}`)
    },
    onSuccess: (_, change) => {
      setSelected(null)
      setNotice(change.type === 'run' ? t('Execução solicitada. Ela começa em instantes.') : '')
      return cache.invalidateQueries({ queryKey })
    },
    onError: () => { setSelected(null); setNotice('') },
  })

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-xl font-semibold">{t('Agendamentos')}</h3>
          <p className="text-sm text-gray-400">{t('Automatize energia, comandos de console e backups.')}</p>
        </div>
        {canCreate && <button type="button" className="button button-primary" disabled={preview} onClick={() => { setNotice(''); setEditor({ schedule: null }) }}>{t('+ Criar agendamento')}</button>}
      </header>

      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
      {changes.isError && <p role="alert" className="text-sm text-red-400">{getErrorMessage(changes.error, t('Falha ao alterar agendamento'))}</p>}
      {!canCreate && !canRead && <p className="text-sm text-gray-400">{t('Seu acesso não inclui tarefas para agendar.')}</p>}

      {canRead && schedules.isPending && <p role="status">{t('Carregando agendamentos…')}</p>}
      {canRead && schedules.isError && <p role="alert">{t('Não foi possível carregar os agendamentos.')}</p>}
      {schedules.data?.length === 0 && (
        <div className="rounded-xl border border-dashed border-panel-border bg-panel-card p-10 text-center">
          <h4 className="text-lg font-semibold">{t('Nenhum agendamento cadastrado.')}</h4>
          <p className="mx-auto mt-2 max-w-lg text-sm text-gray-400">{t('Crie um agendamento para o painel executar uma ação sozinho no horário que você escolher.')}</p>
        </div>
      )}

      <ul className="grid gap-3 lg:grid-cols-2">
        {schedules.data?.map((schedule) => {
          const first = schedule.tasks[0]
          const busy = preview || schedule.isProcessing || changes.isPending
          const permitted = schedule.tasks.every(canRunTask)
          return (
            <li key={schedule.id} className="min-w-0 rounded-xl border border-panel-border bg-panel-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="min-w-0 truncate text-lg font-semibold">{schedule.name}</h4>
                <span className={`rounded-full px-2 py-0.5 text-xs ${schedule.isProcessing || schedule.waitingForBackup ? 'bg-blue-500/15 text-blue-200' : schedule.isActive ? 'bg-emerald-500/15 text-emerald-200' : 'bg-gray-500/20 text-gray-300'}`}>
                  {schedule.waitingForBackup ? t('Aguardando backup') : schedule.isProcessing ? t('Em execução') : schedule.isActive ? t('Ativo') : t('Pausado')}
                </span>
              </div>
              <p className="mt-2 text-sm text-gray-300">{first && `${t(choiceOf(first)?.label ?? first.action)} · `}{frequencyText(schedule.cronExpression)}</p>
              <p className="mt-1 text-xs text-gray-400">
                {t('Próxima execução')}: {schedule.nextRunAt ? formatDateTime(schedule.nextRunAt) : t('não programada')}
                {' · '}{t('Última')}: {schedule.lastRunAt ? formatDateTime(schedule.lastRunAt) : t('nunca')}
              </p>
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-gray-300">{t('Ver tarefas')} ({schedule.tasks.length})</summary>
                {schedule.onlyWhenOnline && <p className="mt-2 text-gray-400">{t('Executa apenas com o servidor online.')}</p>}
                <ol className="mt-2 list-decimal space-y-2 pl-6">
                  {schedule.tasks.map((task, index) => (
                    <li key={index}>
                      <p>{t(choiceOf(task)?.label ?? task.action)}</p>
                      {task.action !== 'Power' && task.payload && <p className="whitespace-pre-wrap break-all font-mono text-gray-400">{task.payload}</p>}
                      <p className="text-gray-400">{t('Atraso de {seconds} s', { seconds: task.timeOffset })}{task.continueOnFailure && ` · ${t('Continua em caso de falha')}`}</p>
                    </li>
                  ))}
                </ol>
              </details>
              <div className="mt-3 flex flex-wrap gap-2">
                {canUpdate && <button type="button" className="button button-secondary" aria-label={t('Editar {name}', { name: schedule.name })}
                  disabled={busy || schedule.waitingForBackup} onClick={() => { setNotice(''); setEditor({ schedule }) }}>{t('Editar')}</button>}
                {can('schedule.update') && <button type="button" className="button button-secondary" disabled={busy || schedule.waitingForBackup || !schedule.isActive || !permitted}
                  title={schedule.isActive ? undefined : t('Reative o agendamento para executá-lo.')} onClick={() => changes.mutate({ type: 'run', schedule })}>{t('Executar agora')}</button>}
                {can('schedule.update') && <button type="button" className="button button-secondary" disabled={busy || (!schedule.isActive && !permitted)}
                  onClick={() => changes.mutate({ type: 'toggle', schedule })}>{schedule.isActive ? t('Pausar') : t('Reativar')}</button>}
                {can('schedule.delete') && <button type="button" className="button button-secondary" disabled={busy}
                  onClick={() => { changes.reset(); setSelected(schedule) }}>{t('Excluir')}</button>}
              </div>
            </li>
          )
        })}
      </ul>

      {editor && <ScheduleEditor key={editor.schedule?.id ?? 'new'} schedule={editor.schedule} path={path} allowed={allowed} canRunTask={canRunTask}
        onClose={() => setEditor(null)} onSaved={() => {
          setEditor(null)
          if (!canRead) setNotice(t('Agendamento criado.'))
          void cache.invalidateQueries({ queryKey })
        }} onStale={() => void cache.invalidateQueries({ queryKey })} />}

      <ConfirmDialog open={can('schedule.delete') && !!selected} pending={changes.isPending} title={t('Excluir agendamento?')}
        description={t('O agendamento {v1} será excluído.', { v1: selected?.name ?? '' })} onCancel={() => setSelected(null)}
        onConfirm={() => { if (selected) changes.mutate({ type: 'delete', schedule: selected }) }} />
    </div>
  )
}

function ScheduleEditor({ schedule, path, allowed, canRunTask, onClose, onSaved, onStale }: {
  schedule: Schedule | null
  path: string
  allowed: Choice[]
  canRunTask: (task: Task) => boolean
  onClose: () => void
  onSaved: () => void
  onStale: () => void
}) {
  const { t } = useI18n()
  const initialCron = schedule?.cronExpression ?? '0 4 * * *'
  const [name, setName] = useState(schedule?.name ?? '')
  const [frequency, setFrequency] = useState<ScheduleFrequency>(() => fromCron(initialCron))
  const [cron, setCron] = useState(initialCron)
  const [isActive, setIsActive] = useState(schedule?.isActive ?? true)
  const [onlyWhenOnline, setOnlyWhenOnline] = useState(schedule?.onlyWhenOnline ?? false)
  const [tasks, setTasks] = useState<Task[]>(() => schedule
    ? schedule.tasks.map((task) => ({ ...task, payload: task.payload ?? '' }))
    : allowed.slice(0, 1).map(newTask))

  const save = useMutation({
    mutationFn: async () => {
      const draft: Draft = { name, cronExpression: cron, onlyWhenOnline, isActive, tasks }
      if (schedule) await api.put(`${path}/${schedule.id}`, draft, { headers: { 'If-Match': `"${schedule.revision}"` } })
      else await api.post(path, draft)
    },
    onSuccess: onSaved,
    onError: (error) => { if (error instanceof AxiosError && error.response?.status === 412) onStale() },
  })
  const stale = save.error instanceof AxiosError && save.error.response?.status === 412

  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [onClose])

  function choose(next: ScheduleFrequency) {
    setFrequency(next)
    const generated = toCron(next)
    if (generated) setCron(generated)
  }

  function updateTask(index: number, change: Partial<Task>) {
    setTasks((current) => current.map((task, position) => position === index ? { ...task, ...change } : task))
  }

  function moveTask(index: number, offset: -1 | 1) {
    setTasks((current) => {
      const destination = index + offset
      if (destination < 0 || destination >= current.length) return current
      const next = [...current]
      ;[next[index], next[destination]] = [next[destination], next[index]]
      return next
    })
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (preview || save.isPending || !tasks.length || !tasks.every(canRunTask)) return
    save.mutate()
  }

  const day = frequency.type === 'days' ? frequency : { type: 'days' as const, weekdays: 'all' as const, hour: 8, minute: 0 }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-4">
      <form role="dialog" aria-modal="true" aria-labelledby="schedule-editor-title" onSubmit={submit} className="my-4 w-full max-w-3xl space-y-5 rounded-xl border border-panel-border bg-panel-card p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="schedule-editor-title" className="text-xl font-semibold">{schedule ? t('Editar agendamento') : t('Criar agendamento')}</h3>
            <p className="text-sm text-gray-400">{t('Escolha a ação e quando ela deve acontecer.')}</p>
          </div>
          <button type="button" className="button button-secondary" onClick={onClose}>{t('Fechar')}</button>
        </div>

        <label className="block text-sm">{t('Nome')}<input className={field} required maxLength={100} autoFocus value={name} placeholder={t('Reinício diário')} onChange={(event) => setName(event.target.value)} /></label>

        <div className="space-y-3">
          {tasks.map((task, index) => (
            <fieldset key={index} className="space-y-3 rounded-lg border border-panel-border p-3">
              <legend className="px-1 text-sm font-semibold">{tasks.length === 1 ? t('Ação') : t('Tarefa {number}', { number: index + 1 })}</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {choices.map((choice) => {
                  const active = choiceOf(task)?.id === choice.id
                  return (
                    <button key={choice.id} type="button" aria-pressed={active} disabled={!active && !allowed.includes(choice)} className={`text-left ${pick(active)}`}
                      onClick={() => { if (!active) updateTask(index, { action: choice.action, payload: choice.payload }) }}>
                      <span className="block font-semibold">{t(choice.label)}</span>
                      <span className="mt-1 block text-xs text-gray-400">{t(choice.detail)}</span>
                    </button>
                  )
                })}
              </div>
              {task.action === 'Command' && (
                <label className="block text-sm">{t('Comando')}<input className={field} required maxLength={512} value={task.payload} placeholder="save" onChange={(event) => updateTask(index, { payload: event.target.value })} /></label>
              )}
              {task.action === 'Backup' && (
                <label className="block text-sm">{t('Exclusões (opcional)')}<textarea className={`${field} font-mono`} rows={3} maxLength={32768} value={task.payload} placeholder={'logs/\n*.tmp'} onChange={(event) => updateTask(index, { payload: event.target.value })} />
                  <span className="text-gray-400">{t('Uma regra por linha. Se ficar vazio, usa .pteroignore. O servidor precisa estar parado.')}</span>
                </label>
              )}
              {task.action === 'Power' && task.payload === 'kill' && <p className="text-sm text-amber-300">{t('A parada forçada pode descartar alterações ainda não salvas.')}</p>}
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <label>{t('Atraso (segundos)')}{' '}<input className={`${select} w-20`} type="number" min={0} max={60} required value={task.timeOffset} onChange={(event) => updateTask(index, { timeOffset: Number(event.target.value) })} /></label>
                <label><input type="checkbox" checked={task.continueOnFailure} onChange={(event) => updateTask(index, { continueOnFailure: event.target.checked })} />{' '}{t('Continuar em caso de falha')}</label>
                {tasks.length > 1 && (
                  <span className="ml-auto flex gap-2">
                    <button type="button" className="px-1 disabled:opacity-30" aria-label={t('Mover acima')} disabled={index === 0} onClick={() => moveTask(index, -1)}>↑</button>
                    <button type="button" className="px-1 disabled:opacity-30" aria-label={t('Mover abaixo')} disabled={index === tasks.length - 1} onClick={() => moveTask(index, 1)}>↓</button>
                    <button type="button" className="text-red-300 hover:underline" onClick={() => setTasks((current) => current.filter((_, position) => position !== index))}>{t('Remover tarefa')}</button>
                  </span>
                )}
              </div>
            </fieldset>
          ))}
          <button type="button" className="button button-secondary" disabled={tasks.length >= 5 || !allowed.length} onClick={() => setTasks((current) => [...current, ...allowed.slice(0, 1).map(newTask)])}>{t('Adicionar tarefa')}</button>
        </div>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">{t('Frequência')}</legend>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={pick(frequency.type === 'interval')} onClick={() => choose({ type: 'interval', minutes: frequency.type === 'interval' ? frequency.minutes : 5 })}>{t('A cada X minutos')}</button>
            <button type="button" className={pick(frequency.type === 'hourly')} onClick={() => choose({ type: 'hourly', minute: frequency.type === 'hourly' ? frequency.minute : 0 })}>{t('De hora em hora')}</button>
            <button type="button" className={pick(frequency.type === 'days')} onClick={() => choose(day)}>{t('Dias e horário')}</button>
            <button type="button" className={pick(frequency.type === 'custom')} onClick={() => setFrequency({ type: 'custom' })}>{t('Avançado (cron)')}</button>
          </div>
          {frequency.type === 'interval' && (
            <label className="block text-sm">{t('Executar a cada')}{' '}
              <select className={select} value={frequency.minutes} onChange={(event) => choose({ type: 'interval', minutes: Number(event.target.value) })}>
                {range(59).map((index) => <option key={index} value={index + 1}>{index + 1}</option>)}
              </select>{' '}{t('minutos')}
            </label>
          )}
          {frequency.type === 'hourly' && (
            <label className="block text-sm">{t('Executar no minuto')}{' '}
              <select className={select} value={frequency.minute} onChange={(event) => choose({ type: 'hourly', minute: Number(event.target.value) })}>
                {range(60).map((minute) => <option key={minute} value={minute}>{pad(minute)}</option>)}
              </select>
            </label>
          )}
          {frequency.type === 'days' && (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={pick(frequency.weekdays === 'all')} onClick={() => choose({ ...frequency, weekdays: 'all' })}>{t('Todos os dias')}</button>
                {weekdayNames.map((label, index) => (
                  <button key={label} type="button" className={pick(frequency.weekdays !== 'all' && frequency.weekdays.includes(index))}
                    onClick={() => choose({ ...frequency, weekdays: toggleWeekday(frequency.weekdays, index) })}>{t(label)}</button>
                ))}
              </div>
              <p className="text-sm">{t('Dias e horário em UTC')}{' '}
                <select className={select} aria-label={t('Hora')} value={frequency.hour} onChange={(event) => choose({ ...frequency, hour: Number(event.target.value) })}>
                  {range(24).map((hour) => <option key={hour} value={hour}>{pad(hour)}</option>)}
                </select>{' : '}
                <select className={select} aria-label={t('Minuto')} value={frequency.minute} onChange={(event) => choose({ ...frequency, minute: Number(event.target.value) })}>
                  {range(60).map((minute) => <option key={minute} value={minute}>{pad(minute)}</option>)}
                </select>
              </p>
            </>
          )}
          {frequency.type === 'custom' && (
            <label className="block text-sm">{t('Cron em UTC')}<input className={`${field} font-mono`} required maxLength={100} value={cron} onChange={(event) => setCron(event.target.value)} />
              <span className="text-gray-400">{t('Minuto, hora, dia do mês, mês e dia da semana.')}</span>
            </label>
          )}
        </fieldset>

        <div className="rounded-lg border border-emerald-500/30 bg-panel-dark p-3">
          <p className="text-xs uppercase text-gray-400">{t('Prévia')}</p>
          <p className="mt-1">{tasks.map((task) => t(choiceOf(task)?.label ?? task.action)).join(' → ')} · {frequencyText(cron)}</p>
          <code className="text-xs text-gray-500">{cron}</code>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex items-start gap-3 rounded-lg border border-panel-border p-3 text-sm">
            <input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
            <span><strong className="block">{t('Agendamento ativo')}</strong><span className="text-gray-400">{t('Executa sozinho no horário escolhido.')}</span></span>
          </label>
          <label className="flex items-start gap-3 rounded-lg border border-panel-border p-3 text-sm">
            <input type="checkbox" checked={onlyWhenOnline} onChange={(event) => setOnlyWhenOnline(event.target.checked)} />
            <span><strong className="block">{t('Executar apenas com servidor online')}</strong><span className="text-gray-400">{t('Se o servidor estiver desligado, a ação é pulada.')}</span></span>
          </label>
        </div>

        {save.isError && <p role="alert" className="text-sm text-red-400">{stale
          ? t('O agendamento mudou durante a edição. Copie suas alterações e reabra a versão atual.')
          : getErrorMessage(save.error, schedule ? t('Falha ao salvar agendamento') : t('Falha ao criar agendamento'))}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="button button-secondary" onClick={onClose}>{t('Cancelar')}</button>
          <button type="submit" className="button button-primary" disabled={preview || save.isPending || !tasks.length || !tasks.every(canRunTask)}>
            {save.isPending ? t('Salvando…') : schedule ? t('Salvar agendamento') : t('Criar agendamento')}
          </button>
        </div>
      </form>
    </div>
  )
}
