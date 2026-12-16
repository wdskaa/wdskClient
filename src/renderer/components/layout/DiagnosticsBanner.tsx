import React, { useState } from 'react'
import { AlertTriangle, FolderOpen, RefreshCw, X } from 'lucide-react'
import type { StartupDiagnosticsReport } from '../../../shared/types/ipc'

interface Props {
  report: StartupDiagnosticsReport | null
  onRecheck: () => Promise<void>
}

export const DiagnosticsBanner: React.FC<Props> = ({ report, onRecheck }) => {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [checking, setChecking] = useState(false)

  if (!report) return null
  const hasMissingBins = report.missingBinaries.length > 0
  const hasDpiConflict = report.conflictingDpiProcesses.length > 0
  if (!hasMissingBins && !hasDpiConflict) return null
  if (dismissedAt === report.checkedAt) return null

  const handleRecheck = async (): Promise<void> => {
    setChecking(true)
    try {
      await onRecheck()
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="relative z-20 px-4 py-2 bg-amber-500/15 border-b border-amber-400/35 backdrop-blur-md flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100 shrink-0">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
        <div className="min-w-0 truncate">
          {hasMissingBins ? (
            <span>
              <strong className="text-white">Не найдены файлы ядра:</strong>{' '}
              <span className="font-mono">{report.missingBinaries.join(', ')}</span> — возможно, заблокированы Windows Defender (добавьте папку в исключения).
            </span>
          ) : (
            <span>
              <strong className="text-white">Обнаружен сторонний DPI-процесс:</strong>{' '}
              <span className="font-mono">
                {report.conflictingDpiProcesses.map((p) => p.name).join(', ')}
              </span>{' '}
              — может конфликтовать с Zapret / WinDivert.
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {hasMissingBins && (
          <button
            type="button"
            onClick={() => void window.wdsk.diagnostics.openBinDir()}
            className="px-2.5 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-[11px] font-semibold text-white cursor-pointer flex items-center gap-1"
          >
            <FolderOpen className="w-3 h-3" /> Папка ядер
          </button>
        )}
        <button
          type="button"
          disabled={checking}
          onClick={() => void handleRecheck()}
          className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/18 border border-white/15 text-[11px] text-white cursor-pointer flex items-center gap-1"
        >
          <RefreshCw className={`w-3 h-3 ${checking ? 'animate-spin' : ''}`} /> Перепроверить
        </button>
        <button
          type="button"
          onClick={() => setDismissedAt(report.checkedAt)}
          title="Скрыть предупреждение"
          className="p-1 rounded-lg text-amber-200/70 hover:text-white hover:bg-white/10 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
