import { create } from 'zustand'
import type { AppConfig, CoreMode, RoutingMode } from '../../shared/types/config'
import type { ServerGroup, ServerGroupIcon, ServerNode } from '../../shared/types/server'
import type {
  EditableTabId,
  InspectorTarget,
  LayoutProfile,
  LayoutStateConfig,
  ServerCustomization,
  SidebarLayoutConfig,
  WidgetInstance
} from '../../shared/types/layout'
import type { CoreStatus, IpGeoInfo, SpeedtestResult, ZapretProbeStatus } from '../../shared/types/telemetry'
import type { DeepPartial, StartupDiagnosticsReport, UpdateState } from '../../shared/types/ipc'
import { DEFAULT_CONFIG } from '../../shared/constants'
import {
  BUILTIN_LAYOUT_PROFILES,
  buildDeleteLayoutProfileUpdate,
  buildResetTabState,
  buildSavedLayoutProfileUpdate,
  buildSwitchLayoutProfileUpdate,
  migrateLayoutConfig,
  REF_VIEWPORT_H,
  REF_VIEWPORT_W,
  round5
} from '../../shared/layoutPresets'
import { computeSaveConfigSummary } from '../../shared/saveConfigSummary'
import { syncActiveTabToTauri } from '../api/tauriBridge'

const SUB_GROUP_PALETTE = [
  '#a855f7',
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#6366f1'
]

/**
 * Computes the base `ny` for a new `server-group` board stacked directly below existing
 * server boards using their COLLAPSED height (40px + 12px gap).
 * `autoLayoutSolver` dynamically pushes lower boards down when upper boards are expanded,
 * and snaps them cleanly back to `ny` (12px below) when upper boards collapse.
 */
function computeStackedServerBoardNy(widgets: WidgetInstance[]): number {
  const collapsedNh = round5(40 / REF_VIEWPORT_H)
  const maxBottom = widgets.reduce((m, w) => {
    const baseNh =
      w.type === 'server-group' || w.type === 'servers-list' ? collapsedNh : w.nh
    return Math.max(m, w.ny + baseNh)
  }, 0)
  return round5(maxBottom > 0 ? maxBottom + 12 / REF_VIEWPORT_H : 186 / REF_VIEWPORT_H)
}

function buildSubscriptionGroupsAndLayoutSync(
  cfg: AppConfig,
  servers: ServerNode[]
): { serverGroups?: ServerGroup[]; layout?: LayoutStateConfig } | null {
  const nextGroups: ServerGroup[] = cfg.serverGroups.map((g) => ({
    ...g,
    serverIds: [...g.serverIds]
  }))
  const alreadyGrouped = new Set<string>(nextGroups.flatMap((g) => g.serverIds))
  let groupsChanged = false

  for (const sub of cfg.subscriptions) {
    if (!sub.id || sub.url.startsWith('manual://')) continue
    const ungroupedSubIds = servers
      .filter((s) => s.subscriptionId === sub.id && !alreadyGrouped.has(s.id))
      .map((s) => s.id)
    if (ungroupedSubIds.length === 0) continue

    const existing = nextGroups.find((g) => g.subscriptionId === sub.id)
    if (existing) {
      existing.serverIds.push(...ungroupedSubIds)
      for (const id of ungroupedSubIds) alreadyGrouped.add(id)
      groupsChanged = true
    } else {
      const maxOrder = nextGroups.reduce((m, g) => Math.max(m, g.order), -1)
      nextGroups.push({
        id: `grp-sub-${sub.id}`,
        subscriptionId: sub.id,
        name: (sub.name || 'Подписка').trim().slice(0, 80) || 'Подписка',
        color: SUB_GROUP_PALETTE[nextGroups.length % SUB_GROUP_PALETTE.length],
        icon: 'globe',
        collapsed: false,
        serverIds: ungroupedSubIds,
        order: maxOrder + 1
      })
      for (const id of ungroupedSubIds) alreadyGrouped.add(id)
      groupsChanged = true
    }
  }

  const validGroupIds = new Set(nextGroups.map((g) => g.id))
  const subGroupsWithServers = nextGroups.filter(
    (g) => Boolean(g.subscriptionId) && g.serverIds.length > 0
  )

  const activeProfile = getActiveProfile(cfg)
  let layoutChanged = false
  const nextProfiles = cfg.layout.profiles.map((p) => {
    const nextP = structuredClone(p)
    const tab = nextP.tabs.servers

    // Remove orphaned auto-created subscription group boards when their subscription was deleted
    const beforeLen = tab.widgets.length
    tab.widgets = tab.widgets.filter(
      (w) =>
        !(
          w.type === 'server-group' &&
          typeof w.props?.groupId === 'string' &&
          w.props.groupId.startsWith('grp-sub-') &&
          !validGroupIds.has(w.props.groupId)
        )
    )
    if (tab.widgets.length !== beforeLen) {
      layoutChanged = true
    }

    if (p.id !== activeProfile.id) return nextP

    // Repair any previously spawned auto-subscription boards that got large `ny` gaps
    // from the old expanded-height placement so they snap cleanly when upper groups collapse.
    const sortedByY = [...tab.widgets].sort((a, b) => a.ny - b.ny)
    const placedSoFar: WidgetInstance[] = []
    for (const w of sortedByY) {
      if (
        w.type === 'server-group' &&
        w.id.startsWith('w-grp-grp-sub-') &&
        !w.hasCustomSize
      ) {
        const expectedNy = computeStackedServerBoardNy(placedSoFar)
        if (w.ny - expectedNy > 0.08) {
          w.ny = expectedNy
          layoutChanged = true
        }
      }
      placedSoFar.push(w)
    }

    for (const grp of subGroupsWithServers) {
      if (tab.widgets.some((w) => w.type === 'server-group' && w.props?.groupId === grp.id)) {
        continue
      }
      const maxZ = tab.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const ny = computeStackedServerBoardNy(tab.widgets)
      tab.widgets.push({
        id: `w-grp-${grp.id}`,
        type: 'server-group',
        nx: 0,
        ny,
        nw: round5(864 / REF_VIEWPORT_W),
        nh: round5(190 / REF_VIEWPORT_H),
        zIndex: maxZ + 1,
        hasCustomSize: false,
        props: { groupId: grp.id }
      })
      layoutChanged = true
    }

    return nextP
  })

  if (!groupsChanged && !layoutChanged) return null
  return {
    ...(groupsChanged ? { serverGroups: nextGroups } : {}),
    ...(layoutChanged ? { layout: { ...cfg.layout, profiles: nextProfiles } } : {})
  }
}

const VALID_NAV_TABS: ReadonlySet<string> = new Set([
  'dashboard',
  'servers',
  'rules',
  'speed',
  'extras',
  'settings'
])

function resolveInitialNavTab(): NavTab {
  if (typeof window === 'undefined') return 'dashboard'
  const raw = new URLSearchParams(window.location.search).get('tab')
  return raw && VALID_NAV_TABS.has(raw) ? (raw as NavTab) : 'dashboard'
}

export type NavTab = 'dashboard' | 'servers' | 'rules' | 'speed' | 'extras' | 'settings'

export interface ServerToastPayload {
  id: number
  name: string
  countryCode: string
  role: 'main' | 'game'
}

export interface NoticeToastOptions {
  actionLabel?: string
  onActionKind?: 'open-update-modal'
  durationMs?: number
}

export interface NoticeToastPayload {
  id: number
  title: string
  message: string
  tone: 'warning' | 'info' | 'update'
  actionLabel?: string
  onActionKind?: 'open-update-modal'
  durationMs?: number
}

function normalizeConfig(raw: AppConfig): AppConfig {
  const { layout } = migrateLayoutConfig(raw.layout)
  return {
    ...raw,
    uiScale: typeof raw.uiScale === 'number' && raw.uiScale >= 0.75 && raw.uiScale <= 1.3 ? raw.uiScale : 1,
    layout,
    serverGroups: Array.isArray(raw.serverGroups) ? raw.serverGroups : [],
    serverCustomizations: raw.serverCustomizations && typeof raw.serverCustomizations === 'object' ? raw.serverCustomizations : {}
  }
}

export function getActiveProfile(config: AppConfig): LayoutProfile {
  const profiles = config.layout?.profiles ?? BUILTIN_LAYOUT_PROFILES
  return (
    profiles.find((p) => p.id === config.layout?.activeProfileId) ??
    profiles[0] ??
    BUILTIN_LAYOUT_PROFILES[0]
  )
}

interface AppState {
  ready: boolean
  activeTab: NavTab
  config: AppConfig
  servers: ServerNode[]
  coreStatus: CoreStatus
  exitIp: IpGeoInfo | null
  speedHistory: SpeedtestResult[]
  speedtestRunning: boolean
  speedtestError: string | null
  speedProgress: { phase: 'ping' | 'dl' | 'ul' | 'udp'; currentMbps?: number; progressPct: number } | null
  serverTestProgress: { done: number; total: number } | null
  zapretHealth: ZapretProbeStatus | null
  zapretLogs: string[]
  zapretDoctorProgress: number | null
  activeGameBanner: string | null
  layoutEditMode: boolean
  layoutEditSnapshot: LayoutStateConfig | null
  layoutEditDirty: boolean
  selectedWidgetId: string | null
  inspectorTarget: InspectorTarget | null
  subUrlDraft: string
  subUrlBusy: boolean
  subUrlError: string | null
  globalJsonModalOpen: boolean
  saveConfigModalOpen: boolean
  onboardingOpen: boolean
  updateState: UpdateState | null
  updateModalOpen: boolean
  diagnostics: StartupDiagnosticsReport | null
  serverToast: ServerToastPayload | null
  noticeToast: NoticeToastPayload | null

  setActiveTab: (tab: NavTab) => void
  setOnboardingOpen: (open: boolean) => void
  setUpdateModalOpen: (open: boolean) => void
  checkForUpdates: (manual?: boolean) => Promise<UpdateState>
  refreshDiagnostics: () => Promise<void>
  showNotice: (
    title: string,
    message: string,
    tone?: 'warning' | 'info' | 'update',
    opts?: NoticeToastOptions
  ) => void
  clearNotice: () => void
  init: () => Promise<void>
  patchConfig: (partial: DeepPartial<AppConfig>) => Promise<void>
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  setMode: (mode: CoreMode) => Promise<void>
  setRoutingMode: (mode: RoutingMode) => Promise<void>
  selectServer: (serverId: string, role: 'main' | 'game') => Promise<void>
  refreshSubscriptions: (id?: string) => Promise<void>
  addSubscription: (url: string, customName?: string) => Promise<void>
  upsertJsonServer: (payload: { id?: string; name?: string; rawJson: string }) => Promise<void>
  deleteServer: (id: string) => Promise<void>
  removeSubscription: (id: string) => Promise<void>
  autoTestAllServers: () => Promise<void>
  runSpeedtest: (includeUdp: boolean) => Promise<void>
  cancelSpeedtest: () => Promise<void>
  setSpeedHistory: (h: SpeedtestResult[]) => void
  setZapretHealth: (h: ZapretProbeStatus | null) => void
  clearZapretLogs: () => void

  // Subscription draft & global JSON modal (shared by exploded widgets)
  setSubUrlDraft: (v: string) => void
  submitSubUrl: () => Promise<void>
  openGlobalJsonModal: () => void
  closeGlobalJsonModal: () => void
  openSaveConfigModal: () => void
  closeSaveConfigModal: () => void

  // Inspector Popover
  openInspector: (target: InspectorTarget) => void
  closeInspector: () => void

  // Layout Studio actions
  enterLayoutEditMode: (tab?: EditableTabId) => void
  exitLayoutEditMode: () => void
  cancelLayoutEditMode: () => Promise<void>
  setSelectedWidgetId: (id: string | null) => void
  updateActiveProfile: (updater: (profile: LayoutProfile) => LayoutProfile) => Promise<void>
  updateTabWidgets: (tabId: EditableTabId, widgets: WidgetInstance[], mode?: 'flow' | 'freeform') => Promise<void>
  updateWidget: (tabId: EditableTabId, widgetId: string, patch: Partial<WidgetInstance>) => Promise<void>
  deleteWidget: (tabId: EditableTabId, widgetId: string) => Promise<void>
  explodeWidget: (tabId: EditableTabId, widgetId: string) => Promise<void>
  updateSidebarLayout: (patch: Partial<SidebarLayoutConfig>) => Promise<void>
  saveLayoutAsProfile: (name: string) => Promise<void>
  switchLayoutProfile: (id: string) => Promise<void>
  deleteLayoutProfile: (id: string) => Promise<void>
  resetTabLayout: (tabId: EditableTabId) => Promise<void>

  // Server Customizations & Pinning
  updateServerCustomization: (serverId: string, patch: Partial<ServerCustomization> | null) => Promise<void>
  pinServerPillToDashboard: (serverId: string) => Promise<void>
  toggleUngroupedCollapsed: () => Promise<void>

  // Server Groups actions
  createServerGroup: (data: { name: string; color: string; icon: ServerGroupIcon; serverIds: string[] }) => Promise<void>
  updateServerGroup: (id: string, patch: Partial<Omit<ServerGroup, 'id'>>) => Promise<void>
  deleteServerGroup: (id: string) => Promise<void>
  moveServerToGroup: (serverId: string, targetGroupId: string | null) => Promise<void>
}

let appStoreListenersAttached = false

export const useAppStore = create<AppState>((set, get) => ({
  ready: false,
  activeTab: resolveInitialNavTab(),
  config: DEFAULT_CONFIG,
  servers: [],
  coreStatus: {
    state: 'disconnected',
    mode: 'core',
    tunActive: false,
    happAlive: false,
    mixedPort: 12080,
    clashApiPort: 19090,
    activeMainServerId: null,
    activeGameServerId: null,
    startedAt: null
  },
  exitIp: null,
  speedHistory: [],
  speedtestRunning: false,
  speedtestError: null,
  speedProgress: null,
  serverTestProgress: null,
  zapretHealth: null,
  zapretLogs: [],
  zapretDoctorProgress: null,
  activeGameBanner: null,
  layoutEditMode: false,
  layoutEditSnapshot: null,
  layoutEditDirty: false,
  selectedWidgetId: null,
  inspectorTarget: null,
  subUrlDraft: '',
  subUrlBusy: false,
  subUrlError: null,
  globalJsonModalOpen: false,
  saveConfigModalOpen: false,
  onboardingOpen: false,
  updateState: null,
  updateModalOpen: false,
  diagnostics: null,
  serverToast: null,
  noticeToast: null,

  setActiveTab: (tab) => {
    syncActiveTabToTauri(tab)
    set({ activeTab: tab, selectedWidgetId: null, inspectorTarget: null })
  },
  setOnboardingOpen: (open) => set({ onboardingOpen: open }),
  setUpdateModalOpen: (open) =>
    set((s) => ({
      updateModalOpen: open,
      ...(open && s.noticeToast?.tone === 'update' ? { noticeToast: null } : {})
    })),
  checkForUpdates: async (manual = true) => {
    const st = await window.wdsk.updater.check(manual)
    set({ updateState: st })
    return st
  },
  refreshDiagnostics: async () => {
    const report = await window.wdsk.diagnostics.runCheck()
    set({ diagnostics: report })
  },
  showNotice: (title, message, tone = 'warning', opts) =>
    set({
      noticeToast: {
        id: Date.now() + Math.random(),
        title,
        message,
        tone,
        ...(opts?.actionLabel ? { actionLabel: opts.actionLabel } : {}),
        ...(opts?.onActionKind ? { onActionKind: opts.onActionKind } : {}),
        ...(opts?.durationMs ? { durationMs: opts.durationMs } : {})
      }
    }),
  clearNotice: () => set({ noticeToast: null }),

  init: async () => {
    const [rawConfig, servers, coreStatus, speedHistory] = await Promise.all([
      window.wdsk.config.get(),
      window.wdsk.servers.list(),
      window.wdsk.core.getStatus(),
      window.wdsk.speedtest.getHistory()
    ])
    const config = normalizeConfig(rawConfig)
    const shouldShowOnboarding = config.onboardingCompleted === false
    set({
      ready: true,
      config,
      servers,
      coreStatus,
      speedHistory,
      onboardingOpen: shouldShowOnboarding
    })

    const initialSync = buildSubscriptionGroupsAndLayoutSync(config, servers)
    if (initialSync) {
      void get().patchConfig(initialSync)
    }

    void window.wdsk.diagnostics
      .getReport()
      .then((report) => set({ diagnostics: report }))
      .catch(() => undefined)

    void window.wdsk.updater
      .getState()
      .then((st) => set({ updateState: st }))
      .catch(() => undefined)

    if (!appStoreListenersAttached) {
      appStoreListenersAttached = true
      window.wdsk.onEvent('core:state', (st) =>
        set((s) => ({
          coreStatus: st,
          exitIp:
            st.state === 'disconnected' || st.state === 'connecting' || st.state === 'reloading'
              ? null
              : s.exitIp
        }))
      )
      window.wdsk.onEvent('telemetry:ip', (ip) => set({ exitIp: ip }))
      window.wdsk.onEvent('config:updated', (nextRawCfg) => {
        const normalized = normalizeConfig(nextRawCfg)
        set({ config: normalized })
        const syncPatch = buildSubscriptionGroupsAndLayoutSync(normalized, get().servers)
        if (syncPatch) {
          void get().patchConfig(syncPatch)
        }
      })
      window.wdsk.onEvent('servers:updated', (nextServers) => {
        set({ servers: nextServers })
      })
      window.wdsk.onEvent('ui:navigate', (tab) => {
        set({ activeTab: tab, selectedWidgetId: null, inspectorTarget: null })
      })
      window.wdsk.onEvent('app:notice', (notice) => {
        const tone = notice.level === 'warn' || notice.level === 'error' ? 'warning' : 'info'
        get().showNotice(notice.title, notice.message, tone)
      })
      window.wdsk.onEvent('diagnostics:updated', (report) => {
        set({ diagnostics: report })
      })
      window.wdsk.onEvent('updater:state', (st) => {
        set({ updateState: st })
      })
      window.wdsk.onEvent('server:testProgress', (p) => {
        set((s) => ({
          serverTestProgress: p.done >= p.total ? null : { done: p.done, total: p.total },
          servers: s.servers.map((srv) =>
            srv.id === p.serverId ? { ...srv, lastLatencyMs: p.latencyMs } : srv
          )
        }))
      })
      window.wdsk.onEvent('speedtest:progress', (p) => {
        set({ speedProgress: p })
      })
      window.wdsk.onEvent('zapret:doctorLog', (ev) => {
        set((s) => ({
          zapretLogs: [...s.zapretLogs.slice(-80), ev.line],
          zapretDoctorProgress: ev.progressPct >= 100 ? null : ev.progressPct
        }))
      })
      window.wdsk.onEvent('process:gameDetected', (ev) => {
        set({ activeGameBanner: ev.active ? ev.processName : null })
      })
    }

    if (servers.length === 0 && config.subscriptions.length > 0) {
      void get().refreshSubscriptions()
    }
  },

  patchConfig: async (partial) => {
    const next = normalizeConfig(await window.wdsk.config.patch(partial))
    set({ config: next })
  },

  connect: async () => {
    const st = await window.wdsk.core.connect()
    set({ coreStatus: st })
  },

  disconnect: async () => {
    const st = await window.wdsk.core.disconnect()
    set({ coreStatus: st, exitIp: null })
  },

  setMode: async (mode) => {
    const st = await window.wdsk.core.setMode(mode)
    const config = normalizeConfig(await window.wdsk.config.get())
    set({ coreStatus: st, config })
  },

  setRoutingMode: async (mode) => {
    const labels: Record<RoutingMode, { title: string; desc: string }> = {
      hybrid: {
        title: 'Режим: Гибрид (PAC + Zapret)',
        desc: 'Через VPN идут только выбранные сайты и игры — Discord, YouTube и Zapret работают напрямую.'
      },
      'system-proxy': {
        title: 'Режим: Системный прокси',
        desc: 'Все браузеры идут через VPN, кроме сайтов из списка «Напрямую / Zapret».'
      },
      tun: {
        title: 'Режим: Весь ПК (TUN)',
        desc: 'Весь компьютер и игры идут через VPN, кроме исключений «Напрямую / Zapret».'
      }
    }
    // Optimistic update so the pill reacts instantly
    set((s) => ({
      config: {
        ...s.config,
        network: {
          ...s.config.network,
          routingMode: mode,
          tunEnabled: mode === 'tun'
        }
      }
    }))
    const st = await window.wdsk.core.setRoutingMode(mode)
    const config = normalizeConfig(await window.wdsk.config.get())
    set({ coreStatus: st, config })
    get().showNotice(labels[mode].title, labels[mode].desc, 'info')
  },

  selectServer: async (serverId, role) => {
    const srv = get().servers.find((s) => s.id === serverId)
    if (srv) {
      const displayName = get().config.serverCustomizations?.[serverId]?.customName || srv.name
      set({
        serverToast: {
          id: Date.now() + Math.random(),
          name: displayName,
          countryCode: srv.countryCode,
          role
        }
      })
    }
    const st = await window.wdsk.core.selectServer(serverId, role)
    const config = normalizeConfig(await window.wdsk.config.get())
    set({ coreStatus: st, config })
  },

  refreshSubscriptions: async (id) => {
    const servers = await window.wdsk.servers.refreshSubscriptions(id)
    const config = normalizeConfig(await window.wdsk.config.get())
    set({ servers, config })
    const syncPatch = buildSubscriptionGroupsAndLayoutSync(config, servers)
    if (syncPatch) {
      await get().patchConfig(syncPatch)
    }
  },

  addSubscription: async (url, customName) => {
    const normUrl = (u: string): string =>
      u.trim().replace(/^happ:\/\/add\//i, '').replace(/\/+$/, '').toLowerCase()
    const existingSub = get().config.subscriptions.find((s) => normUrl(s.url) === normUrl(url))
    if (existingSub) {
      get().showNotice(
        'Подписка уже добавлена',
        `Ссылка уже есть в списке под названием «${existingSub.name}».`,
        'warning'
      )
      return
    }
    const added = await window.wdsk.servers.addSubscription(url, customName)
    const [config, servers] = await Promise.all([
      window.wdsk.config.get(),
      window.wdsk.servers.list()
    ])
    const normalized = normalizeConfig(config)
    set({ config: normalized, servers })
    const syncPatch = buildSubscriptionGroupsAndLayoutSync(normalized, servers)
    if (syncPatch) {
      await get().patchConfig({
        ...syncPatch,
        ...(normalized.ungroupedServersCollapsed ? { ungroupedServersCollapsed: false } : {})
      })
    } else if (normalized.ungroupedServersCollapsed) {
      await get().patchConfig({ ungroupedServersCollapsed: false })
    }
    const metaName = added?.meta?.name?.trim() || customName?.trim() || 'Подписка'
    const addedCount = added?.servers?.length ?? 0
    const isManual = Boolean(added?.meta?.url?.startsWith('manual://'))
    if (isManual) {
      const srvLabel = added?.servers?.[0]?.name || metaName
      get().showNotice(
        addedCount > 1 ? `Добавлено серверов: ${addedCount}` : `Сервер «${srvLabel}» добавлен`,
        'Готов к подключению во вкладке «Серверы».',
        'info'
      )
    } else {
      get().showNotice(
        `Подписка «${metaName}» добавлена`,
        addedCount > 0 ? `Загружено серверов: ${addedCount}.` : 'Список серверов обновлён.',
        'info'
      )
    }
  },

  upsertJsonServer: async (payload) => {
    if (!payload.id) {
      const canonicalize = (str: string | undefined): string => {
        if (!str) return ''
        try {
          return JSON.stringify(JSON.parse(str))
        } catch {
          return str.trim()
        }
      }
      const targetCanon = canonicalize(payload.rawJson)
      const dup = get().servers.find((s) => s.rawJson && canonicalize(s.rawJson) === targetCanon)
      if (dup) {
        get().showNotice(
          'JSON-сервер уже добавлен',
          `Этот конфиг уже есть в списке серверов («${dup.name}»).`,
          'warning'
        )
        return
      }
    }
    try {
      const servers = await window.wdsk.servers.upsertJsonServer(payload)
      const config = normalizeConfig(await window.wdsk.config.get())
      set({ config, servers })
      if (!payload.id && config.ungroupedServersCollapsed) {
        await get().patchConfig({ ungroupedServersCollapsed: false })
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (/уже добавлен/i.test(msg)) {
        get().showNotice('JSON-сервер уже добавлен', msg, 'warning')
        return
      }
      throw e
    }
  },

  deleteServer: async (id) => {
    const servers = await window.wdsk.servers.deleteServer(id)
    const config = normalizeConfig(await window.wdsk.config.get())
    set({ config, servers })
  },

  removeSubscription: async (id) => {
    await window.wdsk.servers.removeSubscription(id)
    const [config, servers] = await Promise.all([
      window.wdsk.config.get(),
      window.wdsk.servers.list()
    ])
    const normalized = normalizeConfig(config)
    set({ config: normalized, servers })
    const syncPatch = buildSubscriptionGroupsAndLayoutSync(normalized, servers)
    if (syncPatch) {
      await get().patchConfig(syncPatch)
    }
  },

  autoTestAllServers: async () => {
    const servers = await window.wdsk.servers.autoTestAll()
    set({ servers, serverTestProgress: null })
  },

  runSpeedtest: async (includeUdp) => {
    if (get().speedtestRunning) return
    set({ speedtestRunning: true, speedtestError: null, speedProgress: { phase: 'ping', progressPct: 5 } })
    try {
      await window.wdsk.speedtest.runFull({ includeUdp })
      const hist = await window.wdsk.speedtest.getHistory()
      set({ speedHistory: hist })
    } catch (e) {
      set({ speedtestError: e instanceof Error ? e.message : String(e) })
    } finally {
      set({ speedtestRunning: false, speedProgress: null })
    }
  },

  cancelSpeedtest: async () => {
    await window.wdsk.speedtest.cancel()
    set({ speedtestRunning: false, speedProgress: null })
  },

  setSpeedHistory: (h) => set({ speedHistory: h }),
  setZapretHealth: (h) => set({ zapretHealth: h }),
  clearZapretLogs: () => set({ zapretLogs: [], zapretDoctorProgress: 0 }),

  // --- Shared Subscription Draft & JSON Modal ---
  setSubUrlDraft: (v) => set({ subUrlDraft: v, subUrlError: null }),
  submitSubUrl: async () => {
    const url = get().subUrlDraft.trim()
    if (!url || get().subUrlBusy) return
    set({ subUrlBusy: true, subUrlError: null })
    try {
      await get().addSubscription(url)
      set({ subUrlDraft: '' })
    } catch (e) {
      set({ subUrlError: e instanceof Error ? e.message : String(e) })
    } finally {
      set({ subUrlBusy: false })
    }
  },
  openGlobalJsonModal: () => set({ globalJsonModalOpen: true, inspectorTarget: null }),
  closeGlobalJsonModal: () => set({ globalJsonModalOpen: false }),
  openSaveConfigModal: () => set({ saveConfigModalOpen: true, inspectorTarget: null }),
  closeSaveConfigModal: () => set({ saveConfigModalOpen: false }),

  // --- Inspector Popover ---
  openInspector: (target) => set({ inspectorTarget: target }),
  closeInspector: () => set({ inspectorTarget: null }),

  // --- Layout Studio ---
  enterLayoutEditMode: (tab = 'dashboard') => {
    const snapshot = structuredClone(get().config.layout)
    set({
      activeTab: tab,
      layoutEditMode: true,
      layoutEditSnapshot: snapshot,
      layoutEditDirty: false,
      selectedWidgetId: null,
      inspectorTarget: null
    })
  },

  exitLayoutEditMode: () => {
    set({
      layoutEditMode: false,
      layoutEditSnapshot: null,
      layoutEditDirty: false,
      selectedWidgetId: null,
      inspectorTarget: null
    })
  },

  cancelLayoutEditMode: async () => {
    const { layoutEditDirty, layoutEditSnapshot } = get()
    if (layoutEditDirty && layoutEditSnapshot) {
      await get().patchConfig({ layout: layoutEditSnapshot })
    }
    set({
      layoutEditMode: false,
      layoutEditSnapshot: null,
      layoutEditDirty: false,
      selectedWidgetId: null,
      inspectorTarget: null
    })
  },

  setSelectedWidgetId: (id) => set({ selectedWidgetId: id }),

  updateActiveProfile: async (updater) => {
    const cfg = get().config
    const active = getActiveProfile(cfg)
    const updated = updater(structuredClone(active))
    const nextProfiles = cfg.layout.profiles.map((p) => (p.id === updated.id ? updated : p))
    const nextLayout = {
      ...cfg.layout,
      profiles: nextProfiles
    }
    // Optimistic synchronous update so releasing drag/resize/middle-click never flickers back for 1 frame
    set({
      config: { ...cfg, layout: nextLayout },
      ...(get().layoutEditMode ? { layoutEditDirty: true } : {})
    })
    await get().patchConfig({ layout: nextLayout })
  },

  updateTabWidgets: async (tabId, widgets, mode) => {
    await get().updateActiveProfile((p) => {
      const currentMode = mode ?? p.tabs[tabId]?.mode ?? 'freeform'
      p.tabs[tabId] = { mode: currentMode, widgets }
      return p
    })
  },

  updateWidget: async (tabId, widgetId, patch) => {
    await get().updateActiveProfile((p) => {
      const tab = p.tabs[tabId]
      if (!tab) return p
      tab.widgets = tab.widgets.map((w) => {
        if (w.id !== widgetId) return w
        const next: WidgetInstance = {
          ...w,
          ...patch,
          style: patch.style !== undefined ? patch.style : w.style,
          props: patch.props !== undefined ? { ...w.props, ...patch.props } : w.props
        }
        if (patch.customTitle === '') delete next.customTitle
        if (patch.customSubtitle === '') delete next.customSubtitle
        if (patch.style !== undefined && Object.keys(patch.style).length === 0) delete next.style
        if ('vpnVisibility' in patch && !patch.vpnVisibility) delete next.vpnVisibility
        return next
      })
      return p
    })
  },

  deleteWidget: async (tabId, widgetId) => {
    const insp = get().inspectorTarget
    if (insp?.kind === 'widget' && insp.widgetId === widgetId) {
      set({ inspectorTarget: null })
    }
    if (get().selectedWidgetId === widgetId) {
      set({ selectedWidgetId: null })
    }
    await get().updateActiveProfile((p) => {
      const tab = p.tabs[tabId]
      if (!tab) return p
      tab.widgets = tab.widgets.filter((w) => w.id !== widgetId)
      return p
    })
  },

  explodeWidget: async (tabId, widgetId) => {
    const servers = get().servers
    set({ inspectorTarget: null, selectedWidgetId: null })
    await get().updateActiveProfile((p) => {
      const tab = p.tabs[tabId]
      if (!tab) return p
      const target = tab.widgets.find((w) => w.id === widgetId)
      if (!target) return p

      const inheritedStyle = {
        frameless: true,
        ...(target.style?.accentColor ? { accentColor: target.style.accentColor } : {}),
        ...(target.style?.textColor ? { textColor: target.style.textColor } : {})
      }
      const baseZ = tab.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const uid = () => `w-fl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`
      const { nx, ny, nw, nh } = target
      let spawned: WidgetInstance[] = []

      if (target.type === 'quick-server-picker') {
        const ids = target.props?.serverIds?.length
          ? target.props.serverIds
          : servers.slice(0, 4).map((s) => s.id)
        const list = ids.length ? ids : [servers[0]?.id].filter(Boolean) as string[]
        const pillW = round5(Math.max(180 / REF_VIEWPORT_W, Math.min(nw, 260 / REF_VIEWPORT_W)))
        const pillH = round5(38 / REF_VIEWPORT_H)
        const stepY = round5(44 / REF_VIEWPORT_H)
        spawned = list.map((sid, i) => ({
          id: uid(),
          type: 'server-pill',
          nx,
          ny: round5(ny + i * stepY),
          nw: pillW,
          nh: pillH,
          zIndex: baseZ + i + 1,
          hasCustomSize: false,
          style: inheritedStyle,
          props: { serverId: sid, showPing: true, showProtocol: false }
        }))
      } else if (target.type === 'subscription-input') {
        const addW = round5(98 / REF_VIEWPORT_W)
        const jsonW = round5(74 / REF_VIEWPORT_W)
        const gapX = round5(8 / REF_VIEWPORT_W)
        const inputW = round5(Math.max(200 / REF_VIEWPORT_W, nw - addW - jsonW - gapX * 2))
        const rowH = round5(40 / REF_VIEWPORT_H)
        const chipsY = round5(ny + 48 / REF_VIEWPORT_H)
        const chipsH = round5(34 / REF_VIEWPORT_H)
        spawned = [
          {
            id: uid(),
            type: 'sub-url-input',
            nx,
            ny,
            nw: inputW,
            nh: rowH,
            zIndex: baseZ + 1,
            hasCustomSize: false,
            style: inheritedStyle
          },
          {
            id: uid(),
            type: 'sub-add-btn',
            nx: round5(nx + inputW + gapX),
            ny,
            nw: addW,
            nh: rowH,
            zIndex: baseZ + 2,
            hasCustomSize: false,
            style: inheritedStyle
          },
          {
            id: uid(),
            type: 'sub-json-btn',
            nx: round5(nx + inputW + addW + gapX * 2),
            ny,
            nw: jsonW,
            nh: rowH,
            zIndex: baseZ + 3,
            hasCustomSize: false,
            style: inheritedStyle
          },
          {
            id: uid(),
            type: 'sub-chips',
            nx,
            ny: chipsY,
            nw,
            nh: chipsH,
            zIndex: baseZ + 4,
            hasCustomSize: false,
            style: inheritedStyle
          }
        ]
      } else if (target.type === 'traffic-chart') {
        const headerH = round5(32 / REF_VIEWPORT_H)
        const gapY = round5(36 / REF_VIEWPORT_H)
        spawned = [
          {
            id: uid(),
            type: 'page-header',
            nx,
            ny,
            nw: round5(Math.min(nw, 340 / REF_VIEWPORT_W)),
            nh: headerH,
            zIndex: baseZ + 1,
            hasCustomSize: false,
            customTitle: target.customTitle || 'Трафик в реальном времени',
            style: inheritedStyle
          },
          {
            id: uid(),
            type: 'traffic-canvas-only',
            nx,
            ny: round5(ny + gapY),
            nw,
            nh: round5(Math.max(64 / REF_VIEWPORT_H, nh - gapY)),
            zIndex: baseZ + 2,
            hasCustomSize: false,
            style: inheritedStyle
          }
        ]
      } else if (target.type === 'connect-button') {
        const statusH = round5(60 / REF_VIEWPORT_H)
        const orbH = round5(Math.max(160 / REF_VIEWPORT_H, nh - statusH - 4 / REF_VIEWPORT_H))
        spawned = [
          {
            id: uid(),
            type: 'connect-orb-only',
            nx,
            ny,
            nw,
            nh: orbH,
            zIndex: baseZ + 1,
            hasCustomSize: false,
            style: inheritedStyle
          },
          {
            id: uid(),
            type: 'connect-status-text',
            nx,
            ny: round5(ny + orbH + 4 / REF_VIEWPORT_H),
            nw,
            nh: statusH,
            zIndex: baseZ + 2,
            hasCustomSize: false,
            customTitle: target.customTitle,
            customSubtitle: target.customSubtitle,
            style: inheritedStyle
          }
        ]
      }

      if (spawned.length === 0) return p
      tab.mode = 'freeform'
      tab.widgets = [...tab.widgets.filter((item) => item.id !== widgetId), ...spawned]
      return p
    })
  },

  updateSidebarLayout: async (patch) => {
    await get().updateActiveProfile((p) => {
      p.sidebar = { ...p.sidebar, ...patch }
      return p
    })
  },

  saveLayoutAsProfile: async (name) => {
    const cfg = get().config
    const active = getActiveProfile(cfg)
    const res = buildSavedLayoutProfileUpdate(cfg.layout, active, cfg.theme, cfg.uiScale ?? 1, name)
    if (res.status === 'empty') return
    if (res.status === 'builtin-conflict') {
      get().showNotice(
        'Встроенный пресет нельзя перезаписать',
        `Выберите другое имя вместо «${res.name}».`,
        'warning'
      )
      return
    }

    const existingTarget = res.existed
      ? cfg.layout.profiles.find((p) => p.id === res.targetId) ?? null
      : null
    const diffSummary = computeSaveConfigSummary({
      activeProfile: active,
      theme: cfg.theme,
      uiScale: cfg.uiScale ?? 1,
      overwriteTarget: existingTarget
    })
    const summaryText =
      diffSummary.items.length > 0
        ? `${res.existed ? 'Обновлено' : 'Сохранено'}: ${diffSummary.items.map((i) => i.label).join(', ')}.`
        : res.existed
          ? 'Конфиг актуален — без новых изменений.'
          : 'Сохранены текущие раскладка и оформление.'

    if (get().layoutEditMode) {
      set({ layoutEditDirty: false, layoutEditSnapshot: structuredClone(res.nextLayout) })
    }
    await get().patchConfig({ layout: res.nextLayout })
    get().showNotice(
      res.existed ? `Конфиг «${res.name}» обновлён` : `Конфиг «${res.name}» сохранён`,
      summaryText,
      'info'
    )
  },

  switchLayoutProfile: async (id) => {
    const cfg = get().config
    const res = buildSwitchLayoutProfileUpdate(cfg.layout, id, cfg.theme)
    if (!res) return

    const patch: DeepPartial<AppConfig> = {
      layout: res.nextLayout
    }
    if (res.theme) {
      patch.theme = res.theme
    }
    if (res.uiScale !== undefined) {
      patch.uiScale = res.uiScale
    }
    await get().patchConfig(patch)
    get().showNotice(
      `Конфиг «${res.target.name}» применён`,
      res.target.builtin
        ? 'Применена встроенная раскладка — обои, цвета и эффекты сохранены.'
        : res.target.themeSnapshot
          ? 'Применены раскладка, обои, цвета и эффекты профиля.'
          : 'Применена раскладка профиля.',
      'info'
    )
  },

  deleteLayoutProfile: async (id) => {
    const cfg = get().config
    const nextLayout = buildDeleteLayoutProfileUpdate(cfg.layout, id)
    if (!nextLayout) return
    await get().patchConfig({ layout: nextLayout })
  },

  resetTabLayout: async (tabId) => {
    await get().updateActiveProfile((p) => {
      p.tabs[tabId] = buildResetTabState(p, tabId)
      return p
    })
  },

  // --- Server Customizations & Pinning ---
  updateServerCustomization: async (serverId, patch) => {
    const current = { ...(get().config.serverCustomizations ?? {}) }
    if (patch === null) {
      delete current[serverId]
    } else {
      const merged: ServerCustomization = { ...(current[serverId] ?? {}), ...patch }
      if (!merged.customName?.trim()) delete merged.customName
      if (!merged.accentColor?.trim()) delete merged.accentColor
      if (!merged.badge?.trim()) delete merged.badge
      if (Object.keys(merged).length === 0) delete current[serverId]
      else current[serverId] = merged
    }
    await get().patchConfig({ serverCustomizations: current })
  },

  pinServerPillToDashboard: async (serverId) => {
    const cfg = get().config
    const active = getActiveProfile(cfg)
    const alreadyPinned = active.tabs.dashboard.widgets.some(
      (w) => w.type === 'server-pill' && w.props?.serverId === serverId
    )
    if (alreadyPinned) {
      const srv = get().servers.find((s) => s.id === serverId)
      const label = cfg.serverCustomizations?.[serverId]?.customName || srv?.name || 'Этот сервер'
      get().showNotice(
        'Плашка уже на Главной',
        `Кнопка «${label}» уже вынесена на Главную страницу.`,
        'warning'
      )
      return
    }
    await get().updateActiveProfile((p) => {
      const dash = p.tabs.dashboard
      const existingPills = dash.widgets.filter((w) => w.type === 'server-pill')
      const maxZ = dash.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
      const col = existingPills.length % 3
      const row = Math.floor(existingPills.length / 3)
      dash.widgets.push({
        id: `w-pill-${Date.now().toString(36)}`,
        type: 'server-pill',
        nx: round5((16 + col * 212) / REF_VIEWPORT_W),
        ny: round5((384 + row * 60) / REF_VIEWPORT_H),
        nw: round5(200 / REF_VIEWPORT_W),
        nh: round5(48 / REF_VIEWPORT_H),
        zIndex: maxZ + 1,
        hasCustomSize: false,
        props: { serverId, showPing: true, showProtocol: false }
      })
      return p
    })
  },

  toggleUngroupedCollapsed: async () => {
    const cur = Boolean(get().config.ungroupedServersCollapsed)
    await get().patchConfig({ ungroupedServersCollapsed: !cur })
  },

  // --- Server Groups ---
  createServerGroup: async ({ name, color, icon, serverIds }) => {
    const cfg = get().config
    const trimmed = name.trim() || 'Новая группа'
    const existing = cfg.serverGroups.find(
      (g) => g.name.trim().toLowerCase() === trimmed.toLowerCase()
    )

    const spawnGroupBoard = (
      profiles: LayoutProfile[],
      activeId: string,
      groupId: string
    ): LayoutProfile[] => {
      return profiles.map((p) => {
        if (p.id !== activeId) return p
        const nextP = structuredClone(p)
        const tab = nextP.tabs.servers
        if (tab.widgets.some((w) => w.type === 'server-group' && w.props?.groupId === groupId)) {
          return nextP
        }
        const maxZ = tab.widgets.reduce((m, w) => Math.max(m, w.zIndex), 1)
        const ny = computeStackedServerBoardNy(tab.widgets)
        tab.widgets.push({
          id: `w-grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          type: 'server-group',
          nx: 0,
          ny,
          nw: round5(864 / REF_VIEWPORT_W),
          nh: round5(190 / REF_VIEWPORT_H),
          zIndex: maxZ + 1,
          hasCustomSize: false,
          props: { groupId }
        })
        return nextP
      })
    }

    if (existing) {
      const active = getActiveProfile(cfg)
      const hasBoard = active.tabs.servers.widgets.some(
        (w) => w.type === 'server-group' && w.props?.groupId === existing.id
      )
      if (hasBoard) {
        get().showNotice(
          'Группа уже существует',
          `Группа с названием «${trimmed}» уже создана.`,
          'warning'
        )
        return
      }
      // Группа была в конфиге, но без отдельного борда на экране — выносим её как отдельный борд
      const nextProfiles = spawnGroupBoard(cfg.layout.profiles, active.id, existing.id)
      await get().patchConfig({
        layout: { ...cfg.layout, profiles: nextProfiles }
      })
      get().showNotice(
        'Группа вынесена на экран',
        `Борд группы «${existing.name}» добавлен на вкладку «Серверы».`,
        'info'
      )
      return
    }

    const newGroup: ServerGroup = {
      id: `grp-${Date.now().toString(36)}`,
      name: trimmed,
      color,
      icon,
      collapsed: false,
      serverIds: Array.from(new Set(serverIds)),
      order: cfg.serverGroups.length
    }
    const assigned = new Set(newGroup.serverIds)
    const cleanedExisting = cfg.serverGroups.map((g) => ({
      ...g,
      serverIds: g.serverIds.filter((sid) => !assigned.has(sid))
    }))
    const active = getActiveProfile(cfg)
    const nextProfiles = spawnGroupBoard(cfg.layout.profiles, active.id, newGroup.id)
    await get().patchConfig({
      serverGroups: [...cleanedExisting, newGroup],
      layout: { ...cfg.layout, profiles: nextProfiles }
    })
  },

  updateServerGroup: async (id, patch) => {
    const cfg = get().config
    const assigned = patch.serverIds ? new Set(patch.serverIds) : null
    const next = cfg.serverGroups.map((g) => {
      if (g.id === id) return { ...g, ...patch }
      if (assigned) return { ...g, serverIds: g.serverIds.filter((sid) => !assigned.has(sid)) }
      return g
    })
    await get().patchConfig({ serverGroups: next })
  },

  deleteServerGroup: async (id) => {
    const cfg = get().config
    const nextProfiles = cfg.layout.profiles.map((p) => {
      if (p.builtin && p.id !== cfg.layout.activeProfileId) return p
      const nextP = structuredClone(p)
      for (const tabKey of Object.keys(nextP.tabs) as EditableTabId[]) {
        nextP.tabs[tabKey].widgets = nextP.tabs[tabKey].widgets.filter(
          (w) => !(w.type === 'server-group' && w.props?.groupId === id)
        )
      }
      return nextP
    })
    await get().patchConfig({
      serverGroups: cfg.serverGroups.filter((g) => g.id !== id),
      layout: { ...cfg.layout, profiles: nextProfiles }
    })
  },

  moveServerToGroup: async (serverId, targetGroupId) => {
    const cfg = get().config
    const next = cfg.serverGroups.map((g) => {
      const without = g.serverIds.filter((sid) => sid !== serverId)
      if (g.id === targetGroupId) {
        return { ...g, serverIds: [...without, serverId] }
      }
      return { ...g, serverIds: without }
    })
    await get().patchConfig({ serverGroups: next })
  }
}))
