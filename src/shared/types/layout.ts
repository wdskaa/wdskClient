import type { ThemeConfig } from './config'

export type EditableTabId = 'dashboard' | 'servers' | 'rules' | 'speed' | 'extras'

export type WidgetType =
  // Общие атомарные
  | 'page-header'
  | 'server-pill'
  // Главная (атомарные)
  | 'routing-mode-pill'
  | 'connect-button'
  | 'active-server-info'
  | 'action-speedtest-btn'
  | 'action-servers-btn'
  | 'metric-dl'
  | 'metric-ul'
  | 'metric-ping'
  | 'traffic-chart'
  // Утилиты (добавляемые на любую вкладку)
  | 'quick-server-picker'
  | 'quick-speedtest-btn'
  | 'zapret-status'
  | 'rl-tun-status'
  | 'ip-geo-badge'
  | 'custom-media'
  // Атомарные блоки вкладки «Серверы»
  | 'servers-actions'
  | 'subscription-input'
  | 'sub-url-input'
  | 'sub-add-btn'
  | 'sub-json-btn'
  | 'sub-chips'
  | 'servers-list'
  | 'server-group'
  // Атомарные части Главной (для плавающего режима / explode)
  | 'traffic-canvas-only'
  | 'connect-orb-only'
  | 'connect-status-text'
  // Атомарные блоки «Маршрутизация»
  | 'rules-add-form'
  | 'rules-domains-list'
  | 'rules-apps-list'
  | 'rules-game-server'
  // Атомарные блоки «Тест скорости»
  | 'speed-controls'
  | 'speed-results'
  | 'speed-history'
  // Атомарные блоки «Доп. функции»
  | 'extras-zapret-card'
  | 'extras-rl-card'
  | 'extras-guard-card'
  // Комплексные (legacy + быстрый шаблон в каталоге «+ Виджет»)
  | 'active-server-card'
  | 'servers-page-block'
  | 'rules-page-block'
  | 'speed-page-block'
  | 'extras-page-block'

export interface WidgetStyleOverrides {
  /** Убирает рамку, фон GlassCard и внешний заголовок */
  frameless?: boolean
  textColor?: string
  accentColor?: string
  bgColor?: string
  /** 0..100 (%) */
  bgOpacity?: number
  /** 0..28 (px) */
  borderRadius?: number
  /** 0.8..1.4 (default 1) */
  fontScale?: number
}

export interface WidgetVpnVisibility {
  enabled: boolean
  showWhenDisconnected: boolean
  showWhenConnected: boolean
}

export interface WidgetProps {
  /** Для quick-server-picker */
  serverIds?: string[]
  /** Для server-pill */
  serverId?: string
  /** Для server-group (отдельный борд пользовательской группы) */
  groupId?: string
  showPing?: boolean
  showProtocol?: boolean
  /** Для page-header (дефолтный текст до переименования) */
  defaultTitle?: string
  defaultSubtitle?: string
  compact?: boolean
  /** Для custom-media (пользовательское фото / GIF / видео) */
  mediaPath?: string
  mediaType?: 'image' | 'gif' | 'video'
  dualModeEnabled?: boolean
  connectedMediaPath?: string
  connectedMediaType?: 'image' | 'gif' | 'video'
  objectFit?: 'cover' | 'contain'
}

export interface WidgetInstance {
  id: string
  type: WidgetType
  /** Нормализованные доли от видимого viewport'а канваса (W × H). nx,nw ∈ [0..1]; ny,nh >= 0 (могут быть > 1 для скролла) */
  nx: number
  ny: number
  nw: number
  nh: number
  zIndex: number
  /** true after manual resize -> element IGNORES global uiScale */
  hasCustomSize: boolean
  /** true after manual vertical resize (n/s/corner) on an auto-height widget -> caps max height */
  hasCustomHeight?: boolean
  customTitle?: string
  customSubtitle?: string
  style?: WidgetStyleOverrides
  props?: WidgetProps
  vpnVisibility?: WidgetVpnVisibility
}

export interface ServerCustomization {
  customName?: string
  accentColor?: string
  badge?: string
}

export type SidebarCustomItemKind =
  | 'vpn-toggle'
  | 'routing-cycle'
  | 'speedtest'
  | 'zapret-toggle'
  | 'server-select'

export interface SidebarCustomItem {
  id: string
  kind: SidebarCustomItemKind
  label?: string
  serverId?: string
}

export interface SidebarLayoutConfig {
  width: number
  hasCustomWidth: boolean
  iconOnly: boolean
  hiddenTabs: EditableTabId[]
  tabLabels: Partial<Record<EditableTabId, string>>
  customItems?: SidebarCustomItem[]
}

export interface TabLayoutState {
  mode: 'flow' | 'freeform'
  widgets: WidgetInstance[]
}

export interface LayoutProfile {
  id: string
  name: string
  builtin?: boolean
  sidebar: SidebarLayoutConfig
  tabs: Record<EditableTabId, TabLayoutState>
  /** Полный снимок оформления (обои, цвета, эффекты, анимации, курсор, форма кнопки) */
  themeSnapshot?: ThemeConfig
  /** Сохранённый масштаб интерфейса */
  uiScale?: number
}

export interface LayoutStateConfig {
  layoutVersion: 6
  activeProfileId: string
  snapToGrid: boolean
  gridSize: number
  profiles: LayoutProfile[]
}

export interface RectSnapshot {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export type InspectorTarget =
  | { kind: 'widget'; tabId: EditableTabId; widgetId: string; anchor: RectSnapshot }
  | { kind: 'server'; serverId: string; anchor: RectSnapshot }
  | { kind: 'sidebar-tab'; tabId: EditableTabId; anchor: RectSnapshot }
