import fs from 'fs'
import path from 'path'
import { app, BrowserWindow, nativeImage, protocol, screen, session, Tray, net as electronNet } from 'electron'
import { pathToFileURL } from 'url'
import type { PushEventMap } from '../shared/types/ipc'
import { ConfigStore } from './storage/ConfigStore'
import { HappBridgeManager } from './core/HappBridgeManager'
import { SingBoxManager } from './core/SingBoxManager'
import { TelemetryService } from './network/TelemetryService'
import { ServerLatencyTester } from './network/ServerLatencyTester'
import { RoutingSyncService } from './network/RoutingSyncService'
import { NetworkGuardService } from './network/NetworkGuardService'
import { SpeedtestService } from './network/SpeedtestService'
import { TunnelWatchdogService } from './network/TunnelWatchdogService'
import { PanicResetService } from './network/PanicResetService'
import { RuleProbeService } from './network/RuleProbeService'
import { SubscriptionScheduler } from './core/SubscriptionScheduler'
import { WinHelperBridge } from './system/WinHelperBridge'
import { AppLogger } from './system/AppLogger'
import { ProcessWatcher, type ProcessPollSnapshot } from './system/ProcessWatcher'
import { GameAutoSwitchController } from './system/GameAutoSwitchController'
import { AiLauncherService } from './system/AiLauncherService'
import { ZapretDoctorService } from './system/ZapretDoctorService'
import { HotkeyManager } from './system/HotkeyManager'
import { StartupDiagnosticsService } from './system/StartupDiagnosticsService'
import { AppUpdaterService } from './system/AppUpdaterService'
import { TrayWindowManager } from './tray/TrayWindowManager'
import {
  GameHudWindowManager,
  parseHexToRgb,
  resolveHudAccent,
  type LiveAccentColor
} from './hud/GameHudWindowManager'
import { DEFAULT_GAME_HUD_CONFIG } from '../shared/constants'
import { registerIpcHandlers } from './ipc/registerHandlers'
import { configureDefaultSessionSecurity, hardenWindow } from './security/windowHardening'
import type { HotkeyAction, RoutingMode } from '../shared/types/config'

// Windows Task Manager / Shell grouping & icon consistency
app.setAppUserModelId('com.wdsk.client')

// Required on Windows when running elevated (requireAdministrator) from a user-profile folder
// (prevents Chromium AppContainer sandbox error_code=18 on GPU/Renderer spawn; preload still runs with sandbox: true)
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('no-sandbox')
}

// RAM-conscious Chromium switches (safe for backdrop-filter, CSS animations & video playback)
app.commandLine.appendSwitch('num-raster-threads', '2')
app.commandLine.appendSwitch('renderer-process-limit', '2')
app.commandLine.appendSwitch('disable-http-cache')
app.commandLine.appendSwitch(
  'disable-features',
  'SpareRendererForSitePerProcess,BackForwardCache,MediaRouter,DialMediaRouteProvider'
)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192')

// Register custom protocol for safe local wallpapers (images, GIF, MP4/WebM) and SVGs
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'wdsk-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false
    }
  }
])

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
  process.exit(0)
}

let mainWindow: BrowserWindow | null = null
let recreateMainWindow: (() => BrowserWindow) | null = null
let tray: Tray | null = null
let trayWindowManager: TrayWindowManager | null = null
let gameHudManager: GameHudWindowManager | null = null
let lastLiveAccent: LiveAccentColor | null = null
let appLogger: AppLogger | null = null
let isQuitting = false

function getLiveMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

function resolveResource(relPath: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, relPath)
  }
  return path.join(app.getAppPath(), 'resources', relPath)
}

function emit<K extends keyof PushEventMap>(channel: K, payload: PushEventMap[K]): void {
  if (channel === 'app:notice') {
    const n = payload as PushEventMap['app:notice']
    if (n.level === 'error') {
      appLogger?.error('notice', `${n.title}: ${n.message}`)
    } else if (n.level === 'warn') {
      appLogger?.warn('notice', `${n.title}: ${n.message}`)
    } else {
      appLogger?.info('notice', `${n.title}: ${n.message}`)
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    const skipMainTick =
      channel === 'telemetry:tick' && (!mainWindow.isVisible() || mainWindow.isMinimized())
    if (!skipMainTick) {
      mainWindow.webContents.send(channel, payload)
    }
  }
  const trayWin = trayWindowManager?.getWindow()
  if (
    trayWin &&
    !trayWin.isDestroyed() &&
    channel !== 'ui:navigate' &&
    channel !== 'window:visibility' &&
    channel !== 'updater:state'
  ) {
    if (channel === 'telemetry:tick' && !trayWin.isVisible()) return
    trayWin.webContents.send(channel, payload)
  }
}

function createWindow(
  startMinimized: boolean,
  shouldHideOnClose: () => boolean,
  onVisibilityChanged?: (hidden: boolean) => void
): BrowserWindow {
  const iconPath = resolveResource(path.join('icons', 'app.ico'))
  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 780,
    minHeight: 580,
    frame: false,
    backgroundColor: '#070a12',
    show: !startMinimized,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: true
    }
  })

  const rendererHtmlPath = path.join(__dirname, '../renderer/index.html')
  hardenWindow(win, {
    rendererUrl: process.env.ELECTRON_RENDERER_URL,
    rendererHtmlPath
  })

  let hideTrimTimer: NodeJS.Timeout | null = null
  const clearHideTrim = (): void => {
    if (hideTrimTimer) {
      clearTimeout(hideTrimTimer)
      hideTrimTimer = null
    }
  }

  const handleVisibility = (hidden: boolean): void => {
    clearHideTrim()
    if (!win.isDestroyed()) {
      win.webContents.send('window:visibility', { hidden })
    }
    onVisibilityChanged?.(hidden)
    if (hidden) {
      hideTrimTimer = setTimeout(() => {
        hideTrimTimer = null
        if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return
        void win.webContents.session.clearCache().catch(() => undefined)
      }, 3500)
    }
  }

  win.on('hide', () => handleVisibility(true))
  win.on('minimize', () => handleVisibility(true))
  win.on('show', () => handleVisibility(false))
  win.on('restore', () => handleVisibility(false))
  win.on('closed', () => {
    clearHideTrim()
    if (mainWindow === win) {
      mainWindow = null
    }
  })

  let rendererReloadTimestamps: number[] = []
  win.webContents.on('render-process-gone', (_ev, details) => {
    if (isQuitting || details.reason === 'clean-exit' || win.isDestroyed()) return
    appLogger?.error(
      'renderer',
      `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`
    )
    const now = Date.now()
    rendererReloadTimestamps = rendererReloadTimestamps.filter((ts) => now - ts < 60_000)
    if (rendererReloadTimestamps.length >= 3) return
    rendererReloadTimestamps.push(now)
    win.reload()
  })

  win.on('close', (e) => {
    if (!isQuitting && shouldHideOnClose()) {
      e.preventDefault()
      win.hide()
    }
  })

  win.webContents.once('did-finish-load', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('window:visibility', { hidden: !win.isVisible() || win.isMinimized() })
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    const targetUrl = startMinimized
      ? `${process.env.ELECTRON_RENDERER_URL}?minimized=1`
      : process.env.ELECTRON_RENDERER_URL
    void win.loadURL(targetUrl)
  } else {
    void win.loadFile(
      path.join(__dirname, '../renderer/index.html'),
      startMinimized ? { query: { minimized: '1' } } : undefined
    )
  }

  return win
}

function updateTrayIcon(state: string, mode: string, serverName?: string): void {
  if (!tray || tray.isDestroyed()) return
  const file =
    state === 'connected'
      ? mode === 'happ-bridge'
        ? 'tray-bridge.png'
        : 'tray-active.png'
      : 'tray-idle.png'
  const p = resolveResource(path.join('icons', file))
  if (fs.existsSync(p)) {
    tray.setImage(nativeImage.createFromPath(p))
  }
  const suffix = serverName ? ` · ${serverName}` : ''
  const label =
    state === 'connected'
      ? `wdskClient — Подключено${suffix}`
      : state === 'connecting' || state === 'reloading'
        ? `wdskClient — Подключение${suffix}...`
        : 'wdskClient — Отключено'
  tray.setToolTip(label)
}

app.on('second-instance', () => {
  if (isQuitting) return
  const win = getLiveMainWindow() ?? recreateMainWindow?.() ?? null
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

void app.whenReady().then(async () => {
  configureDefaultSessionSecurity(session.defaultSession, {
    isDev: Boolean(process.env.ELECTRON_RENDERER_URL)
  })
  const store = new ConfigStore()
  const logger = new AppLogger(store.getDataDir())
  appLogger = logger
  logger.info(
    'app',
    `startup version=${app.getVersion()} packaged=${app.isPackaged} minimized=${process.argv.includes('--minimized')}`
  )

  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? `${reason.message} ${reason.stack ?? ''}` : String(reason)
    logger.error('main', `unhandledRejection: ${msg}`)
  })
  const initialAccent = parseHexToRgb(store.getConfig().theme?.ambilight?.lastLiveAccentHex)
  if (initialAccent) {
    lastLiveAccent = initialAccent
  }
  let lastPersistedAccent: LiveAccentColor | null = initialAccent
  let liveAccentSaveTimer: NodeJS.Timeout | null = null

  const colorDelta = (a: LiveAccentColor | null, b: LiveAccentColor): number => {
    if (!a) return Infinity
    const [ar, ag, ab] = a.rgb.split(',').map((v) => Number(v.trim()))
    const [br, bg, bb] = b.rgb.split(',').map((v) => Number(v.trim()))
    return Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb)
  }

  const flushLiveAccentToStore = (): void => {
    if (liveAccentSaveTimer) {
      clearTimeout(liveAccentSaveTimer)
      liveAccentSaveTimer = null
    }
    if (!lastLiveAccent) return
    if (lastPersistedAccent?.hex === lastLiveAccent.hex) return
    lastPersistedAccent = lastLiveAccent
    // Persist silently without emitting config:updated to avoid unnecessary renderer churn
    store.patchConfig({ theme: { ambilight: { lastLiveAccentHex: lastLiveAccent.hex } } })
  }

  const schedulePersistLiveAccent = (color: LiveAccentColor): void => {
    lastLiveAccent = color
    if (colorDelta(lastPersistedAccent, color) < 24) return
    if (liveAccentSaveTimer) clearTimeout(liveAccentSaveTimer)
    liveAccentSaveTimer = setTimeout(() => {
      liveAccentSaveTimer = null
      flushLiveAccentToStore()
    }, 8_000)
  }
  const winHelper = new WinHelperBridge()
  const happBridge = new HappBridgeManager()
  const routingSync = new RoutingSyncService()
  const latencyTester = new ServerLatencyTester()
  const speedtest = new SpeedtestService()
  const aiLauncher = new AiLauncherService(winHelper)
  const zapretDoctor = new ZapretDoctorService(store.getDataDir())
  const diagnostics = new StartupDiagnosticsService()
  diagnostics.setSanitizedMediaCount(store.getSanitizedMediaCount())

  let watchdogRef: TunnelWatchdogService | null = null
  let processWatcherRef: ProcessWatcher | null = null

  const telemetry = new TelemetryService(
    (tick) => emit('telemetry:tick', tick),
    (ip) => emit('telemetry:ip', ip)
  )

  const singBox = new SingBoxManager(
    store.getDataDir(),
    happBridge,
    (status) => {
      emit('core:state', status)
      watchdogRef?.onStatusChanged(status)
      const cfg = store.getConfig()
      const servers = store.getServers()
      const activeSrv =
        servers.find((s) => s.id === cfg.activeMainServerId) ??
        servers.find((s) => s.id === status.activeMainServerId)
      const srvName = activeSrv
        ? cfg.serverCustomizations?.[activeSrv.id]?.customName || activeSrv.name
        : undefined
      updateTrayIcon(status.state, status.mode, srvName)
    },
    logger
  )

  await singBox.cleanupOrphanProcess()
  await routingSync.startPacServer().catch(() => 0)
  routingSync.syncZenPac(store.getConfig(), store.getConfig().network.mixedPort)

  const networkGuard = new NetworkGuardService(
    store.getDataDir(),
    winHelper,
    () => store.getConfig(),
    () => singBox.getStatus().mixedPort,
    () => singBox.getStatus().state === 'connected',
    () => routingSync.getPacUrl()
  )

  const connectOrReload = async (forceTun?: boolean) => {
    watchdogRef?.bumpEpoch()
    let cfg = store.getConfig()
    if (cfg.mode !== 'core') {
      cfg = store.patchConfig({ mode: 'core' })
    }
    const servers = store.getServers()
    const mainServer = servers.find((s) => s.id === cfg.activeMainServerId) ?? servers[0] ?? null
    const gameServer =
      servers.find((s) => s.id === cfg.defaultGameServerId) ??
      servers.find((s) => s.udpGameSafe) ??
      null

    const effectiveTun =
      forceTun !== undefined
        ? forceTun
        : cfg.network.routingMode === 'tun' ||
          cfg.network.tunEnabled ||
          Boolean(processWatcherRef?.isAppOrGameActive())

    const diagReport = diagnostics.getLastReport()
    if (effectiveTun && diagReport && !diagReport.isAdmin) {
      emit('app:notice', {
        level: 'warn',
        title: 'Для TUN нужны права администратора',
        message: 'Запустите wdskClient от имени администратора — иначе перехват приложений (Telegram, игры и т.д.) не сможет создать TUN-адаптер.'
      })
    }

    const st = await singBox.start(cfg, mainServer, gameServer, effectiveTun, servers)
    if (st.state === 'connected') {
      telemetry.start(st.mixedPort, st.clashApiPort, singBox.getClashSecret())
      routingSync.syncZenPac(cfg, st.mixedPort)
      await networkGuard.enforceOnce()
    } else {
      telemetry.stop()
    }
    return st
  }

  const hotSwitchOrReload = async (
    role: 'main' | 'game',
    serverId: string,
    forceTun?: boolean
  ) => {
    const cur = singBox.getStatus()
    const cfg = store.getConfig()
    if (
      cur.state === 'connected' &&
      cur.mode === 'core' &&
      (forceTun === undefined || forceTun === cur.tunActive)
    ) {
      const syncGame = role === 'main' && !cfg.defaultGameServerId
      const res = await singBox.hotSwitchServer(role, serverId, syncGame)
      if (res.swapped) {
        watchdogRef?.bumpEpoch()
        if (role === 'main') {
          telemetry.onHotSwapped()
        }
        return res.status
      }
    }
    return connectOrReload(forceTun)
  }

  const watchdog = new TunnelWatchdogService({
    getConfig: () => store.getConfig(),
    getServers: () => store.getServers(),
    getStatus: () => singBox.getStatus(),
    reconnectCurrent: () => connectOrReload(),
    selectAndReconnect: async (serverId: string) => {
      const nextCfg = store.patchConfig({ activeMainServerId: serverId, mode: 'core' })
      emit('config:updated', nextCfg)
      return hotSwitchOrReload('main', serverId)
    },
    emitNotice: (notice) => emit('app:notice', notice),
    logger
  })
  watchdogRef = watchdog

  const panicReset = new PanicResetService(
    store.getDataDir(),
    singBox,
    telemetry,
    networkGuard,
    zapretDoctor,
    () => store.getConfig().zapret.serviceName
  )

  const subscriptionScheduler = new SubscriptionScheduler(
    store,
    (servers, nextCfg) => {
      emit('servers:updated', servers)
      emit('config:updated', nextCfg)
    },
    () => {
      const st = singBox.getStatus()
      return st.state === 'connected' ? st.mixedPort : undefined
    }
  )

  const handleHotkeyAction = (action: HotkeyAction): void => {
    void (async () => {
      try {
        if (action === 'toggleWindow') {
          trayWindowManager?.hide()
          if (!mainWindow || mainWindow.isDestroyed()) return
          if (mainWindow.isVisible() && mainWindow.isFocused()) {
            mainWindow.hide()
          } else {
            if (mainWindow.isMinimized()) mainWindow.restore()
            mainWindow.show()
            mainWindow.focus()
          }
          return
        }
        if (action === 'toggleConnect') {
          const st = singBox.getStatus()
          if (st.state === 'connected' || st.state === 'connecting' || st.state === 'reloading') {
            watchdog.bumpEpoch()
            telemetry.stop()
            await singBox.stop()
            await networkGuard.enforceOnce()
            emit('app:notice', {
              level: 'info',
              title: 'Хоткей: VPN отключён',
              message: 'Туннель остановлен'
            })
          } else {
            const next = await connectWithInitialWatcherSync()
            emit('app:notice', {
              level: next.state === 'connected' ? 'success' : 'warn',
              title: next.state === 'connected' ? 'Хоткей: VPN подключён' : 'Хоткей: ошибка VPN',
              message: next.error ?? 'Туннель активен'
            })
          }
          return
        }
        if (action === 'nextServer') {
          const servers = store.getServers()
          if (servers.length === 0) return
          const cfg = store.getConfig()
          const curIdx = servers.findIndex((s) => s.id === cfg.activeMainServerId)
          const nextSrv = servers[(curIdx + 1) % servers.length]
          const nextCfg = store.patchConfig({ activeMainServerId: nextSrv.id, mode: 'core' })
          emit('config:updated', nextCfg)
          const displayName = cfg.serverCustomizations?.[nextSrv.id]?.customName || nextSrv.name
          emit('app:notice', {
            level: 'info',
            title: 'Хоткей: смена сервера',
            message: `Выбран сервер: ${displayName}`
          })
          if (singBox.getStatus().state === 'connected') {
            await hotSwitchOrReload('main', nextSrv.id)
          }
          return
        }
        if (action === 'cycleRoutingMode') {
          const order: RoutingMode[] = ['hybrid', 'system-proxy', 'tun']
          const labels: Record<RoutingMode, string> = {
            hybrid: 'Гибрид (PAC + Zapret)',
            'system-proxy': 'Системный прокси',
            tun: 'Весь ПК (TUN)'
          }
          const cur = store.getConfig().network.routingMode ?? 'hybrid'
          const nextMode = order[(order.indexOf(cur) + 1) % order.length]
          const nextCfg = store.patchConfig({
            network: { routingMode: nextMode, tunEnabled: nextMode === 'tun' }
          })
          emit('config:updated', nextCfg)
          emit('app:notice', {
            level: 'info',
            title: 'Хоткей: режим маршрутизации',
            message: labels[nextMode]
          })
          if (singBox.getStatus().state === 'connected') {
            await syncAppWatcherBeforeReload()
            await connectOrReload()
          } else {
            await networkGuard.enforceOnce()
          }
          return
        }
        if (action === 'toggleZapret') {
          const res = await zapretDoctor.toggleService(store.getConfig().zapret.serviceName)
          emit('app:notice', {
            level: res.error ? 'warn' : 'info',
            title: res.running ? 'Хоткей: Zapret включён' : 'Хоткей: Zapret отключён',
            message: res.error ?? 'Статус службы Zapret обновлён'
          })
        }
      } catch {
        // ignore transient hotkey error
      }
    })()
  }

  const hotkeyManager = new HotkeyManager(handleHotkeyAction)

  const gameAutoSwitch = new GameAutoSwitchController({
    getConfig: () => store.getConfig(),
    getServers: () => store.getServers(),
    getStatus: () => singBox.getStatus(),
    setActiveMainServer: (serverId) => {
      const nextCfg = store.patchConfig({ activeMainServerId: serverId, mode: 'core' })
      emit('config:updated', nextCfg)
      return nextCfg
    },
    connectOrReload: (forceTun) => connectOrReload(forceTun),
    hotSwitchServer: async (role, serverId) => {
      const cfg = store.getConfig()
      const res = await singBox.hotSwitchServer(role, serverId, role === 'main' && !cfg.defaultGameServerId)
      if (res.swapped && role === 'main') {
        watchdog.bumpEpoch()
        telemetry.onHotSwapped()
      }
      return res
    },
    disconnect: async () => {
      watchdog.bumpEpoch()
      telemetry.stop()
      await singBox.stop()
      await networkGuard.enforceOnce()
    },
    emitGameDetected: (ev) => emit('process:gameDetected', ev),
    emitNotice: (notice) => emit('app:notice', notice),
    logger,
    emitGameHud: (trigger) => {
      const cfg = store.getConfig()
      const hudCfg = cfg.gameHud ?? DEFAULT_GAME_HUD_CONFIG
      if (!hudCfg.enabled) return
      const accent = resolveHudAccent(cfg, lastLiveAccent)
      const isExit = trigger.kind === 'exit'
      const isAlreadyActive = trigger.kind === 'already-active'
      const isDisconnected = isExit && trigger.wasConnected === false
      const titleLine = isExit
        ? `${trigger.gameName} · Игра закрыта`
        : isAlreadyActive
          ? `${trigger.gameName} · Актуальный сервер`
          : `${trigger.gameName} · Игровой сервер`
      const subtitlePrefix = isExit
        ? isDisconnected
          ? 'VPN выкл ·'
          : 'Возврат:'
        : isAlreadyActive
          ? 'Уже активен:'
          : undefined
      gameHudManager?.show(
        {
          kind: trigger.kind,
          corner: hudCfg.corner ?? 'top-right',
          durationMs: hudCfg.durationMs ?? 4200,
          titleLine,
          subtitlePrefix,
          serverName: trigger.serverName,
          countryCode: trigger.countryCode,
          latencyMs: trigger.latencyMs,
          accentHex: accent.accentHex,
          accentRgb: accent.accentRgb,
          useBrandGradient: accent.useBrandGradient,
          isDisconnected
        },
        screen.getPrimaryDisplay()
      )
    }
  })

  let gameSwitchChain: Promise<void> = Promise.resolve()
  const processWatcher = new ProcessWatcher(
    winHelper,
    () => store.getConfig(),
    (ev) => {
      gameSwitchChain = gameSwitchChain
        .then(() => gameAutoSwitch.handleProcessStateChange(ev))
        .catch(() => {
          // ignore transient switch error
        })
    },
    (reconcile) => {
      const cfg = store.getConfig()
      const st = singBox.getStatus()
      if (st.state !== 'connected') return
      const desiredTun =
        cfg.network.routingMode === 'tun' ||
        cfg.network.tunEnabled ||
        reconcile.hasActiveApp ||
        reconcile.hasActiveGame
      if (st.tunActive !== desiredTun) {
        gameSwitchChain = gameSwitchChain
          .then(async () => {
            const freshSt = singBox.getStatus()
            const freshCfg = store.getConfig()
            if (freshSt.state !== 'connected') return
            const freshDesired =
              freshCfg.network.routingMode === 'tun' ||
              freshCfg.network.tunEnabled ||
              processWatcher.isAppOrGameActive()
            if (freshSt.tunActive !== freshDesired) {
              logger.warn('watcher', `TUN drift detected (${freshSt.tunActive} -> ${freshDesired}), reconciling`)
              gameAutoSwitch.syncActiveApps(processWatcher.getActiveAppProcesses())
              await connectOrReload(freshDesired)
            }
          })
          .catch(() => {
            // ignore transient reconcile error
          })
      }
    }
  )
  processWatcherRef = processWatcher

  const syncAppWatcherBeforeReload = async (opts?: { silentAll?: boolean }): Promise<ProcessPollSnapshot> => {
    const snap = await processWatcher.syncNow(opts?.silentAll ? { silent: true } : { silentApps: true })
    gameAutoSwitch.syncActiveApps(snap.activeApps)
    return snap
  }

  /**
   * Connects VPN cleanly when previously disconnected (startup auto-connect, manual Connect, or hotkey):
   * 1) Polls running apps/games SILENTLY first so `connectOrReload()` brings up TUN in 1 single start
   *    without firing a premature `kind: 'game'` event while `state === 'disconnected'` (which would
   *    record `wasConnected: false` and wrongly disconnect VPN when the game later closes).
   * 2) Once connected, if a game is already running, notifies `GameAutoSwitchController` while
   *    `state === 'connected'` so it either shows "Актуальный сервер" (0 reloads) or hot-swaps to the
   *    game server with `wasConnected: true`.
   */
  const connectWithInitialWatcherSync = async () => {
    const snap = await syncAppWatcherBeforeReload({ silentAll: true }).catch(
      (): ProcessPollSnapshot => ({ activeGame: null, activeApps: [] })
    )
    gameAutoSwitch.markUserConnected()
    const st = await connectOrReload()
    if (st.state === 'connected' && snap.activeGame) {
      const gameName = snap.activeGame
      gameSwitchChain = gameSwitchChain
        .then(() =>
          gameAutoSwitch.handleProcessStateChange({
            kind: 'game',
            processName: gameName,
            active: true
          })
        )
        .catch(() => {
          // ignore transient switch error
        })
      await gameSwitchChain
    }
    return singBox.getStatus()
  }
  const ruleProbe = new RuleProbeService(() => singBox.getStatus(), winHelper, diagnostics)

  // Handle wdsk-media://local/?path=... safely (block UNC, require local file, sandbox SVG)
  const ALLOWED_MEDIA_EXTS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.avif',
    '.bmp',
    '.jfif',
    '.gif',
    '.mp4',
    '.webm',
    '.mov',
    '.m4v',
    '.ogv',
    '.ogg',
    '.svg'
  ])
  protocol.handle('wdsk-media', async (request) => {
    try {
      const url = new URL(request.url)
      const rawPath = url.searchParams.get('path') ?? ''
      if (!rawPath || /^(\\\\|\/\/)/.test(rawPath) || !path.isAbsolute(rawPath)) {
        return new Response('Forbidden', { status: 403 })
      }
      const resolved = path.resolve(rawPath)
      const ext = path.extname(resolved).toLowerCase()
      if (!ALLOWED_MEDIA_EXTS.has(ext) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return new Response('Not Found', { status: 404 })
      }
      const resp = await electronNet.fetch(pathToFileURL(resolved).toString(), {
        headers: request.headers
      })
      const headers = new Headers(resp.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      headers.set('Cache-Control', 'no-store')
      if (ext === '.svg') {
        headers.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
      }
      return new Response(resp.body, { status: resp.status, headers })
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })

  trayWindowManager = new TrayWindowManager(
    path.join(__dirname, '../preload/index.js'),
    process.env.ELECTRON_RENDERER_URL,
    path.join(__dirname, '../renderer/index.html')
  )

  gameHudManager = new GameHudWindowManager(
    path.join(__dirname, '../preload/index.js'),
    process.env.ELECTRON_RENDERER_URL,
    path.join(__dirname, '../renderer/index.html')
  )

  let quitCleanupStarted = false
  let quitCleanupDone = false
  let appUpdaterRef: AppUpdaterService | null = null

  const runGracefulShutdown = async (): Promise<void> => {
    if (quitCleanupStarted) return
    quitCleanupStarted = true
    isQuitting = true
    appUpdaterRef?.stop()
    flushLiveAccentToStore()
    store.flushSync()
    trayWindowManager?.destroy()
    gameHudManager?.destroy()
    hotkeyManager.dispose()
    watchdog.stop()
    subscriptionScheduler.stop()
    if (tray && !tray.isDestroyed()) {
      tray.destroy()
      tray = null
    }
    processWatcher.stop()
    networkGuard.stop()
    telemetry.stop()
    zapretDoctor.cancel()
    try {
      await Promise.race([
        (async () => {
          await singBox.stop()
          await networkGuard.enforceOnce(true)
        })(),
        new Promise<void>((resolve) => setTimeout(resolve, 4500))
      ])
    } catch {
      // Never block shutdown on cleanup failure
    } finally {
      routingSync.stopPacServer()
      const liveMain = getLiveMainWindow()
      if (liveMain) {
        liveMain.removeAllListeners('close')
        liveMain.destroy()
        mainWindow = null
      }
      quitCleanupDone = true
    }
  }

  const appUpdater = new AppUpdaterService({
    getProxyPort: () => {
      const st = singBox.getStatus()
      return st.state === 'connected' ? st.mixedPort : null
    },
    emitState: (state) => emit('updater:state', state),
    onUpdateDiscovered: (latest) => {
      // When main window is open & focused, the clickable in-app update toast in App.tsx handles it cleanly
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.isVisible() &&
        !mainWindow.isMinimized() &&
        mainWindow.isFocused()
      ) {
        return
      }
      const freshCfg = store.getConfig()
      const hudCfg = freshCfg.gameHud ?? DEFAULT_GAME_HUD_CONFIG
      const accent = resolveHudAccent(freshCfg, lastLiveAccent)
      const display =
        mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()
          ? screen.getDisplayMatching(mainWindow.getBounds())
          : screen.getPrimaryDisplay()
      gameHudManager?.show(
        {
          kind: 'update-available',
          corner: hudCfg.corner ?? 'top-right',
          durationMs: Math.max(hudCfg.durationMs ?? 4200, 5200),
          titleLine: 'wdskClient · Доступно обновление',
          subtitlePrefix: 'Вышла версия',
          serverName: latest.displayVersion,
          countryCode: 'UN',
          accentHex: accent.accentHex,
          accentRgb: accent.accentRgb,
          useBrandGradient: accent.useBrandGradient,
          isDisconnected: false
        },
        display
      )
    },
    prepareBeforeInstall: () => runGracefulShutdown(),
    quitForInstall: () => {
      quitCleanupDone = true
      isQuitting = true
      app.exit(0)
    }
  })
  appUpdaterRef = appUpdater

  registerIpcHandlers({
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
    getLiveAccent: () => lastLiveAccent,
    setLiveAccent: (color) => {
      schedulePersistLiveAccent(color)
    },
    ruleProbe,
    processWatcher,
    logger,
    syncAppWatcherBeforeReload,
    connectWithInitialWatcherSync,
    waitForGameSwitchChain: () => gameSwitchChain,
    getWindow: () => getLiveMainWindow(),
    emit,
    connectOrReload,
    hotSwitchOrReload
  })

  const buildMainWindow = (minimized: boolean): BrowserWindow =>
    createWindow(
      minimized,
      () => store.getConfig().minimizeToTrayOnClose !== false,
      (hidden) => {
        const win = getLiveMainWindow()
        if (!hidden && win) {
          const { tick } = telemetry.getLastSnapshot()
          if (tick) {
            win.webContents.send('telemetry:tick', tick)
          }
          appUpdater.checkIfStale()
        }
      }
    )

  recreateMainWindow = () => {
    const existing = getLiveMainWindow()
    if (existing) return existing
    mainWindow = buildMainWindow(false)
    return mainWindow
  }

  const startMinimized = process.argv.includes('--minimized')
  mainWindow = buildMainWindow(startMinimized)
  // Tray popup window is now created lazily on first right-click and reaped after 35s idle (saves ~90 MB RAM)

  // Setup System Tray with custom violet-blue glass popup menu on right-click
  const trayIconPath = resolveResource(path.join('icons', 'tray-idle.png'))
  tray = new Tray(
    fs.existsSync(trayIconPath) ? nativeImage.createFromPath(trayIconPath) : nativeImage.createEmpty()
  )
  tray.setToolTip('wdskClient — Отключено')

  tray.on('click', () => {
    if (isQuitting) return
    trayWindowManager?.hide()
    const existing = getLiveMainWindow()
    if (!existing) {
      const recreated = recreateMainWindow?.() ?? null
      if (!recreated || recreated.isDestroyed()) return
      recreated.show()
      recreated.focus()
      return
    }
    if (existing.isVisible() && !existing.isMinimized()) {
      existing.hide()
    } else {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
    }
  })

  tray.on('right-click', () => {
    if (isQuitting || !tray || tray.isDestroyed()) return
    trayWindowManager?.toggle(tray)
  })

  networkGuard.start()
  processWatcher.start()
  watchdog.start()
  subscriptionScheduler.start()
  appUpdater.start()
  hotkeyManager.sync(store.getConfig().hotkeys)

  // Run non-blocking startup diagnostics (missing binaries / Defender / foreign WinDivert)
  setTimeout(() => {
    void diagnostics.run(store.getConfig()).then((report) => {
      logger.info(
        'diag',
        `isAdmin=${report.isAdmin} missing=[${report.missingBinaries.join(',')}] foreignDpi=${report.conflictingDpiProcesses.length}`
      )
      emit('diagnostics:updated', report)
    })
  }, 1600)

  let startupAutoConnectHudShown = false
  if (store.getConfig().autoConnectOnLaunch) {
    setTimeout(() => {
      if (singBox.getStatus().state === 'disconnected') {
        void connectWithInitialWatcherSync()
          .then((st) => {
            if (startupAutoConnectHudShown || st.state !== 'connected') return
            startupAutoConnectHudShown = true
            const freshCfg = store.getConfig()
            const hudCfg = freshCfg.gameHud ?? DEFAULT_GAME_HUD_CONFIG
            if (hudCfg.showOnAutoConnect === false) return
            const servers = store.getServers()
            const activeId = st.activeMainServerId ?? freshCfg.activeMainServerId
            const srv = activeId ? servers.find((s) => s.id === activeId) ?? null : null
            const serverName =
              st.mode === 'happ-bridge'
                ? 'Happ Bridge'
                : srv
                  ? freshCfg.serverCustomizations?.[srv.id]?.customName || srv.name
                  : 'Активный сервер'
            const accent = resolveHudAccent(freshCfg, lastLiveAccent)
            gameHudManager?.show(
              {
                kind: 'auto-connect',
                corner: hudCfg.corner ?? 'top-right',
                durationMs: hudCfg.durationMs ?? 4200,
                titleLine: 'wdskClient · VPN запущен',
                serverName,
                countryCode: srv?.countryCode || 'UN',
                latencyMs: typeof srv?.lastLatencyMs === 'number' ? srv.lastLatencyMs : null,
                accentHex: accent.accentHex,
                accentRgb: accent.accentRgb,
                useBrandGradient: accent.useBrandGradient,
                isDisconnected: false
              },
              screen.getPrimaryDisplay()
            )
          })
          .catch(() => undefined)
      }
    }, 1200)
  }

  app.on('window-all-closed', () => {
    if (!isQuitting && store.getConfig().minimizeToTrayOnClose !== false && tray && !tray.isDestroyed()) {
      return
    }
    app.quit()
  })

  app.on('before-quit', (e) => {
    if (quitCleanupDone) return
    e.preventDefault()
    if (quitCleanupStarted) return
    void runGracefulShutdown().finally(() => {
      // Force-exit once graceful cleanup completes so no hidden popup/HUD close handler can veto exit
      app.exit(0)
    })
  })

  app.on('will-quit', () => {
    hotkeyManager.dispose()
  })
})
