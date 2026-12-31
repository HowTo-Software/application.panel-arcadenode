import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getErrorMessage } from '@/lib/errorHandler'
import { usePageTitle } from '@/lib/usePageTitle'
import { ArcadeNodeIcon } from '@/components/ArcadeNodeIcon'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'

import { useI18n } from '@/i18n'
interface LoginForm {
  username: string
  password: string
  totpCode?: string
}

export default function Login() {
  const { t } = useI18n()
  usePageTitle(t('Login'))
  const navigate = useNavigate()
  const login = useAuthStore((state) => state.login)
  const [isLoading, setIsLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const { data: options } = useQuery({ queryKey: ['auth-options'], queryFn: authService.options, retry: false })

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginForm>()

  const onSubmit = async (data: LoginForm) => {
    setIsLoading(true)
    try {
      const response = await authService.login(data.username, data.password, data.totpCode || undefined)
      login(response.token, response.user)
      toast.success(t('Welcome back!'))
      navigate('/')
    } catch (error) {
      setFailed(true)
      toast.error(getErrorMessage(error, t('Invalid credentials')))
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-panel-darker px-4">
      <div className="fixed right-4 top-4"><LanguageSwitcher /></div>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 bg-gradient-to-br from-violet-500 to-fuchsia-500 rounded-2xl flex items-center justify-center shadow-lg shadow-violet-500/25">
              <ArcadeNodeIcon className="w-10 h-10 text-white" />
            </div>
          </div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-transparent">{t('ArcadeNode')}</h1>
          <p className="text-gray-400 mt-2">{t('Sign in to manage your game servers')}</p>
        </div>

        <div className="bg-panel-card border border-panel-border rounded-xl p-6">
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Username or Email')}</label>
              <input
                type="text"
                {...register('username', { required: t('Username is required') })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                placeholder={t('Enter your username')}
              />
              {errors.username && (
                <p className="mt-1 text-sm text-red-400">{errors.username.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Password')}</label>
              <input
                type="password"
                {...register('password', { required: t('Password is required') })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                placeholder={t('Enter your password')}
              />
              {errors.password && (
                <p className="mt-1 text-sm text-red-400">{errors.password.message}</p>
              )}
            </div>

            <details open={failed || undefined}>
              <summary className="cursor-pointer text-sm text-gray-300">{t('Use an authenticator code')}</summary>
              <label htmlFor="login-totp-code" className="mt-2 block text-sm text-gray-300">{t('Six-digit code')}</label>
              <input id="login-totp-code" type="text" inputMode="numeric" autoComplete="one-time-code"
                maxLength={6} {...register('totpCode', { pattern: { value: /^[0-9]{6}$/, message: t('Enter six digits') } })}
                className="mt-1 w-full rounded-lg border border-panel-border bg-panel-dark px-4 py-2 text-white" />
              {errors.totpCode && <p role="alert" className="mt-1 text-sm text-red-400">{errors.totpCode.message}</p>}
              {failed && <p className="mt-1 text-xs text-gray-500">{t('Se a sua conta usa verificação em 2 etapas, informe o código.')}</p>}
            </details>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2 px-4 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors"
            >
              {isLoading ? t('Signing in...') : t('Sign In')}
            </button>
          </form>

          {options?.passwordResetByEmail && (
            <p className="mt-4 text-center text-sm"><Link to="/forgot-password" className="text-primary-400 hover:text-primary-300">{t('Esqueci minha senha')}</Link></p>
          )}

          <p className="mt-4 text-center text-sm text-gray-400">{t('Don\'t have an account?')}{' '}
            <Link to="/register" className="text-primary-400 hover:text-primary-300">{t('Register')}</Link>
          </p>
        </div>

        <p className="mt-6 text-center text-xs text-gray-600">{t('ArcadeNode — Game Server Management')}</p>
      </div>
    </div>
  )
}
