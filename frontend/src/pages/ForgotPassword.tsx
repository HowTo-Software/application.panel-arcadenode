import { useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { getErrorMessage } from '@/lib/errorHandler'
import { usePageTitle } from '@/lib/usePageTitle'
import { AuthCard } from '@/components/AuthCard'
import { useI18n } from '@/i18n'

export default function ForgotPassword() {
  const { t } = useI18n()
  usePageTitle(t('Esqueci minha senha'))
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    try {
      await authService.forgotPassword(email.trim())
      setSent(true)
    } catch (error) {
      toast.error(getErrorMessage(error, t('Não foi possível enviar o pedido')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthCard title={t('Esqueci minha senha')} subtitle={t('Enviamos um link para criar uma nova senha.')}>
      {sent ? (
        <p role="status" className="text-sm text-gray-300">{t('Se esse email tiver uma conta, o link chega em alguns minutos. Ele vale por 1 hora.')}</p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="forgot-email" className="block text-sm font-medium text-gray-300 mb-1">{t('Email')}</label>
            <input id="forgot-email" type="email" required maxLength={255} value={email} onChange={(event) => setEmail(event.target.value)} className="form-input" />
          </div>
          <button type="submit" disabled={busy} className="button button-primary w-full justify-center">{t('Enviar link')}</button>
        </form>
      )}
      <p className="mt-4 text-center text-sm"><Link to="/login" className="text-primary-400 hover:text-primary-300">{t('Voltar para o login')}</Link></p>
    </AuthCard>
  )
}
