import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import api from '@/lib/httpClient'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'
import { usePageTitle } from '@/lib/usePageTitle'
import type { CartridgeListItem, Node } from '@/types'

interface Plan {
  id: string
  code: string
  name: string
  description: string
  eggId: string | null
  cartridgeId: string | null
  memoryLimit: number
  cpuLimit: number
  diskLimit: number
  variables: Record<string, string | number | boolean>
  allowedNodeIds: string[]
  isActive: boolean
}

interface Draft {
  id: string | null
  code: string
  name: string
  description: string
  cartridgeId: string
  memoryLimit: string
  cpuLimit: string
  diskLimit: string
  variables: string
  allowedNodeIds: string[]
  isActive: boolean
}

const blank: Draft = { id: null, code: '', name: '', description: '', cartridgeId: '', memoryLimit: '2048', cpuLimit: '100', diskLimit: '10240', variables: '', allowedNodeIds: [], isActive: true }
const lineBreak = String.fromCharCode(10)

const toDraft = (plan: Plan): Draft => ({
  id: plan.id, code: plan.code, name: plan.name, description: plan.description, cartridgeId: plan.cartridgeId ?? '',
  memoryLimit: String(plan.memoryLimit), cpuLimit: String(plan.cpuLimit), diskLimit: String(plan.diskLimit),
  variables: Object.entries(plan.variables).map(([key, value]) => `${key}=${value}`).join(lineBreak),
  allowedNodeIds: plan.allowedNodeIds, isActive: plan.isActive,
})

/** KEY=value lines to an object. Returns null when a line is malformed. */
function parseVariables(text: string): Record<string, string> | null {
  const result: Record<string, string> = {}
  for (const raw of text.split(lineBreak)) {
    const line = raw.trim()
    if (!line) continue
    const index = line.indexOf('=')
    if (index < 1) return null
    result[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  return result
}

export default function ProvisioningPlans() {
  const { t } = useI18n()
  usePageTitle(t('Planos de provisionamento'))
  const client = useQueryClient()
  const [draft, setDraft] = useState<Draft>(blank)
  const plans = useQuery({ queryKey: ['provisioning-plans'], queryFn: async () => (await api.get<Plan[]>('/admin/plans')).data })
  const cartridges = useQuery({ queryKey: ['plan-cartridges'], queryFn: async () => (await api.get<CartridgeListItem[]>('/cartridges')).data })
  const nodes = useQuery({ queryKey: ['plan-nodes'], queryFn: async () => (await api.get<Node[]>('/nodes')).data })

  const variables = parseVariables(draft.variables)
  const numbers = [draft.memoryLimit, draft.cpuLimit, draft.diskLimit].map(Number)
  const valid = /^[a-z0-9][a-z0-9-]{1,63}$/.test(draft.code) && draft.name.trim().length > 0 && draft.cartridgeId !== '' &&
    variables !== null && numbers.every((value) => Number.isInteger(value) && value > 0)

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        code: draft.code, name: draft.name.trim(), description: draft.description.trim(), cartridgeId: draft.cartridgeId,
        memoryLimit: numbers[0], cpuLimit: numbers[1], diskLimit: numbers[2], variables, allowedNodeIds: draft.allowedNodeIds, isActive: draft.isActive,
      }
      return draft.id ? api.put(`/admin/plans/${draft.id}`, body) : api.post('/admin/plans', body)
    },
    onSuccess: () => {
      toast.success(t('Plano salvo'))
      setDraft(blank)
      void client.invalidateQueries({ queryKey: ['provisioning-plans'] })
    },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível salvar o plano'))),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/plans/${id}`),
    onSuccess: () => { toast.success(t('Plano removido')); void client.invalidateQueries({ queryKey: ['provisioning-plans'] }) },
    onError: (error) => toast.error(getErrorMessage(error, t('Não foi possível remover o plano'))),
  })

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">{t('Planos de provisionamento')}</h1>
        <p className="mt-1 text-gray-400">{t('O que um sistema externo (como o site de vendas) pode pedir. O pedido traz só o código do plano; os recursos vêm daqui.')}</p>
      </div>

      <section className="surface-panel">
        <h2 className="font-semibold">{t('Planos ({count})', { count: plans.data?.length ?? 0 })}</h2>
        {plans.isLoading && <p role="status" className="text-sm text-gray-400">{t('Carregando…')}</p>}
        {plans.isError && <p role="alert" className="text-sm text-red-400">{t('Não foi possível carregar os planos.')}</p>}
        {plans.data?.length === 0 && <p className="text-sm text-gray-400">{t('Nenhum plano criado.')}</p>}
        <ul className="divide-y divide-panel-border">
          {plans.data?.map((plan) => (
            <li key={plan.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0">
                <span className="block font-medium">{plan.name} <span className="text-gray-400">· {plan.code}</span> {!plan.isActive && <span className="text-amber-300">· {t('desativado')}</span>}</span>
                <span className="text-xs text-gray-400">{plan.memoryLimit} MB · {plan.cpuLimit}% · {plan.diskLimit} MB · {plan.cartridgeId ?? plan.eggId}</span>
              </span>
              <span className="flex gap-3 text-xs">
                <button className="hover:underline" onClick={() => setDraft(toDraft(plan))}>{t('Editar')}</button>
                <button className="text-red-300 hover:underline" disabled={remove.isPending}
                  onClick={() => { if (window.confirm(t('Remover o plano "{name}"?', { name: plan.name }))) remove.mutate(plan.id) }}>{t('Remover')}</button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <form className="surface-panel space-y-3" onSubmit={(event) => { event.preventDefault(); if (valid) save.mutate() }}>
        <h2 className="font-semibold">{draft.id ? t('Editar plano') : t('Novo plano')}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="field-label" htmlFor="plan-code">{t('Código')}</label>
            <input id="plan-code" className="form-input" value={draft.code} maxLength={64} onChange={(event) => set('code', event.target.value)} />
            <p className="mt-1 text-xs text-gray-400">{t('Letras minúsculas, números e hífens. É o que o sistema externo envia.')}</p>
          </div>
          <div>
            <label className="field-label" htmlFor="plan-name">{t('Nome')}</label>
            <input id="plan-name" className="form-input" value={draft.name} maxLength={100} onChange={(event) => set('name', event.target.value)} />
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="plan-description">{t('Descrição')}</label>
          <input id="plan-description" className="form-input" value={draft.description} maxLength={500} onChange={(event) => set('description', event.target.value)} />
        </div>
        <div>
          <label className="field-label" htmlFor="plan-cartridge">{t('Jogo (cartucho)')}</label>
          <select id="plan-cartridge" className="form-input" value={draft.cartridgeId} onChange={(event) => set('cartridgeId', event.target.value)}>
            <option value="">{t('Escolha um jogo')}</option>
            {cartridges.data?.map((cartridge) => <option key={cartridge.id} value={cartridge.id}>{cartridge.name}</option>)}
          </select>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div><label className="field-label" htmlFor="plan-memory">{t('Memória (MB)')}</label><input id="plan-memory" className="form-input" inputMode="numeric" value={draft.memoryLimit} onChange={(event) => set('memoryLimit', event.target.value)} /></div>
          <div><label className="field-label" htmlFor="plan-cpu">{t('CPU (%)')}</label><input id="plan-cpu" className="form-input" inputMode="numeric" value={draft.cpuLimit} onChange={(event) => set('cpuLimit', event.target.value)} /></div>
          <div><label className="field-label" htmlFor="plan-disk">{t('Disco (MB)')}</label><input id="plan-disk" className="form-input" inputMode="numeric" value={draft.diskLimit} onChange={(event) => set('diskLimit', event.target.value)} /></div>
        </div>
        <div>
          <label className="field-label" htmlFor="plan-variables">{t('Variáveis fixas do plano (uma por linha, CHAVE=valor)')}</label>
          <textarea id="plan-variables" className="form-input font-mono text-xs" rows={3} value={draft.variables} aria-invalid={variables === null} onChange={(event) => set('variables', event.target.value)} />
        </div>
        <fieldset>
          <legend className="field-label">{t('Nodes permitidos (nenhum marcado = qualquer node fora de manutenção)')}</legend>
          <div className="flex flex-wrap gap-3 text-sm">
            {nodes.data?.map((node) => (
              <label key={node.id} className="flex items-center gap-1">
                <input type="checkbox" checked={draft.allowedNodeIds.includes(node.id)}
                  onChange={(event) => set('allowedNodeIds', event.target.checked ? [...draft.allowedNodeIds, node.id] : draft.allowedNodeIds.filter((id) => id !== node.id))} />
                {node.name}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={(event) => set('isActive', event.target.checked)} />{t('Plano ativo (disponível para pedidos)')}</label>
        <div className="form-footer">
          {draft.id ? <button type="button" className="button button-secondary" onClick={() => setDraft(blank)}>{t('Cancelar edição')}</button> : <span />}
          <button className="button button-primary" disabled={!valid || save.isPending}>{save.isPending ? t('Salvando...') : t('Salvar plano')}</button>
        </div>
      </form>
    </div>
  )
}
