import fs from 'fs'
import path from 'path'
import net from 'net'
import crypto from 'crypto'
import { spawn, execFile, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import type { AppConfig } from '../../shared/types/config'
import type { ServerNode } from '../../shared/types/server'
import type { CoreStatus } from '../../shared/types/telemetry'
import { generateSingBoxConfig } from './SingBoxConfigGen'
import { HappBridgeManager } from './HappBridgeManager'
import { getBundledAssetDir, resolveCoreBinary } from './CoreBinaryResolver'
import { DEFAULT_XRAY_PATH } from '../../shared/constants'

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
  private logs: string[] = []
  private opQueue: Promise<unknown> = Promise.resolve()
  private status: CoreStatus
  private readonly onStatusChange: (status: CoreStatus) => void

  constructor(
    dataDir: string,
    happBridge: HappBridgeManager,
    onStatusChange: (status: CoreStatus) => void
  ) {
    this.dataDir = dataDir
    this.configPath = path.join(dataDir, 'runtime-singbox.json')
    this.xrayConfigPath = path.join(dataDir, 'runtime-xray.json')
    this.pidPath = path.join(dataDir, 'singbox.pid')
    this.happBridge = happBridge
    this.onStatusChange = onStatusChange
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
    if (!fs.existsSync(this.pidPath)) return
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
    }
  }

  async start(
    config: AppConfig,
    mainServer: ServerNode | null,
    gameServer: ServerNode | null,
    forceTunActive?: boolean
  ): Promise<CoreStatus> {
    return this.enqueue(async () => {
      const tunActive =
        forceTunActive ?? (config.network.routingMode === 'tun' || config.network.tunEnabled)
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

      const sbConfig = generateSingBoxConfig({
        config,
        mainServer,
        gameServer,
        tunActive,
        clashSecret: nextSecret,
        mixedPortOverride: nextMixedPort,
        clashApiPortOverride: nextClashPort
      })

      fs.mkdirSync(this.dataDir, { recursive: true })
      const candidatePath = `${this.configPath}.candidate.json`
      fs.writeFileSync(candidatePath, JSON.stringify(sbConfig, null, 2), 'utf8')

      // Validate candidate config BEFORE stopping any running sing-box instance
      try {
        await execFileAsync(binPath, ['check', '-c', candidatePath], {
          windowsHide: true,
          timeout: 5000
        })
      } catch (err) {
        try {
          fs.unlinkSync(candidatePath)
        } catch {
          // ignore
        }
        const msg = err instanceof Error ? err.message : String(err)
        return this.emitStatus({
          state: this.child ? 'connected' : 'error',
          error: `Ошибка валидации конфига sing-box: ${msg}`
        })
      }

      await this.stopInternal()
      this.activeMixedPort = await findFreePort(config.network.mixedPort)
      this.activeClashPort = await findFreePort(
        config.network.clashApiPort,
        new Set([this.activeMixedPort])
      )
      this.clashSecret = nextSecret

      // If selected server is an Xray JSON node (e.g. VLESS/XHTTP/REALITY), launch xray.exe sidecar
      let resolvedMain = mainServer
      let resolvedGame = gameServer
      const needsXrayMain = config.mode === 'core' && mainServer?.protocol === 'xray-json' && Boolean(mainServer.xrayOutbound)
      const needsXrayGame =
        config.mode === 'core' &&
        gameServer?.protocol === 'xray-json' &&
        Boolean(gameServer.xrayOutbound) &&
        gameServer.id !== mainServer?.id

      if (needsXrayMain || needsXrayGame) {
        const xrayBinPath = resolveCoreBinary('xray.exe', DEFAULT_XRAY_PATH)
        if (!fs.existsSync(xrayBinPath)) {
          return this.emitStatus({
            state: 'error',
            error: `xray.exe не найден для Xray JSON сервера: ${xrayBinPath}`
          })
        }
        const xrayInbounds: Array<Record<string, unknown>> = []
        const xrayOutbounds: Array<Record<string, unknown>> = []
        const xrayRules: Array<Record<string, unknown>> = []
        let mainXrayPort = 0
        let gameXrayPort = 0

        const reservedPorts = new Set<number>([
          this.activeMixedPort,
          this.activeClashPort,
          config.network.happSocksPort
        ])

        if (needsXrayMain && mainServer?.xrayOutbound) {
          mainXrayPort = await findFreePort(12088, reservedPorts)
          reservedPorts.add(mainXrayPort)
          xrayInbounds.push({
            tag: 'in-main',
            listen: '127.0.0.1',
            port: mainXrayPort,
            protocol: 'socks',
            settings: { auth: 'noauth', udp: true }
          })
          xrayOutbounds.push({ ...mainServer.xrayOutbound, tag: 'out-main' })
          xrayRules.push({ type: 'field', inboundTag: ['in-main'], outboundTag: 'out-main' })
          resolvedMain = {
            ...mainServer,
            outboundSpec: {
              type: 'socks',
              server: '127.0.0.1',
              server_port: mainXrayPort,
              version: '5'
            }
          }
        }

        if (needsXrayGame && gameServer?.xrayOutbound) {
          gameXrayPort = await findFreePort(mainXrayPort ? mainXrayPort + 1 : 12089, reservedPorts)
          reservedPorts.add(gameXrayPort)
          xrayInbounds.push({
            tag: 'in-game',
            listen: '127.0.0.1',
            port: gameXrayPort,
            protocol: 'socks',
            settings: { auth: 'noauth', udp: true }
          })
          xrayOutbounds.push({ ...gameServer.xrayOutbound, tag: 'out-game' })
          xrayRules.push({ type: 'field', inboundTag: ['in-game'], outboundTag: 'out-game' })
          resolvedGame = {
            ...gameServer,
            outboundSpec: {
              type: 'socks',
              server: '127.0.0.1',
              server_port: gameXrayPort,
              version: '5'
            }
          }
        } else if (needsXrayMain && gameServer?.id === mainServer?.id && resolvedMain) {
          resolvedGame = resolvedMain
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
        xp.on('error', (err) => this.pushLog(`xray spawn error: ${err.message}`))
        xp.stderr?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
        this.xrayChild = xp

        const probePort = mainXrayPort || gameXrayPort
        const xReady = await this.waitForAnyPort(probePort, 4000, () => Boolean(this.xrayChild))
        if (!xReady) {
          const tail = this.logs.slice(-3).join(' | ')
          await this.stopInternal()
          return this.emitStatus({
            state: 'error',
            error: `xray.exe не смог поднять порт ${probePort}. ${tail}`
          })
        }
      }

      const compatSocksFree = await isTcpPortFree(10808)
      const compatHttpFree = await isTcpPortFree(10809)

      const finalConfig = generateSingBoxConfig({
        config,
        mainServer: resolvedMain,
        gameServer: resolvedGame,
        tunActive,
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
      if (proc.pid) {
        fs.writeFileSync(this.pidPath, String(proc.pid), 'utf8')
      }

      proc.stdout?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
      proc.stderr?.on('data', (d: Buffer) => this.pushLog(d.toString('utf8')))
      proc.once('exit', (code) => {
        if (this.child === proc) {
          this.child = null
          try {
            fs.unlinkSync(this.pidPath)
          } catch {
            // ignore
          }
          if (this.status.state === 'connected') {
            this.emitStatus({
              state: 'error',
              startedAt: null,
              error: `sing-box завершился неожиданно (код ${code ?? 'unknown'})`
            })
          }
        }
      })

      // Wait until mixedPort accepts TCP connections (up to 4s)
      const ready = await this.waitForPort(this.activeMixedPort, 4000)
      if (!ready) {
        const tail = this.logs.slice(-4).join(' | ')
        await this.stopInternal()
        return this.emitStatus({
          state: 'error',
          startedAt: null,
          error: `sing-box не поднял порт ${this.activeMixedPort}. ${tail}`
        })
      }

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

  async stop(): Promise<CoreStatus> {
    return this.enqueue(async () => {
      await this.stopInternal()
      return this.emitStatus({
        state: 'disconnected',
        tunActive: false,
        startedAt: null,
        error: undefined
      })
    })
  }

  private async stopInternal(): Promise<void> {
    const xProc = this.xrayChild
    this.xrayChild = null
    if (xProc && xProc.exitCode === null && !xProc.killed) {
      try {
        xProc.kill('SIGKILL')
      } catch {
        // ignore
      }
    }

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
