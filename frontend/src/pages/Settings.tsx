import { useState } from 'react'

import { ApiKeysPanel } from '@/components/ApiKeysPanel'
import { TwoFactorPanel } from '@/components/TwoFactorPanel'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getErrorMessage } from '@/lib/errorHandler'
import { passwordHint, passwordProblem } from '@/lib/passwordPolicy'
import { usePageTitle } from '@/lib/usePageTitle'

import { useI18n } from '@/i18n'
interface ProfileForm {
  firstName: string
  lastName: string
  email: string
  currentPassword: string
}

interface PasswordForm {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

export default function Settings() {
  const { t } = useI18n()
  usePageTitle(t('Minha conta'))
  const { user, updateUser, logout } = useAuthStore()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [isProfileLoading, setIsProfileLoading] = useState(false)
  const [isPasswordLoading, setIsPasswordLoading] = useState(false)

  const profileForm = useForm<ProfileForm>({
    defaultValues: {
      firstName: user?.firstName || '',
      lastName: user?.lastName || '',
      email: user?.email || '',
      currentPassword: '',
    },
  })

  const passwordForm = useForm<PasswordForm>()

  const onProfileSubmit = async (data: ProfileForm) => {
    setIsProfileLoading(true)
    try {
      await authService.updateProfile(data.firstName, data.lastName, data.email, data.currentPassword || undefined)
      updateUser({ firstName: data.firstName, lastName: data.lastName, email: data.email })
      profileForm.setValue('currentPassword', '')
      toast.success(t('Perfil atualizado'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('Não foi possível atualizar o perfil')))
    } finally {
      setIsProfileLoading(false)
    }
  }

  const onPasswordSubmit = async (data: PasswordForm) => {
    if (data.newPassword !== data.confirmPassword) {
      toast.error(t('As senhas não coincidem'))
      return
    }

    setIsPasswordLoading(true)
    try {
      await authService.changePassword(data.currentPassword, data.newPassword)
      passwordForm.reset()
      await queryClient.cancelQueries()
      queryClient.clear()
      logout()
      navigate('/login', { replace: true })
      toast.success(t('Senha alterada. Entre novamente.'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('Não foi possível alterar a senha')))
    } finally {
      setIsPasswordLoading(false)
    }
  }

  return (
    <div className="account-page max-w-3xl">
      <div className="page-heading">
        <div>
          <h1>{t('Minha conta')}</h1>
          <p>{t('Atualize seus dados e mantenha seu acesso protegido.')}</p>
        </div>
      </div>

      {/* Profile Settings */}
      <div className="bg-panel-card border border-panel-border rounded-xl p-6 mb-6">
        <h2 className="text-lg font-semibold text-white mb-4">{t('Informações pessoais')}</h2>
        {user && <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-gray-300">
          <span>{t('ID da conta')}</span><code className="break-all">{user.id}</code>
          <button className="button button-secondary" type="button" onClick={() => {
            void navigator.clipboard.writeText(user.id).then(() => toast.success(t('ID copiado')))
              .catch(() => toast.error(t('Não foi possível copiar o ID')))
          }}>{t('Copiar ID')}</button>
        </div>}
        <form
          onSubmit={profileForm.handleSubmit(onProfileSubmit)}
          className="space-y-4"
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Nome')}</label>
              <input
                type="text"
                aria-label={t('Nome')}
                {...profileForm.register('firstName')}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Sobrenome')}</label>
              <input
                type="text"
                aria-label={t('Sobrenome')}
                {...profileForm.register('lastName')}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">{t('Email')}</label>
            <input
              type="email"
              aria-label={t('Email')}
              {...profileForm.register('email', { required: true })}
              className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
          </div>

          {profileForm.watch('email') !== user?.email && (
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Senha atual')}</label>
              <input type="password" autoComplete="current-password" aria-label={t('Senha atual para trocar o email')}
                {...profileForm.register('currentPassword')} className="form-input" />
              <p className="mt-1 text-xs text-gray-500">{t('Necessária para trocar o email.')}</p>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">{t('Usuário')}</label>
            <input
              type="text"
              aria-label={t('Usuário')}
              value={user?.username}
              disabled
              className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-gray-400 cursor-not-allowed"
            />
            <p className="mt-1 text-xs text-gray-500">{t('O nome de usuário não pode ser alterado.')}</p>
          </div>

          <button
            type="submit"
            disabled={isProfileLoading}
            className="px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 text-white font-medium rounded-lg transition-colors"
          >
            {isProfileLoading ? t('Salvando...') : t('Salvar alterações')}
          </button>
        </form>
      </div>

      {/* Password Settings */}
      <div className="bg-panel-card border border-panel-border rounded-xl p-6">
        <h2 className="text-lg font-semibold text-white mb-4">{t('Alterar senha')}</h2>
        <form
          onSubmit={passwordForm.handleSubmit(onPasswordSubmit)}
          className="space-y-4"
        >
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">{t('Senha atual')}</label>
            <input
              type="password"
              aria-label={t('Senha atual')}
              {...passwordForm.register('currentPassword', { required: true })}
              className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">{t('Nova senha')}</label>
            <input
              type="password"
              aria-label={t('Nova senha')}
              {...passwordForm.register('newPassword', {
                required: true,
                validate: (value) => { const problem = passwordProblem(value); return problem === null || t(problem) },
              })}
              className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
            {passwordForm.formState.errors.newPassword?.message
              ? <p className="mt-1 text-sm text-red-400">{passwordForm.formState.errors.newPassword.message}</p>
              : <p className="mt-1 text-xs text-gray-500">{t(passwordHint)}</p>}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-1">{t('Confirmar nova senha')}</label>
            <input
              type="password"
              aria-label={t('Confirmar nova senha')}
              {...passwordForm.register('confirmPassword', { required: true })}
              className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
          </div>

          <button
            type="submit"
            disabled={isPasswordLoading}
            className="px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 text-white font-medium rounded-lg transition-colors"
          >
            {isPasswordLoading ? t('Changing...') : t('Alterar senha')}
          </button>
        </form>
      </div>

      <TwoFactorPanel />

      <ApiKeysPanel kind="personal" />
    </div>
  )
}
