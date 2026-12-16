import fs from 'fs'
import path from 'path'
import https from 'https'
import tls from 'tls'
import dgram from 'dgram'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import type { ZapretConfig } from '../../shared/types/config'
import type { ZapretProbeStatus } from '../../shared/types/telemetry'
import { parseZapretBatContent } from './ZapretBatParser'

const execFileAsync = promisify(execFile)

interface ZapretBackup {
  timestamp: number
  serviceName: string
  binaryPathName: string
  userListContent: string | null
}

export class ZapretDoctorService {
  private readonly backupDir: string
  private readonly latestBackupPath: string
  private cancelled = false
  private running = false
  private tempWinws: ChildProcess | null = null

  constructor(dataDir: string) {
    this.backupDir = path.join(dataDir, 'backups', 'zapret')
    fs.mkdirSync(this.backupDir, { recursive: true })
    this.latestBackupPath = path.join(this.backupDir, 'latest-backup.json')
  }

  cancel(): void {
    this.cancelled = true
    this.killTempWinws()
  }

  private killTempWinws(): void {
    if (this.tempWinws) {
      try {
        this.tempWinws.kill('SIGKILL')
      } catch {
        // ignore
      }
      this.tempWinws = null
    }
  }

  async checkCurrentHealth(cfg: ZapretConfig): Promise<ZapretProbeStatus> {
    return this.runDirectProbes(cfg.activeStrategyFile ?? 'current-service')
  }

  private extractRootFromBinPath(rawBinPath: string): string | null {
    const m = /"([^"]+winws\.exe)"|([^\s]+winws\.exe)/i.exec(rawBinPath)
    const exePath = m?.[1] || m?.[2]
    if (!exePath) return null
    const binDir = path.dirname(exePath)
    const candidate = path.basename(binDir).toLowerCase() === 'bin' ? path.dirname(binDir) : binDir
    return fs.existsSync(candidate) ? candidate : null
  }

  async getServiceStatus(serviceName: string): Promise<{
    installed: boolean
    running: boolean
    detectedRootDir: string | null
  }> {
    let installed = false
    let running = false
    let detectedRootDir: string | null = null

    try {
      const { stdout } = await execFileAsync('sc.exe', ['query', serviceName], {
        windowsHide: true,
        timeout: 4000
      })
      installed = true
      running = /:\s*4\s+RUNNING\b/i.test(stdout)
    } catch {
      installed = false
      running = false
    }

    if (installed) {
      try {
        const { stdout } = await execFileAsync('sc.exe', ['qc', serviceName], {
          windowsHide: true,
          timeout: 4000
        })
        const line = stdout
          .split(/\r?\n/)
          .find((l) => /BINARY_PATH_NAME/i.test(l))
        if (line) {
          detectedRootDir = this.extractRootFromBinPath(line)
        }
      } catch {
        // ignore
      }
    }

    return { installed, running, detectedRootDir }
  }

  async toggleService(serviceName: string): Promise<{
    installed: boolean
    running: boolean
    detectedRootDir: string | null
    error?: string
  }> {
    const before = await this.getServiceStatus(serviceName)
    if (!before.installed) {
      return { ...before, error: `Служба «${serviceName}» не установлена в Windows` }
    }
    try {
      if (before.running) {
        await execFileAsync('sc.exe', ['stop', serviceName], { windowsHide: true, timeout: 6000 }).catch(
          () => undefined
        )
      } else {
        await execFileAsync('sc.exe', ['start', serviceName], { windowsHide: true, timeout: 6000 })
      }
      await new Promise((r) => setTimeout(r, 900))
      return await this.getServiceStatus(serviceName)
    } catch (e) {
      const after = await this.getServiceStatus(serviceName)
      return {
        ...after,
        error: e instanceof Error ? e.message : String(e)
      }
    }
  }

  async autoDetectZapretDir(serviceName: string): Promise<string | null> {
    const st = await this.getServiceStatus(serviceName)
    if (st.detectedRootDir && fs.existsSync(path.join(st.detectedRootDir, 'bin', 'winws.exe'))) {
      return st.detectedRootDir
    }

    const userProfile = process.env.USERPROFILE || ''
    const rootsToScan = [
      'C:\\',
      path.join(userProfile, 'Desktop'),
      path.join(userProfile, 'Downloads'),
      path.join(userProfile, 'Documents')
    ].filter((p) => Boolean(p) && fs.existsSync(p))

    const findInDir = (dir: string, depth: number): string | null => {
      if (depth < 0) return null
      try {
        if (fs.existsSync(path.join(dir, 'bin', 'winws.exe'))) return dir
        if (depth === 0) return null
        const entries = fs.readdirSync(dir, { withFileTypes: true })
        for (const ent of entries) {
          if (!ent.isDirectory()) continue
          const low = ent.name.toLowerCase()
          if (low.startsWith('.') || low === 'windows' || low === 'node_modules') continue
          if (depth >= 2 && !/zapret|утилит|dpi|bypass|goodbyedpi/i.test(low)) continue
          const hit = findInDir(path.join(dir, ent.name), depth - 1)
          if (hit) return hit
        }
      } catch {
        // ignore permission errors
      }
      return null
    }

    for (const root of rootsToScan) {
      const hit = findInDir(root, 2)
      if (hit) return hit
    }
    return null
  }

  async runDoctor(
    cfg: ZapretConfig,
    applyBest: boolean,
    onLog: (ev: { line: string; progressPct: number; currentStrategy?: string }) => void
  ): Promise<{ appliedStrategy: string | null; results: ZapretProbeStatus[] }> {
    if (this.running) {
      onLog({ line: 'Доктор Zapret уже выполняется.', progressPct: 0 })
      return { appliedStrategy: null, results: [] }
    }
    this.running = true
    this.cancelled = false
    const emit = (line: string, progressPct: number, currentStrategy?: string): void => {
      onLog({ line, progressPct, currentStrategy })
    }

    emit('1/4 Сохраняю резервную копию службы zapret и list-general-user.txt...', 5)
    const backup = await this.createBackup(cfg)
    if (!backup) {
      emit('Ошибка: не удалось прочитать текущую службу zapret (нужны права администратора).', 100)
      return { appliedStrategy: null, results: [] }
    }

    const currentProbe = await this.runDirectProbes(cfg.activeStrategyFile ?? 'current')
    emit(
      `Текущая стратегия: score ${currentProbe.score}/4 (YouTube:${currentProbe.youtubeOk ? 'OK' : 'FAIL'}, DiscordVoice:${currentProbe.discordVoiceOk ? 'OK' : 'FAIL'}, ml.ai:${currentProbe.codeMlAiOk ? 'OK' : 'FAIL'})`,
      12
    )

    if (!fs.existsSync(cfg.rootDir)) {
      emit(`Папка Zapret не найдена: ${cfg.rootDir}`, 100)
      return { appliedStrategy: null, results: [currentProbe] }
    }

    const batFiles = fs
      .readdirSync(cfg.rootDir)
      .filter((f) => /^general.*\.bat$/i.test(f))
      .sort()

    if (batFiles.length === 0) {
      emit('Файлы general*.bat не найдены в папке Zapret.', 100)
      return { appliedStrategy: null, results: [currentProbe] }
    }

    const winwsExe = path.join(cfg.rootDir, 'bin', 'winws.exe')
    if (!fs.existsSync(winwsExe)) {
      emit(`Бинарник winws.exe не найден: ${winwsExe}`, 100)
      return { appliedStrategy: null, results: [currentProbe] }
    }

    const results: ZapretProbeStatus[] = []
    let appliedStrategy: string | null = null

    try {
      emit('2/4 Останавливаю службу zapret на время изолированных проб...', 18)
      await this.stopZapretService(cfg.serviceName)

      for (let i = 0; i < batFiles.length; i++) {
        if (this.cancelled) {
          emit('Отменено пользователем — выполняю откат к исходной службе...', 95)
          break
        }
        const file = batFiles[i]
        const pct = Math.min(90, 20 + Math.round(((i + 1) / batFiles.length) * 68))
        emit(`Тестирую ${file}...`, pct, file)

        const raw = fs.readFileSync(path.join(cfg.rootDir, file), 'utf8')
        const parsed = parseZapretBatContent(raw, cfg.rootDir, cfg.preserveGameFilterPorts)
        if (!parsed) {
          emit(`  Пропуск ${file}: не удалось извлечь аргументы winws.exe`, pct, file)
          continue
        }

        const proc = spawn(winwsExe, parsed.args, {
          windowsHide: true,
          stdio: 'ignore'
        })
        proc.on('error', () => {
          if (this.tempWinws === proc) this.tempWinws = null
        })
        this.tempWinws = proc
        await new Promise((r) => setTimeout(r, 850))

        const probe = await this.runDirectProbes(file)
        results.push(probe)
        emit(
          `  ${file}: ${probe.score}/4 | ${probe.avgLatencyMs}мс (YT:${probe.youtubeOk ? '✓' : '✗'} Voice:${probe.discordVoiceOk ? '✓' : '✗'} RBX:${probe.robloxUdpOk ? '✓' : '✗'} ML:${probe.codeMlAiOk ? '✓' : '✗'})`,
          pct,
          file
        )

        this.killTempWinws()
        await new Promise((r) => setTimeout(r, 350))
      }

      results.sort((a, b) => b.score - a.score || a.avgLatencyMs - b.avgLatencyMs)
      const best = results[0]

      if (!this.cancelled && applyBest && best && best.score >= 3 && best.score >= currentProbe.score) {
        emit(`3/4 Применяю лучшую стратегию: ${best.strategyFile} (${best.score}/4)...`, 92, best.strategyFile)
        const raw = fs.readFileSync(path.join(cfg.rootDir, best.strategyFile), 'utf8')
        const parsed = parseZapretBatContent(raw, cfg.rootDir, cfg.preserveGameFilterPorts)
        if (parsed) {
          const binPath = `"${winwsExe}" ${parsed.rawCommand}`
          const ok = await this.applyBinPathAndStart(cfg.serviceName, binPath)
          if (ok) {
            appliedStrategy = best.strategyFile
            emit(`4/4 Готово! Служба zapret запущена со стратегией ${best.strategyFile}.`, 100)
          } else {
            emit('Ошибка запуска новой стратегии — откатываю бэкап!', 96)
            await this.restoreBackup(backup, cfg)
          }
        } else {
          await this.restoreBackup(backup, cfg)
        }
      } else {
        emit('Восстанавливаю исходную службу zapret...', 96)
        await this.restoreBackup(backup, cfg)
        emit('Исходная служба zapret успешно восстановлена.', 100)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      emit(`Сбой теста (${msg}) — выполняю аварийный откат службы zapret...`, 98)
      this.killTempWinws()
      await this.restoreBackup(backup, cfg)
    } finally {
      this.killTempWinws()
      this.running = false
    }

    return { appliedStrategy, results }
  }

  async rollbackLatest(cfg: ZapretConfig): Promise<boolean> {
    try {
      if (!fs.existsSync(this.latestBackupPath)) return false
      const backup = JSON.parse(fs.readFileSync(this.latestBackupPath, 'utf8')) as ZapretBackup
      return await this.restoreBackup(backup, cfg)
    } catch {
      return false
    }
  }

  private async createBackup(cfg: ZapretConfig): Promise<ZapretBackup | null> {
    if (!/^[a-zA-Z0-9_.-]+$/.test(cfg.serviceName)) return null
    try {
      const { stdout } = await execFileAsync(
        'reg.exe',
        ['query', `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${cfg.serviceName}`, '/v', 'ImagePath'],
        { windowsHide: true, timeout: 5000 }
      )
      const m = /ImagePath\s+REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(stdout)
      if (!m) return null
      const binaryPathName = m[1].trim()
      const userListContent = fs.existsSync(cfg.userListPath)
        ? fs.readFileSync(cfg.userListPath, 'utf8')
        : null

      const backup: ZapretBackup = {
        timestamp: Date.now(),
        serviceName: cfg.serviceName,
        binaryPathName,
        userListContent
      }
      const tsFile = path.join(this.backupDir, `backup-${backup.timestamp}.json`)
      fs.writeFileSync(tsFile, JSON.stringify(backup, null, 2), 'utf8')
      fs.writeFileSync(this.latestBackupPath, JSON.stringify(backup, null, 2), 'utf8')
      return backup
    } catch {
      return null
    }
  }

  private async stopZapretService(serviceName: string): Promise<void> {
    await execFileAsync('sc.exe', ['stop', serviceName], { windowsHide: true, timeout: 6000 }).catch(
      () => undefined
    )
    await execFileAsync('taskkill.exe', ['/F', '/IM', 'winws.exe'], {
      windowsHide: true,
      timeout: 4000
    }).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 700))
  }

  private async applyBinPathAndStart(serviceName: string, binPath: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_.-]+$/.test(serviceName)) return false
    try {
      await this.stopZapretService(serviceName)
      await execFileAsync('sc.exe', ['config', serviceName, 'binPath=', binPath], {
        windowsHide: true,
        timeout: 6000
      })
      await execFileAsync('sc.exe', ['start', serviceName], { windowsHide: true, timeout: 8000 })
      await new Promise((r) => setTimeout(r, 1200))
      const { stdout } = await execFileAsync('sc.exe', ['query', serviceName], {
        windowsHide: true,
        timeout: 4000
      })
      return /RUNNING/i.test(stdout)
    } catch {
      return false
    }
  }

  private async restoreBackup(backup: ZapretBackup, cfg: ZapretConfig): Promise<boolean> {
    if (backup.userListContent !== null) {
      try {
        fs.writeFileSync(cfg.userListPath, backup.userListContent, 'utf8')
      } catch {
        // ignore
      }
    }
    return this.applyBinPathAndStart(backup.serviceName, backup.binaryPathName)
  }

  private async runDirectProbes(strategyFile: string): Promise<ZapretProbeStatus> {
    const [yt, voice, rbx, ml] = await Promise.all([
      this.directHttpsProbe('www.youtube.com', '/generate_204', 3500),
      this.directTlsProbe('discord.media', 443, 2500),
      this.directUdpProbe('1.1.1.1', 53, 2000),
      this.directHttpsProbe('code.ml.ai', '/', 3500)
    ])

    const latencies = [yt.ms, voice.ms, rbx.ms, ml.ms].filter((x): x is number => x !== null)
    const avgLatencyMs =
      latencies.length > 0
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : 9999
    const score =
      (yt.ok ? 1 : 0) + (voice.ok ? 1 : 0) + (rbx.ok ? 1 : 0) + (ml.ok ? 1 : 0)

    return {
      strategyFile,
      youtubeOk: yt.ok,
      discordVoiceOk: voice.ok,
      robloxUdpOk: rbx.ok,
      codeMlAiOk: ml.ok,
      score,
      avgLatencyMs
    }
  }

  private directHttpsProbe(
    hostname: string,
    urlPath: string,
    timeoutMs: number
  ): Promise<{ ok: boolean; ms: number | null }> {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const req = https.request(
        { hostname, path: urlPath, method: 'HEAD', timeout: timeoutMs, agent: false },
        (res) => {
          res.resume()
          const ok = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 400
          resolve({ ok, ms: ok ? Math.round(performance.now() - t0) : null })
        }
      )
      req.on('timeout', () => {
        req.destroy()
        resolve({ ok: false, ms: null })
      })
      req.on('error', () => resolve({ ok: false, ms: null }))
      req.end()
    })
  }

  private directTlsProbe(
    host: string,
    port: number,
    timeoutMs: number
  ): Promise<{ ok: boolean; ms: number | null }> {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: false })
      const timer = setTimeout(() => {
        sock.destroy()
        resolve({ ok: false, ms: null })
      }, timeoutMs)
      sock.once('secureConnect', () => {
        clearTimeout(timer)
        sock.destroy()
        resolve({ ok: true, ms: Math.round(performance.now() - t0) })
      })
      sock.once('error', () => {
        clearTimeout(timer)
        sock.destroy()
        resolve({ ok: false, ms: null })
      })
    })
  }

  private directUdpProbe(
    host: string,
    port: number,
    timeoutMs: number
  ): Promise<{ ok: boolean; ms: number | null }> {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const sock = dgram.createSocket('udp4')
      let settled = false
      const finish = (ok: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          sock.close()
        } catch {
          // ignore
        }
        resolve({ ok, ms: ok ? Math.round(performance.now() - t0) : null })
      }
      const timer = setTimeout(() => finish(false), timeoutMs)
      sock.once('message', () => finish(true))
      sock.once('error', () => finish(false))
      const dnsQ = Buffer.from([
        0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x07, 0x65, 0x78, 0x61, 0x6d, 0x70, 0x6c, 0x65, 0x03, 0x63, 0x6f, 0x6d, 0x00,
        0x00, 0x01, 0x00, 0x01
      ])
      sock.send(dnsQ, port, host)
    })
  }
}
