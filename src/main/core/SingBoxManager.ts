import fs from 'fs'
import path from 'path'
import net from 'net'
import crypto from 'crypto'
import { spawn, execFile, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import type { CoreStatus } from '../../shared/types/telemetry'
import {
  generateSingBoxConfig,
  MAX_HOT_SWAP_SERVERS,
  serverOutboundTag
} from './SingBoxConfigGen'
import { HappBridgeManager } from './HappBridgeManager'
import { getBundledAssetDir, resolveCoreBinary } from './CoreBinaryResolver'
import { DEFAULT_XRAY_PATH } from '../../shared/constants'
import type { AppLogger } from '../system/AppLogger'

const execFileAsync = promisify(execFile)

async function isTcpPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => {
      srv.close(() => resolve(true))
    })
    srv.listen(port, '127.0.0.1')
  })
}

async function findFreePort(
  preferred: number,
  excludePorts: ReadonlySet<number> = new Set(),
  maxOffset = 40
): Promise<number> {
  for (let i = 0; i <= maxOffset; i++) {
    const p = preferred + i
    if (p > 65535 || excludePorts.has(p)) continue
    if (await isTcpPortFree(p)) return p
  }
  // Fallback to OS-assigned ephemeral free port (bypasses Windows Hyper-V/WSL excluded ranges)
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(preferred))
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const chosen = typeof addr === 'object' && addr ? addr.port : preferred
      srv.close(() => resolve(chosen))
    })
  })
}

export class SingBoxManager {
  private readonly dataDir: string
  private readonly configPath: string
  private readonly xrayConfigPath: string
  private readonly pidPath: string
  private readonly happBridge: HappBridgeManager
  private child: ChildProcess | null = null
  private xrayChild: ChildProcess | null = null
  private clashSecret = ''
  private activeMixedPort = 12080
  private activeClashPort = 19090
  private lastSpawnHadTun = false
  private isStopping = false
  private crashTimestamps: number[] = []
  private crashRecoveryTimer: NodeJS.Timeout | null = null
  private lastStartContext: {
    config: AppConfig
    mainServer: ServerNode | null
    gameServer: ServerNode | null
    tunActive: boolean
    allServers?: ServerNode[]
  } | null = null
  private mountedServerIds: Set<string> = new Set()
  private logs: string[] = []
  private opQueue: Promise<unknown> = Promise.resolve()
  private status: CoreStatus
  private readonly onStatusChange: (status: CoreStatus) => void
  private readonly logger?: AppLogger

  constructor(
    dataDir: string,
    happBridge: HappBridgeManager,
    onStatusChange: (status: CoreStatus) => void,
    logger?: AppLogger
  ) {
    this.dataDir = dataDir
    this.configPath = path.join(dataDir, 'runtime-singbox.json')
    this.xrayConfigPath = path.join(dataDir, 'runtime-xray.json')
    this.pidPath = path.join(dataDir, 'singbox.pid')
    this.happBridge = happBridge
    this.onStatusChange = onStatusChange
    this.logger = logger
    this.status = {
      state: 'disconnected',
      mode: 'core',
      tunActive: false,
      happAlive: false,
      mixedPort: 12080,
      clashApiPort: 19090,
      activeMainServerId: null,
      activeGameServerId: null,
      startedAt: null
    }
  }

  getStatus(): CoreStatus {
    return { ...this.status }
  }

  getClashSecret(): string {
    return this.clashSecret
  }

  getRuntimeConfigPath(): string {
    return this.configPath
  }

  getRecentLogs(): string[] {
    return [...this.logs]
  }

  private pushLog(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    this.logs.push(trimmed)
    if (this.logs.length > 200) this.logs.shift()
  }

  private extractFatalReason(): string {
    const lines = this.logs
      .flatMap((chunk) => chunk.split(/\r?\n/))
      .map((l) => l.trim())
      .filter((l) => Boolean(l) && !l.startsWith('[wdsk]'))
    const fatal = lines.filter((l) => /FATAL|ERROR|failed|cannot|bind|wintun|tun|panic/i.test(l))
    const picked = (fatal.length > 0 ? fatal : lines).slice(-2)
    return picked.join(' | ').slice(0, 260)
  }

  /**
   * Removes orphaned/disconnected ("Unknown") Wintun PnP devices left behind when Windows
   * terminates sing-box without WintunCloseAdapter. Never touches active network interfaces.
   */
  private async cleanupGhostWintunAdapters(): Promise<void> {
    try {
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `Get-PnpDevice -Class Net -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Unknown' -and $_.InstanceId -like 'SWD\\WINTUN\\*' } | ForEach-Object { & pnputil.exe /remove-device $_.InstanceId | Out-Null }`
        ],
        { windowsHide: true, timeout: 5000 }
      ).catch(() => undefined)
    } catch {
      // ignore
    }
  }

  private dumpLastLog(header?: string): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      const body = [
        `=== ${new Date().toISOString()} ${header ?? ''} ===`,
        ...this.logs
      ].join('\n')
      fs.writeFileSync(path.join(this.dataDir, 'singbox-last.log'), body, 'utf8')
    } catch {
      // ignore disk write errors
    }
  }

  private async waitForClashReady(port: number, secret: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.child || this.child.exitCode !== null) return false
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 500)
      try {
        const res = await fetch(`http://127.0.0.1:${port}/version`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${secret}` },
          signal: controller.signal
        })
        if (res.ok) return true
      } catch {
        // retry
      } finally {
        clearTimeout(timer)
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    return false
  }

  private emitStatus(patch: Partial<CoreStatus>): CoreStatus {
    this.status = { ...this.status, ...patch }
    this.onStatusChange(this.getStatus())
    return this.getStatus()
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(fn, fn)
    this.opQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  async cleanupOrphanProcess(): Promise<void> {
    if (!fs.existsSync(this.pidPath)) {
      await this.cleanupGhostWintunAdapters()
      return
    }
    try {
      const pidStr = fs.readFileSync(this.pidPath, 'utf8').trim()
      const pid = Number(pidStr)
      if (Number.isInteger(pid) && pid > 0) {
        // Only terminate if the process is sing-box.exe running our runtime-singbox.json
        await execFileAsync(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if ($p -and $p.Name -eq 'sing-box.exe' -and $p.CommandLine -match 'runtime-singbox\\.json') { Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue }`
          ],
          { windowsHide: true, timeout: 4000 }
        ).catch(() => undefined)
      }
    } catch {
      // Ignore cleanup failures
    } finally {
      try {
        fs.unlinkSync(this.pidPath)
      } catch {
        // ignore
      }
      await this.cleanupGhostWintunAdapters()
    }
  }

  async start(
    config: AppConfig,
    mainServer: ServerNode | null,
    gameServer: ServerNode | null,
    forceTunActive?: boolean,
    allServers?: ServerNode[],
    options?: { tunStackOverride?: 'mixed' | 'system' | 'gvisor'; isRecovery?: boolean }
  ): Promise<CoreStatus> {
    if (this.crashRecoveryTimer) {
      clearTimeout(this.crashRecoveryTimer)
      this.crashRecoveryTimer = null
    }
    if (!options?.isRecovery) {
      this.crashTimestamps = []
    }
    return this.enqueue(async () => {
      this.logs = []
      const tunActive =
        forceTunActive ?? (config.network.routingMode === 'tun' || config.network.tunEnabled)
      this.logger?.info(
        'core',
        `start mode=${config.mode} routing=${config.network.routingMode} tun=${tunActive} stack=${options?.tunStackOverride ?? config.network.tunStack} recovery=${Boolean(options?.isRecovery)} main=${mainServer?.name ?? 'none'}(${mainServer?.protocol ?? '-'})`
      )
      this.lastStartContext = { config, mainServer, gameServer, tunActive, allServers }
      this.emitStatus({
        state: this.child ? 'reloading' : 'connecting',
        mode: config.mode,
        tunActive,
        activeMainServerId: mainServer?.id ?? null,
        activeGameServerId: gameServer?.id ?? null,
        error: undefined
      })

      const binPath = resolveCoreBinary('sing-box.exe', config.network.singBoxPath)
      if (!fs.existsSync(binPath)) {
        return this.emitStatus({
          state: 'error',
          error: `sing-box.exe не найден по пути: ${binPath}`
        })
      }

      if (config.mode === 'happ-bridge') {
        if (this.child && this.status.mode === 'core') {
          await this.stopInternal()
        }
        let alive = await this.happBridge.isPortAlive(config.network.happSocksPort)
        if (!alive && config.network.happAutoStartMinimized) {
          alive = await this.happBridge.launchHappMinimized(
            config.network.happExePath,
            config.network.happSocksPort
          )
        }
        if (!alive) {
          await this.stopInternal()
          return this.emitStatus({
            state: 'error',
            happAlive: false,
            error: `Happ не отвечает на порту 127.0.0.1:${config.network.happSocksPort}. Запустите Happ в режиме Прокси.`
          })
        }
        this.status.happAlive = true
      } else if (!mainServer) {
        await this.stopInternal()
        return this.emitStatus({
          state: 'error',
          error: 'Не выбран сервер. Обновите подписку и выберите сервер во вкладке «Серверы».'
        })
      }

      const nextMixedPort = this.child ? this.activeMixedPort : await findFreePort(config.network.mixedPort)
      const nextClashPort = this.child
        ? this.activeClashPort
        : await findFreePort(config.network.clashApiPort, new Set([nextMixedPort]))
      const nextSecret = crypto.randomBytes(16).toString('hex')

      // Build candidate pool for zero-downtime hot-swap (main & game first, then remaining servers up to cap)
      const buildPool = (extras: ServerNode[] | undefined): ServerNode[] => {
        const list: ServerNode[] = []
        const seen = new Set<string>()
        const push = (srv: ServerNode | null | undefined): void => {
          if (!srv || !srv.id || seen.has(srv.id)) return
          seen.add(srv.id)
          list.push(srv)
        }
        push(mainServer)
        push(gameServer)
        if (extras) {
          for (const srv of extras) {
            if (list.length >= MAX_HOT_SWAP_SERVERS) break
            push(srv)
          }
        }
        return list
      }

      const withPlaceholderXray = (nodes: ServerNode[]): ServerNode[] =>
        nodes.map((srv) =>
          srv.protocol === 'xray-json' && srv.xrayOutbound
            ? {
                ...srv,
                outboundSpec: {
                  type: 'socks',
                  server: '127.0.0.1',
                  server_port: 12088,
                  version: '5'
                }
              }
            : srv
        )

      let activePool = config.mode === 'core' ? buildPool(allServers) : []

      fs.mkdirSync(this.dataDir, { recursive: true })
      const candidatePath = `${this.configPath}.candidate.json`

      const validatePool = async (pool: ServerNode[]): Promise<void> => {
        const placeholderPool = withPlaceholderXray(pool)
        const candMain = placeholderPool.find((s) => s.id === mainServer?.id) ?? mainServer
        const candGame = placeholderPool.find((s) => s.id === gameServer?.id) ?? gameServer
        const sbConfig = generateSingBoxConfig({
          config,
          mainServer: candMain,
          gameServer: candGame,
          allServers: placeholderPool,
          tunActive,
          clashSecret: nextSecret,
          mixedPortOverride: nextMixedPort,
          clashApiPortOverride: nextClashPort
        })
        fs.writeFileSync(candidatePath, JSON.stringify(sbConfig, null, 2), 'utf8')
        await execFileAsync(binPath, ['check', '-c', candidatePath], {
          windowsHide: true,
          timeout: 5000
        })
      }

      // Validate candidate config BEFORE stopping any running sing-box instance;
      // if a bad third-party node breaks full-pool validation, fall back cleanly to [mainServer, gameServer]
      try {
        await validatePool(activePool)
      } catch (firstErr) {
        if (config.mode === 'core' && activePool.length > 2) {
          const minimalPool = buildPool(undefined)
          try {
            await validatePool(minimalPool)
            activePool = minimalPool
          } catch (minErr) {
            try {
              fs.unlinkSync(candidatePath)
            } catch {
              // ignore
            }
            const msg = minErr instanceof Error ? minErr.message : String(minErr)
            return this.emitStatus({
              state: this.child ? 'connected' : 'error',
              error: `Ошибка валидации конфига sing-box: ${msg}`
            })
          }
        } else {
          try {
            fs.unlinkSync(candidatePath)
          } catch {
            // ignore
          }
          const msg = firstErr instanceof Error ? firstErr.message : String(firstErr)
          return this.emitStatus({
            state: this.child ? 'connected' : 'error',
            error: `Ошибка валидации конфига sing-box: ${msg}`
          })
        }
      }

      await this.stopInternal()
      this.activeMixedPort = await findFreePort(config.network.mixedPort)
      this.activeClashPort = await findFreePort(
        config.network.clashApiPort,
        new Set([this.activeMixedPort])
      )
      this.clashSecret = nextSecret

      // Mount ALL xray-json nodes in the active pool inside a single xray.exe sidecar
      // so hot-swapping between native sing-box nodes and Xray JSON nodes is instantaneous.
      // Includes graceful fallback if a broken third-party xray-json node exists in the pool.
      const xrayCandidates =
        config.mode === 'core'
          ? activePool.filter((s) => s.protocol === 'xray-json' && Boolean(s.xrayOutbound)).slice(0, 16)
          : []
      const xrayRequired =
        config.mode === 'core' &&
        (mainServer?.protocol === 'xray-json' || gameServer?.protocol === 'xray-json')
      const xrayPortByServerId = new Map<string, number>()

      const launchXrayForNodes = async (
        xrayBinPath: string,
        nodes: ServerNode[]
      ): Promise<boolean> => {
        if (this.xrayChild && this.xrayChild.exitCode === null && !this.xrayChild.killed) {
          try {
            this.xrayChild.kill('SIGKILL')
          } catch {
            // ignore
          }
          this.xrayChild = null
        }
        xrayPortByServerId.clear()
        if (nodes.length === 0) return true

        const xrayInbounds: Array<Record<string, unknown>> = []
        const xrayOutbounds: Array<Record<string, unknown>> = []
        const xrayRules: Array<Record<string, unknown>> = []
        const reservedPorts = new Set<number>([
          this.activeMixedPort,
          this.activeClashPort,
          config.network.happSocksPort
        ])

        let nextPreferredXrayPort = 12088
        for (let i = 0; i < nodes.length; i++) {
          const srv = nodes[i]
          if (!srv.xrayOutbound) continue
          const port = await findFreePort(nextPreferredXrayPort, reservedPorts)
          reservedPorts.add(port)
          nextPreferredXrayPort = port + 1
          xrayPortByServerId.set(srv.id, port)

          const inTag = `in-${i}`
          const outTag = `out-${i}`
          xrayInbounds.push({
            tag: inTag,
            listen: '127.0.0.1',
            port,
            protocol: 'socks',
            settings: { auth: 'noauth', udp: true }
          })
          xrayOutbounds.push({ ...srv.xrayOutbound, tag: outTag })
          xrayRules.push({ type: 'field', inboundTag: [inTag], outboundTag: outTag })
        }

        xrayOutbounds.push({ protocol: 'freedom', tag: 'direct' })
        const xrayCfg = {
          log: { loglevel: 'warning' },
          inbounds: xrayInbounds,
          outbounds: xrayOutbounds,
          routing: { rules: xrayRules }
        }
        fs.writeFileSync(this.xrayConfigPath, JSON.stringify(xrayCfg, null, 2), 'utf8')

        const xrayAssetDir = fs.existsSync(path.join(path.dirname(xrayBinPath), 'geosite.dat'))
          ? path.dirname(xrayBinPath)
          : getBundledAssetDir()
        const xp = spawn(xrayBinPath, ['run', '-c', this.xrayConfigPath], {
          cwd: path.dirname(xrayBinPath),
          env: {
            ...process.env,
            XRAY_LOCATION_ASSET: xrayAssetDir
          },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
        xp.on('error', (err) => {
          this.pushLog(`xray spawn error: ${err.message}`)
          if (this.xrayChild === xp) this.xrayChild = null
        })
        xp.once('exit', () => {
          if (this.xrayChild === xp) this.xrayChild = null
        })
        xp.stderr?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
        this.xrayChild = xp

        const firstPort = xrayPortByServerId.values().next().value as number | undefined
        if (!firstPort) return true
        return this.waitForAnyPort(firstPort, 4000, () => Boolean(this.xrayChild))
      }

      if (xrayCandidates.length > 0) {
        const xrayBinPath = resolveCoreBinary('xray.exe', DEFAULT_XRAY_PATH)
        if (!fs.existsSync(xrayBinPath)) {
          if (xrayRequired) {
            return this.emitStatus({
              state: 'error',
              error: `xray.exe не найден для Xray JSON сервера: ${xrayBinPath}`
            })
          }
          this.pushLog(`xray.exe не найден — сторонние xray-json серверы пропущены`)
        } else {
          let xReady = await launchXrayForNodes(xrayBinPath, xrayCandidates)
          if (!xReady && xrayRequired) {
            const minimalXray = [mainServer, gameServer].filter(
              (s, idx, arr): s is ServerNode =>
                Boolean(s && s.protocol === 'xray-json' && s.xrayOutbound) &&
                arr.findIndex((a) => a?.id === s?.id) === idx
            )
            if (minimalXray.length > 0 && minimalXray.length < xrayCandidates.length) {
              this.pushLog('xray full-pool failed — retrying minimal [main, game] xray nodes')
              xReady = await launchXrayForNodes(xrayBinPath, minimalXray)
            }
          }
          if (!xReady) {
            if (xrayRequired) {
              const tail = this.logs.slice(-3).join(' | ')
              await this.stopInternal()
              return this.emitStatus({
                state: 'error',
                error: `xray.exe не смог запуститься. ${tail}`
              })
            }
            // Non-essential xray-json node in pool failed — skip xray nodes and continue with native sing-box!
            this.pushLog('Сторонние xray-json серверы не поднялись — продолжаем на нативных нодах sing-box')
            xrayPortByServerId.clear()
            if (this.xrayChild) {
              try {
                this.xrayChild.kill('SIGKILL')
              } catch {
                // ignore
              }
              this.xrayChild = null
            }
          }
        }
      }

      const resolvedPool: ServerNode[] = activePool
        .map((srv) => {
          if (srv.protocol === 'xray-json') {
            const port = xrayPortByServerId.get(srv.id)
            if (!port) return null
            return {
              ...srv,
              outboundSpec: {
                type: 'socks',
                server: '127.0.0.1',
                server_port: port,
                version: '5'
              }
            }
          }
          return srv
        })
        .filter((s): s is ServerNode => s !== null)

      const resolvedMain = resolvedPool.find((s) => s.id === mainServer?.id) ?? mainServer
      const resolvedGame = resolvedPool.find((s) => s.id === gameServer?.id) ?? gameServer

      const tryLaunchSingBox = async (
        tunStackOverride?: 'mixed' | 'system' | 'gvisor',
        tunInterfaceName?: string
      ): Promise<{ ok: boolean; detail: string }> => {
        if (tunActive) {
          await this.cleanupGhostWintunAdapters()
        }
        // Re-check compat ports on every attempt to avoid transient bind races
        const compatSocksFree = await isTcpPortFree(10808)
        const compatHttpFree = await isTcpPortFree(10809)
        const activeStack = tunStackOverride ?? config.network.tunStack
        const activeTunIf = tunInterfaceName || 'wdsk-tun'

        const finalConfig = generateSingBoxConfig({
          config,
          mainServer: resolvedMain,
          gameServer: resolvedGame,
          allServers: resolvedPool,
          tunActive,
          tunStackOverride,
          tunInterfaceName,
          clashSecret: this.clashSecret,
          mixedPortOverride: this.activeMixedPort,
          clashApiPortOverride: this.activeClashPort,
          compatSocksPort: compatSocksFree ? 10808 : null,
          compatHttpPort: compatHttpFree ? 10809 : null
        })
        fs.writeFileSync(this.configPath, JSON.stringify(finalConfig, null, 2), 'utf8')
        try {
          fs.unlinkSync(candidatePath)
        } catch {
          // ignore
        }

        const proc = spawn(binPath, ['run', '-c', this.configPath], {
          cwd: path.dirname(binPath),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
        proc.on('error', (err) => {
          this.pushLog(`spawn error: ${err.message}`)
          if (this.child === proc) this.child = null
        })
        this.child = proc
        this.lastSpawnHadTun = tunActive
        if (proc.pid) {
          fs.writeFileSync(this.pidPath, String(proc.pid), 'utf8')
        }

        proc.stdout?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
        proc.stderr?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
        proc.once('exit', (code) => {
          if (this.child === proc) {
            this.child = null
            this.mountedServerIds.clear()
            try {
              fs.unlinkSync(this.pidPath)
            } catch {
              // ignore
            }
            if (this.status.state === 'connected' && !this.isStopping) {
              const reason = this.extractFatalReason()
              this.dumpLastLog(`unexpected exit code=${code ?? 'unknown'}`)
              this.logger?.error(
                'core',
                `sing-box unexpected exit code=${code ?? 'unknown'} tun=${tunActive} stack=${activeStack} if=${activeTunIf}${reason ? ` reason=${reason}` : ''}`
              )
              const now = Date.now()
              this.crashTimestamps = this.crashTimestamps.filter((t) => now - t < 60_000)
              const ctx = this.lastStartContext
              if (this.crashTimestamps.length < 2 && ctx) {
                const attempt = this.crashTimestamps.length + 1
                this.crashTimestamps.push(now)
                this.logger?.warn(
                  'core',
                  `scheduling crash recovery attempt=${attempt}/2 nextStack=${attempt >= 2 ? 'gvisor' : ctx.config.network.tunStack}`
                )
                this.emitStatus({
                  state: 'reloading',
                  error: undefined
                })
                this.crashRecoveryTimer = setTimeout(() => {
                  this.crashRecoveryTimer = null
                  void this.start(
                    ctx.config,
                    ctx.mainServer,
                    ctx.gameServer,
                    ctx.tunActive,
                    ctx.allServers,
                    {
                      tunStackOverride: attempt >= 2 ? 'gvisor' : undefined,
                      isRecovery: true
                    }
                  )
                }, 800)
                return
              }

              this.emitStatus({
                state: 'error',
                startedAt: null,
                error: reason
                  ? `sing-box завершился неожиданно (код ${code ?? 'unknown'}): ${reason}`
                  : `sing-box завершился неожиданно (код ${code ?? 'unknown'})`
              })
            }
          }
        })

        // 3-step readiness gate: mixedPort -> Clash API /version -> 350ms survival check
        const portTimeout = tunActive ? 6000 : 4000
        const portOk = await this.waitForPort(this.activeMixedPort, portTimeout)
        if (!portOk) {
          return {
            ok: false,
            detail: `mixedPort ${this.activeMixedPort} not ready in ${portTimeout}ms (exitCode=${proc.exitCode ?? 'alive'}, stack=${activeStack}, if=${activeTunIf})`
          }
        }
        const clashOk = await this.waitForClashReady(this.activeClashPort, this.clashSecret, 2500)
        if (!clashOk) {
          return {
            ok: false,
            detail: `clashApi ${this.activeClashPort} not ready in 2500ms (exitCode=${proc.exitCode ?? 'alive'}, stack=${activeStack}, if=${activeTunIf})`
          }
        }
        await new Promise((r) => setTimeout(r, 350))
        const alive = this.child === proc && proc.exitCode === null
        return {
          ok: alive,
          detail: alive
            ? `ready (pid=${proc.pid ?? 0}, stack=${activeStack}, if=${activeTunIf})`
            : `exited during 350ms survival check (exitCode=${proc.exitCode ?? 'unknown'}, stack=${activeStack}, if=${activeTunIf})`
        }
      }

      let launch = await tryLaunchSingBox(options?.tunStackOverride)
      if (!launch.ok && tunActive) {
        this.pushLog(`[wdsk] Initial TUN launch failed: ${launch.detail}`)
        this.dumpLastLog(`initial TUN launch failed (${launch.detail}), retrying with fresh interface name + gvisor`)
        this.logger?.warn(
          'core',
          `initial TUN launch failed (${launch.detail})${this.extractFatalReason() ? ` fatal=${this.extractFatalReason()}` : ''} -> retrying with fresh Wintun interface + gvisor`
        )
        if (this.child && this.child.exitCode === null && !this.child.killed) {
          try {
            this.child.kill('SIGKILL')
          } catch {
            // ignore
          }
        }
        this.child = null
        await new Promise((r) => setTimeout(r, 500))
        const freshTunName = `wdsk-tun-${crypto.randomBytes(2).toString('hex')}`
        launch = await tryLaunchSingBox('gvisor', freshTunName)
        if (launch.ok) {
          this.logger?.info('core', `TUN gvisor retry succeeded (${launch.detail})`)
        }
      }

      if (!launch.ok) {
        this.pushLog(`[wdsk] Startup failed: ${launch.detail}`)
        this.dumpLastLog(`startup failed (${launch.detail})`)
        const tail = this.extractFatalReason()
        this.logger?.error('core', `startup failed: ${launch.detail}${tail ? ` | ${tail}` : ''}`)
        await this.stopInternal()
        return this.emitStatus({
          state: 'error',
          startedAt: null,
          error: `sing-box не поднял порт ${this.activeMixedPort}. ${tail}`
        })
      }

      this.logger?.info('core', `connected (${launch.detail})`)

      this.mountedServerIds = new Set(resolvedPool.map((s) => s.id))
      const happAlive = await this.happBridge.isPortAlive(config.network.happSocksPort, 300)
      return this.emitStatus({
        state: 'connected',
        mode: config.mode,
        tunActive,
        happAlive,
        mixedPort: this.activeMixedPort,
        clashApiPort: this.activeClashPort,
        activeMainServerId: mainServer?.id ?? null,
        activeGameServerId: gameServer?.id ?? null,
        startedAt: Date.now(),
        error: undefined
      })
    })
  }

  /**
   * Zero-downtime hot-swap via sing-box Clash API selector outbounds.
   * Keeps sing-box.exe and wdsk-tun alive so games (e.g. Rocket League) and apps never lose their network interface.
   */
  async hotSwitchServer(
    role: 'main' | 'game',
    serverId: string,
    alsoSyncGameIfUnset = false
  ): Promise<{ swapped: boolean; status: CoreStatus }> {
    return this.enqueue(async () => {
      if (
        this.status.state !== 'connected' ||
        !this.child ||
        this.status.mode !== 'core' ||
        !this.mountedServerIds.has(serverId)
      ) {
        return { swapped: false, status: this.getStatus() }
      }

      const targetTag = serverOutboundTag(serverId)
      const selectorTags =
        role === 'main'
          ? alsoSyncGameIfUnset
            ? ['proxy-main', 'proxy-game']
            : ['proxy-main']
          : ['proxy-game']

      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.clashSecret}`,
        'Content-Type': 'application/json'
      }

      for (const selector of selectorTags) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 2500)
        try {
          const res = await fetch(
            `http://127.0.0.1:${this.activeClashPort}/proxies/${encodeURIComponent(selector)}`,
            {
              method: 'PUT',
              headers,
              body: JSON.stringify({ name: targetTag }),
              signal: controller.signal
            }
          )
          if (!res.ok) {
            return { swapped: false, status: this.getStatus() }
          }
        } catch {
          return { swapped: false, status: this.getStatus() }
        } finally {
          clearTimeout(timer)
        }
      }

      // Selectively close stale connections on the swapped selector(s) while leaving direct/Zapret untouched
      await this.closeConnectionsForSelectors(selectorTags)

      const patch: Partial<CoreStatus> =
        role === 'main'
          ? alsoSyncGameIfUnset
            ? { activeMainServerId: serverId, activeGameServerId: serverId }
            : { activeMainServerId: serverId }
          : { activeGameServerId: serverId }

      return { swapped: true, status: this.emitStatus(patch) }
    })
  }

  private async closeConnectionsForSelectors(selectorTags: string[]): Promise<void> {
    const tagSet = new Set(selectorTags)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2000)
    try {
      const res = await fetch(`http://127.0.0.1:${this.activeClashPort}/connections`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.clashSecret}` },
        signal: controller.signal
      })
      if (!res.ok) return
      const json = (await res.json()) as {
        connections?: Array<{ id?: string; chains?: string[] }>
      }
      const conns = Array.isArray(json.connections) ? json.connections : []
      const toClose = conns
        .filter((c) => c.id && Array.isArray(c.chains) && c.chains.some((ch) => tagSet.has(ch)))
        .map((c) => c.id as string)

      await Promise.allSettled(
        toClose.map((id) =>
          fetch(`http://127.0.0.1:${this.activeClashPort}/connections/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${this.clashSecret}` },
            signal: controller.signal
          })
        )
      )
    } catch {
      // Best-effort flush; interrupt_exist_connections on selector already handles active sockets
    } finally {
      clearTimeout(timer)
    }
  }

  async stop(): Promise<CoreStatus> {
    if (this.crashRecoveryTimer) {
      clearTimeout(this.crashRecoveryTimer)
      this.crashRecoveryTimer = null
    }
    this.crashTimestamps = []
    this.lastStartContext = null
    return this.enqueue(async () => {
      this.isStopping = true
      try {
        await this.stopInternal()
        return this.emitStatus({
          state: 'disconnected',
          tunActive: false,
          startedAt: null,
          error: undefined
        })
      } finally {
        this.isStopping = false
      }
    })
  }

  private async stopInternal(): Promise<void> {
    this.mountedServerIds.clear()
    const xProc = this.xrayChild
    this.xrayChild = null
    if (xProc && xProc.exitCode === null && !xProc.killed) {
      try {
        xProc.kill('SIGKILL')
      } catch {
        // ignore
      }
    }

    const hadTun = this.lastSpawnHadTun
    this.lastSpawnHadTun = false

    const proc = this.child
    this.child = null
    if (!proc) return

    if (proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        let finished = false
        let killTimer: NodeJS.Timeout | null = null
        const done = (): void => {
          if (finished) return
          finished = true
          if (killTimer) clearTimeout(killTimer)
          resolve()
        }
        proc.once('exit', done)
        try {
          proc.kill('SIGTERM')
        } catch {
          done()
        }
        killTimer = setTimeout(() => {
          if (!finished) {
            try {
              proc.kill('SIGKILL')
            } catch {
              // ignore
            }
            done()
          }
        }, 2500)
      })
    }

    if (hadTun) {
      // Remove any orphaned Unknown Wintun PnP device left behind by Windows TerminateProcess
      await this.cleanupGhostWintunAdapters()
      await new Promise((r) => setTimeout(r, 250))
    }

    try {
      fs.unlinkSync(this.pidPath)
    } catch {
      // ignore
    }
  }

  private async waitForPort(port: number, timeoutMs: number): Promise<boolean> {
    return this.waitForAnyPort(port, timeoutMs, () => Boolean(this.child))
  }

  private async waitForAnyPort(
    port: number,
    timeoutMs: number,
    isAlive: () => boolean
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!isAlive()) return false
      if (await this.happBridge.isPortAlive(port, 250)) return true
      await new Promise((r) => setTimeout(r, 150))
    }
    return false
  }
}
