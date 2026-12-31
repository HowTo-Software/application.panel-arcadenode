import { useEffect, useId, useRef, useState } from 'react'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'

import { useI18n } from '@/i18n'
export function ConfirmDialog({
  open,
  title,
  description,
  pending,
  confirmLabel,
  pendingLabel,
  requireText,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: string
  pending: boolean
  confirmLabel?: string
  pendingLabel?: string
  /** The user must type this exactly before confirming (for actions that cannot be undone). */
  requireText?: string
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useI18n()
  const confirmText = confirmLabel ?? t('Excluir servidor')
  const pendingText = pendingLabel ?? t('Excluindo...')
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const [typed, setTyped] = useState('')
  const blocked = !!requireText && typed !== requireText
  useEffect(() => {
    setTyped('')
    if (open) ref.current?.showModal()
    else ref.current?.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      className="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onCancel()
      }}
    >
      <div className="confirm-icon">
        <ExclamationTriangleIcon />
      </div>
      <h2 id={titleId}>{title}</h2>
      <p id={descriptionId}>{description}</p>
      {requireText && (
        <label className="mb-4 block text-left text-sm text-gray-300">{t('Digite {name} para confirmar', { name: requireText })}
          <input className="mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2" value={typed}
            autoComplete="off" disabled={pending} onChange={(event) => setTyped(event.target.value)} />
        </label>
      )}
      <div className="dialog-actions">
        <button
          className="button button-secondary"
          autoFocus
          disabled={pending}
          onClick={onCancel}
        >{t('Cancelar')}</button>
        <button
          className="button button-danger"
          disabled={pending || blocked}
          onClick={onConfirm}
        >
          {pending ? pendingText : confirmText}
        </button>
      </div>
    </dialog>
  )
}
