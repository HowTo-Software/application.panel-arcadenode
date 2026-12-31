import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { adminService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { PasswordLinkDialog, UserDialog, type LinkResult, type UserForm } from '@/components/AdminUserDialogs'
import { getErrorMessage } from '@/lib/errorHandler'
import type { InviteCode, User } from '@/types'
import {
  UsersIcon,
  TrashIcon,
  TicketIcon,
  ClipboardDocumentIcon,
  PlusIcon,
  PencilSquareIcon,
  KeyIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale/pt-BR'
import { usePageTitle } from '@/lib/usePageTitle'

import { useI18n, getLocale, formatDateTime } from '@/i18n'
export default function Users() {
  const { t } = useI18n()
  usePageTitle(t('Usuários e convites'))
  const queryClient = useQueryClient()
  const [inviteMaxUses, setInviteMaxUses] = useState(1)
  const [inviteExpiry, setInviteExpiry] = useState('')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(
    null
  )

  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 50
  const { data: userPage, isLoading } = useQuery({
    queryKey: ['users', search.trim(), page],
    queryFn: () => adminService.getUsers(page, pageSize, search.trim()),
    placeholderData: keepPreviousData,
  })
  const users = userPage?.items
  const totalUsers = userPage?.total ?? 0

  const { data: inviteCodes, isLoading: isLoadingInvites } = useQuery({
    queryKey: ['inviteCodes'],
    queryFn: adminService.getInviteCodes,
  })

  const deleteMutation = useMutation({
    mutationFn: adminService.deleteUser,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.success(t('Usuário excluído'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível excluir o usuário')))
    },
  })

  const me = useAuthStore((state) => state.user)
  const isSuperAdmin = me?.role === 'SuperAdmin'
  // undefined: closed. null: creating. A user: editing.
  const [editing, setEditing] = useState<User | null | undefined>(undefined)
  const [link, setLink] = useState<(LinkResult & { username: string }) | null>(null)

  const saveUser = useMutation({
    mutationFn: async (form: UserForm) => {
      const { username, email, firstName, lastName, role, isActive } = form
      if (editing) {
        await adminService.updateUser(editing.id, { email, firstName, lastName, role, isActive })
        return null
      }
      return { ...(await adminService.createUser({ username, email, firstName, lastName, role })), username }
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      setEditing(undefined)
      if (created) setLink(created)
      else toast.success(t('Usuário atualizado'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível salvar o usuário')))
    },
  })

  const passwordLink = useMutation({
    mutationFn: async (user: User) => ({ ...(await adminService.createPasswordLink(user.id)), username: user.username }),
    onSuccess: setLink,
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível gerar o link')))
    },
  })

  const removeTwoFactor = useMutation({
    mutationFn: adminService.removeTwoFactor,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] })
      setEditing(undefined)
      toast.success(t('Verificação em 2 etapas removida'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível remover a verificação em 2 etapas')))
    },
  })

  const createInviteMutation = useMutation({
    mutationFn: () =>
      adminService.createInviteCode(
        inviteMaxUses,
        inviteExpiry ? new Date(inviteExpiry).toISOString() : undefined
      ),
    onSuccess: (data: InviteCode) => {
      queryClient.invalidateQueries({ queryKey: ['inviteCodes'] })
      toast.success(t('Invite code created: {code}', { code: data.code }))
      setInviteMaxUses(1)
      setInviteExpiry('')
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível criar o convite')))
    },
  })

  const revokeInviteMutation = useMutation({
    mutationFn: adminService.revokeInviteCode,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inviteCodes'] })
      toast.success(t('Convite revogado'))
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, t('Não foi possível revogar o convite')))
    },
  })

  const copyToClipboard = (code: string) => {
    navigator.clipboard.writeText(code)
    toast.success(t('Código copiado'))
  }

  const getRoleBadgeColor = (role: string) => {
    switch (role) {
      case 'SuperAdmin':
        return 'bg-red-500/20 text-red-400'
      case 'Admin':
        return 'bg-orange-500/20 text-orange-400'
      case 'SubUser':
        return 'bg-blue-500/20 text-blue-400'
      default:
        return 'bg-gray-500/20 text-gray-400'
    }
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
          <h1>{t('Usuários e convites')}</h1>
          <p>{t('Controle o acesso ao seu workspace e convide sua equipe.')}</p>
        </div>
        <span className="feature-label">
          {totalUsers}{' '}{t('usuários cadastrados')}</span>
        {isSuperAdmin && (
          <button type="button" className="button button-primary" onClick={() => setEditing(null)}>
            <PlusIcon className="h-4 w-4" />{t('Novo usuário')}
          </button>
        )}
      </div>

      <input type="search" className="form-input form-input-compact [--input-width:18rem] mb-4" maxLength={100}
        aria-label={t('Buscar usuário')} placeholder={t('Buscar por usuário ou email')} value={search}
        onChange={(event) => { setSearch(event.target.value); setPage(1) }} />

      {users && users.length > 0 ? (
        <div className="bg-panel-card border border-panel-border rounded-xl overflow-x-auto">
          <table
            className="w-full min-w-[650px]"
            aria-label={t('Usuários cadastrados')}
          >
            <thead>
              <tr className="border-b border-panel-border">
                <th className="text-left px-6 py-4 text-sm font-medium text-gray-400">{t('Usuário')}</th>
                <th className="text-left px-6 py-4 text-sm font-medium text-gray-400">{t('Permissão')}</th>
                <th className="text-left px-6 py-4 text-sm font-medium text-gray-400">{t('Status')}</th>
                <th className="text-left px-6 py-4 text-sm font-medium text-gray-400">{t('Último acesso')}</th>
                <th className="text-right px-6 py-4 text-sm font-medium text-gray-400">{t('Ações')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-panel-border">
              {users.map((user) => (
                <tr key={user.id} className="hover:bg-panel-dark/50">
                  <td className="px-6 py-4">
                    <div>
                      <p className="font-medium text-white">{user.username}</p>
                      <p className="text-sm text-gray-400">{user.email}</p>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <span
                      className={clsx(
                        'inline-flex px-2 py-1 text-xs font-medium rounded-full',
                        getRoleBadgeColor(user.role)
                      )}
                    >
                      {user.role}
                    </span>
                  </td>
                  <td className="px-6 py-4">
                    <span
                      className={clsx(
                        'inline-flex items-center gap-1.5 text-sm',
                        user.isActive ? 'text-green-400' : 'text-red-400'
                      )}
                    >
                      <span
                        className={clsx(
                          'w-2 h-2 rounded-full',
                          user.isActive ? 'bg-green-400' : 'bg-red-400'
                        )}
                      />
                      {user.isActive ? t('Ativo') : t('Inativo')}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-sm text-gray-400">
                    {user.lastLoginAt
                      ? formatDistanceToNow(new Date(user.lastLoginAt), {
                          addSuffix: true,
                          locale: getLocale() === 'pt-BR' ? ptBR : undefined,
                        })
                      : t('Nunca')}
                  </td>
                  <td className="px-6 py-4 text-right whitespace-nowrap">
                    {isSuperAdmin && (
                      <>
                        <button type="button" onClick={() => setEditing(user)} disabled={user.id === me?.id} title={t('Editar usuário')} aria-label={t('Editar usuário')}
                          className="p-2 text-gray-400 hover:text-white hover:bg-panel-dark rounded-lg transition-colors disabled:opacity-50">
                          <PencilSquareIcon className="h-5 w-5" />
                        </button>
                        <button type="button" onClick={() => passwordLink.mutate(user)} disabled={user.id === me?.id || !user.isActive || passwordLink.isPending}
                          title={t('Gerar link de senha')} aria-label={t('Gerar link de senha')}
                          className="p-2 text-gray-400 hover:text-white hover:bg-panel-dark rounded-lg transition-colors disabled:opacity-50">
                          <KeyIcon className="h-5 w-5" />
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => setShowDeleteConfirm(user.id)}
                      disabled={user.role === 'SuperAdmin'}
                      className="p-2 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      title={
                        user.role === 'SuperAdmin'
                          ? t('Não é possível excluir um superadministrador')
                          : t('Excluir usuário')
                      }
                    >
                      <TrashIcon className="h-5 w-5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-panel-card border border-panel-border rounded-xl p-12 text-center">
          <UsersIcon className="h-16 w-16 text-gray-600 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-white mb-2">{t('Nenhum usuário encontrado')}</h3>
          <p className="text-gray-400">{t('Os usuários aparecerão aqui após o cadastro por convite.')}</p>
        </div>
      )}

      {totalUsers > pageSize && (
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" className="button button-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('Página anterior')}</button>
          <button type="button" className="button button-secondary" disabled={page * pageSize >= totalUsers} onClick={() => setPage(page + 1)}>{t('Próxima página')}</button>
        </div>
      )}

      {editing !== undefined && (
        <UserDialog
          key={editing?.id ?? 'new'}
          user={editing}
          busy={saveUser.isPending}
          onClose={() => setEditing(undefined)}
          onSave={(form) => saveUser.mutate(form)}
          onRemoveTwoFactor={() => editing && removeTwoFactor.mutate(editing.id)}
        />
      )}
      {link && <PasswordLinkDialog link={link} username={link.username} onClose={() => setLink(null)} />}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-panel-card border border-panel-border rounded-xl p-6 max-w-md mx-4 shadow-2xl">
            <h3 className="text-xl font-semibold text-white mb-2">{t('Excluir usuário')}</h3>
            <p className="text-gray-400 mb-4">{t('Deseja excluir este usuário? Esta ação é permanente e não pode ser desfeita.')}</p>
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
                    <TrashIcon className="h-4 w-4" />{t('Excluir usuário')}</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invite Codes Section */}
      <div className="mt-10">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <TicketIcon className="h-6 w-6 text-primary-400" />{t('Convites de acesso')}</h2>
          <p className="text-gray-400">
            {inviteCodes?.filter((i) => i.isValid).length ?? 0}{' '}{t('convites ativos')}</p>
        </div>

        {/* Create invite form */}
        <div className="bg-panel-card border border-panel-border rounded-xl p-4 mb-4">
          <div className="flex items-end gap-4 flex-wrap">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Limite de usos')}</label>
              <input
                type="number"
                min={1}
                max={100}
                aria-label={t('Limite de usos do convite')}
                value={inviteMaxUses}
                onChange={(e) =>
                  setInviteMaxUses(parseInt(e.target.value) || 0)
                }
                className="w-24 px-3 py-2 bg-panel-dark border border-panel-border rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
              <p className="text-xs text-gray-500 mt-0.5">{t('De 1 a 100 usos')}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Validade (opcional)')}</label>
              <input
                type="datetime-local"
                aria-label={t('Validade do convite')}
                value={inviteExpiry}
                onChange={(e) => setInviteExpiry(e.target.value)}
                className="px-3 py-2 bg-panel-dark border border-panel-border rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
            <button
              onClick={() => createInviteMutation.mutate()}
              disabled={createInviteMutation.isPending}
              className="flex items-center gap-1.5 px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
            >
              <PlusIcon className="h-4 w-4" />
              {createInviteMutation.isPending ? t('Criando...') : t('Gerar convite')}
            </button>
          </div>
        </div>

        {/* Invite codes list */}
        {isLoadingInvites ? (
          <div className="flex items-center justify-center min-h-[100px]">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary-500" />
          </div>
        ) : inviteCodes && inviteCodes.length > 0 ? (
          <div className="bg-panel-card border border-panel-border rounded-xl overflow-x-auto">
            <table
              className="w-full min-w-[650px]"
              aria-label={t('Convites de acesso')}
            >
              <thead>
                <tr className="border-b border-panel-border">
                  <th className="text-left px-6 py-3 text-sm font-medium text-gray-400">{t('Código')}</th>
                  <th className="text-left px-6 py-3 text-sm font-medium text-gray-400">{t('Utilizações')}</th>
                  <th className="text-left px-6 py-3 text-sm font-medium text-gray-400">{t('Status')}</th>
                  <th className="text-left px-6 py-3 text-sm font-medium text-gray-400">{t('Validade')}</th>
                  <th className="text-left px-6 py-3 text-sm font-medium text-gray-400">{t('Criado em')}</th>
                  <th className="text-right px-6 py-3 text-sm font-medium text-gray-400">{t('Ações')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-panel-border">
                {inviteCodes.map((invite) => (
                  <tr key={invite.id} className="hover:bg-panel-dark/50">
                    <td className="px-6 py-3">
                      <code className="font-mono text-sm text-white tracking-widest">
                        {invite.code}
                      </code>
                    </td>
                    <td className="px-6 py-3 text-sm text-gray-400">
                      {invite.timesUsed} /{' '}
                      {invite.maxUses === 0 ? '∞' : invite.maxUses}
                    </td>
                    <td className="px-6 py-3">
                      <span
                        className={clsx(
                          'inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full',
                          invite.isValid
                            ? 'bg-green-500/20 text-green-400'
                            : invite.isRevoked
                              ? 'bg-red-500/20 text-red-400'
                              : 'bg-gray-500/20 text-gray-400'
                        )}
                      >
                        <span
                          className={clsx(
                            'w-1.5 h-1.5 rounded-full',
                            invite.isValid
                              ? 'bg-green-400'
                              : invite.isRevoked
                                ? 'bg-red-400'
                                : 'bg-gray-400'
                          )}
                        />
                        {invite.isRevoked
                          ? t('Revogado')
                          : invite.isValid
                            ? t('Ativo')
                            : t('Expirado')}
                      </span>
                    </td>
                    <td className="px-6 py-3 text-sm text-gray-400">
                      {invite.expiresAt
                        ? formatDateTime(invite.expiresAt, { dateStyle: 'medium', timeStyle: 'short' })
                        : t('Nunca')}
                    </td>
                    <td className="px-6 py-3 text-sm text-gray-400">
                      <div>
                        <p>
                          {formatDistanceToNow(new Date(invite.createdAt), {
                            addSuffix: true,
                            locale: getLocale() === 'pt-BR' ? ptBR : undefined,
                          })}
                        </p>
                        <p className="text-xs text-gray-500">{t('por')}{' '}{invite.createdByUsername}
                        </p>
                      </div>
                    </td>
                    <td className="px-6 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={() => copyToClipboard(invite.code)}
                          className="p-1.5 text-gray-400 hover:text-white hover:bg-panel-dark rounded-lg transition-colors"
                          title={t('Copiar código')}
                        >
                          <ClipboardDocumentIcon className="h-4 w-4" />
                        </button>
                        {invite.isValid && (
                          <button
                            onClick={() =>
                              revokeInviteMutation.mutate(invite.id)
                            }
                            disabled={revokeInviteMutation.isPending}
                            className="p-1.5 text-gray-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg transition-colors"
                            title={t('Revogar convite')}
                          >
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="bg-panel-card border border-panel-border rounded-xl p-8 text-center">
            <TicketIcon className="h-12 w-12 text-gray-600 mx-auto mb-3" />
            <h3 className="text-lg font-medium text-white mb-1">{t('Nenhum convite criado')}</h3>
            <p className="text-gray-400 text-sm">{t('Gere um convite acima para permitir novos cadastros.')}</p>
          </div>
        )}
      </div>
    </div>
  )
}
