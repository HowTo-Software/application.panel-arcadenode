import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getErrorMessage } from '@/lib/errorHandler'
import { passwordHint, passwordProblem } from '@/lib/passwordPolicy'
import { usePageTitle } from '@/lib/usePageTitle'
import { AuthCard } from '@/components/AuthCard'
import { useI18n } from '@/i18n'

/** Opened from a one-time link. The token travels after "#", which the browser never sends to the server. */
export default function ResetPassword() {
  const { t } = useI18n()
  usePageTitle(t('Criar nova senha'))
  const token = useLocation().hash.slice(1)
  const navigate = useNavigate()
  const logout = useAuthStore((state) => state.logout)
  const queryClient = useQueryClient()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const problem = passwordProblem(password)
    if (problem) return void toast.error(t(problem))
    if (password !== confirmation) return void toast.error(t('As senhas não coincidem'))
    setBusy(true)
    try {
      await authService.resetPassword(token, password)
      // Someone else may be signed in on this browser; the new password starts from the login screen.
      queryClient.clear()
      logout()
      navigate('/login', { replace: true })
      toast.success(t('Senha criada. Entre com ela.'))
    } catch (error) {
      toast.error(getErrorMessage(error, t('Este link é inválido, venceu ou já foi usado.')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title={t('Criar nova senha')} subtitle={t('O link funciona uma única vez.')}>
      {token ? (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="new-password" className="block text-sm font-medium text-gray-300 mb-1">{t('Nova senha')}</label>
            <input id="new-password" type="password" autoComplete="new-password" maxLength={72} required value={password} onChange={(event) => setPassword(event.target.value)} className="form-input" />
            <p className="mt-1 text-xs text-gray-500">{t(passwordHint)}</p>
          </div>
          <div>
            <label htmlFor="confirm-password" className="block text-sm font-medium text-gray-300 mb-1">{t('Confirmar nova senha')}</label>
            <input id="confirm-password" type="password" autoComplete="new-password" maxLength={72} required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="form-input" />
          </div>
          <button type="submit" disabled={busy} className="button button-primary w-full justify-center">{t('Salvar senha')}</button>
        </form>
      ) : (
        <p role="alert" className="text-sm text-gray-300">{t('Este link está incompleto. Peça um novo.')}</p>
      )}
      <p className="mt-4 text-center text-sm"><Link to="/login" className="text-primary-400 hover:text-primary-300">{t('Voltar para o login')}</Link></p>
    </AuthCard>
  )
}
