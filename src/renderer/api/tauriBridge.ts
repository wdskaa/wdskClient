import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { GameHudPayload, NavTabId, PushEventMap, WdskApi } from '../../shared/types/ipc'
import { isTauriRuntime } from './mediaUrl'

export function createTauriWdskApi(): WdskApi {
  return {
    config: {
      get: () => invoke('config_get'),
      patch: (partial) => invoke('config_patch', { partial }),
      exportToFile: () => invoke('config_export'),
      importFromFile: () => invoke('config_import'),
      exportTheme: () => invoke('config_export_theme'),
      importTheme: () => invoke('config_import_theme'),
      pickMediaFile: (kind) => invoke('config_pick_media', { kind }),
      setAutoStart: (enabled) => invoke('config_set_auto_start', { enabled }),
      openDataDir: () => invoke('config_open_data_dir')
    },
    core: {
      connect: () => invoke('core_connect'),
      disconnect: () => invoke('core_disconnect'),
      setMode: (mode) => invoke('core_set_mode', { mode }),
      setRoutingMode: (mode) => invoke('core_set_routing_mode', { mode }),
      selectServer: (serverId, role) => invoke('core_select_server', { serverId, role }),
      getStatus: () => invoke('core_get_status'),
      launchHappMinimized: () => invoke('core_launch_happ')
    },
    servers: {
      list: () => invoke('servers_list'),
      addSubscription: (url, customName) =>
        invoke('servers_add_subscription', { url, customName }),
      upsertJsonServer: (payload) => invoke('servers_upsert_json', { payload }),
      deleteServer: (id) => invoke('servers_delete', { id }),
      removeSubscription: (id) => invoke('servers_remove_subscription', { id }),
      refreshSubscriptions: (id) => invoke('servers_refresh_subscriptions', { id }),
      autoTestAll: () => invoke('servers_auto_test_all'),
      cancelAutoTest: () => invoke('servers_cancel_auto_test')
    },
    routing: {
      upsertDomainRule: (rule) => invoke('routing_upsert_domain_rule', { rule }),
      deleteDomainRule: (id) => invoke('routing_delete_domain_rule', { id }),
      upsertAppRule: (rule) => invoke('routing_upsert_app_rule', { rule }),
      deleteAppRule: (id) => invoke('routing_delete_app_rule', { id }),
      forceSyncAll: () => invoke('routing_force_sync_all'),
      getLiveConnections: () => invoke('routing_get_live_connections'),
      probeDomain: (payload) => invoke('routing_probe_domain', { payload }),
      probeApp: (payload) => invoke('routing_probe_app', { payload })
    },
    speedtest: {
      runFull: (options) => invoke('speedtest_run_full', { options }),
      cancel: () => invoke('speedtest_cancel'),
      getHistory: () => invoke('speedtest_history'),
      clearHistory: () => invoke('speedtest_clear_history')
    },
    extras: {
      checkZapretHealth: () => invoke('extras_zapret_health'),
      getZapretServiceStatus: () => invoke('extras_zapret_service_status'),
      toggleZapretService: () => invoke('extras_zapret_toggle_service'),
      detectOrPickZapretDir: (mode) => invoke('extras_detect_or_pick_zapret_dir', { mode }),
      runZapretDoctor: (applyBest) => invoke('extras_run_zapret_doctor', { applyBest }),
      cancelZapretDoctor: () => invoke('extras_cancel_zapret_doctor'),
      rollbackZapret: () => invoke('extras_rollback_zapret'),
      enforceWinGuardNow: () => invoke('extras_guard_now'),
      panicResetNetwork: () => invoke('extras_panic_reset'),
      launchAiApp: (profileId) => invoke('extras_launch_ai_app', { profileId })
    },
    hotkeys: {
      getStatus: () => invoke('hotkeys_get_status'),
      setRecordingPaused: (paused) => invoke('hotkeys_set_recording_paused', { paused }),
      resetDefaults: () => invoke('hotkeys_reset_defaults')
    },
    diagnostics: {
      getReport: () => invoke('diagnostics_run_check'),
      runCheck: () => invoke('diagnostics_run_check'),
      openBinDir: () => invoke('diagnostics_open_bin_dir'),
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
      hide: () => {
        void invoke('tray_hide').catch(() => undefined)
      },
      resize: (height) => {
        void invoke('tray_resize', { height }).catch(() => undefined)
      },
      openTab: (tab) => invoke('tray_open_tab', { tab }),
      importClipboard: () => invoke('tray_import_clipboard'),
      copyText: (text) => {
        void invoke('tray_copy_text', { text }).catch(() => undefined)
      },
      getLastTelemetry: () => invoke('tray_get_last_telemetry')
    },
    hud: {
      test: (kind) => invoke('hud_test', { kind }),
      ready: () => invoke<GameHudPayload | null>('hud_ready').catch(() => null)
    },
    theme: {
      syncLiveAccent: (hex, rgb) => {
        void invoke('theme_sync_live_accent', { hex, rgb }).catch(() => undefined)
      }
    },
    updater: {
      getState: () => invoke('updater_get_state'),
      check: (manual) => invoke('updater_check', { manual: Boolean(manual) }),
      downloadAndInstall: () => invoke('updater_download_and_install'),
      cancel: () => invoke('updater_cancel'),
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
 * Syncs active navigation tab to Rust MainWindowManager so recreating the window
 * after destroy-on-tray restores the exact active tab seamlessly.
 */
export function syncActiveTabToTauri(tab: NavTabId): void {
  if (!isTauriRuntime()) return
  void invoke('window_set_active_tab', { tab }).catch(() => undefined)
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
