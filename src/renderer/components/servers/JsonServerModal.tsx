import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Code2, CheckCircle2, AlertCircle } from 'lucide-react'
import type { ServerNode } from '../../../shared/types/server'

interface Props {
  editingServer?: ServerNode | null
  onClose: () => void
  onSave: (payload: { id?: string; name?: string; rawJson: string }) => Promise<void>
}

export const JsonServerModal: React.FC<Props> = ({ editingServer, onClose, onSave }) => {
  const [name, setName] = useState(editingServer?.name ?? '')
  const [rawJson, setRawJson] = useState(
    editingServer?.rawJson ??
      (editingServer?.xrayOutbound
        ? JSON.stringify({ remarks: editingServer.name, outbounds: [editingServer.xrayOutbound] }, null, 2)
        : '')
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inspection = useMemo(() => {
    const trimmed = rawJson.trim()
    if (!trimmed) return { valid: false, format: null as string | null, autoName: '', err: '' }
    try {
      const parsed = JSON.parse(trimmed) as {
        remarks?: string
        outbounds?: Array<Record<string, unknown>>
        tag?: string
        type?: string
        protocol?: string
      }
      const isXray =
        Array.isArray(parsed.outbounds) &&
        parsed.outbounds.some((o) => typeof o.protocol === 'string')
      const isSingBox =
        (Array.isArray(parsed.outbounds) && parsed.outbounds.some((o) => typeof o.type === 'string')) ||
        typeof parsed.type === 'string'

      if (!isXray && !isSingBox) {
        return { valid: false, format: null, autoName: '', err: 'JSON валиден, но не содержит outbounds (Xray / sing-box)' }
      }
      const autoName = String(parsed.remarks ?? parsed.tag ?? '').trim()
      return {
        valid: true,
        format: isXray ? 'Xray JSON (vless/xhttp/reality)' : 'sing-box JSON',
        autoName,
        err: ''
      }
    } catch (e) {
      return {
        valid: false,
        format: null,
        autoName: '',
        err: e instanceof Error ? e.message : 'Невалидный JSON'
      }
    }
  }, [rawJson])

  const handleFormat = (): void => {
    try {
      const formatted = JSON.stringify(JSON.parse(rawJson), null, 2)
      setRawJson(formatted)
    } catch {
      // ignore if invalid JSON
    }
  }

  const handleSubmit = async (): Promise<void> => {
    if (!inspection.valid) return
    setSaving(true)
    setError(null)
    try {
      await onSave({
        id: editingServer?.id,
        name: name.trim() || inspection.autoName || undefined,
        rawJson: rawJson.trim()
      })
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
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
        className="wdsk-surface-overlay wdsk-modal-spring w-full max-w-2xl rounded-2xl overflow-hidden flex flex-col max-h-[88vh] text-white"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 accent-text" />
            <h3 className="text-sm font-bold text-white">
              {editingServer ? 'Редактирование конфигурации сервера (JSON)' : 'Добавить сервер по JSON'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 flex-1 overflow-y-auto">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                inspection.autoName
                  ? `Название (авто: ${inspection.autoName})`
                  : 'Название сервера (опционально — возьмётся из remarks)'
              }
              className="flex-1 min-w-[220px] bg-black/45 border border-white/12 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-white/30"
            />
            <button
              type="button"
              onClick={handleFormat}
              disabled={!inspection.valid}
              className="px-3 py-2 rounded-xl text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-slate-200 cursor-pointer disabled:opacity-40"
            >
              Форматировать
            </button>
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400 font-mono">JSON</span>
            {inspection.valid ? (
              <span className="flex items-center gap-1 text-emerald-400 font-mono">
                <CheckCircle2 className="w-3.5 h-3.5" /> {inspection.format}
              </span>
            ) : rawJson.trim() ? (
              <span className="flex items-center gap-1 text-rose-400 truncate max-w-[380px]">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" /> {inspection.err}
              </span>
            ) : (
              <span className="text-slate-500">Поддерживаются Xray JSON и sing-box JSON</span>
            )}
          </div>

          <textarea
            value={rawJson}
            onChange={(e) => setRawJson(e.target.value)}
            spellCheck={false}
            placeholder={'{\n  "remarks": "🇩🇪 Германия",\n  "outbounds": [ ... ]\n}'}
            className="w-full h-72 bg-[#090d16] border border-white/12 rounded-xl p-3 font-mono text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-white/30 resize-y"
          />

          {error && <div className="text-xs text-rose-400">{error}</div>}
        </div>

        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-t border-white/10 bg-black/25">
          <span className="text-[11px] text-slate-400">
            Xray JSON автоматически запускается через встроенный xray.exe без Happ.
          </span>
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
              disabled={!inspection.valid || saving}
              onClick={() => void handleSubmit()}
              className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer disabled:opacity-40"
            >
              {saving ? 'Сохраняю...' : 'Сохранить'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
