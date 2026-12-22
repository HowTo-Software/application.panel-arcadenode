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
    'websocket.connect': msg('Ler o console'), 'control.console': msg('Enviar comandos'),
    'control.start': msg('Iniciar'), 'control.stop': msg('Parar'), 'control.restart': msg('Reiniciar'),
  },
  [msg('Arquivos')]: {
    'file.read': msg('Listar arquivos'), 'file.read-content': msg('Ler e baixar arquivos'),
    'file.create': msg('Criar, copiar, editar e extrair arquivos'), 'file.update': msg('Mover, renomear e alterar permissões de arquivos'),
    'file.archive': msg('Compactar arquivos e pastas'),
    'file.delete': msg('Excluir arquivos e pastas'),
  },
  [msg('Backups')]: {
    'backup.read': msg('Listar backups'), 'backup.create': msg('Criar backups'), 'backup.download': msg('Baixar backups'),
    'backup.restore': msg('Preparar restauração'), 'backup.delete': msg('Proteger e excluir backups'),
  },
  [msg('Agendamentos')]: {
    'schedule.read': msg('Listar agendas'), 'schedule.create': msg('Criar agendas'),
    'schedule.update': msg('Ativar e pausar agendas'), 'schedule.delete': msg('Excluir agendas'),
  },
  [msg('Membros')]: {
    'user.read': msg('Listar membros'), 'user.create': msg('Adicionar membros'),
    'user.update': msg('Editar permissões de membros'), 'user.delete': msg('Revogar acesso de membros'),
  },
  [msg('Painel')]: { 'settings.rename': msg('Editar nome e descrição'), 'integration.ai': msg('Usar o assistente local') },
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
    <section className="space-y-5 rounded-xl border border-panel-border bg-panel-card p-5" aria-labelledby="server-members-heading">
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
            <li key={member.userId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <h4 className="font-medium">{member.username}</h4>
                <p className="text-sm text-gray-400">{!member.isActive ? t('Conta inativa') : member.permissions.length === 1 ? t('1 permissão') : t('{length} permissões', { length: member.permissions.length })}</p>
              </div>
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
        <form onSubmit={submit} className="space-y-4 border-t border-panel-border pt-4">
          <h4 className="font-medium">{editing ? t('Editar acesso de {username}', { username: editing.username }) : operation === 'create' ? t('Adicionar membro') : t('Editar acesso')}</h4>
          {!canList && canCreate && canUpdate && <label className="block max-w-md text-sm">{t('Ação')}<select className="mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2"
              value={directOperation} disabled={change.isPending}
              onChange={(event) => { setDirectOperation(event.target.value as 'create' | 'update'); setPermissions([]) }}>
              <option value="create">{t('Adicionar membro')}</option><option value="update">{t('Editar acesso')}</option>
            </select>
          </label>}
          <label className="block max-w-md text-sm">{operation === 'create' ? t('Usuário, e-mail ou ID da conta') : t('ID da conta')}<input className="mt-1 block w-full rounded-lg border border-panel-border bg-panel-dark px-3 py-2 font-mono"
              value={userId} onChange={(event) => setUserId(event.target.value)} readOnly={!!editing}
              disabled={change.isPending} maxLength={operation === 'create' ? 255 : 36} autoComplete="off" required />
          </label>
          <p className="text-sm text-gray-400">{operation === 'create' ? t('Escreva exatamente como está cadastrado. Sem opções marcadas, a conta só vê o servidor e as estatísticas.') : t('Sem opções marcadas, a conta só vê o servidor e as estatísticas.')}</p>
          {!canList && operation === 'update' && <p className="text-sm text-gray-400">{t('Selecione todas as permissões que a conta deve ter após a edição.')}</p>}
          <div className="grid gap-4 lg:grid-cols-2">
            {availableGroups.map(({ group, permissions: names }) => (
              <fieldset key={group} disabled={change.isPending} className="space-y-2 rounded-lg border border-panel-border px-3 pb-3">
                <legend className="px-1 text-sm font-medium">{t(group)}</legend>
                {names.map(([name, label]) => (
                  <label key={name} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={permissions.includes(name)} onChange={(event) => {
                      const checked = event.target.checked
                      setPermissions((previous) => checked ? [...previous, name] : previous.filter((value) => value !== name))
                    }} />{t(label)}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="button button-primary" disabled={change.isPending || !validTarget}>
              {change.isPending ? t('Salvando…') : t('Salvar acesso')}
            </button>
            {editing && <button type="button" className="button button-secondary" disabled={change.isPending} onClick={resetEditor}>{t('Cancelar')}</button>}
          </div>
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
