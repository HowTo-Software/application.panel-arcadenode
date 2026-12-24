import { useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getErrorMessage } from '@/lib/errorHandler'
import { passwordHint, passwordProblem } from '@/lib/passwordPolicy'
import { usePageTitle } from '@/lib/usePageTitle'
import { ArcadeNodeIcon } from '@/components/ArcadeNodeIcon'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'

import { useI18n } from '@/i18n'
interface RegisterForm {
  username: string
  email: string
  password: string
  confirmPassword: string
  inviteCode: string
  firstName?: string
  lastName?: string
}

export default function Register() {
  const { t } = useI18n()
  usePageTitle(t('Register'))
  const navigate = useNavigate()
  const login = useAuthStore((state) => state.login)
  const [isLoading, setIsLoading] = useState(false)

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<RegisterForm>()

  const password = watch('password')

  const onSubmit = async (data: RegisterForm) => {
    setIsLoading(true)
    try {
      const response = await authService.register(
        data.username,
        data.email,
        data.password,
        data.inviteCode.trim().toUpperCase(),
        data.firstName,
        data.lastName
      )
      login(response.token, response.user)
      toast.success(t('Account created successfully!'))
      navigate('/')
    } catch (error) {
      toast.error(getErrorMessage(error, t('Registration failed')))
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-panel-darker px-4 py-8">
      <div className="fixed right-4 top-4"><LanguageSwitcher /></div>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 bg-gradient-to-br from-violet-500 to-fuchsia-500 rounded-2xl flex items-center justify-center shadow-lg shadow-violet-500/25">
              <ArcadeNodeIcon className="w-10 h-10 text-white" />
            </div>
          </div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-transparent">{t('ArcadeNode')}</h1>
          <p className="text-gray-400 mt-2">{t('Create a new account')}</p>
        </div>

        <div className="bg-panel-card border border-panel-border rounded-xl p-6">
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Invite Code')}</label>
              <input
                type="text"
                {...register('inviteCode', {
                  required: t('An invite code is required to register'),
                })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 uppercase tracking-widest font-mono"
                placeholder={t('ABCD2345EFGH6789')}
                maxLength={32}
              />
              {errors.inviteCode && (
                <p className="mt-1 text-sm text-red-400">{errors.inviteCode.message}</p>
              )}
              <p className="mt-1 text-xs text-gray-500">{t('Registration requires a valid invite code from an administrator.')}</p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('First Name')}</label>
                <input
                  type="text"
                  {...register('firstName')}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                  placeholder={t('John')}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-1">{t('Last Name')}</label>
                <input
                  type="text"
                  {...register('lastName')}
                  className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                  placeholder={t('Doe')}
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Username')}</label>
              <input
                type="text"
                {...register('username', {
                  required: t('Username is required'),
                  minLength: { value: 3, message: t('Minimum 3 characters') },
                })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder={t('johndoe')}
              />
              {errors.username && (
                <p className="mt-1 text-sm text-red-400">{errors.username.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Email')}</label>
              <input
                type="email"
                {...register('email', {
                  required: t('Email is required'),
                  pattern: {
                    value: /^\S+@\S+$/i,
                    message: t('Invalid email address'),
                  },
                })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder={t('john@example.com')}
              />
              {errors.email && (
                <p className="mt-1 text-sm text-red-400">{errors.email.message}</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Password')}</label>
              <input
                type="password"
                {...register('password', {
                  required: t('Password is required'),
                  validate: (value) => { const problem = passwordProblem(value); return problem === null || t(problem) },
                })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder="••••••••"
              />
              {errors.password
                ? <p className="mt-1 text-sm text-red-400">{errors.password.message}</p>
                : <p className="mt-1 text-xs text-gray-500">{t(passwordHint)}</p>}
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-1">{t('Confirm Password')}</label>
              <input
                type="password"
                {...register('confirmPassword', {
                  required: t('Please confirm your password'),
                  validate: (value) => value === password || t('Passwords do not match'),
                })}
                className="w-full px-4 py-2 bg-panel-dark border border-panel-border rounded-lg text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
                placeholder="••••••••"
              />
              {errors.confirmPassword && (
                <p className="mt-1 text-sm text-red-400">{errors.confirmPassword.message}</p>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2 px-4 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-800 disabled:cursor-not-allowed text-white font-medium rounded-lg transition-colors"
            >
              {isLoading ? t('Creating account...') : t('Create Account')}
            </button>
          </form>

          <p className="mt-4 text-center text-sm text-gray-400">{t('Already have an account?')}{' '}
            <Link to="/login" className="text-primary-400 hover:text-primary-300">{t('Sign in')}</Link>
          </p>
        </div>
      </div>
    </div>
  )
}
