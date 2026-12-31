import { useState } from 'react'
import toast from 'react-hot-toast'
import { useI18n, formatDateTime } from '@/i18n'
import type { User } from '@/types'

export interface UserForm {
  username: string
  email: string
  firstName: string
  lastName: string
  role: User['role']
  isActive: boolean
}

export interface LinkResult { userId: string; token: string; expiresAt: string }

function Dialog({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 backdrop-blur-sm p-4">
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-panel-card border border-panel-border rounded-xl p-6 w-full max-w-md shadow-2xl">
        <h3 className="text-xl font-semibold text-white mb-4">{title}</h3>
        {children}
      </div>
    </div>
  )
}

/** Creates an account, or edits one when <code>user</code> is given. Nobody types another person's password. */
export function UserDialog({ user, isSelf, busy, onClose, onSave, onRemoveTwoFactor }: {
  user: User | null
  isSelf: boolean
  busy: boolean
  onClose: () => void
  onSave: (form: UserForm) => void
  onRemoveTwoFactor: () => void
}) {
  const { t } = useI18n()
  const [form, setForm] = useState<UserForm>({
    username: user?.username ?? '', email: user?.email ?? '', firstName: user?.firstName ?? '',
    lastName: user?.lastName ?? '', role: user?.role ?? 'User', isActive: user?.isActive ?? true,
  })
  const set = <K extends keyof UserForm>(key: K, value: UserForm[K]) => setForm((current) => ({ ...current, [key]: value }))
  const field = (key: 'username' | 'email' | 'firstName' | 'lastName', label: string, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="block text-sm font-medium text-gray-300">
      {label}
      <input className="form-input mt-1" value={form[key]} onChange={(event) => set(key, event.target.value)} {...extra} />
    </label>
  )

  return (
    <Dialog title={user ? t('Editar usuário') : t('Novo usuário')}>
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); onSave(form) }}>
        {field('username', t('Usuário'), { required: true, disabled: !!user, pattern: '[A-Za-z0-9._\\-]{3,100}' })}
        {field('email', t('Email'), { type: 'email', required: true, maxLength: 255 })}
        <div className="grid grid-cols-2 gap-3">
          {field('firstName', t('Nome'), { maxLength: 50 })}
          {field('lastName', t('Sobrenome'), { maxLength: 50 })}
        </div>
        <label className="block text-sm font-medium text-gray-300">
          {t('Cargo')}
          <select className="form-input mt-1" value={form.role} disabled={isSelf} onChange={(event) => set('role', event.target.value as User['role'])}>
            <option value="User">{t('Usuário')}</option>
            {form.role === 'SubUser' && <option value="SubUser">SubUser</option>}
            <option value="Admin">Admin</option>
            <option value="SuperAdmin">SuperAdmin</option>
          </select>
        </label>
        {user && (
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input type="checkbox" checked={form.isActive} disabled={isSelf} onChange={(event) => set('isActive', event.target.checked)} />
            {t('Conta ativa')}
          </label>
        )}
        {user?.twoFactorEnabled && !isSelf && (
          <button type="button" className="button button-secondary" onClick={onRemoveTwoFactor}>{t('Remover verificação em 2 etapas')}</button>
        )}
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" className="button button-secondary" onClick={onClose}>{t('Cancelar')}</button>
          <button type="submit" className="button button-primary" disabled={busy}>{user ? t('Salvar') : t('Criar usuário')}</button>
        </div>
      </form>
    </Dialog>
  )
}

/** Shown once: the panel does not keep the link. */
export function PasswordLinkDialog({ link, username, onClose }: { link: LinkResult; username: string; onClose: () => void }) {
  const { t } = useI18n()
  const address = `${window.location.origin}/reset-password#${link.token}`
  return (
    <Dialog title={t('Link de senha de {name}', { name: username })}>
      <p className="text-sm text-gray-400 mb-3">{t('Envie este link só para a pessoa. Ele funciona uma vez e vence em {date}.', { date: formatDateTime(link.expiresAt, { dateStyle: 'short', timeStyle: 'short' }) })}</p>
      <input readOnly aria-label={t('Link de senha')} className="form-input" value={address} onFocus={(event) => event.target.select()} />
      <div className="flex justify-end gap-3 mt-4">
        <button type="button" className="button button-secondary" onClick={onClose}>{t('Fechar')}</button>
        <button type="button" className="button button-primary" onClick={() => {
          void navigator.clipboard.writeText(address).then(() => toast.success(t('Link copiado')))
            .catch(() => toast.error(t('Não foi possível copiar o link')))
        }}>{t('Copiar link')}</button>
      </div>
    </Dialog>
  )
}
