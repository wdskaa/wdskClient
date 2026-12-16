import React, { useEffect, useRef, useState } from 'react'
import { Film, Image as ImageIcon } from 'lucide-react'
import type { WidgetInstance } from '../../../shared/types/layout'
import { detectWallpaperType, getFileBasename } from '../../services/mediaHistory'
import { toMediaUrl } from './WallpaperLayer'
import { GlassCard } from '../common/GlassCard'

export const CustomMediaWidget: React.FC<{ widget: WidgetInstance }> = ({ widget }) => {
  const mediaPath = widget.props?.mediaPath ?? ''
  const mediaType =
    widget.props?.mediaType ?? (mediaPath ? detectWallpaperType(mediaPath) : 'image')
  const objectFit = widget.props?.objectFit === 'contain' ? 'object-contain' : 'object-cover'
  const frameless = Boolean(widget.style?.frameless)
  const radius = widget.style?.borderRadius ?? 16

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [hidden, setHidden] = useState(() => document.hidden)

  // Release Windows file handle on video swap or unmount (StrictMode-safe)
  useEffect(() => {
    setFailed(false)
    const v = videoRef.current
    return () => {
      if (v) {
        v.onerror = null
        v.pause()
        v.removeAttribute('src')
        v.load()
      }
    }
  }, [mediaPath, mediaType])

  // Pause video playback while main window is hidden/minimized to tray
  useEffect(() => {
    const onDocVis = (): void => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onDocVis)
    const offWinVis = window.wdsk.onEvent('window:visibility', ({ hidden: nextHidden }) => {
      setHidden(nextHidden)
    })
    return () => {
      document.removeEventListener('visibilitychange', onDocVis)
      offWinVis()
    }
  }, [])

  useEffect(() => {
    const v = videoRef.current
    if (!v || mediaType !== 'video') return
    if (hidden) {
      v.pause()
    } else {
      void v.play().catch(() => undefined)
    }
  }, [hidden, mediaType, mediaPath])

  const src = mediaPath ? toMediaUrl(mediaPath) : ''
  const caption = widget.customTitle?.trim() || ''

  const innerContent =
    !src || failed ? (
      <div className="w-full h-full flex flex-col items-center justify-center text-center p-3 gap-1.5 bg-black/35 text-slate-300 select-none">
        {mediaType === 'video' ? (
          <Film className="w-6 h-6 text-slate-400" />
        ) : (
          <ImageIcon className="w-6 h-6 text-slate-400" />
        )}
        <div className="text-[11px] font-medium text-slate-200 truncate max-w-full">
          {mediaPath ? getFileBasename(mediaPath) : 'Медиа не выбрано'}
        </div>
        <div className="text-[10px] text-slate-400">
          {failed ? 'Файл не найден · 2× клик для замены' : '2× клик — выбрать файл'}
        </div>
      </div>
    ) : mediaType === 'video' ? (
      <video
        key={mediaPath}
        ref={videoRef}
        src={src}
        autoPlay={!hidden}
        loop
        muted
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        className={`w-full h-full ${objectFit} block pointer-events-none select-none`}
      />
    ) : (
      <img
        key={mediaPath}
        src={src}
        alt={caption || getFileBasename(mediaPath)}
        draggable={false}
        onError={() => setFailed(true)}
        className={`w-full h-full ${objectFit} block pointer-events-none select-none`}
      />
    )

  if (frameless) {
    return (
      <div
        className="wdsk-radius-target relative w-full h-full overflow-hidden"
        style={{ borderRadius: `${radius}px` }}
      >
        {innerContent}
        {caption && (
          <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/75 to-transparent text-[11px] font-semibold text-white truncate pointer-events-none wdsk-readable">
            {caption}
          </div>
        )}
      </div>
    )
  }

  return (
    <GlassCard className="relative w-full h-full p-0 overflow-hidden">
      {innerContent}
      {caption && (
        <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent text-[11px] font-semibold text-white truncate pointer-events-none">
          {caption}
        </div>
      )}
    </GlassCard>
  )
}
