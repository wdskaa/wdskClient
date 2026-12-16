import type { WallpaperType } from '../../shared/types/config'
import { toMediaUrl } from '../components/layout/WallpaperLayer'

const THUMB_W = 160
const THUMB_H = 90
const thumbCache = new Map<string, Promise<string | null>>()

function drawCoverToDataUrl(
  source: HTMLImageElement | HTMLVideoElement,
  srcW: number,
  srcH: number
): string | null {
  if (!srcW || !srcH) return null
  const canvas = document.createElement('canvas')
  canvas.width = THUMB_W
  canvas.height = THUMB_H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const scale = Math.max(THUMB_W / srcW, THUMB_H / srcH)
  const drawW = srcW * scale
  const drawH = srcH * scale
  const dx = (THUMB_W - drawW) / 2
  const dy = (THUMB_H - drawH) / 2
  ctx.drawImage(source, dx, dy, drawW, drawH)
  return canvas.toDataURL('image/jpeg', 0.78)
}

function captureGifFirstFrame(mediaUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    let settled = false

    const cleanup = (result: string | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      img.onload = null
      img.onerror = null
      img.src = ''
      resolve(result)
    }

    const timeout = window.setTimeout(() => cleanup(null), 4000)
    img.onload = () => {
      try {
        cleanup(drawCoverToDataUrl(img, img.naturalWidth, img.naturalHeight))
      } catch {
        cleanup(null)
      }
    }
    img.onerror = () => cleanup(null)
    img.src = mediaUrl
  })
}

function captureVideoFirstFrame(mediaUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    video.crossOrigin = 'anonymous'
    video.muted = true
    video.playsInline = true
    video.preload = 'metadata'

    let settled = false
    const cleanup = (result: string | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      video.onloadedmetadata = null
      video.onseeked = null
      video.onloadeddata = null
      video.onerror = null
      video.pause()
      video.removeAttribute('src')
      video.load()
      resolve(result)
    }

    const timeout = window.setTimeout(() => cleanup(null), 5000)

    const grab = (): void => {
      try {
        cleanup(drawCoverToDataUrl(video, video.videoWidth, video.videoHeight))
      } catch {
        cleanup(null)
      }
    }

    const grabOrWaitData = (): void => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) grab()
      else video.onloadeddata = grab
    }

    video.onloadedmetadata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.3 ? Math.min(0.25, video.duration * 0.1) : 0
      if (targetTime > 0) {
        video.onseeked = grab
        try {
          video.currentTime = targetTime
        } catch {
          grabOrWaitData()
        }
      } else {
        grabOrWaitData()
      }
    }
    video.onerror = () => cleanup(null)
    video.src = mediaUrl
  })
}

/**
 * Возвращает статичную картинку-превью для истории загрузок:
 * - image -> прямой URL (уже статичен, нулевая нагрузка)
 * - gif -> статичный 1-й кадр на offscreen canvas (никакой живой анимации в списке!)
 * - video -> статичный 1-й кадр JPEG (никаких живых <video> в списке!)
 */
export function getStaticThumbnail(
  localPath: string,
  type: Exclude<WallpaperType, 'none'>
): Promise<string | null> {
  const key = `${type}::${localPath.toLowerCase()}`
  const existing = thumbCache.get(key)
  if (existing) return existing

  const mediaUrl = toMediaUrl(localPath)
  const task =
    type === 'image'
      ? Promise.resolve(mediaUrl)
      : type === 'gif'
        ? captureGifFirstFrame(mediaUrl)
        : captureVideoFirstFrame(mediaUrl)

  thumbCache.set(key, task)
  void task.then((result) => {
    if (!result) thumbCache.delete(key)
  })
  return task
}
