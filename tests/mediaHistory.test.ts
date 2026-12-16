import { describe, expect, it } from 'vitest'
import {
  detectWallpaperType,
  MAX_MEDIA_HISTORY,
  removeFromImageHistory,
  removeFromWallpaperHistory,
  updateImageHistory,
  updateWallpaperHistory
} from '../src/renderer/services/mediaHistory'

describe('mediaHistory (last 10 LRU swap)', () => {
  it('detects image, gif, and video extensions accurately', () => {
    expect(detectWallpaperType('C:\\wall\\bg.png')).toBe('image')
    expect(detectWallpaperType('C:\\wall\\anim.GIF')).toBe('gif')
    expect(detectWallpaperType('C:\\wall\\loop.mp4')).toBe('video')
    expect(detectWallpaperType('C:\\wall\\loop.WEBM')).toBe('video')
  })

  it('pushes previous active wallpaper to front and removes newly selected item from history', () => {
    const initial = [
      { path: 'C:\\w\\two.gif', type: 'gif' as const, addedAt: 10 },
      { path: 'C:\\w\\three.mp4', type: 'video' as const, addedAt: 5 }
    ]
    // Active is one.png, user clicks two.gif in history
    const next = updateWallpaperHistory(
      initial,
      { path: 'C:\\w\\one.png', type: 'image' },
      'C:\\w\\two.gif',
      100
    )
    expect(next.map((x) => x.path)).toEqual(['C:\\w\\one.png', 'C:\\w\\three.mp4'])
    expect(next[0].type).toBe('image')
  })

  it('caps history strictly at 10 items and deduplicates case-insensitively on Windows', () => {
    const initial = Array.from({ length: 12 }, (_, i) => ({
      path: `C:\\w\\img${i}.png`,
      type: 'image' as const,
      addedAt: i
    }))
    const hist = updateWallpaperHistory(
      initial,
      { path: 'C:\\w\\active.mp4', type: 'video' },
      'C:\\W\\IMG0.PNG',
      999
    )
    expect(hist).toHaveLength(MAX_MEDIA_HISTORY)
    expect(hist[0].path).toBe('C:\\w\\active.mp4')
    expect(hist.some((x) => x.path.toLowerCase() === 'c:\\w\\img0.png')).toBe(false)
  })

  it('swaps and removes button PNG history cleanly', () => {
    const h1 = updateImageHistory(['C:\\p\\b.png', 'C:\\p\\c.png'], 'C:\\p\\a.png', 'C:\\p\\b.png')
    expect(h1).toEqual(['C:\\p\\a.png', 'C:\\p\\c.png'])

    const h2 = removeFromImageHistory(h1, 'c:\\p\\a.png')
    expect(h2).toEqual(['C:\\p\\c.png'])

    const w2 = removeFromWallpaperHistory(
      [{ path: 'C:\\w\\a.gif', type: 'gif', addedAt: 1 }],
      'c:\\w\\a.gif'
    )
    expect(w2).toEqual([])
  })
})
