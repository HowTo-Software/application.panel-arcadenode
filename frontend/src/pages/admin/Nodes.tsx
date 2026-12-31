import { useState } from 'react'
import { Link } from 'react-router-dom'

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { nodeService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import type { CreateNodeRequest, NodeConnectionTestResult } from '@/types'
import {
  PlusIcon,
  HeartIcon,
  LockClosedIcon,
  LockOpenIcon,
  EyeIcon,
  EyeSlashIcon,
  CubeIcon,
  SignalIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { usePageTitle } from '@/lib/usePageTitle'
import { listLocations } from '@/lib/locations'

import { useI18n, getLocale } from '@/i18n'
export default function Nodes() {
  const { t } = useI18n()
  usePageTitle(t('Nós de hospedagem'))
  const queryClient = useQueryClient()
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [search, setSearch] = useState('')
  const locations = useQuery({ queryKey: ['locations'], queryFn: listLocations })
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionResult, setConnectionResult] =
    useState<NodeConnectionTestResult | null>(null)

  const { data: nodes, isLoading } = useQuery({
    queryKey: ['nodes'],
    queryFn: nodeService.getAll,
  })

  const needle = search.trim().toLowerCase()
  const shown = (nodes ?? []).filter((node) => `${node.name} ${node.fqdn}`.toLowerCase().includes(needle))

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
        <section className="rounded-xl border border-panel-border bg-panel-card text-sm">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-panel-border px-4 py-3">
            <h2 className="font-semibold text-white">{t('Lista de nodes')}</h2>
            <input type="search" className="form-input form-input-compact [--input-width:16rem]" aria-label={t('Buscar node')} placeholder={t('Buscar node')} value={search} onChange={(event) => setSearch(event.target.value)} />
          </header>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left">
              <thead className="text-xs text-gray-400">
                <tr className="border-b border-panel-border">
                  <th className="w-12 px-4 py-2"><span className="sr-only">{t('Status')}</span></th>
                  <th className="px-2 py-2">{t('Nome')}</th>
                  <th className="px-2 py-2">{t('Localização')}</th>
                  <th className="px-2 py-2">{t('Endereço')}</th>
                  <th className="px-2 py-2">{t('Memória')}</th>
                  <th className="px-2 py-2">{t('Disco')}</th>
                  <th className="px-2 py-2 text-center">{t('Servidores')}</th>
                  <th className="px-2 py-2 text-center">SSL</th>
                  <th className="px-4 py-2 text-center">{t('Aceita servidores')}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((node) => (
                  <tr key={node.id} className="border-b border-panel-border last:border-0 hover:bg-panel-dark">
                    <td className="px-4 py-2.5">
                      <HeartIcon className={clsx('h-4 w-4', node.isOnline ? 'fill-green-500 text-green-500' : 'text-red-500')} aria-label={node.isOnline ? t('Online') : t('Offline')} />
                    </td>
                    <td className="px-2 py-2.5"><Link className="font-medium text-blue-300 hover:underline" to={`/admin/nodes/${node.id}`}>{node.name}</Link></td>
                    <td className="px-2 py-2.5 text-gray-300">{locations.data?.find((item) => item.nodeIds.includes(node.id))?.name ?? '—'}</td>
                    <td className="px-2 py-2.5 text-gray-300">{node.fqdn}</td>
                    <td className="px-2 py-2.5 text-gray-300">{node.totalMemory || '∞'} MB</td>
                    <td className="px-2 py-2.5 text-gray-300">{node.totalDisk || '∞'} MB</td>
                    <td className="px-2 py-2.5 text-center text-gray-300">{node.serverCount}</td>
                    <td className="px-2 py-2.5">
                      {node.useSsl || node.dockerEndpoint.startsWith('https://')
                        ? <LockClosedIcon className="mx-auto h-4 w-4 text-green-500" aria-label={t('Conexão segura')} />
                        : <LockOpenIcon className="mx-auto h-4 w-4 text-red-500" aria-label={t('Conexão sem SSL')} />}
                    </td>
                    <td className="px-4 py-2.5">
                      {node.isMaintenanceMode
                        ? <EyeSlashIcon className="mx-auto h-4 w-4 text-amber-400" aria-label={t('Em manutenção')} />
                        : <EyeIcon className="mx-auto h-4 w-4 text-gray-300" aria-label={t('Disponível')} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length === 0 && <p className="px-4 py-6 text-center text-gray-400">{t('Nenhum node encontrado.')}</p>}
        </section>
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
