import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { getErrorMessage } from '@/lib/errorHandler'
import { hasServerPermission } from '@/lib/serverPermissions'
import { serverService } from '@/services/api'
import type { ServerMember } from '@/types'

import { useI18n, msg } from '@/i18n'
const preview = import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE === 'true'
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const permissionGroups = {
  [msg('Operação')]: {
    'websocket.connect': [msg('Console'), msg('Ler o console')],
    'control.console': [msg('Comandos'), msg('Enviar comandos')],
    'control.start': [msg('Iniciar'), msg('Iniciar')],
    'control.stop': [msg('Parar'), msg('Parar')],
    'control.restart': [msg('Reiniciar'), msg('Reiniciar')],
  },
  [msg('Arquivos')]: {
    'file.read': [msg('Listar'), msg('Listar arquivos')],
    'file.read-content': [msg('Baixar'), msg('Ler e baixar arquivos')],
    'file.create': [msg('Criar'), msg('Criar, copiar, editar e extrair arquivos')],
    'file.update': [msg('Mover'), msg('Mover, renomear e alterar permissões de arquivos')],
    'file.archive': [msg('Compactar'), msg('Compactar arquivos e pastas')],
    'file.delete': [msg('Excluir'), msg('Excluir arquivos e pastas')],
  },
  [msg('Backups')]: {
    'backup.read': [msg('Listar'), msg('Listar backups')],
    'backup.create': [msg('Criar'), msg('Criar backups')],
    'backup.download': [msg('Baixar'), msg('Baixar backups')],
    'backup.restore': [msg('Restaurar'), msg('Preparar restauração')],
    'backup.delete': [msg('Excluir'), msg('Proteger e excluir backups')],
  },
  [msg('Agendamentos')]: {
    'schedule.read': [msg('Listar'), msg('Listar agendas')],
    'schedule.create': [msg('Criar'), msg('Criar agendas')],
    'schedule.update': [msg('Ativar/pausar'), msg('Ativar e pausar agendas')],
    'schedule.delete': [msg('Excluir'), msg('Excluir agendas')],
  },
  [msg('Membros')]: {
    'user.read': [msg('Listar'), msg('Listar membros')],
    'user.create': [msg('Adicionar'), msg('Adicionar membros')],
    'user.update': [msg('Editar'), msg('Editar permissões de membros')],
    'user.delete': [msg('Revogar'), msg('Revogar acesso de membros')],
  },
  [msg('Painel')]: {
    'settings.rename': [msg('Renomear'), msg('Editar nome e descrição')],
    'integration.ai': [msg('Assistente'), msg('Usar o assistente local')],
  },
}

type MemberChange = { userId: string; operation: 'remove' } | { userId: string; operation: 'create' | 'update'; permissions: string[] }

export default function ServerMembers({ serverId, sharedPermissions }: { serverId: string; sharedPermissions?: string[] | null }) {
  const { t } = useI18n()
  const canList = hasServerPermission(sharedPermissions, 'user.read')
  const canCreate = hasServerPermission(sharedPermissions, 'user.create')
  const canUpdate = hasServerPermission(sharedPermissions, 'user.update')
  const canDelete = hasServerPermission(sharedPermissions, 'user.delete')
  const cache = useQueryClient()
  const queryKey = ['server-members', serverId]
  const [userId, setUserId] = useState('')
  const [permissions, setPermissions] = useState<string[]>([])
  const [editing, setEditing] = useState<ServerMember | null>(null)
  const [removing, setRemoving] = useState<{ userId: string; username?: string } | null>(null)
  const [directOperation, setDirectOperation] = useState<'create' | 'update'>('create')
  const [revokeId, setRevokeId] = useState('')
  const [notice, setNotice] = useState('')
  const members = useQuery({ queryKey, enabled: !preview && canList, queryFn: ({ signal }) => serverService.listMembers(serverId, signal), retry: false })
  const availablePermissions = canList ? (members.data?.availablePermissions ?? []) : (sharedPermissions ?? [])
  const operation = editing || !canCreate ? 'update' : !canList && canUpdate ? directOperation : 'create'
  const canWrite = operation === 'create' ? canCreate : canUpdate && (!canList || !!editing?.canEdit)
  const availableGroups = Object.entries(permissionGroups).map(([group, names]) => ({
    group, permissions: Object.entries(names).filter(([name]) => availablePermissions.includes(name)),
  })).filter((entry) => entry.permissions.length > 0)
  const visible = availableGroups.flatMap((entry) => entry.permissions.map(([name]) => name))
  const setMany = (names: string[], checked: boolean) => setPermissions((previous) =>
    checked ? [...new Set([...previous, ...names])] : previous.filter((value) => !names.includes(value)))
  const chosen = visible.filter((name) => permissions.includes(name)).length
  const change = useMutation({
    mutationFn: (action: MemberChange) => action.operation === 'remove'
      ? serverService.removeMember(serverId, action.userId)
      // When creating, `userId` holds what was typed: username, email or ID.
      : action.operation === 'create' ? serverService.addMember(serverId, action.userId, action.permissions)
        : serverService.setMemberPermissions(serverId, action.userId, action.permissions, action.operation),
    onSuccess: (_, action) => {
      setNotice(action.operation === 'remove' ? t('Acesso revogado.') : t('Acesso salvo.'))
      if (action.operation !== 'remove' || editing?.userId === action.userId) resetEditor()
      setRevokeId('')
      setRemoving(null)
      return cache.invalidateQueries({ queryKey })
    },
    onError: () => setRemoving(null),
  })

  function resetEditor() {
    setEditing(null)
    setUserId('')
    setPermissions([])
  }

  const validTarget = operation === 'create' ? userId.trim().length > 0 : uuid.test(userId.trim())

  function submit(event: FormEvent) {
    event.preventDefault()
    if (canWrite && !preview && (!canList || members.isSuccess) && validTarget && !change.isPending)
      change.mutate({ userId: userId.trim(), permissions, operation })
  }

  return (
    <section className="space-y-3 rounded-xl border border-panel-border bg-panel-card p-4" aria-labelledby="server-members-heading">
      <h3 id="server-members-heading" className="font-semibold">{t('Compartilhar acesso')}</h3>
      {preview && <p className="text-sm text-gray-400">{t('O compartilhamento fica disponível no painel conectado.')}</p>}
      {!preview && canList && members.isPending && <p role="status">{t('Carregando membros…')}</p>}
      {canList && members.isError && <p role="alert" className="text-red-400">{t('Não foi possível carregar os membros.')}</p>}
      {notice && <p role="status" className="text-sm text-gray-300">{notice}</p>}
      {change.isError && <p role="alert" className="text-sm text-red-400">{getErrorMessage(change.error, t('Não foi possível alterar o acesso.'))}</p>}
      {canList && members.data && <>
        {members.data.members.length === 0 && <p className="text-sm text-gray-400">{t('Nenhuma conta tem acesso compartilhado.')}</p>}
        <ul className="divide-y divide-panel-border">
          {members.data.members.map((member) => (
            <li key={member.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <p className="text-sm">
                <span className="font-medium">{member.username}</span>
                <span className="ml-2 text-gray-400">{!member.isActive ? t('Conta inativa') : member.permissions.length === 1 ? t('1 permissão') : t('{length} permissões', { length: member.permissions.length })}</span>
              </p>
              {(member.canEdit || member.canRemove) && <div className="flex flex-wrap gap-2">
                {canUpdate && member.canEdit && <button type="button" className="button button-secondary" disabled={change.isPending}
                  aria-label={t('Editar acesso de {username}', { username: member.username })} onClick={() => {
                    change.reset(); setNotice(''); setEditing(member); setUserId(member.userId); setPermissions(member.permissions)
                  }}>{t('Editar')}</button>}
                {canDelete && member.canRemove && <button type="button" className="button button-secondary" disabled={change.isPending}
                  aria-label={t('Revogar acesso de {username}', { username: member.username })} onClick={() => { change.reset(); setNotice(''); setRemoving(member) }}>{t('Revogar')}</button>}
              </div>}
            </li>
          ))}
        </ul>
      </>}
      {!preview && canWrite && (!canList || members.isSuccess) && (
        <form onSubmit={submit} className="space-y-3 border-t border-panel-border pt-3">
          <h4 className="text-sm font-medium">{editing ? t('Editar acesso de {username}', { username: editing.username }) : operation === 'create' ? t('Adicionar membro') : t('Editar acesso')}</h4>
          <div className="flex flex-wrap items-end gap-2">
            {!canList && canCreate && canUpdate && <label className="block text-xs text-gray-400">{t('Ação')}<select className="mt-1 block rounded-lg border border-panel-border bg-panel-dark px-3 py-2 text-sm text-white"
                value={directOperation} disabled={change.isPending}
                onChange={(event) => { setDirectOperation(event.target.value as 'create' | 'update'); setPermissions([]) }}>
                <option value="create">{t('Adicionar membro')}</option><option value="update">{t('Editar acesso')}</option>
              </select>
            </label>}
            <label className="block min-w-0 flex-1 text-xs text-gray-400 sm:max-w-md">{operation === 'create' ? t('Usuário, e-mail ou ID da conta') : t('ID da conta')}<input className="mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2 font-mono text-sm text-white"
                value={userId} onChange={(event) => setUserId(event.target.value)} readOnly={!!editing}
                placeholder={operation === 'create' ? t('Exatamente como está cadastrado') : undefined}
                disabled={change.isPending} maxLength={operation === 'create' ? 255 : 36} autoComplete="off" required />
            </label>
            <button className="button button-primary" disabled={change.isPending || !validTarget}>
              {change.isPending ? t('Salvando…') : t('Salvar acesso')}
            </button>
            {editing && <button type="button" className="button button-secondary" disabled={change.isPending} onClick={resetEditor}>{t('Cancelar')}</button>}
          </div>
          {!canList && operation === 'update' && <p className="text-xs text-gray-400">{t('Selecione todas as permissões que a conta deve ter após a edição.')}</p>}
          {visible.length > 0 && <div className="overflow-hidden rounded-lg border border-panel-border">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-panel-dark/60 px-3 py-2 text-sm">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={chosen === visible.length} disabled={change.isPending}
                  ref={(box) => { if (box) box.indeterminate = chosen > 0 && chosen < visible.length }}
                  onChange={(event) => setMany(visible, event.target.checked)} />{t('Marcar tudo')}
              </label>
              <span className="text-xs text-gray-400">{chosen === 0 ? t('Sem opções marcadas, a conta só vê o servidor e as estatísticas.') : t('{count} de {total} permissões', { count: chosen, total: visible.length })}</span>
            </div>
            {availableGroups.map(({ group, permissions: names }) => {
              const keys = names.map(([name]) => name)
              const count = keys.filter((name) => permissions.includes(name)).length
              return (
                <fieldset key={group} disabled={change.isPending} className="flex flex-col gap-2 border-t border-panel-border px-3 py-2 sm:flex-row sm:items-center">
                  <legend className="sr-only">{t(group)}</legend>
                  <label className="flex w-36 shrink-0 items-center gap-2 text-sm font-medium">
                    <input type="checkbox" checked={count === keys.length}
                      ref={(box) => { if (box) box.indeterminate = count > 0 && count < keys.length }}
                      onChange={(event) => setMany(keys, event.target.checked)} />{t(group)}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {names.map(([name, [label, description]]) => (
                      <label key={name} title={t(description)} className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${permissions.includes(name) ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-200' : 'border-panel-border text-gray-300'}`}>
                        <input type="checkbox" aria-label={t(description)} checked={permissions.includes(name)} onChange={(event) => setMany([name], event.target.checked)} />{t(label)}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
            })}
          </div>}
        </form>
      )}
      {!preview && canDelete && !canList && <form className="space-y-3 border-t border-panel-border pt-4" onSubmit={(event) => {
        event.preventDefault()
        if (!change.isPending && uuid.test(revokeId.trim())) {
          change.reset()
          setNotice('')
          setRemoving({ userId: revokeId.trim() })
        }
      }}>
        <h4 className="font-medium">{t('Revogar acesso')}</h4>
        <label className="block max-w-md text-sm">{t('ID da conta a revogar')}<input className="mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2 font-mono"
            value={revokeId} onChange={(event) => setRevokeId(event.target.value)} disabled={change.isPending} maxLength={36} required />
        </label>
        <button className="button button-secondary" disabled={change.isPending || !uuid.test(revokeId.trim())}>{t('Revogar acesso')}</button>
      </form>}
      <ConfirmDialog open={canDelete && removing !== null} pending={change.isPending} title={t('Revogar acesso?')}
        description={t('{v1} perderá o acesso compartilhado a este servidor.', { v1: removing?.username ?? 'A conta' })}
        confirmLabel={t('Revogar acesso')} pendingLabel="Revogando…" onCancel={() => setRemoving(null)}
        onConfirm={() => { if (canDelete && removing) change.mutate({ userId: removing.userId, operation: 'remove' }) }} />
    </section>
  )
}
