import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

/**
 * Prepares the unified GitHub Release bundle for wdskClient v3.0+:
 * - `wdskClient-Setup-v<short>.exe` (compatible with both v2.6.x updater & v3.0+ Tauri updater)
 * - `SHA256SUMS.txt` (required by v2.6.1/v2.6.2 fail-closed SHA-256 updater)
 * - `wdskClient-Setup-v<short>.exe.sig` + `latest.json` (required by v3.0+ Ed25519 Tauri updater)
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
const version = String(pkg.version ?? '').trim()
if (!version) {
  console.error('[prepare-v3-release] Missing version in package.json')
  process.exit(1)
}

const parts = version.split('.')
const shortTag =
  parts.length === 3 && parts[2] === '0' ? `v${parts[0]}.${parts[1]}` : `v${version}`

const nsisDir = path.join(rootDir, 'target', 'release', 'bundle', 'nsis')
const rawExeName = `wdskClient_${version}_x64-setup.exe`
const rawExePath = path.join(nsisDir, rawExeName)
const rawSigPath = `${rawExePath}.sig`

if (!fs.existsSync(rawExePath)) {
  console.error(`[prepare-v3-release] Built NSIS installer not found: ${rawExePath}`)
  console.error('Run `npm run tauri:build` (or signed release build) first.')
  process.exit(1)
}

const outDir = path.join(rootDir, 'dist', `release-${shortTag}`)
fs.mkdirSync(outDir, { recursive: true })

const releaseExeName = `wdskClient-Setup-${shortTag}.exe`
const releaseExePath = path.join(outDir, releaseExeName)
fs.copyFileSync(rawExePath, releaseExePath)

function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

const sha256 = await computeSha256(releaseExePath)
const sumsLine = `${sha256}  ${releaseExeName}\n`
const sumsPath = path.join(outDir, 'SHA256SUMS.txt')
fs.writeFileSync(sumsPath, sumsLine, { encoding: 'utf8' })

const notesText = [
  `## wdskClient ${shortTag}`,
  '',
  'Полный переход на **Rust + Tauri v2 + системную службу `wdsk-service`**.',
  '',
  '### Что нового',
  '- **Разделение привилегий и песочница WebView2:** UI работает от обычного пользователя (`Elevation: No`), а привилегированные операции (`sing-box`, `xray`, WinTUN, `SetTcpEntry`, Zapret SCM) вынесены в службу `wdsk-service` (Session 0, `JobObject`).',
  '- **Экономия ОЗУ в трее (`0` процессов `msedgewebview2.exe` в простое):** выгрузка главного окна через 3.5с после сворачивания с бесшовным восстановлением координат и вкладки; ленивые `#tray` и `#hud` с `WS_EX_NOACTIVATE`.',
  '- **Подписанное автообновление Ed25519 (minisign):** fail-closed проверка подписи до остановки ядра и запуска per-machine NSIS.',
  '- **Бесшовный апгрейд поверх `v2.6.x`:** автоматическое удаление старой копии в `%LOCALAPPDATA%\\Programs\\wdskClient` и `wdskClientAutoStart` с 100% сохранением `%APPDATA%\\wdskClient`.',
  '- **Исправления:** Live Ambilight и автосинхрон цвета HUD на кастомных обоях (`crossOrigin` + allowlisted CORS), убрана 16px тёмная полоса справа от обоев.',
  '',
  '### Контрольная сумма (SHA-256)',
  '```text',
  sumsLine.trim(),
  '```',
  ''
].join('\n')
const notesPath = path.join(outDir, 'release-notes.md')
fs.writeFileSync(notesPath, notesText, { encoding: 'utf8' })

console.log(`[prepare-v3-release] Copied installer: ${releaseExePath}`)
console.log(`[prepare-v3-release] Wrote SHA256SUMS.txt: ${sumsLine.trim()}`)
console.log(`[prepare-v3-release] Wrote release-notes.md: ${notesPath}`)

if (fs.existsSync(rawSigPath)) {
  const signature = fs.readFileSync(rawSigPath, 'utf8').trim()
  const releaseSigPath = path.join(outDir, `${releaseExeName}.sig`)
  fs.writeFileSync(releaseSigPath, `${signature}\n`, { encoding: 'utf8' })

  const latestJson = {
    version,
    notes: `wdskClient ${shortTag} — Rust + Tauri v2 + wdsk-service`,
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature,
        url: `https://github.com/wdskaa/wdskClient/releases/download/${shortTag}/${releaseExeName}`
      }
    }
  }
  const latestPath = path.join(outDir, 'latest.json')
  fs.writeFileSync(latestPath, `${JSON.stringify(latestJson, null, 2)}\n`, { encoding: 'utf8' })
  console.log(`[prepare-v3-release] Wrote signature & latest.json: ${latestPath}`)
} else {
  const requireSig = process.argv.includes('--require-sig')
  const msg =
    `[prepare-v3-release] Signature file not found (${rawSigPath}). ` +
    'Rebuild with TAURI_SIGNING_PRIVATE_KEY and createUpdaterArtifacts=true to generate .sig and latest.json.'
  if (requireSig) {
    console.error(msg)
    process.exit(1)
  }
  console.warn(msg)
}
