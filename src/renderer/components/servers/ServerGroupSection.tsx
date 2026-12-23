import React, { useState } from 'react'
import { Minus, Plus, Settings2, Gamepad2, Code2, Trash2 } from 'lucide-react'
import { formatProtocolLabel, type ServerGroup, type ServerNode } from '../../../shared/types/server'
import { useAppStore } from '../../store/useAppStore'
import { useClickOrInspect } from '../../hooks/useClickOrInspect'
import { CountryFlagSvg } from '../common/CountryFlagSvg'
import { GROUP_ICON_MAP } from './ServerGroupModal'

interface ServerRowProps {
  server: ServerNode
  isMain: boolean
  isGame: boolean
  onSelectMain: () => void
  onSelectGame: () => void
  onEditJson?: () => void
  onDeleteServer?: () => void
}

export const DraggableServerCard: React.FC<ServerRowProps> = ({
  server,
  isMain,
  isGame,
  onSelectMain,
  onSelectGame,
  onEditJson,
  onDeleteServer
}) => {
  const custom = useAppStore((s) => s.config.serverCustomizations?.[server.id])
  const openInspector = useAppStore((s) => s.openInspector)

  const displayName = custom?.customName || server.name
  const accentHex = custom?.accentColor

  const clickHandlers = useClickOrInspect(onSelectMain, (anchor) => {
    openInspector({ kind: 'server', serverId: server.id, anchor })
  })

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/wdsk-server-id', server.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      {...clickHandlers}
      title="Клик — выбрать сервер · Двойной клик или ПКМ — настроить / вынести на Главную"
      style={
        accentHex && isMain
          ? { borderColor: `${accentHex}88`, backgroundColor: `${accentHex}1f` }
          : undefined
      }
      className={`group/row h-9 px-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition select-none ${
        isMain
          ? 'border-[rgba(var(--acc-rgb),0.45)] bg-[rgba(var(--acc-rgb),0.12)] text-white'
          : 'border-white/[0.06] bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.07] text-slate-200'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{
            backgroundColor: accentHex || (isMain ? 'var(--acc)' : 'rgba(148,163,184,0.35)')
          }}
        />
        <CountryFlagSvg code={server.countryCode} className="w-5 h-3.5 shrink-0" />
        <span className="text-xs font-medium truncate wdsk-readable">{displayName}</span>
        {custom?.badge && (
          <span
            className="text-[9px] font-mono px-1.5 py-0.2 rounded border shrink-0 uppercase"
            style={
              accentHex
                ? { borderColor: `${accentHex}66`, color: accentHex, backgroundColor: `${accentHex}1a` }
                : { borderColor: 'rgba(var(--acc-rgb),0.4)', color: 'var(--acc)' }
            }
          >
            {custom.badge}
          </span>
        )}
        <span className="text-[10px] font-mono text-slate-500 uppercase hidden sm:inline shrink-0">
          {formatProtocolLabel(server)}
        </span>
        {!server.udpGameSafe && (
          <span
            className="text-[10px] font-mono text-amber-400/80 hidden md:inline shrink-0"
            title={
              server.protocol === 'http' || server.protocol === 'socks'
                ? 'Этот тип прокси не поддерживает UDP для игр'
                : 'QUIC/Hysteria2 может резать крупные UDP-пакеты в играх'
            }
          >
            · не RL
          </span>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0" data-no-inspector="true">
        {(server.rawJson || server.protocol === 'xray-json') && onEditJson && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onEditJson()
            }}
            title="Редактировать JSON"
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 opacity-0 group-hover/row:opacity-100 transition cursor-pointer"
          >
            <Code2 className="w-3 h-3" />
          </button>
        )}
        {server.subscriptionId === 'manual-json' && onDeleteServer && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onDeleteServer()
            }}
            title="Удалить сервер"
            className="p-1 rounded-md text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 opacity-0 group-hover/row:opacity-100 transition cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onSelectGame()
          }}
          title={
            isGame
              ? 'Активный игровой сервер (нажмите на другой сервер, чтобы сменить)'
              : server.udpGameSafe
                ? 'Назначить игровым сервером (для игр через VPN)'
                : 'Назначить игровым сервером (внимание: QUIC/Hysteria2 может резать крупные UDP-пакеты в играх)'
          }
          className={`rounded-lg border transition cursor-pointer flex items-center gap-1 ${
            isGame
              ? 'px-2 py-1 bg-purple-500/30 border-purple-400/75 text-purple-100 shadow-[0_0_12px_rgba(168,85,247,0.55)] opacity-100'
              : 'px-1.5 py-1 border-white/15 bg-white/[0.06] text-slate-200 hover:text-purple-200 hover:bg-purple-500/20 hover:border-purple-400/55 opacity-90 hover:opacity-100'
          }`}
        >
          <Gamepad2 className="w-3.5 h-3.5 shrink-0" />
          {isGame && <span className="text-[10px] font-mono font-bold tracking-wide uppercase">GAME</span>}
        </button>
        <div className="w-10 text-right font-mono text-[11px] font-semibold">
          {server.lastLatencyMs === undefined ? (
            isMain ? (
              <span className="accent-text text-[10px]">ON</span>
            ) : (
              <span className="text-slate-600">—</span>
            )
          ) : server.lastLatencyMs === null ? (
            <span className="text-rose-400">err</span>
          ) : (
            <span className={server.lastLatencyMs < 140 ? 'text-emerald-400' : 'text-amber-300'}>
              {server.lastLatencyMs}ms
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

interface SectionProps {
  group: ServerGroup | null
  title: string
  collapsed?: boolean
  servers: ServerNode[]
  activeMainServerId: string | null
  defaultGameServerId: string | null
  onSelectServer: (id: string, role: 'main' | 'game') => void
  onDropServer: (serverId: string) => void
  onToggleCollapse?: () => void
  onOpenSettings?: () => void
  onEditJson: (server: ServerNode) => void
  onDeleteServer: (id: string) => void
}

export const ServerGroupSection: React.FC<SectionProps> = ({
  group,
  title,
  collapsed,
  servers,
  activeMainServerId,
  defaultGameServerId,
  onSelectServer,
  onDropServer,
  onToggleCollapse,
  onOpenSettings,
  onEditJson,
  onDeleteServer
}) => {
  const [dragOver, setDragOver] = useState(false)
  const isCollapsed = group ? Boolean(group.collapsed) : Boolean(collapsed)

  const handleDragOver = (e: React.DragEvent): void => {
    if (e.dataTransfer.types.includes('text/wdsk-server-id')) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (!dragOver) setDragOver(true)
    }
  }

  const handleDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragOver(false)
    const serverId = e.dataTransfer.getData('text/wdsk-server-id')
    if (serverId) onDropServer(serverId)
  }

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false)
        }
      }}
      onDrop={handleDrop}
      className={`wdsk-card rounded-xl overflow-hidden transition-all max-h-full flex flex-col ${
        dragOver ? 'ring-1 ring-[var(--acc)] border-[var(--acc)] bg-[rgba(var(--acc-rgb),0.08)]' : ''
      }`}
    >
      {/* Minimalist compact group header with smooth − / + toggle on the right */}
      <div
        className={`shrink-0 h-9 px-3 flex items-center justify-between gap-2 bg-white/[0.025] ${
          isCollapsed ? '' : 'border-b border-white/[0.06]'
        }`}
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex items-center gap-2 text-xs font-semibold text-white cursor-pointer wdsk-readable min-w-0 flex-1 text-left"
        >
          {group ? (
            <>
              <span style={{ color: group.color }} className="shrink-0">
                {GROUP_ICON_MAP[group.icon]}
              </span>
              <span className="truncate">{group.name}</span>
              <span className="text-[11px] font-mono text-slate-400 shrink-0">({servers.length})</span>
            </>
          ) : (
            <span className="text-slate-300">
              {title} <span className="font-mono text-slate-500">({servers.length})</span>
            </span>
          )}
        </button>

        <div className="flex items-center gap-1 shrink-0" data-no-inspector="true">
          {group && onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title="Настроить группу"
              className="w-6 h-6 rounded-md text-slate-400 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer transition"
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          )}
          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title={isCollapsed ? 'Развернуть список' : 'Свернуть список'}
              className="w-6 h-6 rounded-md bg-white/[0.05] hover:bg-white/15 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer transition"
            >
              {isCollapsed ? <Plus className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Smooth CSS Grid collapse/expand animation */}
      <div
        className={`grid min-h-0 transition-[grid-template-rows,opacity] duration-250 ease-out ${
          isCollapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
        }`}
      >
        <div className="overflow-hidden min-h-0 flex flex-col">
          <div className="p-1.5 space-y-1 overflow-y-auto min-h-0">
            {servers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/10 py-3 text-center text-[11px] text-slate-500">
                Перетащите сюда сервер или нажмите ⚙
              </div>
            ) : (
              servers.map((srv) => (
                <DraggableServerCard
                  key={srv.id}
                  server={srv}
                  isMain={activeMainServerId === srv.id}
                  isGame={defaultGameServerId === srv.id}
                  onSelectMain={() => onSelectServer(srv.id, 'main')}
                  onSelectGame={() => onSelectServer(srv.id, 'game')}
                  onEditJson={() => onEditJson(srv)}
                  onDeleteServer={() => onDeleteServer(srv.id)}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
