import fs from 'fs'
import path from 'path'
import { app } from 'electron'

function getBundledBinDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin')
  }
  return path.join(app.getAppPath(), 'resources', 'bin')
}

/**
 * Ищет встроенный бинарник (sing-box.exe / xray.exe) внутри сборки wdskClient,
 * а если не найден — откатывается к fallbackPath из конфига.
 * Благодаря этому wdskClient работает полностью автономно без Happ на чистой Windows.
 */
export function resolveCoreBinary(
  name: 'sing-box.exe' | 'xray.exe',
  fallbackPath?: string
): string {
  const bundled = path.join(getBundledBinDir(), name)
  if (fs.existsSync(bundled)) {
    return bundled
  }
  if (fallbackPath && fs.existsSync(fallbackPath)) {
    return fallbackPath
  }
  return bundled
}

export function getBundledAssetDir(): string {
  return getBundledBinDir()
}
