import React from 'react'
import { Clock, Trash2 } from 'lucide-react'
import type { SubscriptionMeta } from '../../../shared/types/server'

function formatGb(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 100) return `${Math.round(gb)} ГБ`
  if (gb >= 10) return `${gb.toFixed(1)} ГБ`
  return `${gb.toFixed(2)} ГБ`
}

function formatExpiry(expireTimestamp?: number): { label: string; expired: boolean; soon: boolean } | null {
  if (!expireTimestamp || expireTimestamp <= 0) return null
  // subscription-userinfo expire is usually unix seconds
  const ms = expireTimestamp < 1e12 ? expireTimestamp * 1000 : expireTimestamp
  const diffMs = ms - Date.now()
  const days = Math.ceil(diffMs / 86_400_000)
  const d = new Date(ms)
  const dd = String(d.getDate()).padStart(2, '0')
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  if (days <= 0) {
    return { label: `истекла ${dd}.${mm}`, expired: true, soon: false }
  }
  return {
    label: `до ${dd}.${mm} · ${days} дн.`,
    expired: false,
    soon: days <= 5
  }
}

interface Props {
  sub: SubscriptionMeta
  onRemove: (id: string) => void
}

export const SubscriptionChip: React.FC<Props> = ({ sub, onRemove }) => {
  const traffic = sub.traffic
  const usedBytes = traffic ? (traffic.uploadBytes ?? 0) + (traffic.downloadBytes ?? 0) : 0
  const totalBytes = traffic?.totalBytes ?? 0
  const hasQuota = totalBytes > 0
  const usedPct = hasQuota ? Math.min(100, Math.max(0, (usedBytes / totalBytes) * 100)) : 0
  const expiry = formatExpiry(traffic?.expireTimestamp)

  const barColor =
    usedPct >= 90
      ? 'bg-rose-400'
      : usedPct >= 75
        ? 'bg-amber-400'
        : 'bg-gradient-to-r from-[#7c5cff] to-[#38bdf8]'

  return (
    <div className="flex flex-col gap-1 px-2.5 py-1.5 rounded-xl bg-white/6 border border-white/12 text-xs text-slate-300 min-w-[155px] max-w-[260px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-white truncate wdsk-readable">{sub.name}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          {sub.autoUpdateHours > 0 && (
            <span
              title={`Автообновление каждые ${sub.autoUpdateHours} ч.`}
              className="text-[10px] text-slate-400 flex items-center gap-0.5"
            >
              <Clock className="w-2.5 h-2.5" />
              {sub.autoUpdateHours}ч
            </span>
          )}
          <button
            type="button"
            onClick={() => onRemove(sub.id)}
            className="text-slate-500 hover:text-rose-400 cursor-pointer transition"
            title="Удалить подписку"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {(hasQuota || expiry) && (
        <div className="space-y-1">
          {hasQuota && (
            <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
              <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${usedPct}%` }} />
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
            {hasQuota ? (
              <span className="text-slate-300">
                {formatGb(usedBytes)} / {formatGb(totalBytes)}
              </span>
            ) : (
              <span className="text-slate-400">Безлимит</span>
            )}
            {expiry && (
              <span
                className={
                  expiry.expired
                    ? 'text-rose-400 font-semibold'
                    : expiry.soon
                      ? 'text-amber-300'
                      : 'text-slate-400'
                }
              >
                {expiry.label}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
