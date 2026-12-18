import React, { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, SlidersHorizontal, Sparkles, Wrench, X } from 'lucide-react'
import { CHANGELOG_RELEASES, type ChangelogRelease } from '../../../shared/changelog'

interface WhatsNewModalProps {
  currentVersion: string
  onClose: () => void
}

export const WhatsNewModal: React.FC<WhatsNewModalProps> = ({ currentVersion, onClose }) => {
  const initialVersion = useMemo(() => {
    const exact = CHANGELOG_RELEASES.find((r) => r.version === currentVersion)
    return exact?.version ?? CHANGELOG_RELEASES[0]?.version ?? currentVersion
  }, [currentVersion])

  const [selectedVersion, setSelectedVersion] = useState<string>(initialVersion)

  const release: ChangelogRelease | undefined = useMemo(
    () =>
      CHANGELOG_RELEASES.find((r) => r.version === selectedVersion) ??
      CHANGELOG_RELEASES[0],
    [selectedVersion]
  )

  if (!release) return null

  const hasAdded = Boolean(release.added && release.added.length > 0)
  const hasChanged = Boolean(release.changed && release.changed.length > 0)
  const hasFixed = Boolean(release.fixed && release.fixed.length > 0)

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] flex items-center justify-center p-4 bg-black/65 backdrop-blur-md wdsk-backdrop-fade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`Обновление ${release.version}`}
    >
      <div
        className="relative w-full max-w-[490px] rounded-2xl overflow-hidden wdsk-modal-spring"
        style={{
          background:
            'radial-gradient(95% 65% at 14% 0%, rgba(var(--acc-rgb), 0.22) 0%, transparent 64%), linear-gradient(160deg, rgba(13, 18, 34, 0.96) 0%, rgba(9, 12, 24, 0.98) 100%)',
          border: '1px solid rgba(var(--acc-rgb), 0.44)',
          boxShadow:
            '0 24px 60px -12px rgba(0, 0, 0, 0.85), 0 0 36px -10px rgba(var(--acc-rgb), 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.11)'
        }}
      >
        {/* Live-accent top neon strip */}
        <div
          className="h-[3px] w-full"
          style={{
            background:
              'linear-gradient(90deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.55) 60%, transparent 100%)',
            boxShadow: '0 0 14px rgba(var(--acc-rgb), 0.85)'
          }}
        />

        {/* Header */}
        <div className="px-5 pt-4 pb-3.5 border-b border-white/10">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
                style={{
                  background: 'rgba(var(--acc-rgb), 0.18)',
                  border: '1px solid rgba(var(--acc-rgb), 0.45)',
                  boxShadow: '0 0 18px -4px rgba(var(--acc-rgb), 0.65)',
                  color: 'var(--acc)'
                }}
              >
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-bold text-white tracking-tight">
                    Апдейт {release.version}
                  </h2>
                  {release.version === currentVersion && (
                    <span
                      className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-md border"
                      style={{
                        background: 'rgba(var(--acc-rgb), 0.16)',
                        borderColor: 'rgba(var(--acc-rgb), 0.45)',
                        color: 'var(--acc)'
                      }}
                    >
                      Новое
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300/90 mt-0.5 leading-snug">{release.subtitle}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer transition shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {CHANGELOG_RELEASES.length > 1 && (
            <div className="flex items-center flex-wrap gap-1.5 mt-3">
              {CHANGELOG_RELEASES.map((item) => {
                const active = item.version === release.version
                return (
                  <button
                    key={item.version}
                    type="button"
                    onClick={() => setSelectedVersion(item.version)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer transition shrink-0 ${
                      active
                        ? 'text-white'
                        : 'bg-white/[0.04] border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                    }`}
                    style={
                      active
                        ? {
                            background: 'rgba(var(--acc-rgb), 0.22)',
                            borderColor: 'rgba(var(--acc-rgb), 0.58)',
                            boxShadow: '0 0 12px -4px rgba(var(--acc-rgb), 0.55)'
                          }
                        : undefined
                    }
                  >
                    {item.version}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Changelog sections */}
        <div className="px-5 py-4 max-h-[54vh] overflow-y-auto space-y-4">
          {hasAdded && (
            <section className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--acc)' }} />
                <span>Что добавлено</span>
              </div>
              <ul className="space-y-2">
                {release.added!.map((item, idx) => (
                  <li
                    key={`add-${idx}`}
                    className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-slate-200 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.06]"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0 mt-2"
                      style={{
                        backgroundColor: 'var(--acc)',
                        boxShadow: '0 0 8px rgba(var(--acc-rgb), 0.85)'
                      }}
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hasChanged && (
            <section className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <SlidersHorizontal className="w-3.5 h-3.5" style={{ color: 'var(--acc)' }} />
                <span>Что изменено</span>
              </div>
              <ul className="space-y-2">
                {release.changed!.map((item, idx) => (
                  <li
                    key={`chg-${idx}`}
                    className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-slate-200 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.06]"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0 mt-2"
                      style={{ backgroundColor: 'rgba(var(--acc-rgb), 0.8)' }}
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hasFixed && (
            <section className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Wrench className="w-3.5 h-3.5 text-emerald-400" />
                <span>Что исправлено</span>
              </div>
              <ul className="space-y-2">
                {release.fixed!.map((item, idx) => (
                  <li
                    key={`fix-${idx}`}
                    className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-slate-200 px-3 py-2 rounded-xl bg-white/[0.03] border border-white/[0.06]"
                  >
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/10 bg-black/25 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-400">
            Открывается в любой момент по клику на <span className="text-slate-200 font-medium">{currentVersion}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl text-xs font-semibold text-white cursor-pointer transition hover:brightness-110 active:scale-[0.98] shrink-0"
            style={{
              background:
                'linear-gradient(135deg, var(--acc) 0%, rgba(var(--acc-rgb), 0.78) 100%)',
              boxShadow: '0 8px 22px -6px rgba(var(--acc-rgb), 0.75)',
              textShadow: '0 1px 2px rgba(0, 0, 0, 0.45)'
            }}
          >
            Отлично
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
