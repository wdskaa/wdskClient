import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

const pkgPath = path.join(rootDir, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const version = pkg.version?.trim()
if (!version) {
  console.error('[generate-checksums] Missing version in package.json')
  process.exit(1)
}

const distDir = path.join(rootDir, 'dist')
const installerName = `wdskClient-Setup-${version}.exe`
const installerPath = path.join(distDir, installerName)

if (!fs.existsSync(installerPath)) {
  console.error(`[generate-checksums] Installer not found: ${installerPath}`)
  process.exit(1)
}

function computeSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

const sha256 = await computeSha256(installerPath)
const line = `${sha256}  ${installerName}\n`
const outPath = path.join(distDir, 'SHA256SUMS.txt')
fs.writeFileSync(outPath, line, { encoding: 'utf8' })
console.log(`[generate-checksums] Wrote ${outPath}: ${line.trim()}`)
