import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import http from 'http'
import https from 'https'
import tls from 'tls'
import { execFileSync } from 'child_process'
import { app, shell } from 'electron'
import type { UpdateReleaseInfo, UpdateState } from '../../shared/types/ipc'
import { formatDisplayVersion } from '../../shared/changelog'
import {
  GITHUB_LATEST_RELEASE_URL,
  GITHUB_RELEASES_PAGE_URL,
  MAX_CHECKSUM_FILE_BYTES,
  isAllowedReleasePageUrl,
  isAllowedUpdateUrl,
  isNewerVersion,
  parseChecksumFile,
  parseGithubAssetDigest,
  parseSha256Hex,
  resolveExpectedSha256,
  sanitizeInstallerFilename,
  selectChecksumAsset,
  selectWindowsInstallerAsset,
  shouldNotifyDiscoveredUpdate,
  shouldTriggerStaleUpdateCheck,
  type GithubReleaseAsset
} from '../../shared/updaterUtils'

const STARTUP_CHECK_DELAY_MS = 12_000
const PERIODIC_CHECK_INTERVAL_MS = 15 * 60 * 1000
const WINDOW_FOCUS_CHECK_COOLDOWN_MS = 3 * 60 * 1000
const MAX_REDIRECTS = 5
const API_TIMEOUT_MS = 12_000
const DOWNLOAD_STALL_TIMEOUT_MS = 30_000
const PROGRESS_EMIT_INTERVAL_MS = 150
const STALE_TEMP_AGE_MS = 10 * 60 * 1000

const APPLY_UPDATE_PS1 = `$ErrorActionPreference = 'SilentlyContinue'
$cfgPath = Join-Path $PSScriptRoot 'update-config.json'
$logPath = Join-Path $PSScriptRoot 'last-update.log'
function Write-Log([string]$msg) {
  try {
    $ts = (Get-Date).ToString('HH:mm:ss.fff')
    [System.IO.File]::AppendAllText($logPath, "[$ts] $msg\`r\`n", [System.Text.UTF8Encoding]::new($false))
  } catch {}
}
$InstallerPath = $null
try {
  [System.IO.File]::WriteAllText($logPath, '', [System.Text.UTF8Encoding]::new($false))
  if (-not (Test-Path -LiteralPath $cfgPath)) {
    Write-Log 'ERROR: update-config.json missing'
    exit 1
  }
  $raw = [System.IO.File]::ReadAllText($cfgPath, [System.Text.UTF8Encoding]::new($false))
  $cfg = $raw | ConvertFrom-Json
  $ParentPid = [int]$cfg.parentPid
  $InstallerPath = [string]$cfg.installerPath
  $InstallDir = [string]$cfg.installDir
  $ExePath = [string]$cfg.exePath
  Write-Log "Start update: pid=$ParentPid dir=$InstallDir"

  for ($i = 0; $i -lt 80; $i++) {
    $parentAlive = $null -ne (Get-Process -Id $ParentPid)
    $siblings = @(Get-Process -Name 'wdskClient' | Where-Object { $_.Path -eq $ExePath })
    if (-not $parentAlive -and $siblings.Count -eq 0) { break }
    Start-Sleep -Milliseconds 250
  }
  Start-Sleep -Milliseconds 600
  Write-Log "Parent exited, running NSIS silent install..."

  # NSIS requires /D=... as the final argument with NO quotes around the path
  $p = Start-Process -FilePath $InstallerPath -ArgumentList "/S /D=$InstallDir" -PassThru
  if ($p) {
    $null = $p.Handle
    $p.WaitForExit()
    Write-Log "NSIS exit code=$($p.ExitCode)"
    if ($p.ExitCode -eq 0 -and (Test-Path -LiteralPath $ExePath)) {
      Start-Sleep -Milliseconds 900
      Write-Log "Relaunching $ExePath"
      Start-Process -FilePath $ExePath -WorkingDirectory $InstallDir
    }
  } else {
    Write-Log 'ERROR: Failed to start NSIS process'
  }
} catch {
  Write-Log ("EXCEPTION: " + $_.Exception.Message)
} finally {
  if ($InstallerPath -and (Test-Path -LiteralPath $InstallerPath)) {
    Remove-Item -LiteralPath $InstallerPath -Force
  }
  if (Test-Path -LiteralPath $cfgPath) {
    Remove-Item -LiteralPath $cfgPath -Force
  }
  if ($MyInvocation.MyCommand.Path -and (Test-Path -LiteralPath $MyInvocation.MyCommand.Path)) {
    Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force
  }
}
`

export interface GithubReleaseApiResponse {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  published_at?: string
  html_url?: string
  assets?: GithubReleaseAsset[]
}

export interface AppUpdaterDeps {
  getProxyPort: () => number | null
  emitState: (state: UpdateState) => void
  onUpdateDiscovered?: (latest: UpdateReleaseInfo) => void
  prepareBeforeInstall: () => Promise<void>
  quitForInstall: () => void
  /** Optional overrides for unit testing */
  currentVersion?: string
  tempDir?: string
  isInstalledCopy?: boolean
  fetchReleaseJsonFn?: () => Promise<GithubReleaseApiResponse | null>
  downloadAssetFn?: (
    url: string,
    destPartPath: string,
    expectedSize: number,
    signal: AbortSignal
  ) => Promise<void>
  fetchChecksumTextFn?: (url: string, signal: AbortSignal) => Promise<string>
  launchInstallerFn?: (installerPath: string) => Promise<void>
}

/**
 * Streams a file through SHA-256 without loading it into RAM.
 */
export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/**
 * Constant-time comparison of two 64-character SHA-256 hex strings.
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const normA = parseSha256Hex(a)
  const normB = parseSha256Hex(b)
  if (!normA || !normB) return false
  const bufA = Buffer.from(normA, 'hex')
  const bufB = Buffer.from(normB, 'hex')
  if (bufA.length !== 32 || bufB.length !== 32) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message === 'ABORTED')
  )
}

function makeAbortError(): Error {
  const e = new Error('ABORTED')
  e.name = 'AbortError'
  return e
}

function verifyPeHeader(filePath: string): boolean {
  let fd: number | null = null
  try {
    fd = fs.openSync(filePath, 'r')
    const header = Buffer.alloc(2)
    const bytesRead = fs.readSync(fd, header, 0, 2, 0)
    return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a // 'MZ'
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

export class AppUpdaterService {
  private readonly currentVersion: string
  private readonly tempDir: string
  private readonly isInstalledCopy: boolean
  private state: UpdateState

  private startupTimer: NodeJS.Timeout | null = null
  private periodicTimer: NodeJS.Timeout | null = null
  private activeAbort: AbortController | null = null
  private checkingPromise: Promise<UpdateState> | null = null
  private checkingPromotedManual = false
  private lastReleaseEtag: string | null = null
  private lastReleasePayload: GithubReleaseApiResponse | null = null
  private notifiedVersion: string | null = null

  constructor(private readonly deps: AppUpdaterDeps) {
    this.currentVersion = deps.currentVersion ?? app.getVersion()
    this.tempDir = deps.tempDir ?? path.join(os.tmpdir(), 'wdskClient-update')
    if (typeof deps.isInstalledCopy === 'boolean') {
      this.isInstalledCopy = deps.isInstalledCopy
    } else {
      const exeDir = path.dirname(app.getPath('exe'))
      this.isInstalledCopy =
        app.isPackaged && fs.existsSync(path.join(exeDir, 'Uninstall wdskClient.exe'))
    }

    this.state = {
      phase: 'idle',
      currentVersion: formatDisplayVersion(this.currentVersion),
      latest: null,
      progress: null,
      error: null,
      isInstalledCopy: this.isInstalledCopy,
      checkedAt: null
    }
  }

  public getState(): UpdateState {
    return {
      ...this.state,
      latest: this.state.latest ? { ...this.state.latest } : null,
      progress: this.state.progress ? { ...this.state.progress } : null
    }
  }

  private setState(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch }
    const snapshot = this.getState()
    this.deps.emitState(snapshot)
    return snapshot
  }

  public start(): void {
    this.cleanupStaleTempFiles()
    this.stop()
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      void this.check(false)
    }, STARTUP_CHECK_DELAY_MS)
    this.periodicTimer = setInterval(() => {
      void this.check(false)
    }, PERIODIC_CHECK_INTERVAL_MS)
  }

  public stop(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
  }

  public checkIfStale(): void {
    if (this.startupTimer || this.checkingPromise) return
    if (
      !shouldTriggerStaleUpdateCheck({
        phase: this.state.phase,
        checkedAt: this.state.checkedAt,
        now: Date.now(),
        cooldownMs: WINDOW_FOCUS_CHECK_COOLDOWN_MS
      })
    ) {
      return
    }
    void this.check(false)
  }

  private cleanupStaleTempFiles(): void {
    try {
      if (!fs.existsSync(this.tempDir)) return
      const now = Date.now()
      for (const entry of fs.readdirSync(this.tempDir)) {
        const full = path.join(this.tempDir, entry)
        try {
          const st = fs.statSync(full)
          if (st.isFile() && now - st.mtimeMs > STALE_TEMP_AGE_MS) {
            fs.unlinkSync(full)
          }
        } catch {
          // ignore locked/in-use files
        }
      }
    } catch {
      // ignore temp cleanup failure
    }
  }

  public async check(manual = false): Promise<UpdateState> {
    if (
      this.state.phase === 'downloading' ||
      this.state.phase === 'verifying' ||
      this.state.phase === 'installing'
    ) {
      return this.getState()
    }
    if (this.checkingPromise) {
      if (manual) {
        this.checkingPromotedManual = true
        this.setState({ phase: 'checking', error: null })
      }
      return this.checkingPromise
    }

    this.checkingPromotedManual = manual

    const run = async (): Promise<UpdateState> => {
      const prevPhase = this.state.phase
      const isManual = (): boolean => manual || this.checkingPromotedManual
      if (isManual()) {
        this.setState({ phase: 'checking', error: null })
      }

      try {
        const json = this.deps.fetchReleaseJsonFn
          ? await this.deps.fetchReleaseJsonFn()
          : await this.fetchLatestReleaseJson()
        if (
          this.state.phase === 'downloading' ||
          this.state.phase === 'verifying' ||
          this.state.phase === 'installing'
        ) {
          return this.getState()
        }
        if (!json || json.draft || json.prerelease || !json.tag_name) {
          return this.setState({
            phase: isManual() ? 'up-to-date' : prevPhase === 'available' ? 'available' : 'idle',
            checkedAt: Date.now(),
            error: null
          })
        }

        if (!isNewerVersion(json.tag_name, this.currentVersion)) {
          return this.setState({
            phase: isManual() ? 'up-to-date' : 'idle',
            latest: null,
            checkedAt: Date.now(),
            error: null
          })
        }

        const assets = Array.isArray(json.assets) ? json.assets : []
        const asset = selectWindowsInstallerAsset(assets)
        if (!asset) {
          return this.setState({
            phase: isManual() ? 'up-to-date' : 'idle',
            checkedAt: Date.now(),
            error: null
          })
        }

        const checksumMatch = selectChecksumAsset(assets, asset.name)
        const assetDigestSha256 = parseGithubAssetDigest(asset.digest)

        const releaseUrl =
          json.html_url && isAllowedReleasePageUrl(json.html_url)
            ? json.html_url
            : GITHUB_RELEASES_PAGE_URL

        const latest: UpdateReleaseInfo = {
          version: json.tag_name.replace(/^v/i, ''),
          displayVersion: formatDisplayVersion(json.tag_name),
          publishedAt: json.published_at ?? '',
          releaseUrl,
          assetName: sanitizeInstallerFilename(asset.name),
          rawAssetName: asset.name,
          assetUrl: asset.browser_download_url,
          assetSize: asset.size,
          assetDigestSha256,
          checksumAssetUrl: checksumMatch?.asset.browser_download_url ?? null,
          checksumAssetName: checksumMatch?.asset.name ?? null,
          checksumAssetKind: checksumMatch?.kind ?? null
        }

        const shouldNotify = shouldNotifyDiscoveredUpdate(
          this.notifiedVersion,
          latest.displayVersion,
          isManual()
        )
        this.notifiedVersion = latest.displayVersion

        const nextState = this.setState({
          phase: 'available',
          latest,
          progress: null,
          error: null,
          checkedAt: Date.now()
        })

        if (shouldNotify) {
          this.deps.onUpdateDiscovered?.(latest)
        }

        return nextState
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Не удалось проверить наличие обновлений'
        if (isManual()) {
          return this.setState({
            phase: this.state.latest ? 'available' : 'error',
            error: msg,
            checkedAt: Date.now()
          })
        }
        return this.getState()
      } finally {
        this.checkingPromise = null
        this.checkingPromotedManual = false
      }
    }

    this.checkingPromise = run()
    return this.checkingPromise
  }

  public async downloadAndInstall(): Promise<void> {
    if (
      this.state.phase === 'downloading' ||
      this.state.phase === 'verifying' ||
      this.state.phase === 'installing'
    ) {
      return
    }

    const latest = this.state.latest
    if (!latest || !isAllowedUpdateUrl(latest.assetUrl)) {
      this.setState({
        phase: 'error',
        error: 'Обновление не найдено. Проверьте наличие новой версии ещё раз.'
      })
      return
    }
    if (!latest.assetDigestSha256 && !latest.checksumAssetUrl) {
      this.setState({
        phase: 'error',
        error:
          'Не пройдена проверка целостности SHA-256: в метаданных релиза отсутствует контрольная сумма. Вы можете скачать релиз вручную со страницы GitHub.'
      })
      return
    }

    fs.mkdirSync(this.tempDir, { recursive: true })
    const safeName = sanitizeInstallerFilename(latest.assetName)
    const partPath = path.join(this.tempDir, `${safeName}.part`)
    const installerPath = path.join(this.tempDir, safeName)

    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
      if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath)
    } catch {
      // ignore pre-clean failure
    }

    const ac = new AbortController()
    this.activeAbort = ac

    this.setState({
      phase: 'downloading',
      error: null,
      progress: {
        downloadedBytes: 0,
        totalBytes: latest.assetSize,
        percent: 0,
        speedBps: 0
      }
    })

    try {
      if (this.deps.downloadAssetFn) {
        await this.deps.downloadAssetFn(latest.assetUrl, partPath, latest.assetSize, ac.signal)
      } else {
        await this.downloadAssetWithFallback(latest.assetUrl, partPath, latest.assetSize, ac.signal)
      }

      if (ac.signal.aborted) {
        throw makeAbortError()
      }

      this.setState({
        phase: 'verifying',
        progress: {
          downloadedBytes: latest.assetSize,
          totalBytes: latest.assetSize,
          percent: 100,
          speedBps: 0
        }
      })

      const stat = fs.statSync(partPath)
      if (stat.size < 1_000_000) {
        throw new Error('Скачанный файл слишком мал или повреждён.')
      }
      if (latest.assetSize > 0 && stat.size !== latest.assetSize) {
        throw new Error(
          `Размер файла не совпал (${stat.size} из ${latest.assetSize} байт). Повторите загрузку.`
        )
      }
      if (!verifyPeHeader(partPath)) {
        throw new Error('Файл не является корректным Windows-установщиком (неверная сигнатура PE).')
      }

      // Fail-closed SHA-256 verification BEFORE rename, prepareBeforeInstall(), and execution
      let fileSha256: string | null = null
      const hasChecksumAsset = Boolean(latest.checksumAssetUrl)
      if (latest.checksumAssetUrl) {
        let checksumText: string
        try {
          checksumText = this.deps.fetchChecksumTextFn
            ? await this.deps.fetchChecksumTextFn(latest.checksumAssetUrl, ac.signal)
            : await this.fetchChecksumTextWithFallback(latest.checksumAssetUrl, ac.signal)
        } catch (err) {
          if (isAbortError(err) || ac.signal.aborted) throw makeAbortError()
          throw new Error(
            'Не удалось загрузить файл контрольных сумм SHA-256. Установка отменена — вы можете скачать релиз вручную со страницы GitHub.'
          )
        }
        fileSha256 = parseChecksumFile(
          checksumText,
          latest.rawAssetName ?? latest.assetName,
          latest.checksumAssetKind ?? 'sums'
        )
      }

      if (ac.signal.aborted) {
        throw makeAbortError()
      }

      const expected = resolveExpectedSha256({
        digestSha256: latest.assetDigestSha256 ?? null,
        fileSha256,
        hasChecksumAsset
      })
      if (!expected.ok) {
        if (expected.reason === 'conflict') {
          throw new Error(
            'Не пройдена проверка целостности SHA-256: контрольные суммы в GitHub и SHA256SUMS.txt не совпадают. Вы можете скачать релиз вручную со страницы GitHub.'
          )
        }
        if (expected.reason === 'checksum_file_invalid') {
          throw new Error(
            'Не пройдена проверка целостности SHA-256: файл контрольных сумм повреждён или не содержит хеш для установщика. Вы можете скачать релиз вручную со страницы GitHub.'
          )
        }
        throw new Error(
          'Не пройдена проверка целостности SHA-256: в метаданных релиза отсутствует контрольная сумма. Вы можете скачать релиз вручную со страницы GitHub.'
        )
      }

      const actualSha256 = await computeFileSha256(partPath)
      if (ac.signal.aborted) {
        throw makeAbortError()
      }
      if (!timingSafeEqualHex(actualSha256, expected.sha256)) {
        throw new Error(
          'Не пройдена проверка целостности SHA-256: контрольная сумма скачанного установщика не совпала. Файл удалён — повторите попытку или скачайте релиз вручную со страницы GitHub.'
        )
      }

      fs.renameSync(partPath, installerPath)
      this.activeAbort = null

      this.setState({ phase: 'installing', error: null })
      if (this.deps.launchInstallerFn) {
        this.stop()
        await this.deps.prepareBeforeInstall()
        await this.deps.launchInstallerFn(installerPath)
        this.deps.quitForInstall()
      } else {
        await this.launchInstallerAndQuit(installerPath)
      }
    } catch (err) {
      this.activeAbort = null
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
        if (fs.existsSync(installerPath)) fs.unlinkSync(installerPath)
      } catch {
        // ignore cleanup failure
      }

      if (isAbortError(err)) {
        this.setState({
          phase: 'available',
          progress: null,
          error: null
        })
        return
      }

      this.setState({
        phase: 'error',
        progress: null,
        error: err instanceof Error ? err.message : 'Ошибка при загрузке обновления'
      })
    }
  }

  public cancel(): void {
    if (
      this.activeAbort &&
      (this.state.phase === 'downloading' || this.state.phase === 'verifying')
    ) {
      this.activeAbort.abort()
    }
  }

  public async openReleasePage(): Promise<void> {
    const url =
      this.state.latest?.releaseUrl && isAllowedReleasePageUrl(this.state.latest.releaseUrl)
        ? this.state.latest.releaseUrl
        : GITHUB_RELEASES_PAGE_URL
    await shell.openExternal(url)
  }

  private async launchInstallerAndQuit(installerPath: string): Promise<void> {
    this.stop()
    await this.deps.prepareBeforeInstall()

    const psExe = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )

    if (this.isInstalledCopy) {
      const exePath = app.getPath('exe')
      const installDir = path.dirname(exePath)
      const cfgPath = path.join(this.tempDir, 'update-config.json')
      const psPath = path.join(this.tempDir, 'apply-update.ps1')

      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          parentPid: process.pid,
          installerPath,
          installDir,
          exePath
        }),
        { encoding: 'utf8' }
      )
      fs.writeFileSync(psPath, APPLY_UPDATE_PS1, { encoding: 'utf8' })

      // Synchronous Start-Process guarantees Windows creates the detached hidden updater BEFORE app.exit(0)
      execFileSync(
        psExe,
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Start-Process -FilePath $env:WDSK_PS_EXE -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"' + $env:WDSK_PS_SCRIPT + '\"') -WindowStyle Hidden"
        ],
        {
          windowsHide: true,
          timeout: 8_000,
          env: {
            ...process.env,
            WDSK_PS_EXE: psExe,
            WDSK_PS_SCRIPT: psPath
          }
        }
      )
    } else {
      execFileSync(
        psExe,
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-Command',
          'Start-Process -FilePath $env:WDSK_INSTALLER'
        ],
        {
          windowsHide: true,
          timeout: 8_000,
          env: {
            ...process.env,
            WDSK_INSTALLER: installerPath
          }
        }
      )
    }

    this.deps.quitForInstall()
  }

  private async fetchLatestReleaseJson(): Promise<GithubReleaseApiResponse | null> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `wdskClient/${this.currentVersion}`,
      'Cache-Control': 'no-cache'
    }
    if (this.lastReleaseEtag && this.lastReleasePayload) {
      headers['If-None-Match'] = this.lastReleaseEtag
    }

    const fetchWithEtag = async (proxyPort: number | null): Promise<GithubReleaseApiResponse | null> => {
      const res = await this.httpGetTextWithEtag(GITHUB_LATEST_RELEASE_URL, headers, proxyPort)
      if (res.notModified) {
        return this.lastReleasePayload
      }
      const parsed = JSON.parse(res.body) as GithubReleaseApiResponse
      if (res.etag) {
        this.lastReleaseEtag = res.etag
        this.lastReleasePayload = parsed
      } else {
        this.lastReleaseEtag = null
        this.lastReleasePayload = null
      }
      return parsed
    }

    try {
      return await fetchWithEtag(null)
    } catch (directErr) {
      const proxyPort = this.deps.getProxyPort()
      if (!proxyPort) throw directErr
      return await fetchWithEtag(proxyPort)
    }
  }

  private async fetchChecksumTextWithFallback(
    rawUrl: string,
    signal: AbortSignal
  ): Promise<string> {
    if (!isAllowedUpdateUrl(rawUrl)) {
      throw new Error('Недопустимый URL файла контрольных сумм')
    }
    const headers: Record<string, string> = {
      'User-Agent': `wdskClient/${this.currentVersion}`,
      Accept: 'text/plain, application/octet-stream, */*',
      'Cache-Control': 'no-cache'
    }
    try {
      return await this.httpGetBoundedText(rawUrl, headers, null, MAX_CHECKSUM_FILE_BYTES, signal, 0)
    } catch (directErr) {
      if (isAbortError(directErr) || signal.aborted) throw directErr
      const proxyPort = this.deps.getProxyPort()
      if (!proxyPort) throw directErr
      return await this.httpGetBoundedText(
        rawUrl,
        headers,
        proxyPort,
        MAX_CHECKSUM_FILE_BYTES,
        signal,
        0
      )
    }
  }

  private async httpGetBoundedText(
    rawUrl: string,
    headers: Record<string, string>,
    proxyPort: number | null,
    maxBytes: number,
    signal: AbortSignal,
    depth: number
  ): Promise<string> {
    if (depth > MAX_REDIRECTS) {
      throw new Error('Слишком много перенаправлений при загрузке файла контрольных сумм')
    }
    const res = await this.openHttpsRequest(rawUrl, headers, proxyPort, API_TIMEOUT_MS, signal)
    const status = res.statusCode ?? 0

    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume()
      const nextUrl = new URL(res.headers.location, rawUrl).toString()
      if (!isAllowedUpdateUrl(nextUrl)) {
        throw new Error('Недопустимое перенаправление при загрузке файла контрольных сумм')
      }
      return this.httpGetBoundedText(nextUrl, headers, proxyPort, maxBytes, signal, depth + 1)
    }

    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`Сервер вернул HTTP ${status} при загрузке контрольных сумм`)
    }

    return new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      let settled = false
      const done = (fn: () => void): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        fn()
      }
      const onAbort = (): void => {
        res.destroy()
        done(() => reject(makeAbortError()))
      }
      if (signal.aborted) {
        res.destroy()
        done(() => reject(makeAbortError()))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })

      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maxBytes) {
          res.destroy()
          done(() => reject(new Error('Файл контрольных сумм превышает допустимый размер (64 КБ)')))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => done(() => resolve(Buffer.concat(chunks).toString('utf8'))))
      res.on('error', (err) => done(() => reject(err)))
    })
  }

  private async downloadAssetWithFallback(
    url: string,
    destPartPath: string,
    expectedSize: number,
    signal: AbortSignal
  ): Promise<void> {
    try {
      await this.streamDownload(url, destPartPath, expectedSize, null, signal, 0)
    } catch (directErr) {
      if (isAbortError(directErr) || signal.aborted) throw directErr
      const proxyPort = this.deps.getProxyPort()
      if (!proxyPort) throw directErr
      try {
        if (fs.existsSync(destPartPath)) fs.unlinkSync(destPartPath)
      } catch {
        // ignore
      }
      await this.streamDownload(url, destPartPath, expectedSize, proxyPort, signal, 0)
    }
  }

  private openHttpsRequest(
    rawUrl: string,
    headers: Record<string, string>,
    proxyPort: number | null,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(makeAbortError())
        return
      }
      if (!isAllowedUpdateUrl(rawUrl)) {
        reject(new Error('Недопустимый URL обновления'))
        return
      }

      const target = new URL(rawUrl)
      const targetPort = target.port ? Number(target.port) : 443
      let settled = false
      let activeReq: http.ClientRequest | null = null
      let activeConnect: http.ClientRequest | null = null
      let activeSocket: tls.TLSSocket | null = null

      const cleanupAbort = (): void => {
        if (signal) signal.removeEventListener('abort', onAbort)
      }

      const done = (fn: () => void): void => {
        if (settled) return
        settled = true
        cleanupAbort()
        fn()
      }

      const onAbort = (): void => {
        activeReq?.destroy()
        activeConnect?.destroy()
        activeSocket?.destroy()
        done(() => reject(makeAbortError()))
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      if (!proxyPort) {
        const req = https.request(
          {
            hostname: target.hostname,
            port: targetPort,
            path: `${target.pathname}${target.search}`,
            method: 'GET',
            headers,
            timeout: timeoutMs
          },
          (res) => done(() => resolve(res))
        )
        activeReq = req
        req.on('timeout', () => {
          req.destroy()
          done(() => reject(new Error('Таймаут соединения с GitHub')))
        })
        req.on('error', (err) => done(() => reject(err)))
        req.end()
        return
      }

      const connectReq = http.request({
        host: '127.0.0.1',
        port: proxyPort,
        method: 'CONNECT',
        path: `${target.hostname}:${targetPort}`,
        timeout: timeoutMs
      })
      activeConnect = connectReq

      connectReq.on('timeout', () => {
        connectReq.destroy()
        done(() => reject(new Error('Таймаут прокси при подключении к GitHub')))
      })

      connectReq.on('connect', (connectRes, socket) => {
        if (connectRes.statusCode !== 200) {
          socket.destroy()
          done(() => reject(new Error(`Прокси отклонил туннель (HTTP ${connectRes.statusCode})`)))
          return
        }
        const tlsSock = tls.connect({
          socket,
          servername: target.hostname
        })
        activeSocket = tlsSock
        const req = https.request(
          {
            hostname: target.hostname,
            port: targetPort,
            path: `${target.pathname}${target.search}`,
            method: 'GET',
            headers,
            createConnection: () => tlsSock,
            timeout: timeoutMs
          },
          (res) => done(() => resolve(res))
        )
        activeReq = req
        req.on('timeout', () => {
          req.destroy()
          tlsSock.destroy()
          done(() => reject(new Error('Таймаут ответа от GitHub через прокси')))
        })
        req.on('error', (err) => {
          tlsSock.destroy()
          done(() => reject(err))
        })
        tlsSock.on('error', (err) => done(() => reject(err)))
        req.end()
      })

      connectReq.on('error', (err) => done(() => reject(err)))
      connectReq.end()
    })
  }

  private async httpGetTextWithEtag(
    rawUrl: string,
    headers: Record<string, string>,
    proxyPort: number | null,
    depth = 0
  ): Promise<{ notModified: true } | { notModified: false; body: string; etag: string | null }> {
    if (depth > MAX_REDIRECTS) {
      throw new Error('Слишком много перенаправлений при проверке обновлений')
    }
    const res = await this.openHttpsRequest(rawUrl, headers, proxyPort, API_TIMEOUT_MS)
    const status = res.statusCode ?? 0

    if (status === 304) {
      res.resume()
      return { notModified: true }
    }

    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume()
      const nextUrl = new URL(res.headers.location, rawUrl).toString()
      if (!isAllowedUpdateUrl(nextUrl)) {
        throw new Error('Недопустимое перенаправление при проверке обновлений')
      }
      return this.httpGetTextWithEtag(nextUrl, headers, proxyPort, depth + 1)
    }

    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`GitHub API ответил HTTP ${status}`)
    }

    const rawEtag = res.headers.etag
    const etag = typeof rawEtag === 'string' && rawEtag.trim() ? rawEtag.trim() : null

    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > 2 * 1024 * 1024) {
          res.destroy()
          reject(new Error('Ответ GitHub API превышает допустимый размер'))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      res.on('error', reject)
    })

    return { notModified: false, body, etag }
  }

  private async streamDownload(
    rawUrl: string,
    destPath: string,
    expectedSize: number,
    proxyPort: number | null,
    signal: AbortSignal,
    depth: number
  ): Promise<void> {
    if (depth > MAX_REDIRECTS) {
      throw new Error('Слишком много перенаправлений при загрузке установщика')
    }

    const headers: Record<string, string> = {
      'User-Agent': `wdskClient/${this.currentVersion}`,
      Accept: 'application/octet-stream'
    }

    const res = await this.openHttpsRequest(
      rawUrl,
      headers,
      proxyPort,
      DOWNLOAD_STALL_TIMEOUT_MS,
      signal
    )
    const status = res.statusCode ?? 0

    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume()
      const nextUrl = new URL(res.headers.location, rawUrl).toString()
      if (!isAllowedUpdateUrl(nextUrl)) {
        throw new Error('Загрузка заблокирована: неразрешённый домен перенаправления')
      }
      return this.streamDownload(nextUrl, destPath, expectedSize, proxyPort, signal, depth + 1)
    }

    if (status < 200 || status >= 300) {
      res.resume()
      throw new Error(`Сервер загрузок вернул HTTP ${status}`)
    }

    const headerLen = Number(res.headers['content-length'] ?? 0)
    const totalBytes = expectedSize > 0 ? expectedSize : headerLen > 0 ? headerLen : 0

    return new Promise((resolve, reject) => {
      const fileStream = fs.createWriteStream(destPath)
      let downloaded = 0
      let lastEmitAt = Date.now()
      let lastBytes = 0
      let smoothSpeed = 0
      let settled = false

      const finish = (err?: Error): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        clearStallTimer()
        if (err) {
          res.destroy()
          if (fileStream.closed) {
            reject(err)
            return
          }
          const fallback = setTimeout(() => reject(err), 250)
          fileStream.once('close', () => {
            clearTimeout(fallback)
            reject(err)
          })
          fileStream.destroy()
        } else {
          resolve()
        }
      }

      let stallTimer: NodeJS.Timeout | null = null
      const clearStallTimer = (): void => {
        if (stallTimer) {
          clearTimeout(stallTimer)
          stallTimer = null
        }
      }
      const resetStallTimer = (): void => {
        clearStallTimer()
        stallTimer = setTimeout(() => {
          finish(new Error('Соединение прервалось: загрузка зависла более чем на 30 сек'))
        }, DOWNLOAD_STALL_TIMEOUT_MS)
      }

      const onAbort = (): void => {
        finish(makeAbortError())
      }

      if (signal.aborted) {
        finish(makeAbortError())
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      resetStallTimer()

      res.on('data', (chunk: Buffer) => {
        resetStallTimer()
        downloaded += chunk.length
        const now = Date.now()
        const elapsed = now - lastEmitAt
        if (elapsed >= PROGRESS_EMIT_INTERVAL_MS) {
          const instantSpeed = ((downloaded - lastBytes) * 1000) / Math.max(1, elapsed)
          smoothSpeed = smoothSpeed === 0 ? instantSpeed : smoothSpeed * 0.72 + instantSpeed * 0.28
          lastEmitAt = now
          lastBytes = downloaded
          const percent =
            totalBytes > 0 ? Math.min(99, Math.round((downloaded / totalBytes) * 100)) : 0
          this.setState({
            progress: {
              downloadedBytes: downloaded,
              totalBytes,
              percent,
              speedBps: Math.round(smoothSpeed)
            }
          })
        }
      })

      res.on('error', (err) => finish(err))
      fileStream.on('error', (err) => finish(err))
      fileStream.on('finish', () => {
        if (signal.aborted) {
          finish(makeAbortError())
          return
        }
        finish()
      })

      res.pipe(fileStream)
    })
  }
}
