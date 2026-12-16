import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Folder, Gamepad2, Zap, Globe, Shield, Star, Rocket, Lock, Trash2 } from 'lucide-react'
import type { ServerGroup, ServerGroupIcon, ServerNode } from '../../../shared/types/server'
import { CountryFlagSvg } from '../common/CountryFlagSvg'

const GROUP_COLORS = ['#22d3ee', '#a855f7', '#10b981', '#f43f5e', '#f59e0b', '#3b82f6']

export const GROUP_ICON_MAP: Record<ServerGroupIcon, React.ReactNode> = {
  folder: <Folder className="w-4 h-4" />,
  gamepad: <Gamepad2 className="w-4 h-4" />,
  zap: <Zap className="w-4 h-4" />,
  globe: <Globe className="w-4 h-4" />,
  shield: <Shield className="w-4 h-4" />,
  star: <Star className="w-4 h-4" />,
  rocket: <Rocket className="w-4 h-4" />,
  lock: <Lock className="w-4 h-4" />
}

interface Props {
  editingGroup?: ServerGroup | null
  allServers: ServerNode[]
  onClose: () => void
  onSave: (data: { name: string; color: string; icon: ServerGroupIcon; serverIds: string[] }) => Promise<void>
  onDelete?: () => Promise<void>
}

export const ServerGroupModal: React.FC<Props> = ({
  editingGroup,
  allServers,
  onClose,
  onSave,
  onDelete
}) => {
  const [name, setName] = useState(editingGroup?.name ?? '')
  const [color, setColor] = useState(editingGroup?.color ?? '#22d3ee')
  const [icon, setIcon] = useState<ServerGroupIcon>(editingGroup?.icon ?? 'folder')
  const [selected, setSelected] = useState<Set<string>>(new Set(editingGroup?.serverIds ?? []))
  const [saving, setSaving] = useState(false)

  const toggleServer = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSave = async (): Promise<void> => {
    if (!name.trim() || saving) return
    setSaving(true)
    try {
      await onSave({
        name: name.trim(),
        color,
        icon,
        serverIds: Array.from(selected)
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return createPortal(
    <div
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) onClose()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className="wdsk-backdrop-fade fixed inset-0 z-[9990] bg-black/55 backdrop-blur-[4px] flex items-center justify-center p-4"
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="wdsk-surface-overlay wdsk-modal-spring w-full max-w-lg rounded-2xl overflow-hidden flex flex-col max-h-[86vh] text-white"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <h3 className="text-sm font-bold text-white">
            {editingGroup ? `Настройка группы «${editingGroup.name}»` : 'Создать группу серверов'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          <div className="space-y-1.5">
            <label className="text-xs text-slate-400">Название группы</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например: Игры / RL, Быстрые EU, ZiP"
              className="w-full bg-black/45 border border-white/12 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs text-slate-400">Цвет</label>
              <div className="flex flex-wrap gap-2">
                {GROUP_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-6 h-6 rounded-full cursor-pointer transition ${
                      color === c ? 'ring-2 ring-white scale-110' : 'opacity-75 hover:opacity-100'
                    }`}
                    style={{ background: c }}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs text-slate-400">Иконка</label>
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(GROUP_ICON_MAP) as ServerGroupIcon[]).map((ic) => (
                  <button
                    key={ic}
                    type="button"
                    onClick={() => setIcon(ic)}
                    className={`p-1.5 rounded-lg border cursor-pointer transition ${
                      icon === ic
                        ? 'border-white/50 bg-white/15 text-white'
                        : 'border-white/10 bg-black/30 text-slate-400 hover:text-white'
                    }`}
                  >
                    {GROUP_ICON_MAP[ic]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Серверы в группе ({selected.size})</span>
              <span className="text-[11px]">Также можно перетаскивать карточки мышкой</span>
            </div>
            <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
              {allServers.map((srv) => {
                const checked = selected.has(srv.id)
                return (
                  <label
                    key={srv.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border cursor-pointer transition ${
                      checked
                        ? 'border-white/30 bg-white/10'
                        : 'border-white/8 bg-black/25 hover:border-white/18'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleServer(srv.id)}
                        className="accent-cyan-400 cursor-pointer"
                      />
                      <CountryFlagSvg code={srv.countryCode} className="w-5 h-3.5 rounded-xs shrink-0" />
                      <span className="text-xs text-white truncate">{srv.name}</span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-400 uppercase shrink-0">
                      {srv.protocol}
                    </span>
                  </label>
                )
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between px-5 py-3.5 border-t border-white/10 bg-black/25">
          {editingGroup && onDelete ? (
            <button
              type="button"
              onClick={async () => {
                await onDelete()
                onClose()
              }}
              className="px-3 py-2 rounded-xl text-xs text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 cursor-pointer flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" /> Удалить группу
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs bg-white/8 hover:bg-white/14 text-slate-200 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={!name.trim()}
              onClick={() => void handleSave()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer disabled:opacity-40"
            >
              Сохранить
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
