import type { MediaHistoryItem, WallpaperType } from '../../shared/types/config'

export const MAX_MEDIA_HISTORY = 10

const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.ogg'])

export function detectWallpaperType(filePath: string): Exclude<WallpaperType, 'none'> {
  const lower = filePath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot) : ''
  if (VIDEO_EXTENSIONS.has(ext)) return 'video'
  if (ext === '.gif') return 'gif'
  return 'image'
}

export function getFileBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

function samePath(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/**
 * При выборе новых обоев (или клике по элементу из истории):
 * - предыдущие активные обои уходят в начало истории;
 * - выбранные убираются из истории (чтобы не дублироваться с активными);
 * - длина истории строго ограничена 10 элементами.
 */
export function updateWallpaperHistory(
  history: ReadonlyArray<MediaHistoryItem> | undefined,
  previous: { path: string | null; type: WallpaperType },
  nextPath: string,
  now = Date.now()
): MediaHistoryItem[] {
  const filtered = (history ?? []).filter((item) => !samePath(item.path, nextPath))
  const out: MediaHistoryItem[] = []

  if (previous.path && previous.type !== 'none' && !samePath(previous.path, nextPath)) {
    out.push({
      path: previous.path,
      type: previous.type,
      addedAt: now
    })
  }

  for (const item of filtered) {
    if (out.some((x) => samePath(x.path, item.path))) continue
    out.push(item)
    if (out.length >= MAX_MEDIA_HISTORY) break
  }

  return out.slice(0, MAX_MEDIA_HISTORY)
}

export function removeFromWallpaperHistory(
  history: ReadonlyArray<MediaHistoryItem> | undefined,
  pathToRemove: string
): MediaHistoryItem[] {
  return (history ?? []).filter((item) => !samePath(item.path, pathToRemove))
}

/**
 * Аналогичный LRU-обмен для PNG/SVG-картинок кнопки подключения (максимум 10).
 */
export function updateImageHistory(
  history: ReadonlyArray<string> | undefined,
  previousPath: string | null | undefined,
  nextPath: string
): string[] {
  const filtered = (history ?? []).filter((p) => !samePath(p, nextPath))
  const out: string[] = []

  if (previousPath && !samePath(previousPath, nextPath)) {
    out.push(previousPath)
  }

  for (const p of filtered) {
    if (out.some((x) => samePath(x, p))) continue
    out.push(p)
    if (out.length >= MAX_MEDIA_HISTORY) break
  }

  return out.slice(0, MAX_MEDIA_HISTORY)
}

export function removeFromImageHistory(
  history: ReadonlyArray<string> | undefined,
  pathToRemove: string
): string[] {
  return (history ?? []).filter((p) => !samePath(p, pathToRemove))
}
