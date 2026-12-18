import React, { useState } from 'react'
import { Plus, Grid3X3, Save, RotateCcw, Check, X } from 'lucide-react'
import type { EditableTabId } from '../../../shared/types/layout'
import { getActiveProfile, useAppStore } from '../../store/useAppStore'
import { WidgetCatalogPopover } from './WidgetCatalogPopover'

const EDITABLE_TABS: Array<{ id: EditableTabId; defaultLabel: string }> = [
  { id: 'dashboard', defaultLabel: 'Главная' },
  { id: 'servers', defaultLabel: 'Серверы' },
  { id: 'rules', defaultLabel: 'Маршрутизация' },
  { id: 'speed', defaultLabel: 'Скорость' },
  { id: 'extras', defaultLabel: 'Доп.' }
]

export const LayoutEditorToolbar: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const activeTab = useAppStore((s) => s.activeTab)
  const layoutEditDirty = useAppStore((s) => s.layoutEditDirty)
  const setActiveTab = useAppStore((s) => s.setActiveTab)
  const exitLayoutEditMode = useAppStore((s) => s.exitLayoutEditMode)
  const cancelLayoutEditMode = useAppStore((s) => s.cancelLayoutEditMode)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const openSaveConfigModal = useAppStore((s) => s.openSaveConfigModal)
  const resetTabLayout = useAppStore((s) => s.resetTabLayout)

  const [catalogOpen, setCatalogOpen] = useState(false)

  const currentTab: EditableTabId = activeTab === 'settings' ? 'dashboard' : activeTab
  const profile = getActiveProfile(config)
  const snap = config.layout.snapToGrid

  return (
    <>
      <div className="wdsk-surface-overlay relative z-30 mx-5 mt-3 mb-1 rounded-2xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Tab switcher pills */}
        <div className="flex items-center gap-1 flex-wrap">
          <span className="text-[11px] font-bold uppercase tracking-wider accent-text mr-1.5">
            Редактор:
          </span>
          {EDITABLE_TABS.map((t) => {
            const active = currentTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-2 py-1 rounded-lg text-xs cursor-pointer transition ${
                  active
                    ? 'accent-bg text-slate-950 font-semibold'
                    : 'bg-white/8 text-slate-200 hover:text-white'
                }`}
              >
                {profile.sidebar.tabLabels[t.id] || t.defaultLabel}
              </button>
            )
          })}
        </div>

        {/* Editor Actions */}
        <div className="flex items-center gap-1.5 flex-wrap relative">
          <button
            type="button"
            data-catalog-trigger="true"
            onClick={() => setCatalogOpen((v) => !v)}
            className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/18 border border-white/15 text-white cursor-pointer flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5 accent-text" /> Виджет
          </button>

          <button
            type="button"
            onClick={() =>
              void patchConfig({ layout: { ...config.layout, snapToGrid: !snap } })
            }
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border cursor-pointer flex items-center gap-1 transition ${
              snap
                ? 'border-[rgba(var(--acc-rgb),0.55)] bg-[rgba(var(--acc-rgb),0.2)] text-white'
                : 'border-white/12 bg-white/8 text-slate-200'
            }`}
          >
            <Grid3X3 className="w-3.5 h-3.5" /> Сетка: {snap ? 'ВКЛ' : 'ВЫКЛ'}
          </button>

          <button
            type="button"
            onClick={openSaveConfigModal}
            title="Сохранить полный конфиг (раскладка + обои, цвета, эффекты)"
            className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-white/10 hover:bg-white/18 border border-white/15 text-white cursor-pointer flex items-center gap-1 transition"
          >
            <Save className="w-3.5 h-3.5 accent-text" /> Сохранить конфиг
          </button>

          <button
            type="button"
            onClick={() => void resetTabLayout(currentTab)}
            title="Сбросить текущую вкладку"
            className="p-1.5 rounded-xl bg-white/8 hover:bg-white/16 border border-white/12 text-slate-200 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void cancelLayoutEditMode()}
            title={layoutEditDirty ? 'Отменить несохранённые изменения и выйти (Esc)' : 'Выйти из редактора (Esc)'}
            className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-rose-500/20 border border-white/12 hover:border-rose-400/35 text-slate-200 hover:text-rose-200 cursor-pointer flex items-center gap-1 transition"
          >
            <X className="w-3.5 h-3.5" /> {layoutEditDirty ? 'Отмена' : 'Выйти'}
          </button>

          <button
            type="button"
            onClick={exitLayoutEditMode}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-950 accent-bg accent-glow cursor-pointer flex items-center gap-1"
          >
            <Check className="w-3.5 h-3.5" /> Готово
          </button>
        </div>
      </div>

      {catalogOpen && (
        <WidgetCatalogPopover tabId={currentTab} onClose={() => setCatalogOpen(false)} />
      )}
    </>
  )
}
