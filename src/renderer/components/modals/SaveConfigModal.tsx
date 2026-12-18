import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Image,
  Layers,
  LayoutGrid,
  Maximize2,
  MousePointer2,
  Palette,
  Power,
  RefreshCw,
  Save,
  Sparkles,
  X
} from 'lucide-react'
import { computeSaveConfigSummary, type SaveSummaryKind } from '../../../shared/saveConfigSummary'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'

interface SaveConfigModalProps {
  onClose: () => void
}

function renderSummaryIcon(kind: SaveSummaryKind): React.ReactNode {
  const cls = 'w-3 h-3 accent-text shrink-0'
  switch (kind) {
    case 'layout':
      return <LayoutGrid className={cls} />
    case 'wallpaper':
      return <Image className={cls} />
    case 'color':
      return <Palette className={cls} />
    case 'button':
      return <Power className={cls} />
    case 'cursor':
      return <MousePointer2 className={cls} />
    case 'animations':
      return <Sparkles className={cls} />
    case 'surface':
      return <Layers className={cls} />
    case 'scale':
      return <Maximize2 className={cls} />
  }
}

export const SaveConfigModal: React.FC<SaveConfigModalProps> = ({ onClose }) => {
  const config = useAppStore((s) => s.config)
  const saveLayoutAsProfile = useAppStore((s) => s.saveLayoutAsProfile)

  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [])

  const profiles = config.layout.profiles
  const activeProfile = useMemo(() => getActiveProfile(config), [config])
  const trimmed = name.trim()
  const matchedProfile = trimmed
    ? profiles.find((p) => p.name.trim().toLowerCase() === trimmed.toLowerCase()) ?? null
    : null
  const isBuiltinConflict = Boolean(matchedProfile?.builtin)
  const isOverwrite = Boolean(matchedProfile && !matchedProfile.builtin)
  const customProfiles = profiles.filter((p) => !p.builtin)
  const canSubmit = Boolean(trimmed) && !isBuiltinConflict && !saving

  const summary = useMemo(
    () =>
      computeSaveConfigSummary({
        activeProfile,
        theme: config.theme,
        uiScale: config.uiScale ?? 1,
        overwriteTarget: isOverwrite ? matchedProfile : null
      }),
    [activeProfile, config.theme, config.uiScale, isOverwrite, matchedProfile]
  )

  const handleSubmit = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    try {
      await saveLayoutAsProfile(trimmed)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[9991] flex items-center justify-center p-4 bg-black/65 backdrop-blur-md wdsk-backdrop-fade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Сохранить конфиг"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="relative w-full max-w-[432px] rounded-2xl overflow-hidden wdsk-modal-spring"
        style={{
          background:
            'radial-gradient(95% 65% at 15% 0%, rgba(var(--acc-rgb), 0.22) 0%, transparent 64%), linear-gradient(160deg, rgba(13, 18, 34, 0.96) 0%, rgba(9, 12, 24, 0.98) 100%)',
          border: '1px solid rgba(var(--acc-rgb), 0.44)',
          boxShadow:
            '0 24px 60px -12px rgba(0, 0, 0, 0.85), 0 0 34px -10px rgba(var(--acc-rgb), 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.11)'
        }}
      >
        {/* Top live-accent neon bar */}
        <div
          className="h-[3px] w-full"
          style={{
            background:
              'linear-gradient(90deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.5) 60%, transparent 100%)',
            boxShadow: '0 0 14px rgba(var(--acc-rgb), 0.85)'
          }}
        />

        {/* Header */}
        <div className="px-5 pt-4 pb-3.5 border-b border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
              style={{
                background: 'rgba(var(--acc-rgb), 0.18)',
                border: '1px solid rgba(var(--acc-rgb), 0.46)',
                boxShadow: '0 0 18px -4px rgba(var(--acc-rgb), 0.65)',
                color: 'var(--acc)'
              }}
            >
              <Save className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-bold text-white tracking-tight">
                Сохранить конфиг
              </h2>
              <p className="text-[11.5px] text-slate-300/90 mt-0.5">
                Запомнит текущую раскладку и всё оформление
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            title="Закрыть (Esc)"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="wdsk-save-config-name"
              className="block text-xs font-medium text-slate-200"
            >
              Название конфига
            </label>
            <input
              id="wdsk-save-config-name"
              ref={inputRef}
              type="text"
              maxLength={48}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Введите название"
              className={`w-full rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 bg-black/45 border focus:outline-none transition ${
                isBuiltinConflict
                  ? 'border-rose-400/75 focus:border-rose-400 bg-rose-950/20'
                  : 'border-white/15 focus:border-[rgba(var(--acc-rgb),0.75)]'
              }`}
            />

            {/* Dynamic validation / overwrite banner */}
            {isBuiltinConflict ? (
              <div className="flex items-start gap-2 px-3 py-2 rounded-xl border border-rose-400/45 bg-rose-500/12 text-[11px] leading-snug text-rose-200">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                <span>
                  Встроенный пресет нельзя перезаписать — выберите другое название.
                </span>
              </div>
            ) : isOverwrite && matchedProfile ? (
              <div className="flex items-start gap-2 px-3 py-2 rounded-xl border border-amber-400/35 bg-amber-500/10 text-[11px] leading-snug text-amber-100">
                <RefreshCw className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  Конфиг «{matchedProfile.name}» уже существует — при сохранении он будет перезаписан.
                </span>
              </div>
            ) : (
              <div className="text-[11px] text-slate-400 pt-0.5">
                Создаст новый профиль и сразу сделает его активным.
              </div>
            )}
          </div>

          {/* Quick-pick chips for overwriting existing custom configs */}
          {customProfiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-400">Или обновите существующий:</div>
              <div className="flex flex-wrap gap-1.5">
                {customProfiles.map((prof) => {
                  const selected = trimmed.toLowerCase() === prof.name.trim().toLowerCase()
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => {
                        setName(prof.name)
                        inputRef.current?.focus()
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                        selected
                          ? 'border-[rgba(var(--acc-rgb),0.7)] bg-[rgba(var(--acc-rgb),0.2)] text-white'
                          : 'border-white/12 bg-white/[0.04] text-slate-300 hover:text-white hover:border-white/25'
                      }`}
                    >
                      {prof.name}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Dynamic snapshot summary — shows only what actually differs */}
          <div className="px-3 py-2.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-1.5">
            <div className="text-[10.5px] font-medium text-slate-400">
              {summary.mode === 'overwrite'
                ? `Изменилось в «${summary.targetName}»:`
                : 'Изменено и будет сохранено:'}
            </div>
            {summary.items.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-200">
                {summary.items.map((item) => (
                  <span
                    key={item.kind}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/8"
                  >
                    {renderSummaryIcon(item.kind)}
                    {item.label}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-slate-400">
                {summary.mode === 'overwrite'
                  ? 'Без изменений относительно сохранённой версии'
                  : 'Базовая раскладка и стандартное оформление'}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/10 bg-black/25 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 hover:text-white transition cursor-pointer disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className={`px-4 py-2 rounded-xl text-xs font-semibold transition flex items-center gap-1.5 ${
              canSubmit
                ? 'text-slate-950 accent-bg accent-glow cursor-pointer'
                : 'bg-white/10 border border-white/12 text-slate-400 cursor-not-allowed'
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            {isOverwrite ? 'Обновить' : 'Сохранить'}
          </button>
        </div>
      </form>
    </div>,
    document.body
  )
}
