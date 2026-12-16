import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, Keyboard, RotateCcw, Trash2, X } from 'lucide-react'
import type { HotkeyAction, HotkeysConfig } from '../../../shared/types/config'
import type { HotkeySyncResult } from '../../../shared/types/ipc'
import {
  formatAcceleratorLabel,
  HOTKEY_MODIFIER_CODES,
  keyboardEventToAccelerator
} from '../../../shared/hotkeyUtils'
import { TogglePill } from '../common/TogglePill'

const HOTKEY_ACTIONS: Array<{
  id: HotkeyAction
  title: string
  desc: string
}> = [
  {
    id: 'toggleConnect',
    title: 'Вкл / Выкл VPN',
    desc: 'Мгновенно подключить или отключить туннель из любого окна и игры'
  },
  {
    id: 'nextServer',
    title: 'Следующий сервер',
    desc: 'Переключиться на следующий сервер в списке'
  },
  {
    id: 'cycleRoutingMode',
    title: 'Сменить режим маршрутизации',
    desc: 'Переключить по кругу: Гибрид (PAC) → Прокси → Весь ПК (TUN)'
  },
  {
    id: 'toggleWindow',
    title: 'Показать / Скрыть окно',
    desc: 'Развернуть или свернуть wdskClient в трей'
  },
  {
    id: 'toggleZapret',
    title: 'Вкл / Выкл Zapret (DPI)',
    desc: 'Запустить или остановить службу Zapret без открытия приложения'
  }
]

// Hotkey accelerator parsing & formatting imported from src/shared/hotkeyUtils.ts

interface Props {
  hotkeys: HotkeysConfig
  onClose: () => void
  onSave: (next: HotkeysConfig) => Promise<void>
  onResetDefaults: () => Promise<HotkeysConfig>
}

export const HotkeysModal: React.FC<Props> = ({ hotkeys, onClose, onSave, onResetDefaults }) => {
  const [enabled, setEnabled] = useState(hotkeys.enabled)
  const [bindings, setBindings] = useState<Record<HotkeyAction, string>>({ ...hotkeys.bindings })
  const [recordingAction, setRecordingAction] = useState<HotkeyAction | null>(null)
  const [recordHint, setRecordHint] = useState<string | null>(null)
  const [status, setStatus] = useState<HotkeySyncResult>({ registered: {}, conflicts: {} })
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void window.wdsk.hotkeys.getStatus().then(setStatus).catch(() => undefined)
  }, [])

  const isAnyRecording = recordingAction !== null

  // Pause global OS hotkeys whenever recording is active (and ALWAYS restore on unmount!)
  useEffect(() => {
    if (!isAnyRecording) return
    void window.wdsk.hotkeys.setRecordingPaused(true)
    return () => {
      void window.wdsk.hotkeys.setRecordingPaused(false)
    }
  }, [isAnyRecording])

  useEffect(() => {
    if (!recordingAction) return

    const onKeyDown = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()

      if (e.key === 'Escape') {
        setRecordingAction(null)
        setRecordHint(null)
        return
      }
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setBindings((prev) => ({ ...prev, [recordingAction]: '' }))
        setRecordingAction(null)
        setRecordHint(null)
        return
      }

      const accel = keyboardEventToAccelerator(e)
      if (!accel) {
        if (!HOTKEY_MODIFIER_CODES.has(e.code)) {
          setRecordHint('Добавьте модификатор (Ctrl, Alt или Shift) или используйте F1–F12')
        }
        return
      }

      setBindings((prev) => ({ ...prev, [recordingAction]: accel }))
      setRecordingAction(null)
      setRecordHint(null)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [recordingAction])

  // Escape closes modal when NOT recording
  useEffect(() => {
    if (recordingAction) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recordingAction, onClose])

  const handleSave = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      if (recordingAction) {
        setRecordingAction(null)
        setRecordHint(null)
      }
      // Ensure globalShortcut registration is unpaused BEFORE syncing new bindings
      await window.wdsk.hotkeys.setRecordingPaused(false)
      await onSave({ enabled, bindings })
      const nextStatus = await window.wdsk.hotkeys.getStatus()
      setStatus(nextStatus)
      const hasConflict = Object.keys(nextStatus.conflicts).length > 0
      if (!hasConflict) {
        onClose()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async (): Promise<void> => {
    setRecordingAction(null)
    const nextCfg = await onResetDefaults()
    setEnabled(nextCfg.enabled)
    setBindings({ ...nextCfg.bindings })
    const nextStatus = await window.wdsk.hotkeys.getStatus()
    setStatus(nextStatus)
  }

  return createPortal(
    <div
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget && !recordingAction) onClose()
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
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 accent-text" />
            <h3 className="text-sm font-bold text-white">Настройка глобальных хоткеев</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          <div className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-white/[0.04] border border-white/10">
            <div>
              <div className="text-xs font-semibold text-white">Глобальные горячие клавиши</div>
              <div className="text-[11px] text-slate-400">
                Работают поверх игр и браузера, даже когда wdskClient свёрнут в трей
              </div>
            </div>
            <TogglePill
              checked={enabled}
              onChange={(next) => {
                setEnabled(next)
                if (!next) {
                  setRecordingAction(null)
                  setRecordHint(null)
                }
              }}
            />
          </div>

          {recordHint && (
            <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/35 text-[11px] text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{recordHint}</span>
            </div>
          )}

          <div className={`space-y-2 transition-opacity ${enabled ? 'opacity-100' : 'opacity-45 pointer-events-none'}`}>
            {HOTKEY_ACTIONS.map((item) => {
              const accel = bindings[item.id] ?? ''
              const isRecording = recordingAction === item.id
              const conflict = status.conflicts[item.id]
              const isReg = status.registered[item.id]

              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border transition ${
                    isRecording
                      ? 'bg-[rgba(var(--acc-rgb),0.18)] border-[rgba(var(--acc-rgb),0.75)] accent-glow'
                      : conflict
                        ? 'bg-rose-500/10 border-rose-400/40'
                        : 'bg-black/35 border-white/10'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <span>{item.title}</span>
                        {isReg && !conflict && (
                          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        )}
                      </div>
                      <div className="text-[10.5px] text-slate-400 leading-snug mt-0.5">{item.desc}</div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setRecordHint(null)
                          setRecordingAction(isRecording ? null : item.id)
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold border cursor-pointer transition min-w-[138px] text-center ${
                          isRecording
                            ? 'bg-[var(--acc)] text-slate-950 border-transparent animate-pulse'
                            : accel
                              ? 'bg-white/10 hover:bg-white/16 border-white/15 text-white'
                              : 'bg-white/5 hover:bg-white/12 border-white/10 text-slate-400'
                        }`}
                      >
                        {isRecording ? 'Нажмите клавиши...' : formatAcceleratorLabel(accel)}
                      </button>

                      {accel && (
                        <button
                          type="button"
                          onClick={() => setBindings((prev) => ({ ...prev, [item.id]: '' }))}
                          title="Очистить хоткей"
                          className="p-1.5 rounded-lg bg-white/6 hover:bg-rose-500/20 border border-white/10 text-slate-400 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {conflict && (
                    <div className="mt-1.5 text-[10.5px] text-rose-300 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{conflict}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-white/10 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => void handleReset()}
            className="px-3 py-1.5 rounded-xl text-xs text-slate-300 hover:text-white bg-white/6 hover:bg-white/12 border border-white/10 cursor-pointer flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" /> По умолчанию
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="px-4 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
