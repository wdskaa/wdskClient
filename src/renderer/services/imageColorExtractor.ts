const colorCache = new Map<string, Promise<string | null>>()

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  const s = max === 0 ? 0 : d / max
  const v = max
  return [0, s, v]
}

function loadImageForCanvas(src: string, useCors: boolean): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    if (useCors) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

/**
 * Extracts dominant vibrant RGB string ("r, g, b") from a PNG/image URL,
 * ignoring transparent pixels (alpha <= 128). Deduplicates and caches by src.
 */
export async function extractImageDominantRgb(src: string): Promise<string | null> {
  if (!src) return null
  const cached = colorCache.get(src)
  if (cached) return cached

  const job = (async (): Promise<string | null> => {
    let img = await loadImageForCanvas(src, true)
    if (!img) {
      img = await loadImageForCanvas(src, false)
    }
    if (!img) return null
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 16
      canvas.height = 16
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(img, 0, 0, 16, 16)
      const { data } = ctx.getImageData(0, 0, 16, 16)

      let sumR = 0
      let sumG = 0
      let sumB = 0
      let weightSum = 0

      let fallbackR = 0
      let fallbackG = 0
      let fallbackB = 0
      let fallbackCount = 0

      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3]
        if (a <= 128) continue
        const r = data[i]
        const g = data[i + 1]
        const b = data[i + 2]

        fallbackR += r
        fallbackG += g
        fallbackB += b
        fallbackCount += 1

        const [, s, v] = rgbToHsv(r, g, b)
        if (s > 0.2 && v >= 0.18 && v <= 0.96) {
          const w = s * v
          sumR += r * w
          sumG += g * w
          sumB += b * w
          weightSum += w
        }
      }

      if (weightSum > 0) {
        return `${Math.round(sumR / weightSum)}, ${Math.round(sumG / weightSum)}, ${Math.round(sumB / weightSum)}`
      }
      if (fallbackCount > 0) {
        return `${Math.round(fallbackR / fallbackCount)}, ${Math.round(fallbackG / fallbackCount)}, ${Math.round(fallbackB / fallbackCount)}`
      }
      return null
    } catch {
      return null
    }
  })()

  colorCache.set(src, job)
  const result = await job
  if (!result) colorCache.delete(src)
  return result
}
