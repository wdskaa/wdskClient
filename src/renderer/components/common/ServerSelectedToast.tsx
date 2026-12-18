import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, ArrowUpCircle, Info, X } from 'lucide-react'
import {
  useAppStore,
  type NoticeToastPayload,
  type ServerToastPayload
} from '../../store/useAppStore'
import { CountryFlagSvg } from './CountryFlagSvg'

const SERVER_TOAST_MS = 2400
const NOTICE_TOAST_MS = 5200

export const ServerSelectedToast: React.FC = () => {
  const serverToast = useAppStore((s) => s.serverToast)
  const noticeToast = useAppStore((s) => s.noticeToast)
  const setUpdateModalOpen = useAppStore((s) => s.setUpdateModalOpen)

  const [shownServer, setShownServer] = useState<ServerToastPayload | null>(null)
  const [serverVisible, setServerVisible] = useState(false)

  const [shownNotice, setShownNotice] = useState<NoticeToastPayload | null>(null)
  const [noticeVisible, setNoticeVisible] = useState(false)

  useEffect(() => {
    if (!serverToast) return
    setShownServer(serverToast)
    const raf = window.requestAnimationFrame(() => setServerVisible(true))
    const hideTimer = window.setTimeout(() => setServerVisible(false), SERVER_TOAST_MS)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(hideTimer)
    }
  }, [serverToast])

  useEffect(() => {
    if (!noticeToast) {
      setNoticeVisible(false)
      return
    }
    setShownNotice(noticeToast)
    const raf = window.requestAnimationFrame(() => setNoticeVisible(true))
    const hideTimer = window.setTimeout(
      () => setNoticeVisible(false),
      noticeToast.durationMs ?? NOTICE_TOAST_MS
    )
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(hideTimer)
    }
  }, [noticeToast])

  if (!shownServer && !shownNotice) return null

  return createPortal(
    <div
      aria-live="polite"
      className="fixed top-[54px] left-1/2 -translate-x-1/2 z-[9960] flex flex-col items-center gap-2 pointer-events-none"
    >
      {/* Server Selection Pill */}
      {shownServer && (
        <div
          className={`transition-all duration-300 ease-out ${
            serverVisible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 -translate-y-4 scale-95 h-0 overflow-hidden'
          }`}
        >
          <div className="wdsk-surface-overlay rounded-2xl px-4 py-2 flex items-center gap-2.5 shadow-2xl">
            <span className="relative flex items-center justify-center w-2.5 h-2.5 shrink-0">
              <span
                className="absolute inset-0 rounded-full animate-ping opacity-60"
                style={{ backgroundColor: 'var(--acc)' }}
              />
              <span
                className="relative w-2 h-2 rounded-full"
                style={{
                  backgroundColor: 'var(--acc)',
                  boxShadow: '0 0 8px var(--acc), 0 0 14px var(--acc)'
                }}
              />
            </span>
            <span className="text-xs text-slate-300 shrink-0">
              {shownServer.role === 'game' ? 'Сервер Rocket League:' : 'Выбран сервер:'}
            </span>
            <CountryFlagSvg code={shownServer.countryCode} className="w-5 h-3.5 shrink-0" />
            <span className="text-xs font-bold text-white max-w-[260px] truncate">{shownServer.name}</span>
          </div>
        </div>
      )}

      {/* Warning / Info Toast (e.g. Browser Restart Required after Domain Rule change) */}
      {shownNotice && (
        <div
          className={`transition-all duration-300 ease-out ${
            noticeVisible
              ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto'
              : 'opacity-0 -translate-y-4 scale-95 pointer-events-none h-0 overflow-hidden'
          }`}
        >
          <div
            className="wdsk-surface-overlay rounded-2xl px-4 py-2.5 flex items-center gap-3 shadow-2xl max-w-[540px]"
            style={
              shownNotice.tone === 'warning'
                ? {
                    borderColor: 'rgba(251, 191, 36, 0.55)',
                    boxShadow:
                      '0 22px 54px -12px rgba(0, 0, 0, 0.85), 0 0 28px -8px rgba(251, 191, 36, 0.35)'
                  }
                : shownNotice.tone === 'update'
                  ? {
                      borderColor: 'rgba(var(--acc-rgb), 0.6)',
                      boxShadow:
                        '0 22px 54px -12px rgba(0, 0, 0, 0.85), 0 0 30px -8px rgba(var(--acc-rgb), 0.52)'
                    }
                  : undefined
            }
          >
            {shownNotice.tone === 'warning' ? (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            ) : shownNotice.tone === 'update' ? (
              <ArrowUpCircle className="w-4 h-4 accent-text shrink-0" />
            ) : (
              <Info className="w-4 h-4 accent-text shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-white leading-tight">{shownNotice.title}</div>
              <div className="text-[11px] text-slate-300 leading-snug mt-0.5">{shownNotice.message}</div>
            </div>
            {shownNotice.actionLabel && shownNotice.onActionKind === 'open-update-modal' && (
              <button
                type="button"
                onClick={() => {
                  setNoticeVisible(false)
                  setUpdateModalOpen(true)
                }}
                className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-950 accent-bg accent-glow cursor-pointer transition hover:brightness-110"
              >
                {shownNotice.actionLabel}
              </button>
            )}
            <button
              type="button"
              onClick={() => setNoticeVisible(false)}
              title="Закрыть"
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}
