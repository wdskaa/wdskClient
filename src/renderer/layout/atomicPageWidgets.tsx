import React, { useEffect, useState } from 'react'
import {
  Plus,
  RefreshCw,
  Zap,
  Trash2,
  Code2,
  FolderPlus,
  FolderOpen,
  Play,
  Square,
  Stethoscope,
  RotateCcw,
  ShieldCheck,
  Rocket,
  Power,
  Search,
  Activity,
  Siren,
  Gamepad2,
  ArrowRight,
  X,
  Loader2,
  Monitor,
  Palette,
  Globe
} from 'lucide-react'
import type { WidgetInstance } from '../../shared/types/layout'
import { formatProtocolLabel, type ServerGroup, type ServerNode } from '../../shared/types/server'
import type { AppRoutingAction, DomainAction, GameAppRule } from '../../shared/types/routing'
import type { RuleProbeResult } from '../../shared/types/ipc'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'
import { findSmartAppPreset, getTunModeBadge } from '../../shared/smartAppPresets'
import type { GameHudCorner, GuardMode } from '../../shared/types/config'
import { getActiveProfile, useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { TogglePill } from '../components/common/TogglePill'
import { CountryFlagSvg } from '../components/common/CountryFlagSvg'
import { JsonServerModal } from '../components/servers/JsonServerModal'
import { ProxyServerModal } from '../components/servers/ProxyServerModal'
import { ServerGroupModal } from '../components/servers/ServerGroupModal'
import { ServerGroupSection } from '../components/servers/ServerGroupSection'
import { SubscriptionChip } from '../components/servers/SubscriptionChip'
import { LiveConnectionsModal } from '../components/routing/LiveConnectionsModal'

// ============================================================================
// GENERIC PAGE HEADER ATOM
// ============================================================================
export const PageHeaderWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const title = widget.customTitle || widget.props?.defaultTitle || 'Заголовок'
  const subtitle = widget.customSubtitle ?? widget.props?.defaultSubtitle

  return (
    <div className="h-full flex flex-col justify-center wdsk-readable px-1">
      <h2 className="text-base font-bold text-white truncate">{title}</h2>
      {subtitle && <p className="text-xs text-slate-400 truncate mt-0.5">{subtitle}</p>}
    </div>
  )
}

// ============================================================================
// SERVERS ATOMIC WIDGETS
// ============================================================================
export const ServersActionsWidget: React.FC<{ widget: WidgetInstance }> = () => {
  const servers = useAppStore((s) => s.servers)
  const serverTestProgress = useAppStore((s) => s.serverTestProgress)
  const refreshSubscriptions = useAppStore((s) => s.refreshSubscriptions)
  const autoTestAllServers = useAppStore((s) => s.autoTestAllServers)
  const createServerGroup = useAppStore((s) => s.createServerGroup)

  const [busy, setBusy] = useState(false)
  const [groupModalOpen, setGroupModalOpen] = useState(false)

  const handleRefresh = async (): Promise<void> => {
    setBusy(true)
    try {
      await refreshSubscriptions()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="h-full flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setGroupModalOpen(true)}
          className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
        >
          <FolderPlus className="w-3.5 h-3.5 accent-text" /> + Группа
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRefresh()}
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

      {groupModalOpen && (
        <ServerGroupModal
          editingGroup={null}
          allServers={servers}
          onClose={() => setGroupModalOpen(false)}
          onSave={async (data) => {
            await createServerGroup(data)
          }}
        />
      )}
    </>
  )
}

export const SubscriptionInputWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const addSubscription = useAppStore((s) => s.addSubscription)
  const removeSubscription = useAppStore((s) => s.removeSubscription)
  const upsertJsonServer = useAppStore((s) => s.upsertJsonServer)

  const [subUrl, setSubUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jsonModalOpen, setJsonModalOpen] = useState(false)
  const [proxyModalOpen, setProxyModalOpen] = useState(false)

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

  const realSubs = config.subscriptions.filter((s) => !s.url.startsWith('manual://'))

  return (
    <>
      <GlassCard className="h-full p-3 space-y-2 flex flex-col justify-center">
        {widget.customTitle && (
          <div className="text-[11px] font-semibold text-slate-300 wdsk-readable">{widget.customTitle}</div>
        )}
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={subUrl}
            onChange={(e) => setSubUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddSub()
            }}
            placeholder="Ссылка на подписку, vless://, socks5:// или http:// прокси..."
            className="flex-1 min-w-[180px] bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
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
            onClick={() => setJsonModalOpen(true)}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center gap-1.5"
          >
            <Code2 className="w-3.5 h-3.5 accent-text" /> JSON
          </button>
        </div>
        {error && <div className="text-xs text-rose-400">{error}</div>}
        {realSubs.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-0.5">
            {realSubs.map((sub) => (
              <SubscriptionChip
                key={sub.id}
                sub={sub}
                onRemove={(id) => void removeSubscription(id)}
              />
            ))}
          </div>
        )}
      </GlassCard>

      {jsonModalOpen && (
        <JsonServerModal
          editingServer={null}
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
    </>
  )
}

export const SubUrlInputWidget: React.FC<{ widget: WidgetInstance }> = () => {
  const subUrlDraft = useAppStore((s) => s.subUrlDraft)
  const setSubUrlDraft = useAppStore((s) => s.setSubUrlDraft)
  const submitSubUrl = useAppStore((s) => s.submitSubUrl)

  return (
    <input
      type="text"
      value={subUrlDraft}
      onChange={(e) => setSubUrlDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void submitSubUrl()
      }}
      placeholder="Ссылка на подписку, vless://, socks5:// или http:// прокси..."
      className="wdsk-radius-target w-full h-full bg-black/45 border border-white/12 rounded-xl px-3 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
    />
  )
}

export const SubAddBtnWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const subUrlDraft = useAppStore((s) => s.subUrlDraft)
  const subUrlBusy = useAppStore((s) => s.subUrlBusy)
  const submitSubUrl = useAppStore((s) => s.submitSubUrl)

  return (
    <button
      type="button"
      disabled={subUrlBusy || !subUrlDraft.trim()}
      onClick={() => void submitSubUrl()}
      className="wdsk-radius-target w-full h-full px-3 rounded-xl text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center justify-center gap-1 disabled:opacity-40"
    >
      <Plus className="w-3.5 h-3.5 shrink-0" />
      <span className="truncate">{widget.customTitle || 'Добавить'}</span>
    </button>
  )
}

export const SubJsonBtnWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const openGlobalJsonModal = useAppStore((s) => s.openGlobalJsonModal)

  return (
    <button
      type="button"
      onClick={openGlobalJsonModal}
      className="wdsk-radius-target w-full h-full px-3 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/16 border border-white/15 text-white cursor-pointer flex items-center justify-center gap-1.5"
    >
      <Code2 className="w-3.5 h-3.5 accent-text shrink-0" />
      <span className="truncate">{widget.customTitle || 'JSON'}</span>
    </button>
  )
}

export const SubChipsWidget: React.FC<{ widget: WidgetInstance }> = () => {
  const config = useAppStore((s) => s.config)
  const removeSubscription = useAppStore((s) => s.removeSubscription)
  const realSubs = config.subscriptions.filter((s) => !s.url.startsWith('manual://'))

  if (realSubs.length === 0) return null

  return (
    <div className="h-full flex flex-wrap items-center gap-2">
      {realSubs.map((sub) => (
        <SubscriptionChip
          key={sub.id}
          sub={sub}
          onRemove={(id) => void removeSubscription(id)}
        />
      ))}
    </div>
  )
}

export const ServersListWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const selectServer = useAppStore((s) => s.selectServer)
  const upsertJsonServer = useAppStore((s) => s.upsertJsonServer)
  const deleteServer = useAppStore((s) => s.deleteServer)
  const moveServerToGroup = useAppStore((s) => s.moveServerToGroup)
  const toggleUngroupedCollapsed = useAppStore((s) => s.toggleUngroupedCollapsed)

  const [editingJsonServer, setEditingJsonServer] = useState<ServerNode | null>(null)
  const [jsonModalOpen, setJsonModalOpen] = useState(false)

  const groups = config.serverGroups ?? []
  const activeProfile = getActiveProfile(config)
  const mountedGroupIds = new Set(
    activeProfile.tabs.servers.widgets
      .filter((w) => w.type === 'server-group' && w.props?.groupId)
      .map((w) => w.props!.groupId as string)
  )
  // Exclude only servers belonging to groups that are actually mounted on the Servers tab,
  // so servers can never vanish into an unmounted/orphaned group!
  const groupedIds = new Set(
    groups.filter((g) => mountedGroupIds.has(g.id)).flatMap((g) => g.serverIds)
  )
  const ungroupedServers = servers.filter((s) => !groupedIds.has(s.id))

  if (servers.length === 0) {
    return (
      <GlassCard className="p-6 text-center text-xs text-slate-400">
        Список серверов пуст. Нажмите «Обновить» для загрузки подписки или добавьте сервер через кнопку «JSON».
      </GlassCard>
    )
  }

  return (
    <>
      <div className="h-full flex flex-col min-h-0">
        <ServerGroupSection
          group={null}
          title={widget.customTitle || (groups.length > 0 ? 'Без группы' : 'Все серверы')}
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

      {jsonModalOpen && (
        <JsonServerModal
          editingServer={editingJsonServer}
          onClose={() => setJsonModalOpen(false)}
          onSave={upsertJsonServer}
        />
      )}
    </>
  )
}

export const ServerGroupBoardWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const selectServer = useAppStore((s) => s.selectServer)
  const upsertJsonServer = useAppStore((s) => s.upsertJsonServer)
  const deleteServer = useAppStore((s) => s.deleteServer)
  const updateServerGroup = useAppStore((s) => s.updateServerGroup)
  const deleteServerGroup = useAppStore((s) => s.deleteServerGroup)
  const moveServerToGroup = useAppStore((s) => s.moveServerToGroup)

  const [editingJsonServer, setEditingJsonServer] = useState<ServerNode | null>(null)
  const [jsonModalOpen, setJsonModalOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<ServerGroup | null>(null)
  const [groupModalOpen, setGroupModalOpen] = useState(false)

  const groupId = widget.props?.groupId
  const group = (config.serverGroups ?? []).find((g) => g.id === groupId) ?? null

  if (!group) {
    return (
      <GlassCard className="h-full p-4 flex items-center justify-center text-xs text-slate-400 text-center">
        Группа серверов не найдена или была удалена.
      </GlassCard>
    )
  }

  const serversById = new Map(servers.map((s) => [s.id, s]))
  const grpServers = group.serverIds
    .map((id) => serversById.get(id))
    .filter((s): s is ServerNode => Boolean(s))

  return (
    <>
      <div className="h-full flex flex-col min-h-0">
        <ServerGroupSection
          group={group}
          title={widget.customTitle || group.name}
          servers={grpServers}
          activeMainServerId={config.activeMainServerId}
          defaultGameServerId={config.defaultGameServerId}
          onSelectServer={(id, role) => void selectServer(id, role)}
          onDropServer={(sid) => void moveServerToGroup(sid, group.id)}
          onToggleCollapse={() => void updateServerGroup(group.id, { collapsed: !group.collapsed })}
          onOpenSettings={() => {
            setEditingGroup(group)
            setGroupModalOpen(true)
          }}
          onEditJson={(srv) => {
            setEditingJsonServer(srv)
            setJsonModalOpen(true)
          }}
          onDeleteServer={(id) => void deleteServer(id)}
        />
      </div>

      {jsonModalOpen && (
        <JsonServerModal
          editingServer={editingJsonServer}
          onClose={() => setJsonModalOpen(false)}
          onSave={upsertJsonServer}
        />
      )}

      {groupModalOpen && editingGroup && (
        <ServerGroupModal
          editingGroup={editingGroup}
          allServers={servers}
          onClose={() => setGroupModalOpen(false)}
          onSave={async (data) => {
            await updateServerGroup(editingGroup.id, data)
          }}
          onDelete={() => deleteServerGroup(editingGroup.id)}
        />
      )}
    </>
  )
}

// ============================================================================
// RULES ATOMIC WIDGETS
// ============================================================================
export const RulesAddFormWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)
  const [domainInput, setDomainInput] = useState('')
  const [domainAction, setDomainAction] = useState<DomainAction>('vpn')
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [liveConnOpen, setLiveConnOpen] = useState(false)

  const handleAddDomain = async (): Promise<void> => {
    const clean = domainInput.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0]
    if (!clean) return
    if (config.domainRules.some((r) => r.pattern.trim().toLowerCase() === clean.toLowerCase())) {
      showNotice('Сайт уже добавлен', `Домен «${clean}» уже есть в списке правил.`, 'warning')
      return
    }
    const next = await window.wdsk.routing.upsertDomainRule({
      pattern: clean,
      matchType: 'domain_suffix',
      action: domainAction,
      enabled: true,
      syncToZapret: domainAction === 'direct_zapret'
    })
    await patchConfig({ domainRules: next })
    setDomainInput('')
    showNotice(
      `Сайт «${clean}» добавлен`,
      'Системный PAC обновлён для всех браузеров (Vivaldi, Chrome, Edge, Opera, Firefox) — просто обновите страницу.',
      'info'
    )
  }

  const handleForceSync = async (): Promise<void> => {
    const res = await window.wdsk.routing.forceSyncAll()
    setSyncMsg(
      `PAC: ${res.pac ? 'OK' : '—'} · Zapret: ${res.zapretList ? 'OK' : '—'} · sing-box: ${res.singBox ? 'OK' : 'готов'}`
    )
    setTimeout(() => setSyncMsg(null), 3500)
  }

  return (
    <>
      <GlassCard className="h-full p-3.5 space-y-2.5 flex flex-col justify-center">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-white wdsk-readable">
            {widget.customTitle || 'Добавить сайт / домен'}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLiveConnOpen(true)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-[rgba(var(--acc-rgb),0.18)] hover:bg-[rgba(var(--acc-rgb),0.28)] border border-[rgba(var(--acc-rgb),0.45)] text-white cursor-pointer flex items-center gap-1"
            >
              <Activity className="w-3 h-3 accent-text" /> Соединения
            </button>
            <button
              type="button"
              onClick={() => void handleForceSync()}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> Синхронизировать
            </button>
          </div>
        </div>
      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={domainInput}
          onChange={(e) => setDomainInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleAddDomain()
          }}
          placeholder="Например: instagram.com или speedtest.net"
          className="flex-1 min-w-[180px] bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none"
        />
        <select
          value={domainAction}
          onChange={(e) => setDomainAction(e.target.value as DomainAction)}
          className="bg-black/70 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
        >
          <option value="vpn">Через VPN</option>
          <option value="direct_zapret">Напрямую + Zapret</option>
          <option value="direct">Напрямую (Direct)</option>
          <option value="block">Блокировать</option>
        </select>
        <button
          type="button"
          onClick={() => void handleAddDomain()}
          className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" /> Добавить
        </button>
      </div>
      {syncMsg && <div className="text-[11px] text-emerald-300">{syncMsg}</div>}
      </GlassCard>
      {liveConnOpen && <LiveConnectionsModal onClose={() => setLiveConnOpen(false)} />}
    </>
  )
}

const RuleProbeButton: React.FC<{
  busy: boolean
  result?: RuleProbeResult
  title: string
  onClick: () => void
}> = ({ busy, result, title, onClick }) => {
  const toneClass = busy
    ? 'bg-white/10 text-slate-200 border-white/20'
    : result
      ? result.ok
        ? (result.latencyMs ?? 0) > 250
          ? 'bg-amber-500/15 text-amber-300 border-amber-400/35 hover:bg-amber-500/25'
          : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 hover:bg-emerald-500/25'
        : 'bg-rose-500/15 text-rose-300 border-rose-400/35 hover:bg-rose-500/25'
      : 'bg-white/[0.06] text-slate-300 border-white/12 hover:bg-white/14 hover:text-amber-300 hover:border-amber-400/35'

  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      title={result ? `${result.summary} (нажмите для повтора)` : title}
      className={`h-5 px-1.5 rounded-md border font-mono text-[10px] inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-60 ${toneClass}`}
    >
      {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
      {!busy && result && (
        <span>{result.ok ? (result.latencyMs !== null ? `${result.latencyMs}ms` : 'OK') : 'ERR'}</span>
      )}
    </button>
  )
}

export const RulesDomainsListWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)
  const [probingIds, setProbingIds] = useState<Record<string, boolean>>({})
  const [probeResults, setProbeResults] = useState<Record<string, RuleProbeResult>>({})

  const handleProbeDomain = async (rule: (typeof config.domainRules)[number]): Promise<void> => {
    setProbingIds((prev) => ({ ...prev, [rule.id]: true }))
    try {
      const res = await window.wdsk.routing.probeDomain({
        pattern: rule.pattern,
        matchType: rule.matchType,
        action: rule.action
      })
      setProbeResults((prev) => ({ ...prev, [rule.id]: res }))
      const warnText = res.warnings?.length ? ` (${res.warnings.join('; ')})` : ''
      showNotice(
        res.ok ? `Пинг ${rule.pattern}: работает` : `Пинг ${rule.pattern}: нет ответа`,
        `${res.summary}${warnText}`,
        res.ok ? 'info' : 'warning'
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка проверки'
      showNotice(`Пинг ${rule.pattern}: ошибка`, msg, 'warning')
    } finally {
      setProbingIds((prev) => ({ ...prev, [rule.id]: false }))
    }
  }

  const badgeMap: Record<DomainAction, string> = {
    vpn: 'bg-cyan-500/15 text-cyan-300 border-cyan-400/35',
    direct_zapret: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35',
    direct: 'bg-slate-500/20 text-slate-300 border-slate-400/30',
    block: 'bg-rose-500/15 text-rose-300 border-rose-400/35'
  }

  return (
    <GlassCard className="h-full p-3.5 flex flex-col gap-2.5">
      <div className="text-xs font-semibold text-white wdsk-readable shrink-0">
        {widget.customTitle || `Правила доменов (${config.domainRules.length})`}
      </div>
      {config.domainRules.length === 0 ? (
        <div className="text-xs text-slate-400 py-2 text-center">
          Список доменов пуст — добавьте сайт выше.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 flex-1 min-h-0 overflow-y-auto pr-1">
        {config.domainRules.map((r) => (
          <div
            key={r.id}
            className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/30 border border-white/8"
          >
            <div className="min-w-0">
              <div className="text-xs font-medium text-white truncate">{r.pattern}</div>
              {r.note && <div className="text-[11px] text-slate-400 truncate">{r.note}</div>}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <RuleProbeButton
                busy={Boolean(probingIds[r.id])}
                result={probeResults[r.id]}
                title={`Проверить доступность ${r.pattern}`}
                onClick={() => void handleProbeDomain(r)}
              />
              <span className={`text-[10px] px-1.5 py-0.5 rounded-md border font-mono ${badgeMap[r.action]}`}>
                {r.action === 'direct_zapret' ? 'ZAPRET' : r.action.toUpperCase()}
              </span>
              <TogglePill
                checked={r.enabled}
                onChange={async (v) => {
                  const next = await window.wdsk.routing.upsertDomainRule({ ...r, enabled: v })
                  await patchConfig({ domainRules: next })
                  showNotice(
                    `Правило «${r.pattern}» ${v ? 'включено' : 'выключено'}`,
                    'Системный PAC обновлён для всех браузеров — обновите страницу (в Zen при ручном PAC нажмите «Обновить»).',
                    'info'
                  )
                }}
              />
              <button
                type="button"
                onClick={async () => {
                  const next = await window.wdsk.routing.deleteDomainRule(r.id)
                  await patchConfig({ domainRules: next })
                  showNotice(
                    `Правило «${r.pattern}» удалено`,
                    'Системный PAC обновлён — обновите вкладку, чтобы старый маршрут сбросился.',
                    'info'
                  )
                }}
                className="text-slate-500 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
        </div>
      )}
    </GlassCard>
  )
}

export const RulesAppsListWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)
  const [appExe, setAppExe] = useState('')
  const [appDisplay, setAppDisplay] = useState('')
  const [appAction, setAppAction] = useState<AppRoutingAction>('vpn')
  const [probingApps, setProbingApps] = useState<Record<string, boolean>>({})
  const [appProbeResults, setAppProbeResults] = useState<Record<string, RuleProbeResult>>({})

  const handleProbeApp = async (app: (typeof config.appTunRules)[number]): Promise<void> => {
    const action: AppRoutingAction = app.action ?? 'vpn'
    setProbingApps((prev) => ({ ...prev, [app.id]: true }))
    try {
      const res = await window.wdsk.routing.probeApp({ processName: app.processName, action })
      setAppProbeResults((prev) => ({ ...prev, [app.id]: res }))
      const warnSuffix = res.warnings?.length ? ` · ${res.warnings.join(' · ')}` : ''
      showNotice(
        res.ok ? `Пинг ${app.displayName}: работает` : `Пинг ${app.displayName}: проблема`,
        `${res.summary}${warnSuffix}`,
        res.ok && !res.warnings?.some((w) => w.includes('TUN сейчас не активен') || w.includes('прав администратора'))
          ? 'info'
          : 'warning'
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка проверки'
      showNotice(`Пинг ${app.displayName}: ошибка`, msg, 'warning')
    } finally {
      setProbingApps((prev) => ({ ...prev, [app.id]: false }))
    }
  }

  const handlePickExe = async (): Promise<void> => {
    const p = await window.wdsk.config.pickMediaFile('exe')
    if (!p) return
    const base = p.split(/[\\/]/).pop() ?? p
    setAppExe(base)
    if (!appDisplay) setAppDisplay(base.replace(/\.exe$/i, ''))
  }

  const handleAddApp = async (): Promise<void> => {
    const cleanExe = normalizeProcessName(appExe)
    if (!cleanExe) return
    if (config.appTunRules.some((a) => processNameKey(a.processName) === processNameKey(cleanExe))) {
      showNotice('Приложение уже добавлено', `Процесс «${cleanExe}» уже есть в списке приложений.`, 'warning')
      return
    }
    const label = appDisplay.trim() || cleanExe.replace(/\.exe$/i, '')
    const next = await window.wdsk.routing.upsertAppRule({
      processName: cleanExe,
      displayName: label,
      action: appAction,
      enabled: true,
      preferredServerId: null,
      autoActivateTun: appAction === 'vpn'
    })
    await patchConfig({ appTunRules: next })
    setAppExe('')
    setAppDisplay('')
    showNotice(
      `Приложение «${label}» добавлено`,
      appAction === 'vpn'
        ? `Маршрут через VPN применён — если ${cleanExe} уже запущен, туннель подхватит его автоматически.`
        : `${cleanExe} исключён из VPN (напрямую / Zapret).`,
      'info'
    )
  }

  return (
    <GlassCard className="h-full p-3.5 flex flex-col gap-2.5">
      <div className="wdsk-readable shrink-0 flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-white">
            {widget.customTitle || 'Приложения (через основной VPN или Напрямую / Zapret)'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            Пресеты (Telegram, Antigravity, Gemini) работают в Scoped TUN (0 мс для игр); произвольный .exe в режиме
            VPN включает захват по .exe.
          </div>
        </div>
        {(() => {
          const badge = getTunModeBadge(coreStatus)
          if (!badge) return null
          return (
            <span
              title={badge.title}
              className={`text-[10px] px-2 py-0.5 rounded-md border font-mono shrink-0 ${badge.className}`}
            >
              {badge.label}
            </span>
          )
        })()}
      </div>
      <div className="flex flex-wrap gap-2 shrink-0">
        <input
          type="text"
          value={appExe}
          onChange={(e) => setAppExe(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleAddApp()
          }}
          placeholder="Discord.exe или Telegram.exe"
          className="flex-1 min-w-[140px] bg-black/45 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none"
        />
        <input
          type="text"
          value={appDisplay}
          onChange={(e) => setAppDisplay(e.target.value)}
          placeholder="Название"
          className="w-28 bg-black/45 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none"
        />
        <select
          value={appAction}
          onChange={(e) => setAppAction(e.target.value as AppRoutingAction)}
          className="bg-black/70 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-white"
        >
          <option value="vpn">Через VPN</option>
          <option value="direct_zapret">Напрямую / Zapret</option>
        </select>
        <button
          type="button"
          onClick={() => void handlePickExe()}
          className="px-2.5 py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1"
        >
          <FolderOpen className="w-3.5 h-3.5" /> .exe
        </button>
        <button
          type="button"
          onClick={() => void handleAddApp()}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" /> Добавить
        </button>
      </div>
      <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto pr-1">
        {config.appTunRules.length === 0 && (
          <div className="text-xs text-slate-400 py-2 text-center">
            Список приложений пуст — добавьте .exe выше.
          </div>
        )}
        {config.appTunRules.map((app) => {
          const action: AppRoutingAction = app.action ?? 'vpn'
          const isVpn = action === 'vpn'
          const preset = findSmartAppPreset(app.processName)
          const isScopedPreset = isVpn && preset?.mode === 'scoped'
          return (
            <div
              key={app.id}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/30 border border-white/8"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5 truncate">
                  <span className="truncate">{app.displayName}</span>
                  {isVpn && (
                    <span
                      title={
                        preset?.note ??
                        'Неизвестный .exe: при запуске переключает TUN в режим Full TUN (захват по .exe)'
                      }
                      className={`text-[9px] px-1.5 py-0.2 rounded border font-mono shrink-0 ${
                        isScopedPreset
                          ? 'bg-emerald-500/12 text-emerald-300 border-emerald-400/30'
                          : 'bg-amber-500/12 text-amber-300 border-amber-400/30'
                      }`}
                    >
                      {isScopedPreset ? 'Scoped 0 мс' : 'Full TUN'}
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-slate-400 truncate">
                  {app.processName} ·{' '}
                  {isVpn
                    ? isScopedPreset
                      ? 'Scoped TUN (FakeIP + CIDR)'
                      : 'через VPN (захват по .exe)'
                    : 'мимо VPN / Zapret (0 мс)'}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <RuleProbeButton
                  busy={Boolean(probingApps[app.id])}
                  result={appProbeResults[app.id]}
                  title={`Проверить доступность ${app.displayName} (${app.processName})`}
                  onClick={() => void handleProbeApp(app)}
                />
                <button
                  type="button"
                  title="Нажмите, чтобы переключить VPN ↔ Напрямую / Zapret"
                  onClick={async () => {
                    const nextAction: AppRoutingAction = isVpn ? 'direct_zapret' : 'vpn'
                    const next = await window.wdsk.routing.upsertAppRule({
                      ...app,
                      action: nextAction,
                      autoActivateTun: nextAction === 'vpn'
                    })
                    await patchConfig({ appTunRules: next })
                  }}
                  className={`text-[10px] px-1.5 py-0.5 rounded-md border font-mono cursor-pointer transition ${
                    isVpn
                      ? 'bg-cyan-500/15 text-cyan-300 border-cyan-400/35 hover:bg-cyan-500/25'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35 hover:bg-emerald-500/25'
                  }`}
                >
                  {isVpn ? 'VPN' : 'ZAPRET'}
                </button>
                <TogglePill
                  checked={app.enabled}
                  onChange={async (v) => {
                    const next = await window.wdsk.routing.upsertAppRule({ ...app, enabled: v })
                    await patchConfig({ appTunRules: next })
                  }}
                />
                <button
                  type="button"
                  onClick={async () => {
                    const next = await window.wdsk.routing.deleteAppRule(app.id)
                    await patchConfig({ appTunRules: next })
                  }}
                  className="text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </GlassCard>
  )
}

export const RulesGameServerWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const servers = useAppStore((s) => s.servers)
  const activeGameBanner = useAppStore((s) => s.activeGameBanner)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const selectServer = useAppStore((s) => s.selectServer)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const showNotice = useAppStore((s) => s.showNotice)

  const [gameExe, setGameExe] = useState('')
  const [gameDisplay, setGameDisplay] = useState('')
  const [probingGames, setProbingGames] = useState<Record<string, boolean>>({})
  const [gameProbeResults, setGameProbeResults] = useState<Record<string, RuleProbeResult>>({})

  const handleProbeGame = async (game: GameAppRule): Promise<void> => {
    setProbingGames((prev) => ({ ...prev, [game.id]: true }))
    try {
      const res = await window.wdsk.routing.probeApp({ processName: game.processName, action: 'vpn' })
      setGameProbeResults((prev) => ({ ...prev, [game.id]: res }))
      const warnSuffix = res.warnings?.length ? ` · ${res.warnings.join(' · ')}` : ''
      showNotice(
        res.ok ? `Пинг ${game.displayName}: работает` : `Пинг ${game.displayName}: проблема`,
        `${res.summary}${warnSuffix}`,
        res.ok ? 'info' : 'warning'
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка проверки'
      showNotice(`Пинг ${game.displayName}: ошибка`, msg, 'warning')
    } finally {
      setProbingGames((prev) => ({ ...prev, [game.id]: false }))
    }
  }

  const gameRules = config.gameRules ?? []
  const gameServer = config.defaultGameServerId
    ? servers.find((s) => s.id === config.defaultGameServerId) ?? null
    : null
  const custom = gameServer ? config.serverCustomizations?.[gameServer.id] : undefined
  const gameServerName = custom?.customName || gameServer?.name || null
  const autoSwitchEnabled = Boolean(config.autoSwitchGameServer)
  const hudEnabled = config.gameHud?.enabled !== false
  const hudSyncColor = config.gameHud?.syncAccentColor !== false
  const hudCorner: GameHudCorner = config.gameHud?.corner ?? 'top-right'
  const patchHud = (patch: Partial<NonNullable<typeof config.gameHud>>): void => {
    void patchConfig({ gameHud: patch })
  }

  const HUD_CORNERS: Array<{ id: GameHudCorner; label: string; dotClass: string }> = [
    { id: 'top-left', label: 'Сверху слева', dotClass: 'top-1 left-1' },
    { id: 'top-right', label: 'Сверху справа', dotClass: 'top-1 right-1' },
    { id: 'bottom-left', label: 'Снизу слева', dotClass: 'bottom-1 left-1' },
    { id: 'bottom-right', label: 'Снизу справа', dotClass: 'bottom-1 right-1' }
  ]

  const handlePickGameExe = async (): Promise<void> => {
    const p = await window.wdsk.config.pickMediaFile('exe')
    if (!p) return
    const base = p.split(/[\\/]/).pop() ?? p
    setGameExe(base)
    if (!gameDisplay) setGameDisplay(base.replace(/\.exe$/i, ''))
  }

  const handleAddGame = async (): Promise<void> => {
    const cleanExe = normalizeProcessName(gameExe)
    if (!cleanExe) return
    if (gameRules.some((g) => processNameKey(g.processName) === processNameKey(cleanExe))) {
      showNotice('Игра уже добавлена', `Процесс «${cleanExe}» уже есть в списке игр.`, 'warning')
      return
    }
    const nextGame: GameAppRule = {
      id: `game-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      processName: cleanExe,
      displayName: gameDisplay.trim() || cleanExe.replace(/\.exe$/i, ''),
      enabled: true
    }
    await patchConfig({ gameRules: [nextGame, ...gameRules] })
    setGameExe('')
    setGameDisplay('')
  }

  const handleToggleGame = async (id: string, enabled: boolean): Promise<void> => {
    await patchConfig({
      gameRules: gameRules.map((g) => (g.id === id ? { ...g, enabled } : g))
    })
  }

  const handleDeleteGame = async (id: string): Promise<void> => {
    await patchConfig({
      gameRules: gameRules.filter((g) => g.id !== id)
    })
  }

  return (
    <GlassCard className="h-full p-3.5 flex flex-col gap-3 border-purple-400/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-7 h-7 rounded-lg bg-purple-500/20 border border-purple-400/45 flex items-center justify-center shrink-0">
            <Gamepad2 className="w-4 h-4 text-purple-300" />
          </span>
          <div className="min-w-0 wdsk-readable">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-white truncate">
                {widget.customTitle || 'Игровой сервер'}
              </span>
              {activeGameBanner && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-purple-500/25 border border-purple-400/50 text-purple-200 shrink-0">
                  В ИГРЕ: {activeGameBanner}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
              Нажмите на джойстик рядом с нужным сервером во вкладке «Серверы» — он будет использоваться только для
              игр из списка ниже. Верхний список «Приложения» работает через ваш основной VPN.
            </p>
          </div>
        </div>
      </div>

      {/* Selected Game Server display */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-black/30 border border-white/10">
        {gameServer ? (
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <CountryFlagSvg code={gameServer.countryCode} className="w-6 h-4 shrink-0" />
            <div className="min-w-0 flex-1 wdsk-readable">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-white truncate">{gameServerName}</span>
                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-purple-500/20 border border-purple-400/35 text-purple-200 shrink-0">
                  {formatProtocolLabel(gameServer)}
                </span>
                {gameServer.lastLatencyMs != null && (
                  <span
                    className={`text-[11px] font-mono font-semibold shrink-0 ${
                      gameServer.lastLatencyMs < 140 ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {gameServer.lastLatencyMs}ms
                  </span>
                )}
              </div>
              {!gameServer.udpGameSafe && (
                <div className="text-[10px] text-amber-300/90 mt-0.5">
                  Внимание: QUIC / Hysteria2 может резать крупные UDP-пакеты — для игр лучше VLESS.
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-slate-400 min-w-0 flex-1">
            <Gamepad2 className="w-4 h-4 text-slate-500 shrink-0" />
            <span>Игровой сервер не выбран — нажмите на джойстик у нужного сервера.</span>
          </div>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          {servers.length > 0 && (
            <select
              value={gameServer?.id ?? ''}
              onChange={(e) => {
                const id = e.target.value
                if (id) void selectServer(id, 'game')
                else void patchConfig({ defaultGameServerId: null })
              }}
              aria-label="Быстрый выбор игрового сервера"
              className="bg-black/65 border border-white/12 rounded-lg px-2 py-1.5 text-[11px] text-slate-200 max-w-[160px] cursor-pointer focus:outline-none"
            >
              <option value="">Не выбран</option>
              {servers.map((srv) => (
                <option key={srv.id} value={srv.id}>
                  {config.serverCustomizations?.[srv.id]?.customName || srv.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('servers')}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-white/8 hover:bg-white/15 border border-white/12 text-white cursor-pointer flex items-center gap-1 transition"
          >
            <span>Серверы</span>
            <ArrowRight className="w-3 h-3" />
          </button>
          {gameServer && (
            <button
              type="button"
              onClick={() => void patchConfig({ defaultGameServerId: null })}
              title="Сбросить выбор игрового сервера"
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer transition"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Auto-switch toggle */}
      <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/8">
        <div className="min-w-0 wdsk-readable">
          <div className="text-xs font-medium text-white">
            Включать игровой сервер автоматически при запуске игры
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
            При запуске любой игры из списка ниже клиент сам подключится к игровому серверу, а после выхода вернёт ваш
            прежний сервер и исходное состояние VPN (вкл/выкл).
          </div>
        </div>
        <div className="shrink-0">
          <TogglePill
            checked={autoSwitchEnabled}
            onChange={(v) => void patchConfig({ autoSwitchGameServer: v })}
          />
        </div>
      </div>

      {/* NVIDIA-style Game Auto-Swap HUD Overlay toggle + animated sub-settings */}
      <div className="rounded-xl bg-white/[0.03] border border-white/8 overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-3 py-2.5">
          <div className="flex items-start gap-2.5 min-w-0 wdsk-readable">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 border"
              style={{
                background: 'rgba(var(--acc-rgb), 0.14)',
                borderColor: 'rgba(var(--acc-rgb), 0.34)',
                color: 'var(--acc)'
              }}
            >
              <Monitor className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-white">HUD-плашка при автосвапе</div>
              <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                Выезжающее уведомление поверх экрана в стиле NVIDIA при входе в игру и возврате на основной сервер.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {hudEnabled && (
              <button
                type="button"
                onClick={() => void window.wdsk.hud.test('enter')}
                title="Показать пример HUD-плашки"
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/8 hover:bg-white/15 border border-white/12 text-white cursor-pointer flex items-center gap-1 transition"
              >
                <Play className="w-3 h-3" />
                <span>Тест</span>
              </button>
            )}
            <TogglePill
              checked={hudEnabled}
              onChange={(v) => patchHud({ enabled: v })}
            />
          </div>
        </div>

        {/* Smoothly revealed nested HUD settings (color sync + screen corner) */}
        <div
          aria-hidden={!hudEnabled}
          inert={!hudEnabled ? true : undefined}
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${
            hudEnabled ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
        >
          <div className="overflow-hidden">
            <div className="px-3 pb-3 pt-2 border-t border-white/8 space-y-2.5 bg-black/15">
              {/* Auto color sync toggle */}
              <div className="flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg bg-white/[0.025] border border-white/6">
                <div className="flex items-start gap-2 min-w-0 wdsk-readable">
                  <Palette className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--acc)' }} />
                  <div className="min-w-0">
                    <div className="text-[11.5px] font-medium text-white">Автосинхрон цвета плашки</div>
                    <div className="text-[10.5px] text-slate-400 mt-0.5 leading-snug">
                      Адаптирует цвет и свечение под текущий Live Ambilight / акцент клиента; если выключено —
                      фирменный фиолетово-синий градиент.
                    </div>
                  </div>
                </div>
                <div className="shrink-0">
                  <TogglePill
                    checked={hudSyncColor}
                    onChange={(v) => patchHud({ syncAccentColor: v })}
                  />
                </div>
              </div>

              {/* Screen corner selector + Exit preview */}
              <div className="px-2.5 py-2 rounded-lg bg-white/[0.025] border border-white/6 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-white wdsk-readable">Угол экрана</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void window.wdsk.hud.test('enter')}
                      className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/6 hover:bg-white/12 border border-white/10 text-slate-200 cursor-pointer transition"
                    >
                      Вход
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.wdsk.hud.test('already-active')}
                      className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/6 hover:bg-white/12 border border-white/10 text-slate-200 cursor-pointer transition"
                    >
                      Актуальный
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.wdsk.hud.test('exit')}
                      className="px-2 py-0.5 rounded-md text-[10.5px] bg-white/6 hover:bg-white/12 border border-white/10 text-slate-200 cursor-pointer transition"
                    >
                      Выход
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {HUD_CORNERS.map((item) => {
                    const active = hudCorner === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => patchHud({ corner: item.id })}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                          active
                            ? 'text-white'
                            : 'bg-black/30 border-white/8 text-slate-300 hover:bg-white/8 hover:text-white'
                        }`}
                        style={
                          active
                            ? {
                                background: 'rgba(var(--acc-rgb), 0.18)',
                                borderColor: 'rgba(var(--acc-rgb), 0.55)',
                                boxShadow: '0 0 12px -4px rgba(var(--acc-rgb), 0.5)'
                              }
                            : undefined
                        }
                      >
                        <span className="relative w-5 h-3.5 rounded-[3px] border border-white/25 bg-black/45 shrink-0">
                          <span
                            className={`absolute w-1.5 h-1 rounded-[1px] ${item.dotClass}`}
                            style={{ backgroundColor: active ? 'var(--acc)' : 'rgba(255,255,255,0.5)' }}
                          />
                        </span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Dedicated Games List Card (separate from regular Apps above) */}
      <div className="p-3 rounded-xl bg-black/25 border border-purple-400/20 space-y-2.5">
        <div className="flex items-center justify-between gap-2 wdsk-readable">
          <div>
            <div className="text-xs font-semibold text-white">Игры для игрового сервера ({gameRules.length})</div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Все игры ниже работают через выделенный игровой сервер и запускают автопереключение.
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={gameExe}
            onChange={(e) => setGameExe(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddGame()
            }}
            placeholder="RocketLeague.exe или Valorant.exe"
            className="flex-1 min-w-[150px] bg-black/45 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none"
          />
          <input
            type="text"
            value={gameDisplay}
            onChange={(e) => setGameDisplay(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddGame()
            }}
            placeholder="Название игры"
            className="w-32 bg-black/45 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void handlePickGameExe()}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1"
          >
            <FolderOpen className="w-3.5 h-3.5" /> .exe
          </button>
          <button
            type="button"
            onClick={() => void handleAddGame()}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-purple-500/80 hover:bg-purple-500 border border-purple-400/60 cursor-pointer flex items-center gap-1 transition"
          >
            <Plus className="w-3.5 h-3.5" /> Добавить
          </button>
        </div>

        <div className="space-y-1.5">
          {gameRules.length === 0 ? (
            <div className="text-xs text-slate-400 py-2 text-center">
              Список игр пуст — добавьте .exe нужной игры выше.
            </div>
          ) : (
            gameRules.map((game) => (
              <div
                key={game.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/35 border border-purple-400/15"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">{game.displayName}</div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">
                    {game.processName} · через игровой сервер
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <RuleProbeButton
                    busy={Boolean(probingGames[game.id])}
                    result={gameProbeResults[game.id]}
                    title={`Проверить доступность ${game.displayName}`}
                    onClick={() => void handleProbeGame(game)}
                  />
                  <span className="text-[10px] px-1.5 py-0.5 rounded-md border font-mono bg-purple-500/20 text-purple-200 border-purple-400/45">
                    GAME VPN
                  </span>
                  <TogglePill
                    checked={game.enabled}
                    onChange={(v) => void handleToggleGame(game.id, v)}
                  />
                  <button
                    type="button"
                    onClick={() => void handleDeleteGame(game.id)}
                    title="Удалить игру"
                    className="text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </GlassCard>
  )
}

// ============================================================================
// SPEEDTEST ATOMIC WIDGETS
// ============================================================================
export const SpeedControlsWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const running = useAppStore((s) => s.speedtestRunning)
  const runSpeedtest = useAppStore((s) => s.runSpeedtest)
  const cancelSpeedtest = useAppStore((s) => s.cancelSpeedtest)
  const [includeUdp, setIncludeUdp] = useState(true)

  return (
    <div className="h-full flex items-center justify-end gap-3">
      <label className="flex items-center gap-2 text-xs text-slate-300 wdsk-readable">
        <span>UDP-тест</span>
        <TogglePill checked={includeUdp} onChange={setIncludeUdp} disabled={running} />
      </label>
      {running ? (
        <button
          type="button"
          onClick={() => void cancelSpeedtest()}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-500/25 border border-rose-400/40 text-rose-200 cursor-pointer flex items-center gap-1.5"
        >
          <Square className="w-3.5 h-3.5" /> Стоп
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void runSpeedtest(includeUdp)}
          className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1.5"
        >
          <Play className="w-3.5 h-3.5" /> {widget.customTitle || 'Запустить тест'}
        </button>
      )}
    </div>
  )
}

export const SpeedResultsWidget: React.FC<{ widget: WidgetInstance }> = () => {
  const speedHistory = useAppStore((s) => s.speedHistory)
  const speedProgress = useAppStore((s) => s.speedProgress)
  const running = useAppStore((s) => s.speedtestRunning)
  const error = useAppStore((s) => s.speedtestError)
  const latest = speedHistory[0] ?? null

  const phaseLabel: Record<string, string> = {
    ping: 'Измеряю пинг...',
    dl: 'Загрузка (4 потока Cloudflare)...',
    ul: 'Выгрузка (3 потока Cloudflare)...',
    udp: 'UDP-тест (40 пакетов, 1150B для RL)...'
  }

  return (
    <div className="h-full flex flex-col gap-2.5">
      {error && <GlassCard className="p-2.5 text-xs text-rose-300 border-rose-400/35">{error}</GlassCard>}
      {running && speedProgress && (
        <GlassCard className="p-3 space-y-1.5">
          <div className="flex justify-between text-xs">
            <span className="text-white font-medium">{phaseLabel[speedProgress.phase]}</span>
            <span className="font-mono accent-text">
              {speedProgress.currentMbps !== undefined ? `${speedProgress.currentMbps} Мбит/с · ` : ''}
              {speedProgress.progressPct}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div className="h-full accent-bg transition-all duration-200" style={{ width: `${speedProgress.progressPct}%` }} />
          </div>
        </GlassCard>
      )}
      <div className="grid grid-cols-3 gap-3 flex-1">
        <GlassCard className="p-3.5 flex flex-col justify-center text-center wdsk-readable">
          <div className="text-xs text-slate-400">Загрузка</div>
          <div className="text-2xl font-extrabold font-mono accent-text mt-1">
            {latest ? latest.downloadMbps.toFixed(1) : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
            {latest ? `Мбит/с · ${(latest.downloadMbps / 8).toFixed(1)} МБ/с` : 'Мбит/с'}
          </div>
        </GlassCard>
        <GlassCard className="p-3.5 flex flex-col justify-center text-center wdsk-readable">
          <div className="text-xs text-slate-400">Выгрузка</div>
          <div className="text-2xl font-extrabold font-mono text-purple-300 mt-1">
            {latest ? latest.uploadMbps.toFixed(1) : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
            {latest ? `Мбит/с · ${(latest.uploadMbps / 8).toFixed(1)} МБ/с` : 'Мбит/с'}
          </div>
        </GlassCard>
        <GlassCard className="p-3.5 flex flex-col justify-center text-center wdsk-readable">
          <div className="text-xs text-slate-400">UDP / Пинг</div>
          <div className="text-2xl font-extrabold font-mono text-emerald-400 mt-1">
            {latest?.udp ? `${latest.udp.avgPingMs} мс` : latest ? `${latest.pingMs} мс` : '—'}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 font-mono truncate">
            {latest?.udp
              ? `Потери ${latest.udp.lossPercent}% · RL: ${latest.udp.largePacketPassed ? 'OK ✓' : 'ДРОП ✗'}`
              : latest
                ? `Джиттер ±${latest.jitterMs} мс`
                : 'нет замеров'}
          </div>
        </GlassCard>
      </div>
    </div>
  )
}

export const SpeedHistoryWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const speedHistory = useAppStore((s) => s.speedHistory)
  const setSpeedHistory = useAppStore((s) => s.setSpeedHistory)

  return (
    <GlassCard className="h-full p-4 flex flex-col gap-2.5">
      <div className="flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-white wdsk-readable">
          {widget.customTitle || 'История и рейтинг замеров'}
        </span>
        {speedHistory.length > 0 && (
          <button
            type="button"
            onClick={async () => {
              await window.wdsk.speedtest.clearHistory()
              setSpeedHistory([])
            }}
            className="text-xs text-slate-400 hover:text-rose-400 cursor-pointer flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" /> Очистить
          </button>
        )}
      </div>
      {speedHistory.length === 0 ? (
        <div className="text-xs text-slate-400 py-4 text-center">
          Запустите тест — результаты и рейтинг сохранятся здесь автоматически.
        </div>
      ) : (
        <div className="overflow-auto flex-1 min-h-0">
          <table className="w-full text-xs text-left min-w-[480px]">
            <thead className="text-slate-400 border-b border-white/10">
              <tr>
                <th className="py-1.5 pr-2">Сервер</th>
                <th className="py-1.5 pr-2">Загрузка</th>
                <th className="py-1.5 pr-2">Выгрузка</th>
                <th className="py-1.5 pr-2">Пинг</th>
                <th className="py-1.5">UDP / RL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 font-mono text-slate-200">
              {speedHistory.slice(0, 15).map((r) => (
                <tr key={r.id}>
                  <td className="py-1.5 pr-2 font-sans">
                    <div className="flex items-center gap-2">
                      <CountryFlagSvg code={r.countryCode} className="w-5 h-3.5 rounded-xs" />
                      <span className="truncate max-w-[160px]">{r.serverName}</span>
                    </div>
                  </td>
                  <td className="py-1.5 pr-2 accent-text">
                    {r.downloadMbps.toFixed(1)} ({(r.downloadMbps / 8).toFixed(1)} МБ/с)
                  </td>
                  <td className="py-1.5 pr-2 text-purple-300">
                    {r.uploadMbps.toFixed(1)} ({(r.uploadMbps / 8).toFixed(1)} МБ/с)
                  </td>
                  <td className="py-1.5 pr-2">{r.pingMs} мс</td>
                  <td className="py-1.5">
                    {r.udp ? (
                      <span className={r.udp.largePacketPassed ? 'text-emerald-400' : 'text-rose-400'}>
                        {r.udp.lossPercent}% · {r.udp.largePacketPassed ? 'RL OK' : 'RL DROP'}
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </GlassCard>
  )
}

// ============================================================================
// EXTRAS ATOMIC WIDGETS
// ============================================================================
export const ExtrasZapretCardWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const zapretHealth = useAppStore((s) => s.zapretHealth)
  const zapretLogs = useAppStore((s) => s.zapretLogs)
  const zapretDoctorProgress = useAppStore((s) => s.zapretDoctorProgress)
  const setZapretHealth = useAppStore((s) => s.setZapretHealth)
  const clearZapretLogs = useAppStore((s) => s.clearZapretLogs)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)

  const [checkingHealth, setCheckingHealth] = useState(false)
  const [doctorRunning, setDoctorRunning] = useState(false)
  const [togglingService, setTogglingService] = useState(false)
  const [svcState, setSvcState] = useState<{ installed: boolean; running: boolean } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void window.wdsk.extras.getZapretServiceStatus().then((st) => {
      if (active) setSvcState({ installed: st.installed, running: st.running })
    })
    return () => {
      active = false
    }
  }, [])

  const handleToggleService = async (): Promise<void> => {
    if (togglingService || doctorRunning) return
    setTogglingService(true)
    try {
      const res = await window.wdsk.extras.toggleZapretService()
      setSvcState({ installed: res.installed, running: res.running })
      if (res.error) {
        showNotice('Ошибка службы Zapret', res.error, 'warning')
      } else {
        showNotice(
          res.running ? 'Zapret включён' : 'Zapret отключён',
          res.running
            ? 'Служба обхода DPI запущена и работает в фоне.'
            : 'Служба Zapret остановлена. Нажмите снова, чтобы включить обратно.',
          'info'
        )
      }
    } finally {
      setTogglingService(false)
    }
  }

  const handleZapretDir = async (mode: 'auto' | 'pick'): Promise<void> => {
    const res = await window.wdsk.extras.detectOrPickZapretDir(mode)
    if (res.rootDir && res.userListPath) {
      await patchConfig({ zapret: { rootDir: res.rootDir, userListPath: res.userListPath } })
      showNotice('Папка Zapret обновлена', res.rootDir, 'info')
    } else if (mode === 'auto') {
      showNotice(
        'Папка Zapret не найдена автоматически',
        'Укажите папку с файлами general*.bat вручную кнопкой «Папка...».',
        'warning'
      )
    }
  }

  return (
    <GlassCard className="h-full p-4 flex flex-col gap-3 border-emerald-400/20 overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-white flex items-center gap-2 wdsk-readable">
            <Stethoscope className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="truncate">{widget.customTitle || 'Доктор / Автоподбор Zapret'}</span>
            {svcState && (
              <span
                className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md border shrink-0 ${
                  !svcState.installed
                    ? 'bg-slate-500/20 border-slate-400/30 text-slate-300'
                    : svcState.running
                      ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                      : 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                }`}
              >
                {!svcState.installed ? 'НЕТ СЛУЖБЫ' : svcState.running ? 'ВКЛ' : 'ВЫКЛ'}
              </span>
            )}
          </div>
          <div className="text-xs text-slate-400 mt-0.5 truncate">
            Активная: <span className="font-mono text-emerald-300">{config.zapret.activeStrategyFile ?? 'служба zapret'}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={togglingService || doctorRunning || (svcState !== null && !svcState.installed)}
            onClick={() => void handleToggleService()}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer flex items-center gap-1.5 transition disabled:opacity-40 ${
              svcState?.running
                ? 'bg-rose-500/18 hover:bg-rose-500/28 border-rose-400/40 text-rose-200'
                : 'bg-emerald-500/18 hover:bg-emerald-500/28 border-emerald-400/40 text-emerald-200'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            {togglingService ? '...' : svcState?.running ? 'Отключить Zapret' : 'Включить Zapret'}
          </button>
          <button
            type="button"
            disabled={checkingHealth || doctorRunning}
            onClick={async () => {
              setCheckingHealth(true)
              try {
                setZapretHealth(await window.wdsk.extras.checkZapretHealth())
              } finally {
                setCheckingHealth(false)
              }
            }}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer disabled:opacity-40"
          >
            {checkingHealth ? 'Проверяю...' : 'Проверить'}
          </button>
          {doctorRunning ? (
            <button
              type="button"
              onClick={() => void window.wdsk.extras.cancelZapretDoctor()}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-500/25 border border-rose-400/40 text-rose-200 cursor-pointer flex items-center gap-1"
            >
              <Square className="w-3.5 h-3.5" /> Отмена + Откат
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                setDoctorRunning(true)
                clearZapretLogs()
                try {
                  await window.wdsk.extras.runZapretDoctor(true)
                  setZapretHealth(await window.wdsk.extras.checkZapretHealth())
                  const st = await window.wdsk.extras.getZapretServiceStatus()
                  setSvcState({ installed: st.installed, running: st.running })
                } finally {
                  setDoctorRunning(false)
                }
              }}
              className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer"
            >
              Подобрать лучшую
            </button>
          )}
          <button
            type="button"
            disabled={doctorRunning}
            onClick={async () => {
              const ok = await window.wdsk.extras.rollbackZapret()
              setMsg(ok ? 'Служба zapret восстановлена из бэкапа.' : 'Бэкап не найден.')
              setTimeout(() => setMsg(null), 3500)
            }}
            title="Откатить службу zapret"
            className="p-1.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-slate-300 cursor-pointer disabled:opacity-40"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Zapret Root Path Auto-detect / Manual Picker */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-black/30 border border-white/8 text-[11px]">
        <div className="min-w-0 flex-1 text-slate-400 truncate font-mono" title={config.zapret.rootDir}>
          Папка: <span className="text-slate-200">{config.zapret.rootDir}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleZapretDir('auto')}
            className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
          >
            <Search className="w-3 h-3 accent-text" /> Автопоиск
          </button>
          <button
            type="button"
            onClick={() => void handleZapretDir('pick')}
            className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-slate-200 cursor-pointer flex items-center gap-1"
          >
            <FolderOpen className="w-3 h-3" /> Папка...
          </button>
        </div>
      </div>

      {msg && <div className="text-xs text-emerald-300">{msg}</div>}

      {zapretHealth && (
        <div className="flex flex-wrap gap-2 text-xs font-mono">
          <span className={`px-2 py-0.5 rounded-lg border ${zapretHealth.youtubeOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
            YouTube: {zapretHealth.youtubeOk ? 'OK' : 'FAIL'}
          </span>
          <span className={`px-2 py-0.5 rounded-lg border ${zapretHealth.discordVoiceOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
            Discord: {zapretHealth.discordVoiceOk ? 'OK' : 'FAIL'}
          </span>
          <span className={`px-2 py-0.5 rounded-lg border ${zapretHealth.robloxUdpOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
            Roblox: {zapretHealth.robloxUdpOk ? 'OK' : 'FAIL'}
          </span>
          <span className={`px-2 py-0.5 rounded-lg border ${zapretHealth.codeMlAiOk ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300' : 'bg-rose-500/15 border-rose-400/35 text-rose-300'}`}>
            code.ml.ai: {zapretHealth.codeMlAiOk ? 'OK' : 'FAIL'}
          </span>
        </div>
      )}

      {zapretDoctorProgress !== null && (
        <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden shrink-0">
          <div className="h-full accent-bg transition-all" style={{ width: `${zapretDoctorProgress}%` }} />
        </div>
      )}

      {zapretLogs.length > 0 && (
        <div className="rounded-xl bg-black/55 border border-white/10 p-2.5 font-mono text-[11px] text-slate-300 max-h-28 overflow-y-auto space-y-0.5">
          {zapretLogs.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}
    </GlassCard>
  )
}

export const ExtrasGuardCardWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)
  const [guardMsg, setGuardMsg] = useState<string | null>(null)
  const [panicBusy, setPanicBusy] = useState(false)

  const handlePanic = async (): Promise<void> => {
    if (panicBusy) return
    setPanicBusy(true)
    try {
      const r = await window.wdsk.extras.panicResetNetwork()
      const zapPart =
        r.zapretRestarted === null ? '' : ` · Zapret: ${r.zapretRestarted ? 'OK' : 'err'}`
      const msg = `Прокси: ${r.winInetClean && r.envClean ? 'OK' : 'err'} · DNS: ${r.dnsFlushed ? 'OK' : 'err'}${zapPart}`
      setGuardMsg(msg)
      showNotice('Аварийный сброс сети выполнен', msg, r.errors.length > 0 ? 'warning' : 'info')
      setTimeout(() => setGuardMsg(null), 4500)
    } finally {
      setPanicBusy(false)
    }
  }

  return (
    <GlassCard className="h-full p-4 space-y-2.5 flex flex-col justify-center">
      <div className="text-xs font-semibold text-white flex items-center gap-1.5 wdsk-readable">
        <ShieldCheck className="w-4 h-4 accent-text" />
        {widget.customTitle || 'Встроенный NetworkGuard'}
      </div>
      <div className="text-xs text-slate-400">
        Держит <span className="font-mono text-slate-200">ProxyEnable=0</span> и чистит глобальный{' '}
        <span className="font-mono text-slate-200">HTTP_PROXY</span> для VALORANT, THE FINALS, Roblox и Discord.
      </div>
      <div className="flex items-center gap-2">
        <select
          value={config.network.guardMode}
          onChange={(e) => void patchConfig({ network: { guardMode: e.target.value as GuardMode } })}
          className="flex-1 bg-black/65 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white"
        >
          <option value="takeover">Полная замена (takeover)</option>
          <option value="coexist">Сосуществование (coexist)</option>
          <option value="disabled">Выключен</option>
        </select>
        <button
          type="button"
          onClick={async () => {
            const res = await window.wdsk.extras.enforceWinGuardNow()
            setGuardMsg(`WinINet: ${res.winInetClean ? 'чист' : 'err'} · Env: ${res.envClean ? 'чист' : 'err'}`)
            setTimeout(() => setGuardMsg(null), 3500)
          }}
          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer"
        >
          Очистить сейчас
        </button>
      </div>
      {guardMsg && <div className="text-[11px] text-emerald-300">{guardMsg}</div>}
      <div className="flex items-center justify-between text-xs text-slate-300 pt-0.5">
        <span>Политики Chrome (QuicAllowed=0)</span>
        <TogglePill
          checked={config.network.syncChromePolicies}
          onChange={(v) => void patchConfig({ network: { syncChromePolicies: v } })}
        />
      </div>
      <button
        type="button"
        disabled={panicBusy}
        onClick={() => void handlePanic()}
        className="w-full py-1.5 rounded-lg text-xs font-semibold bg-rose-500/18 hover:bg-rose-500/28 border border-rose-400/40 text-rose-100 cursor-pointer flex items-center justify-center gap-1.5 transition disabled:opacity-50"
      >
        <Siren className="w-3.5 h-3.5 text-rose-300" />
        {panicBusy ? 'Сбрасываю сеть...' : 'Аварийный сброс сети (Panic Fix)'}
      </button>
    </GlassCard>
  )
}

export const ExtrasRlCardWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const config = useAppStore((s) => s.config)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const [aiMsg, setAiMsg] = useState<string | null>(null)

  return (
    <GlassCard className="h-full p-4 space-y-2.5 flex flex-col justify-center">
      <div className="text-xs font-semibold text-white flex items-center gap-1.5 wdsk-readable">
        <Rocket className="w-4 h-4 accent-text" />
        {widget.customTitle || 'Изолированный запуск ИИ-приложений'}
      </div>
      <div className="flex flex-wrap gap-2">
        {(['antigravity', 'claude', 'gemini'] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={async () => {
              const res = await window.wdsk.extras.launchAiApp(id)
              setAiMsg(res.ok ? `Запущено: ${id}` : `Ошибка ${id}: ${res.error}`)
              setTimeout(() => setAiMsg(null), 3500)
            }}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white capitalize cursor-pointer"
          >
            ▶ {id}
          </button>
        ))}
      </div>
      {aiMsg && <div className="text-xs accent-text">{aiMsg}</div>}
      <div className="flex items-center justify-between text-xs text-slate-300">
        <span>Автозапуск Happ в трей в режиме Моста</span>
        <TogglePill
          checked={config.network.happAutoStartMinimized}
          onChange={(v) => void patchConfig({ network: { happAutoStartMinimized: v } })}
        />
      </div>
    </GlassCard>
  )
}
