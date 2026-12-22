export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/**
 * Builds a safe local media URL compatible with both Electron (`wdsk-media://local?path=...`)
 * and Tauri v2 on Windows WebView2 (`http://wdsk-media.localhost/local?path=...`).
 */
export function toMediaUrl(localPath: string): string {
  const encoded = encodeURIComponent(localPath)
  return isTauriRuntime()
    ? `http://wdsk-media.localhost/local?path=${encoded}`
    : `wdsk-media://local?path=${encoded}`
}
