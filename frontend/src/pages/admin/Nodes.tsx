import { useState } from 'react'

import { NodeReservationForm } from '@/components/NodeReservationForm'
import { NodeAllocationsCard } from '@/components/NodeAllocationsCard'
import { NodePublicAddressForm } from '@/components/NodePublicAddressForm'
import { NodeHardwareCard } from '@/components/NodeHardwareCard'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import type { CreateNodeRequest, NodeConnectionTestResult } from '@/types'
import {
  PlusIcon,
  TrashIcon,
  CubeIcon,
  SignalIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { usePageTitle } from '@/lib/usePageTitle'

import { useI18n, getLocale } from '@/i18n'
export default function Nodes() {
  const { t } = useI18n()
  usePageTitle(t('Nós de hospedagem'))
  const queryClient = useQueryClient()
  const [allocationsOpen, setAllocationsOpen] = useState<Record<string, boolean>>({})
  const [hardwareOpen, setHardwareOpen] = useState<Record<string, boolean>>({})
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(
    null
  )
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionResult, setConnectionResult] =
    useState<NodeConnectionTestResult | null>(null)

  const { data: nodes, isLoading } = useQuery({
    queryKey: ['nodes'],
    queryFn: nodeService.getAll,
  })

  const createMutation = useMutation({
    mutationFn: nodeService.create,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['nodes'] })
      setShowCreateModal(false)
      reset()
      setConnectionResult(null)
      toast.success(t('Nó cadastrado'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível cadastrar o nó')))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: nodeService.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['nodes'] })
      toast.success(t('Nó excluído'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível excluir o nó')))
    },
  })

  const testNodeMutation = useMutation({
    mutationFn: nodeService.testNodeConnection,
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['nodes'] })
      if (result.success) {
        toast.success(t('Node is online! Docker {dockerVersion}', { dockerVersion: result.dockerVersion ?? '' }))
      } else {
        toast.error(result.message)
      }
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível testar a conexão')))
    },
  })

  const maintenanceMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => nodeService.update(id, { isMaintenanceMode: enabled }),
    onSuccess: (_, { enabled }) => {
      void queryClient.invalidateQueries({ queryKey: ['nodes'] })
      toast.success(enabled ? t('Node em manutenção: novos servidores não serão criados nele.') : t('Node liberado para novos servidores.'))
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, t('Não foi possível alterar o modo de manutenção'))),
  })

  const handleTestConnection = async (dockerEndpoint: string) => {
    setTestingConnection(true)
    setConnectionResult(null)
    try {
      const result = await nodeService.testConnection(dockerEndpoint)
      setConnectionResult(result)
      if (result.success) {
        toast.success(t('Conexão estabelecida'))
      } else {
        toast.error(result.message)
      }
    } catch (error) {
      setConnectionResult({
        success: false,
        message: getErrorMessage(error, t('Não foi possível testar a conexão')),
        dockerVersion: null,
        operatingSystem: null,
        containerCount: null,
        memoryTotal: null,
        memoryAvailable: null,
        logicalCpuCount: null,
      })
      toast.error(t('Não foi possível testar a conexão'))
    } finally {
      setTestingConnection(false)
    }
  }

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CreateNodeRequest>({
    defaultValues: {
      daemonPort: 8080,
      sftpPort: 2022,
      totalMemory: 0,
      totalDisk: 0,
      dockerEndpoint: '',
    },
  })

  const onSubmit = (data: CreateNodeRequest) => {
    // Clean up NaN values from numeric fields (valueAsNumber returns NaN for empty inputs)
    const cleanedData: CreateNodeRequest = {
      name: data.name,
      fqdn: data.fqdn,
      publicAddress: data.publicAddress?.trim() || undefined,
      description: data.description || undefined,
      daemonPort: isNaN(data.daemonPort as number)
        ? 8080
        : data.daemonPort || 8080,
      sftpPort: isNaN(data.sftpPort as number) ? 2022 : data.sftpPort || 2022,
      totalMemory: isNaN(data.totalMemory as number)
        ? 0
        : data.totalMemory || 0,
      totalDisk: isNaN(data.totalDisk as number) ? 0 : data.totalDisk || 0,
      memoryOverallocate: isNaN(data.memoryOverallocate as number)
        ? 0
        : data.memoryOverallocate || 0,
      diskOverallocate: isNaN(data.diskOverallocate as number)
        ? 0
        : data.diskOverallocate || 0,
      dockerEndpoint: data.dockerEndpoint,
      useSsl: data.useSsl || false,
    }

    createMutation.mutate(cleanedData)
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-500" />
      </div>
    )
  }

  return (
    <div>
      <div className="page-heading">
        <div>
          <h1>{t('Nós de hospedagem')}</h1>
          <p>{t('Gerencie a infraestrutura que mantém seus servidores online.')}</p>
        </div>
        <button
          onClick={() => setShowCreateModal(true)}
          className="button button-primary"
        >
          <PlusIcon className="h-5 w-5" />{t('Adicionar nó')}</button>
      </div>

      {nodes && nodes.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {nodes.map((node) => (
            <div
              key={node.id}
              className="bg-panel-card border border-panel-border rounded-xl p-6"
            >
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={clsx(
                      'w-3 h-3 rounded-full',
                      node.isOnline ? 'bg-green-500' : 'bg-red-500'
                    )}
                  />
                  <div>
                    <h3 className="font-semibold text-white">{node.name}</h3>
                    <p className="text-sm text-gray-400">{node.fqdn}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => testNodeMutation.mutate(node.id)}
                    disabled={testNodeMutation.isPending}
                    className="p-2 text-gray-400 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg transition-colors disabled:opacity-50"
                    title={t('Testar conexão')}
                  >
                    <SignalIcon
                      className={clsx(
                        'h-5 w-5',
                        testNodeMutation.isPending && 'animate-pulse'
                      )}
                    />
                  </button>
                  <button
                    onClick={() => setShowDeleteConfirm(node.id)}
                    disabled={node.serverCount > 0}
                    className="p-2 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    title={
                      node.serverCount > 0
                        ? t('Cannot delete node with servers')
                        : t('Delete node')
                    }
                  >
                    <TrashIcon className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-400">{t('Status')}</span>
                  <span
                    className={
                      node.isOnline ? 'text-green-400' : 'text-red-400'
                    }
                  >
                    {node.isOnline ? t('Online') : t('Offline')}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-gray-400">{t('Manutenção')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={node.isMaintenanceMode}
                    aria-label={t('Modo de manutenção de {name}', { name: node.name })}
                    disabled={maintenanceMutation.isPending}
                    onClick={() => maintenanceMutation.mutate({ id: node.id, enabled: !node.isMaintenanceMode })}
                    className={clsx('rounded-full px-3 py-1 text-xs', node.isMaintenanceMode ? 'bg-amber-500/20 text-amber-300' : 'bg-panel-dark text-gray-300')}
                  >
                    {node.isMaintenanceMode ? t('Em manutenção') : t('Disponível')}
                  </button>
                </div>
                <details className="rounded-lg border border-panel-border px-3 py-2" onToggle={(event) => {
                  const open = (event.currentTarget as HTMLDetailsElement).open
                  setHardwareOpen((current) => ({ ...current, [node.id]: open }))
                }}>
                  <summary className="cursor-pointer text-gray-300">{t('Hardware real do nó')}</summary>
                  {hardwareOpen[node.id] && <div className="mt-2"><NodeHardwareCard nodeId={node.id} /></div>}
                </details>
                <details className="rounded-lg border border-panel-border px-3 py-2">
                  <summary className="cursor-pointer text-gray-300">{t('Reserva da máquina')}</summary>
                  <div className="mt-2"><NodeReservationForm key={`${node.reservedMemory}:${node.reservedDisk}`} nodeId={node.id} memory={node.reservedMemory ?? 0} disk={node.reservedDisk ?? 0} /></div>
                </details>
                <details className="rounded-lg border border-panel-border px-3 py-2">
                  <summary className="cursor-pointer text-gray-300">{t('Endereço público')}</summary>
                  <div className="mt-2"><NodePublicAddressForm key={node.publicAddress ?? ''} nodeId={node.id} fqdn={node.fqdn} value={node.publicAddress} /></div>
                </details>
                <details className="rounded-lg border border-panel-border px-3 py-2" onToggle={(event) => {
                  const open = (event.currentTarget as HTMLDetailsElement).open
                  setAllocationsOpen((current) => ({ ...current, [node.id]: open }))
                }}>
                  <summary className="cursor-pointer text-gray-300">{t('Portas do nó')}</summary>
                  {allocationsOpen[node.id] && <div className="mt-2"><NodeAllocationsCard nodeId={node.id} bindAddress={node.bindAddress} publicAddress={node.publicAddress} /></div>}
                </details>
                <div className="flex justify-between">
                  <span className="text-gray-400">{t('Servidores')}</span>
                  <span className="text-gray-300">{node.serverCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">{t('Memória')}</span>
                  <span className="text-gray-300">
                    {node.allocatedMemory} / {node.totalMemory || '∞'}{' '}{t('MB')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">{t('Disco')}</span>
                  <span className="text-gray-300">
                    {node.allocatedDisk} / {node.totalDisk || '∞'}{' '}{t('MB')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-400">{t('Porta do agente')}</span>
                  <span className="text-gray-300">{node.daemonPort}</span>
                </div>
              </div>

              {node.description && (
                <p className="mt-4 text-sm text-gray-500">{node.description}</p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-panel-card border border-panel-border rounded-xl p-12 text-center">
          <CubeIcon className="h-16 w-16 text-gray-600 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-white mb-2">{t('Nenhum nó cadastrado')}</h3>
          <p className="text-gray-400 mb-6">{t('Create your first node to start deploying servers')}</p>
          <button
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-lg transition-colors"
          >
            <PlusIcon className="h-5 w-5" />{t('Adicionar nó')}</button>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-panel-card border border-panel-border rounded-xl p-6 max-w-md mx-4 shadow-2xl">
            <h3 className="text-xl font-semibold text-white mb-2">{t('Excluir nó')}</h3>
            <p className="text-gray-400 mb-4">{t('Deseja excluir este nó? Esta ação não pode ser desfeita.')}</p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteConfirm(null)}
                className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white font-medium rounded-lg transition-colors"
              >{t('Cancelar')}</button>
              <button
                onClick={() => {
                  deleteMutation.mutate(showDeleteConfirm)
                  setShowDeleteConfirm(null)
                }}
                disabled={deleteMutation.isPending}
                className="flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-500 disabled:bg-red-800 text-white font-medium rounded-lg transition-colors"
              >
                {deleteMutation.isPending ? (
                  <>
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />{t('Excluindo...')}</>
                ) : (
                  <>
                    <TrashIcon className="h-4 w-4" />{t('Excluir nó')}</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-panel-card border border-panel-border rounded-xl p-6 w-full max-w-lg mx-4">
            <h2 className="text-xl font-semibold text-white mb-4">{t('Adicionar nó')}</h2>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('Nome')}</label>
                <input
                  type="text"
                  {...register('name', { required: t('Informe o nome') })}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  placeholder={t('Meu nó')}
                />
                {errors.name && (
                  <p className="mt-1 text-sm text-red-400">
                    {errors.name.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('FQDN')}</label>
                <input
                  type="text"
                  {...register('fqdn', { required: t('Informe o domínio ou IP') })}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  placeholder={t('node.example.com')}
                />
                {errors.fqdn && (
                  <p className="mt-1 text-sm text-red-400">
                    {errors.fqdn.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('Endereço público (opcional)')}</label>
                <input
                  type="text"
                  {...register('publicAddress')}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  placeholder={t('jogar.exemplo.com ou 203.0.113.10')}
                />
                <p className="mt-1 text-xs text-gray-400">{t('É o que os jogadores veem no lugar do endereço da máquina. Cada porta pode ter o seu próprio endereço.')}</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('Porta do agente')}</label>
                  <input
                    type="number"
                    {...register('daemonPort', { valueAsNumber: true })}
                    className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('Porta SFTP')}</label>
                  <input
                    type="number"
                    {...register('sftpPort', { valueAsNumber: true })}
                    className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('Memória total (MB)')}</label>
                  <input
                    type="number"
                    {...register('totalMemory', { valueAsNumber: true })}
                    className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder={t('0 = ilimitado')}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-300 mb-1">{t('Disco total (MB)')}</label>
                  <input
                    type="number"
                    {...register('totalDisk', { valueAsNumber: true })}
                    className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                    placeholder={t('0 = ilimitado')}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('Endereço do Docker')}</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    {...register('dockerEndpoint', { required: true, pattern: /^https:\/\// })}
                    placeholder={t('https://node.example.com:2376')}
                    className="flex-1 px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const endpoint = (
                        document.querySelector(
                          'input[name="dockerEndpoint"]'
                        ) as HTMLInputElement
                      )?.value
                      if (endpoint) {
                        handleTestConnection(endpoint)
                      } else {
                        toast.error(t('Informe o endereço do Docker primeiro'))
                      }
                    }}
                    disabled={testingConnection}
                    className="px-3 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-800 text-white font-medium rounded-lg transition-colors flex items-center gap-1"
                  >
                    {testingConnection ? (
                      <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    ) : (
                      <SignalIcon className="h-4 w-4" />
                    )}{t('Test')}</button>
                </div>
                <p className="mt-1 text-xs text-gray-500">{t('Use o endereço HTTPS de um node previamente cadastrado pelo operador.')}</p>
              </div>

              {/* Connection Test Result */}
              {connectionResult && (
                <div
                  className={clsx(
                    'p-4 rounded-lg border',
                    connectionResult.success
                      ? 'bg-green-500/10 border-green-500/30'
                      : 'bg-red-500/10 border-red-500/30'
                  )}
                >
                  <div className="flex items-center gap-2 mb-2">
                    {connectionResult.success ? (
                      <CheckCircleIcon className="h-5 w-5 text-green-400" />
                    ) : (
                      <XCircleIcon className="h-5 w-5 text-red-400" />
                    )}
                    <span
                      className={
                        connectionResult.success
                          ? 'text-green-400'
                          : 'text-red-400'
                      }
                    >
                      {connectionResult.message}
                    </span>
                  </div>
                  {connectionResult.success && (
                    <div className="grid grid-cols-2 gap-2 text-sm text-gray-400">
                      <div>{t('Docker:')}{' '}
                        <span className="text-gray-300">
                          {connectionResult.dockerVersion}
                        </span>
                      </div>
                      <div>{t('OS:')}{' '}
                        <span className="text-gray-300">
                          {connectionResult.operatingSystem}
                        </span>
                      </div>
                      <div>{t('Containers:')}{' '}
                        <span className="text-gray-300">
                          {connectionResult.containerCount}
                        </span>
                      </div>
                      <div>{t('Memória total')}{' '}
                        <span className="text-gray-300">
                          {connectionResult.memoryTotal
                            ? `${(connectionResult.memoryTotal / 1024 ** 3).toLocaleString(getLocale(), { maximumFractionDigits: 1 })} GiB`
                            : '—'}
                        </span>
                      </div>
                      <div>{t('CPUs lógicas')}{' '}
                        <span className="text-gray-300">
                          {connectionResult.logicalCpuCount ?? '—'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('Descrição')}</label>
                <textarea
                  {...register('description')}
                  rows={2}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                />
              </div>

              <div className="flex justify-end gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateModal(false)
                    reset()
                    setConnectionResult(null)
                  }}
                  className="px-4 py-2 text-gray-400 hover:text-white transition-colors"
                >{t('Cancelar')}</button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 text-white font-medium rounded-lg transition-colors"
                >
                  {createMutation.isPending ? t('Criando...') : t('Adicionar nó')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
