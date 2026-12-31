import { useEffect } from 'react'
import { formatNumber, useI18n } from '@/i18n'
import type { WorkshopItem } from '@/lib/mods/workshopSelection'

interface CardsProps {
  items: WorkshopItem[]
  selected: Set<string>
  configured: Set<string>
  canEdit: boolean
  onSelect: (item: WorkshopItem) => void
  onOpen: (item: WorkshopItem) => void
}

export function WorkshopCards({ items, selected, configured, canEdit, onSelect, onOpen }: CardsProps) {
  const { t } = useI18n()
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((item) => {
        const added = configured.has(item.workshopId)
        const picked = selected.has(item.workshopId)
        const label = added ? t('Já está configurado') : picked ? t('Desmarcar {name}', { name: item.name }) : t('Selecionar {name}', { name: item.name })
        return (
          <li key={item.workshopId} className={`flex min-w-0 flex-col overflow-hidden rounded-lg border bg-panel-dark ${picked ? 'border-emerald-400' : 'border-panel-border'}`}>
            <button type="button" className="block aspect-video w-full bg-black/30" aria-label={t('Detalhes de {name}', { name: item.name })} onClick={() => onOpen(item)}>
              {item.image
                ? <img src={item.image} alt="" loading="lazy" className="h-full w-full object-cover" />
                : <span className="text-xs text-gray-500">Project Zomboid</span>}
            </button>
            <div className="flex flex-1 flex-col gap-1.5 p-3">
              <button type="button" className="truncate text-left text-sm font-semibold hover:underline" onClick={() => onOpen(item)}>{item.name}</button>
              <p className="line-clamp-2 text-xs text-gray-400">{item.description || t('Sem descrição disponível.')}</p>
              <p className="flex flex-wrap gap-1">
                {item.tags.slice(0, 3).map((tag) => <span key={tag} className="rounded-full border border-panel-border px-2 text-[11px] text-gray-400">{tag}</span>)}
              </p>
              <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                <span className="truncate text-xs text-gray-500">
                  {item.score !== null ? `★ ${formatNumber(Math.round(item.score * 50) / 10)} · ` : ''}
                  {item.subscriptions !== null ? t('{count} inscritos', { count: formatNumber(item.subscriptions) }) : item.workshopId}
                </span>
                {canEdit && (
                  <button type="button" disabled={added} aria-pressed={picked} aria-label={label} title={label} onClick={() => onSelect(item)}
                    className={`h-8 w-8 shrink-0 rounded-lg border text-base disabled:opacity-50 ${picked || added ? 'border-emerald-400 text-emerald-300' : 'border-panel-border hover:border-emerald-400'}`}>
                    {added || picked ? '✓' : '+'}
                  </button>
                )}
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

export function WorkshopDetails({ item, configured, canEdit, onClose, onSelect }: {
  item: WorkshopItem | null
  configured: boolean
  canEdit: boolean
  onClose: () => void
  onSelect: (item: WorkshopItem) => void
}) {
  const { t, locale } = useI18n()
  useEffect(() => {
    if (!item) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [item, onClose])
  if (!item) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="workshop-item-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-panel-border bg-panel-card p-5" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h3 id="workshop-item-title" className="text-lg font-semibold">{item.name}</h3>
          <button type="button" className="button button-secondary" autoFocus onClick={onClose}>{t('Fechar')}</button>
        </div>
        {item.image && <img src={item.image} alt="" className="mt-3 max-h-64 w-full rounded-lg object-contain" />}
        <p className="mt-3 text-xs text-gray-400">{t('Workshop ID')}: {item.workshopId}</p>
        <p className="mt-2 whitespace-pre-line text-sm text-gray-300">{item.description || t('Sem descrição disponível.')}</p>
        <p className="mt-3 text-sm">{t('Mod ID')}: <span className={item.modIds.length ? 'text-emerald-300' : 'text-amber-300'}>{item.modIds.length ? item.modIds.join('; ') : t('Não detectado')}</span></p>
        {item.updatedAt !== null && <p className="mt-1 text-xs text-gray-400">{t('Atualizado em')}: {new Date(item.updatedAt * 1000).toLocaleDateString(locale)}</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <a className="button button-secondary" href={`https://steamcommunity.com/sharedfiles/filedetails/?id=${encodeURIComponent(item.workshopId)}`} target="_blank" rel="noreferrer">{t('Abrir no Steam ↗')}</a>
          {canEdit && <button type="button" className="button button-primary" disabled={configured} onClick={() => onSelect(item)}>{configured ? t('Já está configurado') : t('Selecionar para o servidor')}</button>}
        </div>
      </div>
    </div>
  )
}
