import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import toast from 'react-hot-toast'
import { authService } from '@/services/api'
import { useAuthStore } from '@/stores/authStore'
import { getErrorMessage } from '@/lib/errorHandler'
import { useI18n } from '@/i18n'

/** Turning two-factor authentication on or off ends every session, so the person signs in again with the new rule. */
export function TwoFactorPanel() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const logout = useAuthStore((state) => state.logout)
  const queryClient = useQueryClient()
  const { data: enabled } = useQuery({ queryKey: ['two-factor'], queryFn: authService.twoFactorEnabled })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [setup, setSetup] = useState<{ secret: string; uri: string; setupToken: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const signOut = (message: string) => {
    queryClient.clear()
    logout()
    navigate('/login', { replace: true })
    toast.success(message)
  }

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast.error(getErrorMessage(error, failure))
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (enabled) {
      void run(async () => {
        await authService.disableTwoFactor(password, code)
        signOut(t('Verificação em 2 etapas desativada. Entre novamente.'))
      }, t('Confira a senha e o código'))
    } else if (setup) {
      void run(async () => {
        await authService.enableTwoFactor(setup.setupToken, code)
        signOut(t('Verificação em 2 etapas ativada. Entre novamente com o próximo código do aplicativo.'))
      }, t('Código inválido. Tente o próximo.'))
    } else {
      void run(async () => {
        setSetup(await authService.setupTwoFactor(password))
        setPassword('')
      }, t('Confira a senha atual'))
    }
  }

  if (enabled === undefined) return null
  const askPassword = enabled || !setup
  const askCode = enabled || !!setup

  return (
    <div className="bg-panel-card border border-panel-border rounded-xl p-6 my-6">
      <h2 className="text-lg font-semibold text-white mb-1">{t('Verificação em 2 etapas')}</h2>
      <p className="text-sm text-gray-400 mb-4">
        {enabled ? t('Ativada: o login pede um código do aplicativo autenticador.') : t('Além da senha, o login pede um código do seu aplicativo autenticador.')}{' '}
        {t('Contas com 2 etapas não conseguem usar o SFTP.')}
      </p>

      {!enabled && setup && (
        <div className="mb-4 flex flex-wrap items-center gap-4">
          <div className="rounded-lg bg-white p-3"><QRCodeSVG value={setup.uri} size={160} title={t('QR code para o aplicativo autenticador')} /></div>
          <div className="text-sm text-gray-300">
            <p>{t('Leia o QR code no aplicativo ou digite a chave:')}</p>
            <code className="mt-1 block break-all text-white">{setup.secret}</code>
          </div>
        </div>
      )}

      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        {askPassword && (
          <div>
            <label htmlFor="two-factor-password" className="block text-sm font-medium text-gray-300 mb-1">{t('Senha atual')}</label>
            <input id="two-factor-password" type="password" autoComplete="current-password" required maxLength={72} value={password} onChange={(event) => setPassword(event.target.value)} className="form-input form-input-compact" />
          </div>
        )}
        {askCode && (
          <div>
            <label htmlFor="two-factor-code" className="block text-sm font-medium text-gray-300 mb-1">{t('Código de 6 dígitos')}</label>
            <input id="two-factor-code" inputMode="numeric" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} className="form-input form-input-compact" />
          </div>
        )}
        <button type="submit" disabled={busy} className="button button-primary">
          {enabled ? t('Desativar') : setup ? t('Confirmar e ativar') : t('Configurar')}
        </button>
      </form>
    </div>
  )
}
