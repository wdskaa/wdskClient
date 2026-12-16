import React, { useEffect, useState } from 'react'
import { Film, Image as ImageIcon, Sparkles, X } from 'lucide-react'
import type { WallpaperType } from '../../../shared/types/config'
import { getFileBasename } from '../../services/mediaHistory'
import { getStaticThumbnail } from '../../services/mediaThumbnails'

export interface HistoryThumbEntry {
  path: string
  type: Exclude<WallpaperType, 'none'>
}

interface Props {
  label?: string
  items: ReadonlyArray<HistoryThumbEntry>
  variant?: 'wallpaper' | 'avatar'
  onSelect: (item: HistoryThumbEntry) => void
  onRemove: (path: string) => void
}

const StaticThumbCard: React.FC<{
  item: HistoryThumbEntry
  variant: 'wallpaper' | 'avatar'
  onSelect: () => void
  onRemove: () => void
}> = ({ item, variant, onSelect, onRemove }) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let mounted = true
    setFailed(false)
    void getStaticThumbnail(item.path, item.type).then((url) => {
      if (!mounted) return
      setThumbUrl(url)
      if (!url) setFailed(true)
    })
    return () => {
      mounted = false
    }
  }, [item.path, item.type])

  const fileName = getFileBasename(item.path)

  return (
    <div
      className={`group relative rounded-lg overflow-hidden border border-white/12 hover:border-[rgba(var(--acc-rgb),0.75)] bg-black/45 transition shrink-0 ${
        variant === 'wallpaper' ? 'w-[74px] h-[44px]' : 'w-[48px] h-[48px]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        title={`Применить: ${fileName}`}
        className="w-full h-full flex items-center justify-center cursor-pointer focus:outline-none"
      >
        {thumbUrl && !failed ? (
          <img
            src={thumbUrl}
            alt={fileName}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className={
              variant === 'wallpaper'
                ? 'w-full h-full object-cover group-hover:scale-105 transition-transform duration-200'
                : 'w-full h-full object-contain p-1 group-hover:scale-105 transition-transform duration-200'
            }
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-slate-500">
            {item.type === 'video' ? (
              <Film className="w-4 h-4" />
            ) : item.type === 'gif' ? (
              <Sparkles className="w-4 h-4" />
            ) : (
              <ImageIcon className="w-4 h-4" />
            )}
          </div>
        )}
      </button>

      {/* Subtle static badge for GIF / Video */}
      {item.type !== 'image' && (
        <span className="pointer-events-none absolute left-1 bottom-0.5 px-1 py-[1px] rounded bg-black/75 text-[8px] font-mono uppercase text-slate-200 leading-none">
          {item.type === 'video' ? 'VID' : 'GIF'}
        </span>
      )}

      {/* Hover delete button */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
        title="Убрать из истории"
        className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/80 hover:bg-rose-500 text-slate-300 hover:text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
      >
        <X className="w-2.5 h-2.5" />
      </button>
    </div>
  )
}

export const MediaHistoryStrip: React.FC<Props> = ({
  label = 'Недавние (до 10)',
  items,
  variant = 'wallpaper',
  onSelect,
  onRemove
}) => {
  if (items.length === 0) return null

  return (
    <div className="space-y-1.5 pt-1">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>{label}</span>
        <span className="font-mono text-[10px] text-slate-500">{items.length}/10</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <StaticThumbCard
            key={item.path}
            item={item}
            variant={variant}
            onSelect={() => onSelect(item)}
            onRemove={() => onRemove(item.path)}
          />
        ))}
      </div>
    </div>
  )
}
