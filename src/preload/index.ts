import { contextBridge, ipcRenderer } from 'electron'
import type { PushEventMap, WdskApi } from '../shared/types/ipc'

const api: WdskApi = {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    patch: (partial) => ipcRenderer.invoke('config:patch', partial),
    exportToFile: () => ipcRenderer.invoke('config:export'),
    importFromFile: () => ipcRenderer.invoke('config:import'),
    exportTheme: () => ipcRenderer.invoke('config:exportTheme'),
    importTheme: () => ipcRenderer.invoke('config:importTheme'),
    pickMediaFile: (kind) => ipcRenderer.invoke('config:pickMedia', kind),
    setAutoStart: (enabled) => ipcRenderer.invoke('config:setAutoStart', enabled),
    openDataDir: () => ipcRenderer.invoke('config:openDataDir')
  },
  core: {
    connect: () => ipcRenderer.invoke('core:connect'),
    disconnect: () => ipcRenderer.invoke('core:disconnect'),
    setMode: (mode) => ipcRenderer.invoke('core:setMode', mode),
    setRoutingMode: (mode) => ipcRenderer.invoke('core:setRoutingMode', mode),
    selectServer: (serverId, role) => ipcRenderer.invoke('core:selectServer', { serverId, role }),
    getStatus: () => ipcRenderer.invoke('core:getStatus'),
    launchHappMinimized: () => ipcRenderer.invoke('core:launchHapp')
  },
  servers: {
    list: () => ipcRenderer.invoke('servers:list'),
    addSubscription: (url, customName) => ipcRenderer.invoke('servers:addSub', { url, customName }),
    upsertJsonServer: (payload) => ipcRenderer.invoke('servers:upsertJson', payload),
    deleteServer: (id) => ipcRenderer.invoke('servers:deleteServer', id),
    removeSubscription: (id) => ipcRenderer.invoke('servers:removeSub', id),
    refreshSubscriptions: (id) => ipcRenderer.invoke('servers:refreshSubs', id),
    autoTestAll: () => ipcRenderer.invoke('servers:autoTestAll'),
    cancelAutoTest: () => ipcRenderer.invoke('servers:cancelAutoTest')
  },
  routing: {
    upsertDomainRule: (rule) => ipcRenderer.invoke('routing:upsertDomain', rule),
    deleteDomainRule: (id) => ipcRenderer.invoke('routing:deleteDomain', id),
    upsertAppRule: (rule) => ipcRenderer.invoke('routing:upsertApp', rule),
    deleteAppRule: (id) => ipcRenderer.invoke('routing:deleteApp', id),
    forceSyncAll: () => ipcRenderer.invoke('routing:forceSync'),
    getLiveConnections: () => ipcRenderer.invoke('routing:getLiveConnections'),
    probeDomain: (payload) => ipcRenderer.invoke('routing:probeDomain', payload),
    probeApp: (payload) => ipcRenderer.invoke('routing:probeApp', payload)
  },
  speedtest: {
    runFull: (options) => ipcRenderer.invoke('speedtest:run', options),
    cancel: () => ipcRenderer.invoke('speedtest:cancel'),
    getHistory: () => ipcRenderer.invoke('speedtest:history'),
    clearHistory: () => ipcRenderer.invoke('speedtest:clearHistory')
  },
  extras: {
    checkZapretHealth: () => ipcRenderer.invoke('extras:zapretHealth'),
    getZapretServiceStatus: () => ipcRenderer.invoke('extras:zapretServiceStatus'),
    toggleZapretService: () => ipcRenderer.invoke('extras:zapretToggleService'),
    detectOrPickZapretDir: (mode) => ipcRenderer.invoke('extras:zapretDir', mode),
    runZapretDoctor: (applyBest) => ipcRenderer.invoke('extras:zapretDoctor', applyBest),
    cancelZapretDoctor: () => ipcRenderer.invoke('extras:zapretCancel'),
    rollbackZapret: () => ipcRenderer.invoke('extras:zapretRollback'),
    enforceWinGuardNow: () => ipcRenderer.invoke('extras:guardNow'),
    panicResetNetwork: () => ipcRenderer.invoke('extras:panicResetNetwork'),
    launchAiApp: (profileId) => ipcRenderer.invoke('extras:launchAi', profileId)
  },
  hotkeys: {
    getStatus: () => ipcRenderer.invoke('hotkeys:getStatus'),
    setRecordingPaused: (paused) => ipcRenderer.invoke('hotkeys:setRecordingPaused', paused),
    resetDefaults: () => ipcRenderer.invoke('hotkeys:resetDefaults')
  },
  diagnostics: {
    getReport: () => ipcRenderer.invoke('diagnostics:getReport'),
    runCheck: () => ipcRenderer.invoke('diagnostics:runCheck'),
    openBinDir: () => ipcRenderer.invoke('diagnostics:openBinDir'),
    openLogs: () => ipcRenderer.invoke('diagnostics:openLogs')
  },
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggleMaximize'),
    closeToTray: () => ipcRenderer.send('window:closeToTray'),
    quit: () => ipcRenderer.send('window:quit')
  },
  tray: {
    hide: () => ipcRenderer.send('tray:hide'),
    resize: (height) => ipcRenderer.send('tray:resize', height),
    openTab: (tab) => ipcRenderer.invoke('tray:openTab', tab),
    importClipboard: () => ipcRenderer.invoke('tray:importClipboard'),
    copyText: (text) => ipcRenderer.send('tray:copyText', text),
    getLastTelemetry: () => ipcRenderer.invoke('tray:getLastTelemetry')
  },
  hud: {
    test: (kind) => ipcRenderer.invoke('hud:test', kind),
    ready: () => ipcRenderer.send('hud:ready')
  },
  theme: {
    syncLiveAccent: (hex, rgb) => ipcRenderer.send('theme:syncLiveAccent', { hex, rgb })
  },
  updater: {
    getState: () => ipcRenderer.invoke('updater:getState'),
    check: (manual) => ipcRenderer.invoke('updater:check', manual),
    downloadAndInstall: () => ipcRenderer.invoke('updater:downloadAndInstall'),
    cancel: () => ipcRenderer.invoke('updater:cancel'),
    openReleasePage: () => ipcRenderer.invoke('updater:openReleasePage'),
    openRepoPage: () => ipcRenderer.invoke('updater:openRepoPage')
  },
  onEvent: <K extends keyof PushEventMap>(
    channel: K,
    cb: (payload: PushEventMap[K]) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PushEventMap[K]): void => {
      cb(payload)
    }
    ipcRenderer.on(channel, listener)
    return () => {
      ipcRenderer.removeListener(channel, listener)
    }
  }
}

contextBridge.exposeInMainWorld('wdsk', api)
