import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { apiKeyService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { formatDateTime, msg, useI18n } from '@/i18n'
import type { ApiKey, CreatedApiKey } from '@/types'

type Level = 'none' | 'read' | 'write'

const resourceLabels: Record<string, string> = {
  servers: msg('Servidores'),
  nodes: msg('Nós de hospedagem'),
  users: msg('Usuários e convites'),
  eggs: msg('Eggs e categorias'),
  migrations: msg('Migrações'),
  audit: msg('Auditoria'),
  provisioning: msg('Provisionamento (pedidos de servidores)'),
}

const expirations: { days: number | null; label: string }[] = [
  { days: 30, label: msg('30 dias') },
  { days: 90, label: msg('90 dias') },
  { days: 365, label: msg('1 ano') },
  { days: null, label: msg('Sem expiração') },
]

/**
 * Creates and revokes API keys. A personal key acts as the signed-in user (read-only unless writing is allowed);
 * an application key is for automation and carries a level per resource. The full token is shown once.
 */
export function ApiKeysPanel({ kind }: { kind: 'personal' | 'application' }) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const application = kind === 'application'
  const queryKey = ['api-keys', kind]
  const keys = useQuery({ queryKey, queryFn: application ? apiKeyService.listApplication : apiKeyService.listPersonal })
  const resources = useQuery({ queryKey: ['api-key-resources'], queryFn: apiKeyService.resources, enabled: application })
  const [name, setName] = useState('')
  const [allowWrite, setAllowWrite] = useState(false)
  const [levels, setLevels] = useState<Record<string, Level>>({})
  const [ips, setIps] = useState('')
  const [days, setDays] = useState<number | null>(90)
  const [created, setCreated] = useState<CreatedApiKey | null>(null)
  const [revoking, setRevoking] = useState<ApiKey | null>(null)

  const create = useMutation({
    mutationFn: () => {
      const allowedIps = ips.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean)
      if (application) {
        const permissions = Object.fromEntries(Object.entries(levels).filter(([, level]) => level !== 'none'))
        return apiKeyService.createApplication({ name: name.trim(), permissions, allowedIps, expiresInDays: days })
      }
      return apiKeyService.createPersonal({ name: name.trim(), allowWrite, allowedIps, expiresInDays: days })
    },
    onSuccess: async (result) => {
      setCreated(result)
      setName(''); setIps(''); setAllowWrite(false); setLevels({})
      await queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível criar a chave'))),
  })
  const revoke = useMutation({
    mutationFn: (key: ApiKey) => (application ? apiKeyService.deleteApplication(key.id) : apiKeyService.deletePersonal(key.id)),
    onSuccess: async () => {
      setRevoking(null)
      toast.success(t('Chave revogada'))
      await queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível revogar a chave'))),
  })

  const hasPermission = Object.values(levels).some((level) => level !== 'none')
  const canCreate = name.trim().length > 0 && (!application || hasPermission) && !create.isPending

  function submit(event: FormEvent) {
    event.preventDefault()
    if (canCreate) create.mutate()
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(t('Chave copiada'))
    } catch {
      toast.error(t('Não foi possível copiar a chave'))
    }
  }

  const describe = (key: ApiKey) => application
    ? Object.entries(key.permissions).map(([resource, level]) =>
      `${t(resourceLabels[resource] ?? resource)}: ${level === 'write' ? t('leitura e escrita') : t('leitura')}`).join(' · ')
    : key.access === 'write' ? t('Leitura e escrita') : t('Somente leitura')

  const field = 'w-full px-3 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500'

  return (
    <section className="bg-panel-card border border-panel-border rounded-xl p-6" aria-labelledby={`api-keys-${kind}`}>
      <h2 id={`api-keys-${kind}`} className="text-lg font-semibold text-white">
        {application ? t('Chaves de API de aplicação') : t('Chaves de API pessoais')}
      </h2>
      <p className="mt-1 text-sm text-gray-400">
        {application
          ? t('Para automações e integrações. Cada chave recebe um nível por recurso e vale mesmo sem uma sessão de usuário. Só um SuperAdmin cria.')
          : t('Para scripts e integrações. A chave age como você, com as suas permissões. Por padrão só lê.')}
      </p>

      {created && (
        <div role="status" className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
          <p className="text-sm font-medium text-emerald-200">{t('Chave criada. Copie agora: ela não será mostrada de novo.')}</p>
          <code className="mt-2 block break-all rounded bg-black/40 px-3 py-2 text-sm text-gray-100">{created.token}</code>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className="button button-secondary" onClick={() => void copy(created.token)}>{t('Copiar chave')}</button>
            <button type="button" className="text-sm text-gray-400 hover:text-gray-200" onClick={() => setCreated(null)}>{t('Já guardei, fechar')}</button>
          </div>
          <p className="mt-3 text-xs text-gray-400">{t('Use no cabeçalho')} <code>Authorization: Bearer {'<chave>'}</code></p>
        </div>
      )}

      <form className="mt-5 space-y-4" onSubmit={submit}>
        <div>
          <label htmlFor={`key-name-${kind}`} className="mb-1 block text-sm font-medium text-gray-300">{t('Nome da chave')}</label>
          <input id={`key-name-${kind}`} className={field} value={name} maxLength={200} onChange={(event) => setName(event.target.value)}
            placeholder={t('Ex.: monitoramento')} />
        </div>
        {application ? (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-gray-300">{t('Permissões por recurso')}</legend>
            {(resources.data ?? Object.keys(resourceLabels)).map((resource) => (
              <div key={resource} className="flex items-center justify-between gap-3 text-sm">
                <label htmlFor={`level-${resource}`} className="text-gray-300">{t(resourceLabels[resource] ?? resource)}</label>
                <select id={`level-${resource}`} className="rounded-lg border border-panel-border bg-panel-dark px-2 py-1"
                  value={levels[resource] ?? 'none'} onChange={(event) => setLevels((current) => ({ ...current, [resource]: event.target.value as Level }))}>
                  <option value="none">{t('Nenhum')}</option>
                  <option value="read">{t('Leitura')}</option>
                  <option value="write">{t('Leitura e escrita')}</option>
                </select>
              </div>
            ))}
          </fieldset>
        ) : (
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" className="accent-primary-500" checked={allowWrite} onChange={(event) => setAllowWrite(event.target.checked)} />
            {t('Permitir alterações (escrita). Sem isso, a chave só lê.')}
          </label>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor={`key-ips-${kind}`} className="mb-1 block text-sm font-medium text-gray-300">{t('Endereços IP permitidos (opcional)')}</label>
            <textarea id={`key-ips-${kind}`} rows={2} className={field} value={ips} onChange={(event) => setIps(event.target.value)}
              placeholder="203.0.113.5, 198.51.100.0/24" />
            <p className="mt-1 text-xs text-gray-400">{t('Um por linha ou separados por vírgula. Vazio permite qualquer endereço.')}</p>
          </div>
          <div>
            <label htmlFor={`key-expiry-${kind}`} className="mb-1 block text-sm font-medium text-gray-300">{t('Validade')}</label>
            <select id={`key-expiry-${kind}`} className={field} value={days ?? 'never'}
              onChange={(event) => setDays(event.target.value === 'never' ? null : Number(event.target.value))}>
              {expirations.map((item) => <option key={item.label} value={item.days ?? 'never'}>{t(item.label)}</option>)}
            </select>
          </div>
        </div>
        <button className="button button-primary" disabled={!canCreate}>{create.isPending ? t('Criando…') : t('Criar chave')}</button>
      </form>

      <h3 className="mt-8 text-sm font-semibold text-gray-200">{t('Chaves ativas')}</h3>
      {keys.isLoading && <p className="mt-2 text-sm text-gray-400">{t('Carregando chaves…')}</p>}
      {keys.isError && <p role="alert" className="mt-2 text-sm text-red-400">{t('Não foi possível carregar as chaves.')}</p>}
      {keys.data && keys.data.length === 0 && <p className="mt-2 text-sm text-gray-400">{t('Nenhuma chave criada.')}</p>}
      <ul className="mt-2 divide-y divide-panel-border">
        {keys.data?.map((key) => (
          <li key={key.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-gray-100">{key.name}</p>
              <p className="text-xs text-gray-400"><code>{application ? 'ana_' : 'anp_'}{key.identifier}…</code> · {describe(key)}</p>
              <p className="text-xs text-gray-500">
                {t('Criada em {date}', { date: formatDateTime(key.createdAt) })}
                {key.createdBy ? ` · ${t('por {name}', { name: key.createdBy })}` : ''}
                {' · '}{key.expiresAt ? t('Expira em {date}', { date: formatDateTime(key.expiresAt) }) : t('Sem expiração')}
                {' · '}{key.lastUsedAt ? t('Último uso {date}', { date: formatDateTime(key.lastUsedAt) }) : t('Nunca usada')}
              </p>
              {key.allowedIps.length > 0 && <p className="text-xs text-gray-500">{t('IPs permitidos: {ips}', { ips: key.allowedIps.join(', ') })}</p>}
            </div>
            <button type="button" className="text-red-300 hover:underline" onClick={() => setRevoking(key)}>{t('Revogar')}</button>
          </li>
        ))}
      </ul>

      <ConfirmDialog open={revoking !== null} pending={revoke.isPending} title={t('Revogar esta chave?')}
        description={t('Quem usa a chave {name} perde o acesso imediatamente. Isso não pode ser desfeito.', { name: revoking?.name ?? '' })}
        confirmLabel={t('Revogar chave')} pendingLabel={t('Revogando…')}
        onCancel={() => setRevoking(null)} onConfirm={() => { if (revoking) revoke.mutate(revoking) }} />
    </section>
  )
}
