import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import type { CoreStatus } from '../../shared/types/telemetry'
import type { PushEventMap } from '../../shared/types/ipc'
import { processNameKey } from '../../shared/processUtils'
import type { AppLogger } from './AppLogger'
import type { ProcessStateEvent } from './ProcessWatcher'

export interface GameSwitchSnapshot {
  prevMainServerId: string | null
  wasConnected: boolean
  gameServerId: string
  processName: string
  displayName: string
}

export interface GameHudTrigger {
  kind: 'enter' | 'exit' | 'already-active'
  gameName: string
  serverName: string
  countryCode: string
  latencyMs: number | null
  wasConnected?: boolean
}

export interface GameAutoSwitchDeps {
  getConfig: () => AppConfig
  getServers: () => ServerNode[]
  getStatus: () => CoreStatus
  setActiveMainServer: (serverId: string | null) => AppConfig
  connectOrReload: (forceTun?: boolean) => Promise<CoreStatus>
  hotSwitchServer?: (role: 'main' | 'game', serverId: string) => Promise<{ swapped: boolean; status: CoreStatus }>
  disconnect: () => Promise<void>
  emitGameDetected: (ev: { processName: string; active: boolean; tunSwitched: boolean }) => void
  emitNotice: (notice: PushEventMap['app:notice']) => void
  emitGameHud?: (trigger: GameHudTrigger) => void
  logger?: AppLogger
}

/**
 * Управляет двумя независимыми потоками:
 * - kind === 'game' (игры из списка в блоке «Игровой сервер»):
 *   при включённом тумблере переключает активный сервер на игровой (включая VPN, если был выкл)
 *   и после закрытия игры точно возвращает прежний сервер и прежнее состояние вкл/выкл VPN.
 * - kind === 'app' (обычные приложения из верхнего списка «Приложения»):
 *   НИКОГДА не трогает игровой сервер и не включает VPN сам по себе — только поднимает/снимает
 *   Per-App TUN на текущем основном сервере, если VPN уже включён.
 */
export class GameAutoSwitchController {
  private snapshot: GameSwitchSnapshot | null = null
  private activeGameProcess: string | null = null
  private activeAppProcesses = new Set<string>()

  constructor(private readonly deps: GameAutoSwitchDeps) {}

  getSnapshot(): GameSwitchSnapshot | null {
    return this.snapshot ? { ...this.snapshot } : null
  }

  syncActiveApps(apps: string[]): void {
    this.activeAppProcesses = new Set(apps.map((a) => processNameKey(a)).filter(Boolean))
  }

  /**
   * Called when VPN is explicitly connected (manual connect or autoConnectOnLaunch)
   * so closing an already-running game will restore the main server instead of disconnecting VPN.
   */
  markUserConnected(): void {
    if (this.snapshot) {
      this.snapshot.wasConnected = true
    }
  }

  async handleProcessStateChange(ev: ProcessStateEvent): Promise<void> {
    const { kind, processName, active } = ev
    const cfg = this.deps.getConfig()
    const st = this.deps.getStatus()
    const servers = this.deps.getServers()
    const isActiveCore =
      st.state === 'connected' || st.state === 'connecting' || st.state === 'reloading'

    if (kind === 'app') {
      const key = processNameKey(processName)
      if (key) {
        if (active) this.activeAppProcesses.add(key)
        else this.activeAppProcesses.delete(key)
      }
      const desiredTun =
        this.activeAppProcesses.size > 0 ||
        Boolean(this.activeGameProcess) ||
        cfg.network.routingMode === 'tun' ||
        cfg.network.tunEnabled
      const tunSwitched = isActiveCore && st.tunActive !== desiredTun
      if (tunSwitched) {
        await this.deps.connectOrReload(desiredTun)
      }
      return
    }

    // kind === 'game'
    this.activeGameProcess = active ? processName : null

    const resolveName = (serverId: string | null): string => {
      if (!serverId) return 'не выбран'
      const srv = servers.find((s) => s.id === serverId)
      if (!srv) return 'прежний сервер'
      return cfg.serverCustomizations?.[srv.id]?.customName || srv.name
    }

    if (active) {
      const gameSrv = cfg.defaultGameServerId
        ? servers.find((s) => s.id === cfg.defaultGameServerId) ?? null
        : null
      const matchedGame = (cfg.gameRules ?? []).find(
        (r) => r.enabled && processNameKey(r.processName) === processNameKey(processName)
      )
      const desiredTun = true

      if (cfg.autoSwitchGameServer && gameSrv) {
        const gameDisplayName = matchedGame?.displayName || processName.replace(/\.exe$/i, '')
        const gameServerLabel = resolveName(gameSrv.id)
        const isCurrentlyActive =
          st.state === 'connected' || st.state === 'connecting' || st.state === 'reloading'
        const needsServerChange = cfg.activeMainServerId !== gameSrv.id || st.mode !== 'core'
        const alreadyOnGameServer = isCurrentlyActive && !needsServerChange && !this.snapshot

        if (alreadyOnGameServer) {
          const tunNeedsRaise = st.tunActive !== desiredTun
          this.deps.emitGameDetected({
            processName,
            active: true,
            tunSwitched: tunNeedsRaise
          })
          if (tunNeedsRaise) {
            await this.deps.connectOrReload(desiredTun)
          }
          this.deps.emitNotice({
            level: 'info',
            title: `${gameDisplayName} · Актуальный сервер`,
            message: `Уже активен игровой сервер «${gameServerLabel}»`
          })
          this.deps.emitGameHud?.({
            kind: 'already-active',
            gameName: gameDisplayName,
            serverName: gameServerLabel,
            countryCode: gameSrv.countryCode || 'UN',
            latencyMs: typeof gameSrv.lastLatencyMs === 'number' ? gameSrv.lastLatencyMs : null
          })
          return
        }

        if (!this.snapshot) {
          this.snapshot = {
            prevMainServerId: cfg.activeMainServerId,
            wasConnected: isCurrentlyActive,
            gameServerId: gameSrv.id,
            processName,
            displayName: gameDisplayName
          }
        }

        if (needsServerChange) {
          this.deps.setActiveMainServer(gameSrv.id)
        }

        const needsReconnect = !isCurrentlyActive || needsServerChange || st.tunActive !== desiredTun
        this.deps.emitGameDetected({
          processName,
          active: true,
          tunSwitched: st.tunActive !== desiredTun || needsReconnect
        })

        if (needsReconnect) {
          let hotSwapped = false
          if (
            isCurrentlyActive &&
            st.mode === 'core' &&
            st.tunActive === desiredTun &&
            needsServerChange &&
            this.deps.hotSwitchServer
          ) {
            const res = await this.deps.hotSwitchServer('main', gameSrv.id)
            hotSwapped = res.swapped
          }
          if (!hotSwapped) {
            await this.deps.connectOrReload(desiredTun)
          }
          this.deps.logger?.info(
            'game',
            `enter ${gameDisplayName} -> server=${gameServerLabel} wasConnected=${isCurrentlyActive} hotSwapped=${hotSwapped}`
          )
        }

        this.deps.emitNotice({
          level: 'info',
          title: `Игровой режим: ${gameDisplayName}`,
          message: `Активен игровой сервер «${gameServerLabel}»`
        })
        this.deps.emitGameHud?.({
          kind: 'enter',
          gameName: gameDisplayName,
          serverName: gameServerLabel,
          countryCode: gameSrv.countryCode || 'UN',
          latencyMs: typeof gameSrv.lastLatencyMs === 'number' ? gameSrv.lastLatencyMs : null
        })
        return
      }

      // Автопереключение выключено или игровой сервер не выбран — поднимаем Per-App TUN только если VPN уже включён
      const tunSwitched = isActiveCore && st.tunActive !== desiredTun
      this.deps.emitGameDetected({ processName, active: true, tunSwitched })
      if (tunSwitched) {
        await this.deps.connectOrReload(desiredTun)
      }
      return
    }

    // Игра закрыта (active === false)
    const normalTun =
      this.activeAppProcesses.size > 0 || cfg.network.routingMode === 'tun' || cfg.network.tunEnabled

    if (this.snapshot) {
      const snap = this.snapshot
      this.snapshot = null

      const prevExists =
        snap.prevMainServerId === null || servers.some((s) => s.id === snap.prevMainServerId)
      const restoreServerId = prevExists ? snap.prevMainServerId : cfg.activeMainServerId

      if (restoreServerId !== cfg.activeMainServerId) {
        this.deps.setActiveMainServer(restoreServerId)
      }

      this.deps.emitGameDetected({
        processName,
        active: false,
        tunSwitched: st.tunActive !== normalTun || !snap.wasConnected
      })

      const restoredSrv = restoreServerId
        ? servers.find((s) => s.id === restoreServerId) ?? null
        : null
      const restoredName = resolveName(restoreServerId)
      const gameDisplayName = snap.displayName || processName

      if (snap.wasConnected) {
        const sameServer = restoreServerId === snap.gameServerId
        let hotSwapped = false
        if (st.state === 'connected' && st.tunActive === normalTun) {
          if (sameServer) {
            hotSwapped = true
          } else if (restoreServerId && this.deps.hotSwitchServer) {
            const res = await this.deps.hotSwitchServer('main', restoreServerId)
            hotSwapped = res.swapped
          }
        }
        if (!hotSwapped) {
          await this.deps.connectOrReload(normalTun)
        }
        this.deps.logger?.info(
          'game',
          `exit ${gameDisplayName} -> restore=${restoredName} wasConnected=true hotSwapped=${hotSwapped} tun=${st.tunActive}->${normalTun}`
        )
        this.deps.emitNotice({
          level: 'info',
          title: `Игра закрыта (${gameDisplayName})`,
          message: `Возвращён прежний сервер «${restoredName}» — VPN активен.`
        })
        this.deps.emitGameHud?.({
          kind: 'exit',
          gameName: gameDisplayName,
          serverName: restoredName,
          countryCode: restoredSrv?.countryCode || 'UN',
          latencyMs: typeof restoredSrv?.lastLatencyMs === 'number' ? restoredSrv.lastLatencyMs : null,
          wasConnected: true
        })
      } else {
        this.deps.logger?.info('game', `exit ${gameDisplayName} -> wasConnected=false, disconnecting VPN`)
        await this.deps.disconnect()
        this.deps.emitNotice({
          level: 'info',
          title: `Игра закрыта (${gameDisplayName})`,
          message: `Возвращён сервер «${restoredName}» — VPN отключён.`
        })
        this.deps.emitGameHud?.({
          kind: 'exit',
          gameName: gameDisplayName,
          serverName: restoredName,
          countryCode: restoredSrv?.countryCode || 'UN',
          latencyMs: null,
          wasConnected: false
        })
      }
      return
    }

    const tunSwitched = isActiveCore && st.tunActive !== normalTun
    this.deps.emitGameDetected({ processName, active: false, tunSwitched })
    if (tunSwitched) {
      await this.deps.connectOrReload(normalTun)
    }
  }
}
