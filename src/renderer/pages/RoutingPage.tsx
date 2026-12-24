import React, { useState } from 'react'
import { Plus, Trash2, RefreshCw, FolderOpen, Activity } from 'lucide-react'
import type { AppRoutingAction, DomainAction } from '../../shared/types/routing'
import { normalizeProcessName, processNameKey } from '../../shared/processUtils'
import { findSmartAppPreset, getTunModeBadge } from '../../shared/smartAppPresets'
import { useAppStore } from '../store/useAppStore'
import { GlassCard } from '../components/common/GlassCard'
import { TogglePill } from '../components/common/TogglePill'
import { LiveConnectionsModal } from '../components/routing/LiveConnectionsModal'
import { RulesGameServerWidget } from '../layout/atomicPageWidgets'

export const RoutingPage: React.FC = () => {
  const config = useAppStore((s) => s.config)
  const coreStatus = useAppStore((s) => s.coreStatus)
  const patchConfig = useAppStore((s) => s.patchConfig)
  const showNotice = useAppStore((s) => s.showNotice)

  const [domainInput, setDomainInput] = useState('')
  const [domainAction, setDomainAction] = useState<DomainAction>('vpn')
  const [syncZapret, setSyncZapret] = useState(false)
  const [appExe, setAppExe] = useState('')
  const [appDisplay, setAppDisplay] = useState('')
  const [appAction, setAppAction] = useState<AppRoutingAction>('vpn')
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [liveConnOpen, setLiveConnOpen] = useState(false)

  const handleAddDomain = async (): Promise<void> => {
    const clean = domainInput.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0]
    if (!clean) return
    if (config.domainRules.some((r) => r.pattern.trim().toLowerCase() === clean.toLowerCase())) {
      showNotice('Сайт уже добавлен', `Домен «${clean}» уже есть в списке правил.`, 'warning')
      return
    }
    const next = await window.wdsk.routing.upsertDomainRule({
      pattern: clean,
      matchType: 'domain_suffix',
      action: domainAction,
      enabled: true,
      syncToZapret: domainAction === 'direct_zapret' ? true : syncZapret
    })
    await patchConfig({ domainRules: next })
    setDomainInput('')
    showNotice(
      `Сайт «${clean}» добавлен`,
      'Системный PAC обновлён для всех браузеров (Vivaldi, Chrome, Edge, Opera, Firefox) — просто обновите страницу.',
      'info'
    )
  }

  const handleDeleteDomain = async (id: string): Promise<void> => {
    const rule = config.domainRules.find((r) => r.id === id)
    const next = await window.wdsk.routing.deleteDomainRule(id)
    await patchConfig({ domainRules: next })
    showNotice(
      `Правило «${rule?.pattern ?? 'сайт'}» удалено`,
      'Системный PAC обновлён для всех браузеров — просто обновите вкладку (для ручного PAC в Zen — обновите прокси).',
      'info'
    )
  }

  const handleToggleDomain = async (id: string, enabled: boolean): Promise<void> => {
    const rule = config.domainRules.find((r) => r.id === id)
    if (!rule) return
    const next = await window.wdsk.routing.upsertDomainRule({ ...rule, enabled })
    await patchConfig({ domainRules: next })
    showNotice(
      `Правило «${rule.pattern}» ${enabled ? 'включено' : 'выключено'}`,
      'Системный PAC обновлён для всех браузеров (Vivaldi, Chrome, Edge, Opera, Firefox) — обновите страницу.',
      'info'
    )
  }

  const handlePickExe = async (): Promise<void> => {
    const p = await window.wdsk.config.pickMediaFile('exe')
    if (!p) return
    const base = p.split(/[\\/]/).pop() ?? p
    setAppExe(base)
    if (!appDisplay) setAppDisplay(base.replace(/\.exe$/i, ''))
  }

  const handleAddApp = async (): Promise<void> => {
    const cleanExe = normalizeProcessName(appExe)
    if (!cleanExe) return
    if (config.appTunRules.some((a) => processNameKey(a.processName) === processNameKey(cleanExe))) {
      showNotice('Приложение уже добавлено', `Процесс «${cleanExe}» уже есть в списке.`, 'warning')
      return
    }
    const label = appDisplay.trim() || cleanExe.replace(/\.exe$/i, '')
    const next = await window.wdsk.routing.upsertAppRule({
      processName: cleanExe,
      displayName: label,
      action: appAction,
      enabled: true,
      preferredServerId: null,
      autoActivateTun: appAction === 'vpn'
    })
    await patchConfig({ appTunRules: next })
    setAppExe('')
    setAppDisplay('')
    showNotice(
      `Приложение «${label}» добавлено`,
      appAction === 'vpn'
        ? `Маршрут через VPN применён — если ${cleanExe} уже запущен, туннель подхватит его автоматически.`
        : `${cleanExe} исключён из VPN (напрямую / Zapret).`,
      'info'
    )
  }

  const handleForceSync = async (): Promise<void> => {
    const res = await window.wdsk.routing.forceSyncAll()
    setSyncMsg(
      `PAC: ${res.pac ? 'OK' : '—'} · Zapret list: ${res.zapretList ? 'OK' : '—'} · sing-box: ${res.singBox ? 'перезапущен' : 'готов'}`
    )
    setTimeout(() => setSyncMsg(null), 3500)
  }

  const badgeMap: Record<DomainAction, string> = {
    vpn: 'bg-cyan-500/15 text-cyan-300 border-cyan-400/35',
    direct_zapret: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35',
    direct: 'bg-slate-500/20 text-slate-300 border-slate-400/30',
    block: 'bg-rose-500/15 text-rose-300 border-rose-400/35'
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 wdsk-readable">
        <div>
          <h2 className="text-base font-bold text-white">Маршрутизация</h2>
          <p className="text-xs text-slate-400">
            Раздельный трафик: управляйте тем, какие сайты и приложения идут через VPN, а какие напрямую или через Zapret
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLiveConnOpen(true)}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[rgba(var(--acc-rgb),0.18)] hover:bg-[rgba(var(--acc-rgb),0.28)] border border-[rgba(var(--acc-rgb),0.45)] text-white cursor-pointer flex items-center gap-1.5"
          >
            <Activity className="w-3.5 h-3.5 accent-text" /> Живые соединения
          </button>
          <button
            type="button"
            onClick={() => void handleForceSync()}
            className="px-3 py-1.5 rounded-xl text-xs font-medium bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Синхронизировать всё
          </button>
        </div>
      </div>

      {syncMsg && (
        <GlassCard className="p-2.5 text-xs text-emerald-300 border-emerald-400/30">{syncMsg}</GlassCard>
      )}

      {/* Domain Rules Section */}
      <GlassCard className="p-3.5 space-y-3">
        <div className="text-xs font-semibold text-white">Добавить сайт / домен</div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleAddDomain() }}
            placeholder="Например: instagram.com или speedtest.net"
            className="flex-1 min-w-[200px] bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none"
          />
          <select
            value={domainAction}
            onChange={(e) => {
              const v = e.target.value as DomainAction
              setDomainAction(v)
              setSyncZapret(v === 'direct_zapret')
            }}
            className="bg-black/70 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
          >
            <option value="vpn">Через VPN</option>
            <option value="direct_zapret">Напрямую + Zapret</option>
            <option value="direct">Напрямую (Direct)</option>
            <option value="block">Блокировать</option>
          </select>
          <button
            type="button"
            onClick={() => void handleAddDomain()}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Добавить
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[250px] overflow-y-auto pr-1 wdsk-scroll-mask">
          {config.domainRules.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/30 border border-white/8"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-white truncate">{r.pattern}</div>
                {r.note && <div className="text-[11px] text-slate-400 truncate">{r.note}</div>}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`text-[11px] px-2 py-0.5 rounded-md border font-mono ${badgeMap[r.action]}`}>
                  {r.action === 'direct_zapret' ? 'ZAPRET' : r.action.toUpperCase()}
                </span>
                <TogglePill checked={r.enabled} onChange={(v) => void handleToggleDomain(r.id, v)} />
                <button
                  type="button"
                  onClick={() => void handleDeleteDomain(r.id)}
                  className="text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Per-App Routing Rules (uses main VPN server, NOT game server) */}
      <GlassCard className="p-3.5 space-y-3">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <div className="text-xs font-semibold text-white">
              Приложения (через основной VPN или Напрямую / Zapret)
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              Пресеты (Telegram, Antigravity, Gemini) работают в Scoped TUN (0 мс для игр). Произвольный .exe в режиме
              VPN временно переводит TUN в захват по .exe.
            </div>
          </div>
          {(() => {
            const badge = getTunModeBadge(coreStatus)
            if (!badge) return null
            return (
              <span
                title={badge.title}
                className={`text-[11px] px-2 py-0.5 rounded-md border font-mono shrink-0 ${badge.className}`}
              >
                {badge.label}
              </span>
            )
          })()}
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={appExe}
            onChange={(e) => setAppExe(e.target.value)}
            placeholder="Discord.exe или Telegram.exe"
            className="flex-1 min-w-[160px] bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none"
          />
          <input
            type="text"
            value={appDisplay}
            onChange={(e) => setAppDisplay(e.target.value)}
            placeholder="Название"
            className="w-32 bg-black/45 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none"
          />
          <select
            value={appAction}
            onChange={(e) => setAppAction(e.target.value as AppRoutingAction)}
            className="bg-black/70 border border-white/10 rounded-lg px-2.5 py-2 text-xs text-white"
          >
            <option value="vpn">Через VPN</option>
            <option value="direct_zapret">Напрямую / Zapret</option>
          </select>
          <button
            type="button"
            onClick={() => void handlePickExe()}
            className="px-3 py-2 rounded-lg text-xs bg-white/8 hover:bg-white/14 border border-white/12 text-white cursor-pointer flex items-center gap-1"
          >
            <FolderOpen className="w-3.5 h-3.5" /> .exe
          </button>
          <button
            type="button"
            onClick={() => void handleAddApp()}
            className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-950 accent-bg cursor-pointer flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Добавить
          </button>
        </div>

        <div className="space-y-2">
          {config.appTunRules.map((app) => {
            const action: AppRoutingAction = app.action ?? 'vpn'
            const isVpn = action === 'vpn'
            const preset = findSmartAppPreset(app.processName)
            const isScopedPreset = isVpn && preset?.mode === 'scoped'
            return (
              <div
                key={app.id}
                className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-black/30 border border-white/8"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white flex items-center gap-1.5 flex-wrap">
                    <span>{app.displayName}</span>
                    {isVpn && (
                      <span
                        title={
                          preset?.note ??
                          'Неизвестный .exe: при запуске переключает TUN в режим Full TUN (захват по .exe)'
                        }
                        className={`text-[10px] px-1.5 py-0.2 rounded border font-mono ${
                          isScopedPreset
                            ? 'bg-emerald-500/12 text-emerald-300 border-emerald-400/30'
                            : 'bg-amber-500/12 text-amber-300 border-amber-400/30'
                        }`}
                      >
                        {isScopedPreset ? 'Scoped 0 мс' : 'Full TUN (.exe)'}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {app.processName} ·{' '}
                    {isVpn
                      ? isScopedPreset
                        ? 'Scoped TUN (FakeIP + CIDR)'
                        : 'через VPN (захват по .exe)'
                      : 'мимо VPN / Zapret (0 мс)'}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      const nextAction: AppRoutingAction = isVpn ? 'direct_zapret' : 'vpn'
                      const next = await window.wdsk.routing.upsertAppRule({
                        ...app,
                        action: nextAction,
                        autoActivateTun: nextAction === 'vpn'
                      })
                      await patchConfig({ appTunRules: next })
                    }}
                    className={`text-[11px] px-2 py-0.5 rounded-md border font-mono cursor-pointer transition ${
                      isVpn
                        ? 'bg-cyan-500/15 text-cyan-300 border-cyan-400/35'
                        : 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35'
                    }`}
                  >
                    {isVpn ? 'VPN' : 'ZAPRET'}
                  </button>
                  <TogglePill
                    checked={app.enabled}
                    onChange={async (v) => {
                      const next = await window.wdsk.routing.upsertAppRule({ ...app, enabled: v })
                      await patchConfig({ appTunRules: next })
                    }}
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const next = await window.wdsk.routing.deleteAppRule(app.id)
                      await patchConfig({ appTunRules: next })
                    }}
                    className="text-slate-500 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </GlassCard>

      <RulesGameServerWidget
        widget={{
          id: 'w-rules-game-monolith',
          type: 'rules-game-server',
          nx: 0,
          ny: 0,
          nw: 1,
          nh: 0.3,
          zIndex: 1,
          hasCustomSize: false
        }}
      />

      {liveConnOpen && <LiveConnectionsModal onClose={() => setLiveConnOpen(false)} />}
    </div>
  )
}
