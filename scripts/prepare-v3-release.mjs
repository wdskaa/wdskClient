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
  'Релиз безопасности и стабильности для **wdskClient v3** (Rust + Tauri v2 + `wdsk-service`).',
  '',
  '### Что нового',
  '- **Авторизация Named Pipe (`wdsk-service`):** проверка токена, SID, уровня целостности (`Medium+`), запрет AppContainer/системных SID и требование членства в `BUILTIN\\Administrators` (с поддержкой UAC split-token) или `BUILTIN\\Network Configuration Operators`.',
  '- **Валидация Zapret SCM:** все операции запуска, остановки, переключения и изменения конфигурации службы проверяют `lpBinaryPathName` через `QueryServiceConfigW` на открытом `SC_HANDLE`, допуская только валидный `winws.exe`.',
  '- **Автозапуск после миграции `v2.6.x → v3.0+`:** идемпотентная синхронизация `HKCU\\...\\Run` при запуске клиента и импорте конфигурации.',
  '- **Стабильность соединений при правке правил маршрутизации:** пропуск рестарта `sing-box` при неизменном конфиге ядра, debounce/coalescing (900 мс) для быстрых переключений тумблеров и пропуск лишней перезаписи PAC/Zapret.',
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
    notes: `wdskClient ${shortTag} — Security hardening & stability`,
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
