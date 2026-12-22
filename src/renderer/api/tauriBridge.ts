import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { PushEventMap, WdskApi } from '../../shared/types/ipc'
import { isTauriRuntime } from './mediaUrl'

function notImplemented2B(feature: string): Promise<never> {
  return invoke<never>('stage_2b_stub', { feature })
}

export function createTauriWdskApi(): WdskApi {
  return {
    config: {
      get: () => invoke('config_get'),
      patch: (partial) => invoke('config_patch', { partial }),
      exportToFile: () => invoke('config_export'),
      importFromFile: () => invoke('config_import'),
      exportTheme: () => notImplemented2B('config:exportTheme'),
      importTheme: () => notImplemented2B('config:importTheme'),
      pickMediaFile: (kind) => invoke('config_pick_media', { kind }),
      setAutoStart: (enabled) => invoke('config_set_auto_start', { enabled }),
      openDataDir: () => invoke('config_open_data_dir')
    },
    core: {
      connect: () => notImplemented2B('core:connect'),
      disconnect: () => invoke('core_disconnect'),
      setMode: () => notImplemented2B('core:setMode'),
      setRoutingMode: () => notImplemented2B('core:setRoutingMode'),
      selectServer: () => notImplemented2B('core:selectServer'),
      getStatus: () => invoke('core_get_status'),
      launchHappMinimized: () => notImplemented2B('core:launchHapp')
    },
    servers: {
      list: () => invoke('servers_list'),
      addSubscription: () => notImplemented2B('servers:addSubscription'),
      upsertJsonServer: () => notImplemented2B('servers:upsertJsonServer'),
      deleteServer: () => notImplemented2B('servers:deleteServer'),
      removeSubscription: () => notImplemented2B('servers:removeSubscription'),
      refreshSubscriptions: () => notImplemented2B('servers:refreshSubscriptions'),
      autoTestAll: () => notImplemented2B('servers:autoTestAll'),
      cancelAutoTest: () => Promise.resolve()
    },
    routing: {
      upsertDomainRule: () => notImplemented2B('routing:upsertDomainRule'),
      deleteDomainRule: () => notImplemented2B('routing:deleteDomainRule'),
      upsertAppRule: () => notImplemented2B('routing:upsertAppRule'),
      deleteAppRule: () => notImplemented2B('routing:deleteAppRule'),
      forceSyncAll: () => notImplemented2B('routing:forceSyncAll'),
      getLiveConnections: () => Promise.resolve([]),
      probeDomain: () => notImplemented2B('routing:probeDomain'),
      probeApp: () => notImplemented2B('routing:probeApp')
    },
    speedtest: {
      runFull: () => notImplemented2B('speedtest:runFull'),
      cancel: () => Promise.resolve(),
      getHistory: () => invoke('speedtest_history'),
      clearHistory: () => invoke('speedtest_clear_history')
    },
    extras: {
      checkZapretHealth: () => notImplemented2B('extras:checkZapretHealth'),
      getZapretServiceStatus: () => invoke('extras_zapret_service_status'),
      toggleZapretService: () => invoke('extras_zapret_toggle_service'),
      detectOrPickZapretDir: () => notImplemented2B('extras:detectOrPickZapretDir'),
      runZapretDoctor: () => notImplemented2B('extras:runZapretDoctor'),
      cancelZapretDoctor: () => Promise.resolve(),
      rollbackZapret: () => notImplemented2B('extras:rollbackZapret'),
      enforceWinGuardNow: () => invoke('extras_guard_now'),
      panicResetNetwork: () => invoke('extras_panic_reset'),
      launchAiApp: () => notImplemented2B('extras:launchAiApp')
    },
    hotkeys: {
      getStatus: () => invoke('hotkeys_get_status'),
      setRecordingPaused: () => Promise.resolve(),
      resetDefaults: () => notImplemented2B('hotkeys:resetDefaults')
    },
    diagnostics: {
      getReport: () => invoke('diagnostics_run_check'),
      runCheck: () => invoke('diagnostics_run_check'),
      openBinDir: () => notImplemented2B('diagnostics:openBinDir'),
      openLogs: () => invoke('diagnostics_open_logs')
    },
    window: {
      minimize: () => {
        void invoke('window_minimize').catch(() => undefined)
      },
      toggleMaximize: () => {
        void invoke('window_toggle_maximize').catch(() => undefined)
      },
      closeToTray: () => {
        void invoke('window_close_to_tray').catch(() => undefined)
      },
      quit: () => {
        void invoke('window_quit').catch(() => undefined)
      }
    },
    tray: {
      hide: () => undefined,
      resize: () => undefined,
      openTab: () => Promise.resolve(),
      importClipboard: () => notImplemented2B('tray:importClipboard'),
      copyText: (text) => {
        void invoke('tray_copy_text', { text }).catch(() => undefined)
      },
      getLastTelemetry: () => invoke('tray_get_last_telemetry')
    },
    hud: {
      test: () => notImplemented2B('hud:test'),
      ready: () => undefined
    },
    theme: {
      syncLiveAccent: (hex, rgb) => {
        void invoke('theme_sync_live_accent', { hex, rgb }).catch(() => undefined)
      }
    },
    updater: {
      getState: () => invoke('updater_get_state'),
      check: () => invoke('updater_get_state'),
      downloadAndInstall: () => notImplemented2B('updater:downloadAndInstall'),
      cancel: () => Promise.resolve(),
      openReleasePage: () => invoke('updater_open_release_page'),
      openRepoPage: () => invoke('updater_open_repo_page')
    },
    onEvent: <K extends keyof PushEventMap>(
      channel: K,
      cb: (payload: PushEventMap[K]) => void
    ): (() => void) => {
      let disposed = false
      let unlisten: (() => void) | null = null

      void listen<PushEventMap[K]>(channel, (ev) => {
        if (!disposed) {
          cb(ev.payload)
        }
      })
        .then((fn) => {
          if (disposed) {
            fn()
          } else {
            unlisten = fn
          }
        })
        .catch(() => undefined)

      return () => {
        disposed = true
        if (unlisten) {
          unlisten()
          unlisten = null
        }
      }
    }
  }
}

/**
 * Installs `window.wdsk` backed by Tauri v2 when running inside a Tauri WebView.
 * Does nothing when running inside Electron (where preload already exposed `window.wdsk`).
 */
export function installTauriWdskBridge(): void {
  if (!isTauriRuntime()) return
  const win = window as unknown as { wdsk?: WdskApi }
  if (!win.wdsk) {
    win.wdsk = createTauriWdskApi()
  }
}
