import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { app, clipboard, dialog, ipcMain, screen, shell, type BrowserWindow } from 'electron'
import type { AppConfig, CoreMode, RoutingMode } from '../../shared/types/config'
import type { DeepPartial, GameHudKind, NavTabId, PushEventMap } from '../../shared/types/ipc'
import type { ServerNode } from '../../shared/types/server'
import { DEFAULT_GAME_HUD_CONFIG, DEFAULT_HOTKEYS_CONFIG } from '../../shared/constants'
import { GITHUB_REPO_URL } from '../../shared/updaterUtils'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'
import {
  aiProfileSchema,
  appConfigPatchSchema,
  appTunRuleSchema,
  coreModeSchema,
  domainRuleSchema,
  formatZodIssues,
  importedAppConfigSchema,
  selectServerSchema,
  subscriptionUrlSchema
} from '../../shared/schemas/configSchema'
import { ConfigStore } from '../storage/ConfigStore'
import { sanitizeThemeForExport, validateAndMergeThemePreset } from '../storage/ThemePresetIO'
import {
  fetchSubscription,
  parseSubscriptionBody,
  reconcileConfigAfterServerRefresh
} from '../core/SubscriptionParser'
import { SingBoxManager } from '../core/SingBoxManager'
import { getBundledAssetDir } from '../core/CoreBinaryResolver'
import { HappBridgeManager } from '../core/HappBridgeManager'
import { TelemetryService } from '../network/TelemetryService'
import { ServerLatencyTester } from '../network/ServerLatencyTester'
import { RoutingSyncService } from '../network/RoutingSyncService'
import { NetworkGuardService } from '../network/NetworkGuardService'
import { SpeedtestService } from '../network/SpeedtestService'
import { TunnelWatchdogService } from '../network/TunnelWatchdogService'
import { PanicResetService } from '../network/PanicResetService'
import { fetchLiveConnections } from '../network/LiveConnectionsClient'
import { RuleProbeService } from '../network/RuleProbeService'
import { WinHelperBridge } from '../system/WinHelperBridge'
import { AppLogger } from '../system/AppLogger'
import { ProcessWatcher, type ProcessPollSnapshot } from '../system/ProcessWatcher'
import { AiLauncherService } from '../system/AiLauncherService'
import { ZapretDoctorService } from '../system/ZapretDoctorService'
import { HotkeyManager } from '../system/HotkeyManager'
import { StartupDiagnosticsService } from '../system/StartupDiagnosticsService'
import { AppUpdaterService } from '../system/AppUpdaterService'
import { TrayWindowManager } from '../tray/TrayWindowManager'
import { importFromClipboard } from '../tray/ClipboardImporter'
import {
  GameHudWindowManager,
  resolveHudAccent,
  sanitizeLiveAccent,
  type LiveAccentColor
} from '../hud/GameHudWindowManager'

export interface AppServices {
  store: ConfigStore
  singBox: SingBoxManager
  happBridge: HappBridgeManager
  telemetry: TelemetryService
  latencyTester: ServerLatencyTester
  routingSync: RoutingSyncService
  networkGuard: NetworkGuardService
  speedtest: SpeedtestService
  watchdog: TunnelWatchdogService
  panicReset: PanicResetService
  winHelper: WinHelperBridge
  aiLauncher: AiLauncherService
  zapretDoctor: ZapretDoctorService
  hotkeyManager: HotkeyManager
  diagnostics: StartupDiagnosticsService
  appUpdater: AppUpdaterService
  trayWindowManager: TrayWindowManager
  gameHudManager: GameHudWindowManager
  getLiveAccent: () => LiveAccentColor | null
  setLiveAccent: (color: LiveAccentColor) => void
  ruleProbe: RuleProbeService
  processWatcher: ProcessWatcher
  logger: AppLogger
  syncAppWatcherBeforeReload: (opts?: { silentAll?: boolean }) => Promise<ProcessPollSnapshot>
  connectWithInitialWatcherSync: () => Promise<ReturnType<SingBoxManager['getStatus']>>
  waitForGameSwitchChain: () => Promise<void>
  getWindow: () => BrowserWindow | null
  emit: <K extends keyof PushEventMap>(channel: K, payload: PushEventMap[K]) => void
  connectOrReload: (forceTun?: boolean) => Promise<ReturnType<SingBoxManager['getStatus']>>
  hotSwitchOrReload: (
    role: 'main' | 'game',
    serverId: string,
    forceTun?: boolean
  ) => Promise<ReturnType<SingBoxManager['getStatus']>>
}

export function registerIpcHandlers(svc: AppServices): void {
  const {
    store,
    singBox,
    happBridge,
    telemetry,
    latencyTester,
    routingSync,
    networkGuard,
    speedtest,
    watchdog,
    panicReset,
    winHelper,
    aiLauncher,
    zapretDoctor,
    hotkeyManager,
    diagnostics,
    appUpdater,
    trayWindowManager,
    gameHudManager,
    getLiveAccent,
    setLiveAccent,
    ruleProbe,
    processWatcher,
    logger,
    syncAppWatcherBeforeReload,
    connectWithInitialWatcherSync,
    waitForGameSwitchChain,
    emit,
    connectOrReload,
    hotSwitchOrReload
  } = svc

  // --- Config ---
  ipcMain.handle('config:get', () => store.getConfig())

  ipcMain.handle('config:patch', async (ev, rawPartial: unknown) => {
    if (typeof rawPartial !== 'object' || rawPartial === null || Array.isArray(rawPartial)) {
      throw new Error('Ожидался объект настроек для config:patch')
    }
    const parsedPatch = appConfigPatchSchema.safeParse(rawPartial)
    if (!parsedPatch.success) {
      throw new Error(`Некорректные настройки: ${formatZodIssues(parsedPatch.error)}`)
    }
    const partial = parsedPatch.data as DeepPartial<AppConfig>
    const normalizedPartial: DeepPartial<AppConfig> =
      Array.isArray(partial.gameRules)
        ? {
            ...partial,
            gameRules: partial.gameRules.map((g) => {
              if (!g || typeof g.processName !== 'string') return g
              const norm = normalizeProcessName(g.processName)
              return norm ? { ...g, processName: norm } : g
            })
          }
        : partial

    const next = store.patchConfig(normalizedPartial)
    if (partial.network?.guardMode === 'takeover') {
      await networkGuard.enforceOnce()
    }
    if (partial.hotkeys !== undefined) {
      hotkeyManager.sync(next.hotkeys)
    }
    if (partial.gameRules !== undefined) {
      const prevSt = singBox.getStatus()
      await processWatcher.syncNow()
      await waitForGameSwitchChain()
      const curSt = singBox.getStatus()
      // Reload sing-box once if TUN is active and no full restart happened during syncNow/auto-switch,
      // so the newly added/updated game process_path_regex is written into runtime-singbox.json.
      if (curSt.state === 'connected' && curSt.tunActive && curSt.startedAt === prevSt.startedAt) {
        void connectOrReload()
      }
    }
    if (partial.gameHud?.enabled === false) {
      gameHudManager.hideNow()
    }
    const mainWin = svc.getWindow()
    if (!mainWin || ev.sender !== mainWin.webContents) {
      emit('config:updated', next)
    } else {
      const trayWin = trayWindowManager.getWindow()
      if (trayWin && !trayWin.isDestroyed()) {
        trayWin.webContents.send('config:updated', next)
      }
    }
    return next
  })

  ipcMain.handle('config:export', async () => {
    const win = svc.getWindow()
    const opts = {
      title: 'Экспорт настроек wdskClient',
      defaultPath: 'wdskClient-config.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return null
    fs.writeFileSync(res.filePath, JSON.stringify(store.getConfig(), null, 2), 'utf8')
    return res.filePath
  })

  ipcMain.handle('config:import', async () => {
    const win = svc.getWindow()
    const opts = {
      title: 'Импорт настроек wdskClient',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile' as const]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'))
    } catch {
      throw new Error('Не удалось прочитать файл конфигурации — повреждённый JSON')
    }
    const parsed = importedAppConfigSchema.safeParse(raw)
    if (!parsed.success) {
      throw new Error(`Файл конфигурации невалиден: ${formatZodIssues(parsed.error)}`)
    }
    const replaced = store.importConfig(parsed.data as DeepPartial<AppConfig>)
    hotkeyManager.sync(replaced.hotkeys)
    emit('config:updated', replaced)
    return replaced
  })

  ipcMain.handle('config:exportTheme', async () => {
    const win = svc.getWindow()
    const opts = {
      title: 'Экспорт темы и раскладки wdskClient (без ключей)',
      defaultPath: 'wdskClient-theme.json',
      filters: [{ name: 'wdskClient Theme Preset', extensions: ['json'] }]
    }
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (res.canceled || !res.filePath) return null
    const preset = sanitizeThemeForExport(store.getConfig())
    fs.writeFileSync(res.filePath, JSON.stringify(preset, null, 2), 'utf8')
    return res.filePath
  })

  ipcMain.handle('config:importTheme', async () => {
    const win = svc.getWindow()
    const opts = {
      title: 'Импорт темы и раскладки wdskClient',
      filters: [{ name: 'wdskClient Theme Preset', extensions: ['json'] }],
      properties: ['openFile' as const]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8'))
    } catch {
      throw new Error('Файл темы повреждён или не является корректным JSON')
    }
    const merged = validateAndMergeThemePreset(raw, store.getConfig())
    const saved = store.replaceConfig(merged)
    emit('config:updated', saved)
    return saved
  })

  ipcMain.handle('config:pickMedia', async (_ev, kind: 'wallpaper' | 'svg' | 'exe') => {
    const win = svc.getWindow()
    const filters =
      kind === 'wallpaper'
        ? [
            {
              name: 'Обои (Фото / GIF / Видео)',
              extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'bmp', 'jfif', 'gif', 'mp4', 'webm', 'mov', 'm4v', 'ogv', 'ogg']
            }
          ]
        : kind === 'svg'
          ? [{ name: 'SVG / Иконка', extensions: ['svg', 'png'] }]
          : [{ name: 'Приложение (.exe)', extensions: ['exe'] }]

    const opts = {
      title: kind === 'wallpaper' ? 'Выберите обои' : kind === 'svg' ? 'Выберите SVG-иконку' : 'Выберите .exe',
      filters,
      properties: ['openFile' as const]
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    return res.filePaths[0]
  })

  ipcMain.handle('config:setAutoStart', async (_ev, enabled: boolean) => {
    const ok = await winHelper.setTaskSchedulerAutoStart(app.getPath('exe'), Boolean(enabled))
    const next = store.patchConfig({ autoStartMinimized: Boolean(enabled) })
    emit('config:updated', next)
    return ok
  })

  // --- Core ---
  ipcMain.handle('core:getStatus', async () => {
    const cfg = store.getConfig()
    const happAlive = await happBridge.isPortAlive(cfg.network.happSocksPort, 300)
    return { ...singBox.getStatus(), happAlive }
  })

  ipcMain.handle('core:connect', async () => {
    return connectWithInitialWatcherSync()
  })

  ipcMain.handle('core:disconnect', async () => {
    watchdog.bumpEpoch()
    telemetry.stop()
    const st = await singBox.stop()
    await networkGuard.enforceOnce()
    return st
  })

  ipcMain.handle('core:setMode', async (_ev, rawMode: unknown) => {
    const mode: CoreMode = coreModeSchema.parse(rawMode)
    const nextCfg = store.patchConfig({ mode })
    emit('config:updated', nextCfg)
    if (singBox.getStatus().state === 'connected') {
      return connectOrReload()
    }
    const happAlive = await happBridge.isPortAlive(store.getConfig().network.happSocksPort, 300)
    return { ...singBox.getStatus(), mode, happAlive }
  })

  ipcMain.handle('core:setRoutingMode', async (_ev, rawMode: unknown) => {
    const allowed: RoutingMode[] = ['hybrid', 'system-proxy', 'tun']
    const routingMode: RoutingMode = allowed.includes(rawMode as RoutingMode)
      ? (rawMode as RoutingMode)
      : 'hybrid'
    const nextCfg = store.patchConfig({
      network: {
        routingMode,
        tunEnabled: routingMode === 'tun'
      }
    })
    emit('config:updated', nextCfg)
    if (singBox.getStatus().state === 'connected') {
      await syncAppWatcherBeforeReload()
      return connectOrReload()
    }
    await networkGuard.enforceOnce()
    return singBox.getStatus()
  })

  ipcMain.handle('core:selectServer', async (_ev, payload: unknown) => {
    const { serverId, role } = selectServerSchema.parse(payload)
    const nextCfg =
      role === 'main'
        ? store.patchConfig({ activeMainServerId: serverId, mode: 'core' })
        : store.patchConfig({ defaultGameServerId: serverId })
    emit('config:updated', nextCfg)
    if (singBox.getStatus().state === 'connected') {
      return hotSwitchOrReload(role, serverId)
    }
    return singBox.getStatus()
  })

  ipcMain.handle('core:launchHapp', async () => {
    const cfg = store.getConfig()
    return happBridge.launchHappMinimized(cfg.network.happExePath, cfg.network.happSocksPort)
  })

  // --- Servers & Subscriptions ---
  ipcMain.handle('servers:list', () => store.getServers())

  ipcMain.handle('servers:addSub', async (_ev, payload: unknown) => {
    const { url, customName } = subscriptionUrlSchema.parse(payload)
    const normUrl = (u: string): string =>
      u.trim().replace(/^happ:\/\/add\//i, '').replace(/\/+$/, '').toLowerCase()

    const cfg = store.getConfig()
    if (cfg.subscriptions.some((s) => normUrl(s.url) === normUrl(url))) {
      throw new Error('Подписка с этой ссылкой уже добавлена')
    }

    const id = `sub-${crypto.randomBytes(4).toString('hex')}`
    const st = singBox.getStatus()
    const proxyPort = st.state === 'connected' ? st.mixedPort : undefined
    const fetched = await fetchSubscription(url, id, customName || 'Новая подписка', proxyPort)
    if (customName) fetched.meta.name = customName

    const nextSubs = [...cfg.subscriptions, fetched.meta]
    const existingServers = store.getServers()
    const existingIds = new Set(existingServers.map((s) => s.id))
    const uniqueNewServers = fetched.servers.filter((s) => !existingIds.has(s.id))
    const nextServers = [...existingServers, ...uniqueNewServers]
    store.setServers(nextServers)

    const patch: DeepPartial<AppConfig> = { subscriptions: nextSubs }
    if (!cfg.activeMainServerId && fetched.servers[0]) {
      patch.activeMainServerId = fetched.servers[0].id
    }
    if (!cfg.defaultGameServerId) {
      const gameSafe = fetched.servers.find((s) => s.udpGameSafe)
      if (gameSafe) patch.defaultGameServerId = gameSafe.id
    }
    const nextCfg = store.patchConfig(patch)
    emit('servers:updated', nextServers)
    emit('config:updated', nextCfg)
    return fetched
  })

  ipcMain.handle(
    'servers:upsertJson',
    async (_ev, payload: { id?: string; name?: string; rawJson: string }) => {
      const rawJson = String(payload?.rawJson ?? '').trim()
      if (!rawJson) throw new Error('JSON пустой')

      const parsedNodes = parseSubscriptionBody(rawJson, 'manual-json')
      if (parsedNodes.length === 0) {
        throw new Error('Не удалось распознать сервер (ожидается Xray JSON или sing-box JSON)')
      }

      const canonicalizeJson = (str: string | undefined): string => {
        if (!str) return ''
        try {
          return JSON.stringify(JSON.parse(str))
        } catch {
          return str.trim()
        }
      }

      const customName = payload?.name?.trim()
      const existing = store.getServers()
      let nextServers = [...existing]

      if (payload.id) {
        const node = {
          ...parsedNodes[0],
          id: payload.id,
          name: customName || parsedNodes[0].name,
          rawJson
        }
        const idx = nextServers.findIndex((s) => s.id === payload.id)
        if (idx >= 0) nextServers[idx] = node
        else nextServers.push(node)
      } else {
        const targetCanon = canonicalizeJson(rawJson)
        let addedAny = false
        for (const n of parsedNodes) {
          const isDup = nextServers.some(
            (s) =>
              s.id === n.id ||
              (s.rawJson && canonicalizeJson(s.rawJson) === targetCanon)
          )
          if (isDup) continue
          const node = {
            ...n,
            name: customName && parsedNodes.length === 1 ? customName : n.name,
            rawJson
          }
          nextServers.push(node)
          addedAny = true
        }
        if (!addedAny) {
          throw new Error('Такой JSON-сервер уже добавлен')
        }
      }

      store.setServers(nextServers)
      const cfg = store.getConfig()
      if (!cfg.activeMainServerId && nextServers[0]) {
        const nextCfg = store.patchConfig({ activeMainServerId: nextServers[0].id })
        emit('config:updated', nextCfg)
      }
      emit('servers:updated', nextServers)
      return nextServers
    }
  )

  ipcMain.handle('servers:deleteServer', async (_ev, id: string) => {
    const nextServers = store.getServers().filter((s) => s.id !== id)
    store.setServers(nextServers)
    const cfg = store.getConfig()
    const nextGroups = (cfg.serverGroups ?? []).map((g) => ({
      ...g,
      serverIds: g.serverIds.filter((sid) => sid !== id)
    }))
    const nextCfg = store.patchConfig({
      serverGroups: nextGroups,
      activeMainServerId:
        cfg.activeMainServerId === id ? nextServers[0]?.id ?? null : cfg.activeMainServerId,
      defaultGameServerId:
        cfg.defaultGameServerId === id
          ? nextServers.find((s) => s.udpGameSafe)?.id ?? null
          : cfg.defaultGameServerId
    })
    emit('servers:updated', nextServers)
    emit('config:updated', nextCfg)
    return nextServers
  })

  ipcMain.handle('servers:removeSub', async (_ev, id: string) => {
    const cfg = store.getConfig()
    const nextSubs = cfg.subscriptions.filter((s) => s.id !== id)
    const nextServers = store.getServers().filter((s) => s.subscriptionId !== id)
    store.setServers(nextServers)
    const validIds = new Set(nextServers.map((s) => s.id))
    const nextCfg = store.patchConfig({
      subscriptions: nextSubs,
      activeMainServerId:
        cfg.activeMainServerId && validIds.has(cfg.activeMainServerId)
          ? cfg.activeMainServerId
          : nextServers[0]?.id ?? null,
      defaultGameServerId:
        cfg.defaultGameServerId && validIds.has(cfg.defaultGameServerId)
          ? cfg.defaultGameServerId
          : nextServers.find((s) => s.udpGameSafe)?.id ?? null
    })
    emit('servers:updated', nextServers)
    emit('config:updated', nextCfg)
  })

  ipcMain.handle('servers:refreshSubs', async (_ev, targetId?: string) => {
    const cfg = store.getConfig()
    const subs = targetId ? cfg.subscriptions.filter((s) => s.id === targetId) : cfg.subscriptions
    const updatedSubs = [...cfg.subscriptions]
    const oldServers = store.getServers()
    let servers = [...oldServers]
    const st = singBox.getStatus()
    const proxyPort = st.state === 'connected' ? st.mixedPort : undefined
    const refreshedSubIds = new Set<string>()
    const failed: Array<{ name: string; error: string }> = []

    for (const sub of subs) {
      if (sub.url.startsWith('manual://')) continue
      try {
        const fetched = await fetchSubscription(sub.url, sub.id, sub.name, proxyPort)
        const idx = updatedSubs.findIndex((s) => s.id === sub.id)
        if (idx >= 0) updatedSubs[idx] = fetched.meta
        servers = [...servers.filter((n) => n.subscriptionId !== sub.id), ...fetched.servers]
        refreshedSubIds.add(sub.id)
      } catch (err) {
        failed.push({
          name: sub.name,
          error: err instanceof Error ? err.message : 'ошибка сети'
        })
      }
    }

    store.setServers(servers)
    const reconciled = reconcileConfigAfterServerRefresh(cfg, oldServers, servers, refreshedSubIds)
    const nextCfg = store.patchConfig({
      subscriptions: updatedSubs,
      serverGroups: reconciled.serverGroups,
      serverCustomizations: reconciled.serverCustomizations,
      activeMainServerId: reconciled.activeMainServerId,
      defaultGameServerId: reconciled.defaultGameServerId
    })
    emit('servers:updated', servers)
    emit('config:updated', nextCfg)

    if (failed.length > 0) {
      emit('app:notice', {
        level: 'warn',
        title: 'Ошибка обновления подписки',
        message: failed.map((f) => `${f.name}: ${f.error}`).join('; ')
      })
    } else if (refreshedSubIds.size > 0) {
      const diff = servers.length - oldServers.length
      emit('app:notice', {
        level: 'info',
        title: 'Подписки обновлены',
        message:
          diff > 0
            ? `Добавлено новых серверов: +${diff} (всего ${servers.length})`
            : `Список актуален (всего серверов: ${servers.length})`
      })
    }
    return servers
  })

  ipcMain.handle('servers:autoTestAll', async () => {
    watchdog.setSuppressed('autoTest', true)
    try {
      const list = store.getServers()
      const updated = await latencyTester.testAll(list, (progress) => {
        emit('server:testProgress', progress)
      })
      updated.sort((a, b) => (a.lastLatencyMs ?? 99999) - (b.lastLatencyMs ?? 99999))
      const saved = store.setServers(updated)
      emit('servers:updated', saved)
      return saved
    } finally {
      watchdog.setSuppressed('autoTest', false)
    }
  })

  ipcMain.handle('servers:cancelAutoTest', () => {
    latencyTester.cancel()
  })

  // --- Routing ---
  ipcMain.handle('routing:upsertDomain', async (_ev, raw: unknown) => {
    const parsed = domainRuleSchema.parse(raw)
    const cfg = store.getConfig()
    const rules = [...cfg.domainRules]
    const id = parsed.id ?? `r-${crypto.randomBytes(4).toString('hex')}`
    const idx = rules.findIndex((r) => r.id === id)
    const nextRule = { ...parsed, id }
    if (idx >= 0) rules[idx] = nextRule
    else rules.unshift(nextRule)

    const nextCfg = store.patchConfig({ domainRules: rules })
    emit('config:updated', nextCfg)
    routingSync.syncZenPac(nextCfg, singBox.getStatus().mixedPort)
    routingSync.syncZapretUserList(nextCfg)
    if (singBox.getStatus().state === 'connected') {
      await connectOrReload()
    } else {
      await networkGuard.enforceOnce()
    }
    return nextCfg.domainRules
  })

  ipcMain.handle('routing:deleteDomain', async (_ev, id: string) => {
    const cfg = store.getConfig()
    const rules = cfg.domainRules.filter((r) => r.id !== id)
    const nextCfg = store.patchConfig({ domainRules: rules })
    emit('config:updated', nextCfg)
    routingSync.syncZenPac(nextCfg, singBox.getStatus().mixedPort)
    routingSync.syncZapretUserList(nextCfg)
    if (singBox.getStatus().state === 'connected') {
      await connectOrReload()
    } else {
      await networkGuard.enforceOnce()
    }
    return nextCfg.domainRules
  })

  ipcMain.handle('routing:upsertApp', async (_ev, raw: unknown) => {
    const parsed = appTunRuleSchema.parse(raw)
    const normalizedExe = normalizeProcessName(parsed.processName)
    if (!normalizedExe) {
      throw new Error('Укажите имя процесса (например, Telegram.exe)')
    }
    const cfg = store.getConfig()
    const rules = [...cfg.appTunRules]
    const id = parsed.id ?? `app-${crypto.randomBytes(4).toString('hex')}`
    const idx = rules.findIndex((r) => r.id === id)
    const nextAction = parsed.action ?? 'vpn'
    const nextRule = {
      ...parsed,
      id,
      processName: normalizedExe,
      displayName: parsed.displayName.trim() || normalizedExe.replace(/\.exe$/i, ''),
      action: nextAction,
      autoActivateTun: nextAction === 'vpn' ? (parsed.autoActivateTun ?? true) : false
    }
    if (idx >= 0) rules[idx] = nextRule
    else rules.unshift(nextRule)

    const nextCfg = store.patchConfig({ appTunRules: rules })
    emit('config:updated', nextCfg)

    const snap = await syncAppWatcherBeforeReload()
    await waitForGameSwitchChain()
    const curState = singBox.getStatus().state
    const isCoreActive = curState === 'connected' || curState === 'connecting' || curState === 'reloading'
    if (isCoreActive) {
      const st = await connectOrReload()
      const targetKey = processNameKey(normalizedExe)
      const isTargetRunning =
        snap.activeApps.some((a) => processNameKey(a) === targetKey) ||
        (nextCfg.network.routingMode === 'tun' &&
          (await winHelper.listRunningProcessNames()).has(targetKey))
      if (
        st.state === 'connected' &&
        st.tunActive &&
        nextRule.enabled &&
        nextRule.action === 'vpn' &&
        isTargetRunning
      ) {
        void winHelper.resetExternalTcpConnections([normalizedExe], true)
      }
    }
    return nextCfg.appTunRules
  })

  ipcMain.handle('routing:deleteApp', async (_ev, id: string) => {
    const cfg = store.getConfig()
    const rules = cfg.appTunRules.filter((r) => r.id !== id)
    const nextCfg = store.patchConfig({ appTunRules: rules })
    emit('config:updated', nextCfg)
    await syncAppWatcherBeforeReload()
    await waitForGameSwitchChain()
    const curState = singBox.getStatus().state
    if (curState === 'connected' || curState === 'connecting' || curState === 'reloading') {
      await connectOrReload()
    }
    return nextCfg.appTunRules
  })

  ipcMain.handle('routing:forceSync', async () => {
    const cfg = store.getConfig()
    const st = singBox.getStatus()
    const pac = routingSync.syncZenPac(cfg, st.mixedPort, true)
    const zapretList = routingSync.syncZapretUserList(cfg)
    const guard = await networkGuard.enforceOnce(true)
    let singBoxSynced = false
    if (st.state === 'connected') {
      await syncAppWatcherBeforeReload()
      const next = await connectOrReload()
      singBoxSynced = next.state === 'connected'
    }
    return {
      pac,
      singBox: singBoxSynced,
      zapretList,
      chromePolicy: guard.winInetClean
    }
  })

  ipcMain.handle('routing:getLiveConnections', async () => {
    const st = singBox.getStatus()
    if (st.state !== 'connected') return []
    return fetchLiveConnections(st.clashApiPort, singBox.getClashSecret())
  })

  ipcMain.handle(
    'routing:probeDomain',
    async (_ev, payload: { pattern: string; matchType?: 'domain' | 'domain_suffix' | 'domain_keyword'; action: 'vpn' | 'direct_zapret' | 'direct' | 'block' }) => {
      return ruleProbe.probeDomain(payload)
    }
  )

  ipcMain.handle(
    'routing:probeApp',
    async (_ev, payload: { processName: string; action: 'vpn' | 'direct_zapret' }) => {
      return ruleProbe.probeApp(payload)
    }
  )

  // --- Speedtest ---
  ipcMain.handle('speedtest:run', async (_ev, opts: { includeUdp: boolean }) => {
    watchdog.setSuppressed('speedtest', true)
    try {
      const cfg = store.getConfig()
      const st = singBox.getStatus()
      const proxyPort =
        st.state === 'connected' ? st.mixedPort : cfg.network.happSocksPort
      const servers = store.getServers()
      const activeSrv: ServerNode | undefined = servers.find((s) => s.id === cfg.activeMainServerId)
      const serverName =
        cfg.mode === 'happ-bridge'
          ? 'Happ Bridge (ZiP)'
          : activeSrv?.name ?? 'Активный сервер'

      const res = await speedtest.runFull({
        proxyPort,
        mode: cfg.mode,
        serverName,
        includeUdp: Boolean(opts?.includeUdp),
        onProgress: (p) => emit('speedtest:progress', p)
      })
      store.appendSpeedResult(res)
      return res
    } finally {
      watchdog.setSuppressed('speedtest', false)
    }
  })

  ipcMain.handle('speedtest:cancel', () => {
    speedtest.cancel()
  })

  ipcMain.handle('speedtest:history', () => store.getSpeedHistory())
  ipcMain.handle('speedtest:clearHistory', () => store.clearSpeedHistory())

  // --- Extras (Zapret Doctor, Guard, AI Launchers) ---
  ipcMain.handle('extras:zapretHealth', () => {
    return zapretDoctor.checkCurrentHealth(store.getConfig().zapret)
  })

  ipcMain.handle('extras:zapretServiceStatus', async () => {
    const cfg = store.getConfig()
    const st = await zapretDoctor.getServiceStatus(cfg.zapret.serviceName)
    if (st.detectedRootDir && !fs.existsSync(cfg.zapret.rootDir)) {
      const userListPath = path.join(st.detectedRootDir, 'lists', 'list-general-user.txt')
      const nextCfg = store.patchConfig({ zapret: { rootDir: st.detectedRootDir, userListPath } })
      emit('config:updated', nextCfg)
    }
    return st
  })

  ipcMain.handle('extras:zapretToggleService', async () => {
    const cfg = store.getConfig()
    return zapretDoctor.toggleService(cfg.zapret.serviceName)
  })

  ipcMain.handle('extras:zapretDir', async (_ev, mode: 'auto' | 'pick') => {
    const cfg = store.getConfig()
    let foundDir: string | null = null
    if (mode === 'auto') {
      foundDir = await zapretDoctor.autoDetectZapretDir(cfg.zapret.serviceName)
    } else {
      const win = svc.getWindow()
      const opts: Electron.OpenDialogOptions = {
        title: 'Выберите корневую папку Zapret (где лежат general*.bat и папка bin)',
        properties: ['openDirectory']
      }
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (!res.canceled && res.filePaths[0]) {
        foundDir = res.filePaths[0]
      }
    }
    if (!foundDir) {
      return { rootDir: null, userListPath: null }
    }
    const userListPath = path.join(foundDir, 'lists', 'list-general-user.txt')
    const nextCfg = store.patchConfig({ zapret: { rootDir: foundDir, userListPath } })
    emit('config:updated', nextCfg)
    return { rootDir: foundDir, userListPath }
  })

  ipcMain.handle('extras:zapretDoctor', async (_ev, applyBest: boolean) => {
    watchdog.setSuppressed('zapretDoctor', true)
    try {
      const cfg = store.getConfig()
      const result = await zapretDoctor.runDoctor(cfg.zapret, Boolean(applyBest), (log) => {
        emit('zapret:doctorLog', log)
      })
      if (result.appliedStrategy) {
        const nextCfg = store.patchConfig({ zapret: { activeStrategyFile: result.appliedStrategy } })
        emit('config:updated', nextCfg)
      }
      return result
    } finally {
      watchdog.setSuppressed('zapretDoctor', false)
    }
  })

  ipcMain.handle('extras:zapretCancel', () => {
    zapretDoctor.cancel()
  })

  ipcMain.handle('extras:zapretRollback', () => {
    return zapretDoctor.rollbackLatest(store.getConfig().zapret)
  })

  ipcMain.handle('extras:guardNow', () => {
    return networkGuard.enforceOnce()
  })

  ipcMain.handle('extras:panicResetNetwork', async () => {
    watchdog.bumpEpoch()
    return panicReset.runPanicReset()
  })

  // --- Hotkeys ---
  ipcMain.handle('hotkeys:getStatus', () => hotkeyManager.getStatus())

  ipcMain.handle('hotkeys:setRecordingPaused', (_ev, paused: unknown) => {
    hotkeyManager.setRecordingPaused(Boolean(paused))
  })

  ipcMain.handle('hotkeys:resetDefaults', () => {
    const nextCfg = store.patchConfig({
      hotkeys: structuredClone(DEFAULT_HOTKEYS_CONFIG)
    })
    const status = hotkeyManager.sync(nextCfg.hotkeys)
    emit('config:updated', nextCfg)
    return { config: nextCfg, status }
  })

  // --- Startup Diagnostics ---
  ipcMain.handle('diagnostics:getReport', async () => {
    return diagnostics.getLastReport() ?? diagnostics.run(store.getConfig())
  })

  ipcMain.handle('diagnostics:runCheck', async () => {
    const report = await diagnostics.run(store.getConfig())
    emit('diagnostics:updated', report)
    return report
  })

  ipcMain.handle('diagnostics:openBinDir', async () => {
    await shell.openPath(getBundledAssetDir())
  })

  ipcMain.handle('diagnostics:openLogs', async () => {
    const logPath = logger.ensureLogFile()
    shell.showItemInFolder(logPath)
  })

  ipcMain.handle('extras:launchAi', async (_ev, rawProfile: unknown) => {
    const profile = aiProfileSchema.parse(rawProfile)
    const st = singBox.getStatus()
    const port = st.state === 'connected' ? st.mixedPort : store.getConfig().network.happSocksPort
    return aiLauncher.launch(profile, port)
  })

  ipcMain.handle('config:openDataDir', async () => {
    await shell.openPath(store.getDataDir())
  })

  // --- Window controls ---
  ipcMain.on('window:minimize', () => svc.getWindow()?.minimize())
  ipcMain.on('window:toggleMaximize', () => {
    const w = svc.getWindow()
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.on('window:closeToTray', () => {
    if (store.getConfig().minimizeToTrayOnClose === false) {
      app.quit()
    } else {
      svc.getWindow()?.hide()
    }
  })
  ipcMain.on('window:quit', () => {
    app.quit()
  })

  // --- Custom Tray Popup ---
  ipcMain.on('tray:hide', () => trayWindowManager.hide())

  ipcMain.on('tray:resize', (_ev, height: unknown) => {
    if (typeof height === 'number' && Number.isFinite(height)) {
      trayWindowManager.resize(height)
    }
  })

  ipcMain.on('tray:copyText', (_ev, text: unknown) => {
    if (typeof text === 'string' && text.length > 0) {
      clipboard.writeText(text)
    }
  })

  ipcMain.handle('tray:getLastTelemetry', () => telemetry.getLastSnapshot())

  ipcMain.handle('tray:openTab', async (_ev, rawTab: unknown) => {
    const allowed: NavTabId[] = ['dashboard', 'servers', 'rules', 'speed', 'extras', 'settings']
    const tab: NavTabId = allowed.includes(rawTab as NavTabId) ? (rawTab as NavTabId) : 'dashboard'
    trayWindowManager.hide()
    const win = svc.getWindow()
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('ui:navigate', tab)
    }
  })

  ipcMain.handle('tray:importClipboard', async () => {
    const res = await importFromClipboard(store)
    if (res.ok) {
      emit('servers:updated', store.getServers())
      emit('config:updated', store.getConfig())
    }
    return res
  })

  // --- Game Auto-Swap HUD Overlay & Live Accent Sync ---
  ipcMain.on('hud:ready', (ev) => {
    gameHudManager.markReady(ev.sender)
  })

  ipcMain.on('theme:syncLiveAccent', (_ev, payload: { hex?: unknown; rgb?: unknown } | undefined) => {
    const clean = sanitizeLiveAccent(payload?.hex, payload?.rgb)
    if (clean) {
      setLiveAccent(clean)
    }
  })

  ipcMain.handle('hud:test', async (_ev, rawKind?: unknown) => {
    const cfg = store.getConfig()
    const servers = store.getServers()
    const hudCfg = cfg.gameHud ?? DEFAULT_GAME_HUD_CONFIG
    const kind: GameHudKind =
      rawKind === 'exit' ||
      rawKind === 'already-active' ||
      rawKind === 'auto-connect' ||
      rawKind === 'update-available'
        ? rawKind
        : 'enter'

    if (kind === 'update-available') {
      const accent = resolveHudAccent(cfg, getLiveAccent())
      const mainWin = svc.getWindow()
      const display =
        mainWin && !mainWin.isDestroyed()
          ? screen.getDisplayMatching(mainWin.getBounds())
          : screen.getPrimaryDisplay()
      const latest = appUpdater.getState().latest
      gameHudManager.show(
        {
          kind: 'update-available',
          corner: hudCfg.corner ?? 'top-right',
          durationMs: Math.max(hudCfg.durationMs ?? 4200, 5200),
          titleLine: 'wdskClient · Доступно обновление',
          subtitlePrefix: 'Вышла версия',
          serverName: latest?.displayVersion ?? 'v2.6.2',
          countryCode: 'UN',
          accentHex: accent.accentHex,
          accentRgb: accent.accentRgb,
          useBrandGradient: accent.useBrandGradient,
          isDisconnected: false
        },
        display
      )
      return true
    }

    const firstGame = (cfg.gameRules ?? []).find((r) => r.enabled) ?? (cfg.gameRules ?? [])[0]
    const gameName = firstGame?.displayName || firstGame?.processName?.replace(/\.exe$/i, '') || 'Rocket League'

    const targetServerId =
      kind === 'exit' || kind === 'auto-connect'
        ? cfg.activeMainServerId ?? cfg.defaultGameServerId
        : cfg.defaultGameServerId ?? cfg.activeMainServerId
    const srv = targetServerId ? servers.find((s) => s.id === targetServerId) ?? null : null
    const serverName = srv
      ? cfg.serverCustomizations?.[srv.id]?.customName || srv.name
      : kind === 'exit'
        ? 'NL Нидерланды'
        : 'DE Германия'
    const countryCode = srv?.countryCode || (kind === 'exit' ? 'NL' : 'DE')
    const latencyMs =
      srv && typeof srv.lastLatencyMs === 'number'
        ? srv.lastLatencyMs
        : kind === 'exit'
          ? 58
          : 42

    const accent = resolveHudAccent(cfg, getLiveAccent())
    const mainWin = svc.getWindow()
    const display =
      mainWin && !mainWin.isDestroyed()
        ? screen.getDisplayMatching(mainWin.getBounds())
        : screen.getPrimaryDisplay()

    const titleLine =
      kind === 'auto-connect'
        ? 'wdskClient · VPN запущен'
        : kind === 'exit'
          ? `${gameName} · Игра закрыта`
          : kind === 'already-active'
            ? `${gameName} · Актуальный сервер`
            : `${gameName} · Игровой сервер`
    const subtitlePrefix =
      kind === 'exit' ? 'Возврат:' : kind === 'already-active' ? 'Уже активен:' : undefined

    gameHudManager.show(
      {
        kind,
        corner: hudCfg.corner ?? 'top-right',
        durationMs: hudCfg.durationMs ?? 4200,
        titleLine,
        subtitlePrefix,
        serverName,
        countryCode,
        latencyMs,
        accentHex: accent.accentHex,
        accentRgb: accent.accentRgb,
        useBrandGradient: accent.useBrandGradient,
        isDisconnected: false
      },
      display
    )
  })

  // --- Built-in GitHub Releases Auto-Updater ---
  ipcMain.handle('updater:getState', () => appUpdater.getState())
  ipcMain.handle('updater:check', (_ev, manual?: unknown) => appUpdater.check(Boolean(manual)))
  ipcMain.handle('updater:downloadAndInstall', () => appUpdater.downloadAndInstall())
  ipcMain.handle('updater:cancel', () => {
    appUpdater.cancel()
  })
  ipcMain.handle('updater:openReleasePage', () => appUpdater.openReleasePage())
  ipcMain.handle('updater:openRepoPage', async () => {
    await shell.openExternal(GITHUB_REPO_URL)
  })
}
