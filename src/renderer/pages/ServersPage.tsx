import React, { useState } from 'react'
import { Plus, RefreshCw, Zap, Code2, FolderPlus, Globe } from 'lucide-react'
import type { ServerGroup, ServerNode } from '../../shared/types/server'
import { useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { JsonServerModal } from '../components/servers/JsonServerModal'
import { ProxyServerModal } from '../components/servers/ProxyServerModal'
import { ServerGroupModal } from '../components/servers/ServerGroupModal'
import { ServerGroupSection } from '../components/servers/ServerGroupSection'
import { SubscriptionChip } from '../components/servers/SubscriptionChip'

export const ServersPage: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const serverTestProgress = useAppStore((s) => s.serverTestProgress)
  const selectServer = useAppStore((s) => s.selectServer)
  const refreshSubscriptions = useAppStore((s) => s.refreshSubscriptions)
  const addSubscription = useAppStore((s) => s.addSubscription)
  const upsertJsonServer = useAppStore((s) => s.upsertJsonServer)
  const deleteServer = useAppStore((s) => s.deleteServer)
  const removeSubscription = useAppStore((s) => s.removeSubscription)
  const autoTestAllServers = useAppStore((s) => s.autoTestAllServers)
  const createServerGroup = useAppStore((s) => s.createServerGroup)
  const updateServerGroup = useAppStore((s) => s.updateServerGroup)
  const deleteServerGroup = useAppStore((s) => s.deleteServerGroup)
  const moveServerToGroup = useAppStore((s) => s.moveServerToGroup)
  const toggleUngroupedCollapsed = useAppStore((s) => s.toggleUngroupedCollapsed)

  const [subUrl, setSubUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jsonModalOpen, setJsonModalOpen] = useState(false)
  const [proxyModalOpen, setProxyModalOpen] = useState(false)
  const [editingJsonServer, setEditingJsonServer] = useState<ServerNode | null>(null)
  const [groupModalOpen, setGroupModalOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<ServerGroup | null>(null)

  const handleAddSub = async (): Promise<void> => {
    if (!subUrl.trim()) return
    setBusy(true)
    setError(null)
    try {
      await addSubscription(subUrl.trim())
      setSubUrl('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshAll = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await refreshSubscriptions()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const groups = config.serverGroups ?? []
  const serversById = new Map(servers.map((s) => [s.id, s]))
  const groupedIds = new Set(groups.flatMap((g) => g.serverIds))
  const ungroupedServers = servers.filter((s) => !groupedIds.has(s.id))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 wdsk-readable">
        <div>
          <h2 className="text-base font-bold text-white">Серверы и подписки</h2>
          <p className="text-xs text-slate-400">
            Перетаскивайте серверы в группы · джойстик назначает выделенный игровой сервер для игр через VPN
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingGroup(null)
              setGroupModalOpen(true)
            }}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
          >
            <FolderPlus className="w-3.5 h-3.5 accent-text" /> + Группа
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRefreshAll()}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} /> Обновить
          </button>
          <button
            type="button"
            disabled={Boolean(serverTestProgress) || servers.length === 0}
            onClick={() => void autoTestAllServers()}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-950 cursor-pointer accent-bg accent-glow flex items-center gap-1.5 disabled:opacity-50"
          >
            <Zap className="w-3.5 h-3.5" />
            {serverTestProgress
              ? `Тест ${serverTestProgress.done}/${serverTestProgress.total}`
              : 'Авто-тест всех'}
          </button>
        </div>
      </div>

      {/* Clean Subscription Bar + Dedicated JSON Button */}
      <GlassCard className="p-3 space-y-2">
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={subUrl}
            onChange={(e) => setSubUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleAddSub() }}
            placeholder="Ссылка на подписку, vless://, socks5:// или http:// прокси..."
            className="flex-1 min-w-[220px] bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
          />
          <button
            type="button"
            disabled={busy || !subUrl.trim()}
            onClick={() => void handleAddSub()}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center gap-1 disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" /> Добавить
          </button>
          <button
            type="button"
            onClick={() => setProxyModalOpen(true)}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
          >
            <Globe className="w-3.5 h-3.5 accent-text" /> Прокси
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingJsonServer(null)
              setJsonModalOpen(true)
            }}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5 accent-text" /> JSON
          </button>
        </div>
        {error && <div className="text-xs text-rose-400">{error}</div>}
        {config.subscriptions.filter((s) => !s.url.startsWith('manual://')).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {config.subscriptions
              .filter((s) => !s.url.startsWith('manual://'))
              .map((sub) => (
                <SubscriptionChip
                  key={sub.id}
                  sub={sub}
                  onRemove={(id) => void removeSubscription(id)}
                />
              ))}
          </div>
        )}
      </GlassCard>

      {/* Server Groups & Ungrouped Servers */}
      {servers.length === 0 ? (
        <GlassCard className="p-6 text-center text-xs text-slate-400">
          Список серверов пуст. Нажмите «Обновить» для загрузки подписки или добавьте сервер через кнопку «JSON».
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {groups.map((grp) => {
            const grpServers = grp.serverIds
              .map((id) => serversById.get(id))
              .filter((s): s is ServerNode => Boolean(s))
            return (
              <ServerGroupSection
                key={grp.id}
                group={grp}
                title={grp.name}
                servers={grpServers}
                activeMainServerId={config.activeMainServerId}
                defaultGameServerId={config.defaultGameServerId}
                onSelectServer={(id, role) => void selectServer(id, role)}
                onDropServer={(sid) => void moveServerToGroup(sid, grp.id)}
                onToggleCollapse={() => void updateServerGroup(grp.id, { collapsed: !grp.collapsed })}
                onOpenSettings={() => {
                  setEditingGroup(grp)
                  setGroupModalOpen(true)
                }}
                onEditJson={(srv) => {
                  setEditingJsonServer(srv)
                  setJsonModalOpen(true)
                }}
                onDeleteServer={(id) => void deleteServer(id)}
              />
            )
          })}

          <ServerGroupSection
            group={null}
            title={groups.length > 0 ? 'Без группы' : 'Все серверы'}
            collapsed={Boolean(config.ungroupedServersCollapsed)}
            servers={ungroupedServers}
            activeMainServerId={config.activeMainServerId}
            defaultGameServerId={config.defaultGameServerId}
            onSelectServer={(id, role) => void selectServer(id, role)}
            onDropServer={(sid) => void moveServerToGroup(sid, null)}
            onToggleCollapse={() => void toggleUngroupedCollapsed()}
            onEditJson={(srv) => {
              setEditingJsonServer(srv)
              setJsonModalOpen(true)
            }}
            onDeleteServer={(id) => void deleteServer(id)}
          />
        </div>
      )}

      {jsonModalOpen && (
        <JsonServerModal
          editingServer={editingJsonServer}
          onClose={() => setJsonModalOpen(false)}
          onSave={upsertJsonServer}
        />
      )}

      {proxyModalOpen && (
        <ProxyServerModal
          onClose={() => setProxyModalOpen(false)}
          onAdd={(uri, customName) => addSubscription(uri, customName)}
        />
      )}

      {groupModalOpen && (
        <ServerGroupModal
          editingGroup={editingGroup}
          allServers={servers}
          onClose={() => setGroupModalOpen(false)}
          onSave={async (data) => {
            if (editingGroup) {
              await updateServerGroup(editingGroup.id, data)
            } else {
              await createServerGroup(data)
            }
          }}
          onDelete={editingGroup ? () => deleteServerGroup(editingGroup.id) : undefined}
        />
      )}
    </div>
  )
}
