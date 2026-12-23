import { z } from 'zod'
import type { AppConfig } from '../types/config'

export const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

const noNul = (s: string): boolean => !s.includes('\0')
const noUncPrefix = (s: string): boolean => !/^(\\\\|\/\/)/.test(s)
const noShellMeta = (s: string): boolean => !/[&|;<>`\r\n]/.test(s)

export const safeFilePathSchema = z
  .string()
  .max(1024)
  .refine(noNul, 'Путь не должен содержать NUL-байт')
  .refine(noUncPrefix, 'UNC-пути (\\\\ и //) запрещены')

export const safeNullablePathSchema = safeFilePathSchema.nullable()

export const safeStrategyFileSchema = z
  .string()
  .max(256)
  .refine(noNul, 'Имя стратегии не должно содержать NUL-байт')
  .refine(noUncPrefix, 'UNC-пути запрещены')
  .refine((s) => !s.includes('..'), 'Последовательность .. запрещена')
  .refine(noShellMeta, 'Имя стратегии содержит недопустимые символы')
  .nullable()

export const safeServiceNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9._-]{1,64}$/, 'Недопустимое имя службы Windows')

export const safePortSchema = z.number().int().min(1).max(65535)
export const safeMtuSchema = z.number().int().min(576).max(9000)
export const safeUiScaleSchema = z.number().finite().min(0.5).max(2.0)

export const safeRecordKeySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((k) => !FORBIDDEN_OBJECT_KEYS.has(k), 'Запрещённый ключ объекта')

// --- Existing exported IPC schemas (kept backward-compatible) ---

export const domainRuleSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  pattern: z.string().trim().min(1).max(255),
  matchType: z.enum(['domain_suffix', 'domain', 'domain_keyword']),
  action: z.enum(['vpn', 'direct_zapret', 'direct', 'block']),
  enabled: z.boolean(),
  syncToZapret: z.boolean(),
  note: z.string().max(120).optional()
})

export const storedDomainRuleSchema = domainRuleSchema.extend({
  id: z.string().min(1).max(128)
})

export const appTunRuleSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  processName: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(128),
  action: z.enum(['vpn', 'direct_zapret']).optional(),
  enabled: z.boolean(),
  preferredServerId: z.string().max(128).nullable(),
  autoActivateTun: z.boolean()
})

export const storedAppTunRuleSchema = appTunRuleSchema.extend({
  id: z.string().min(1).max(128)
})

export const gameAppRuleSchema = z.object({
  id: z.string().min(1).max(128),
  processName: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(128),
  enabled: z.boolean()
})

export const subscriptionUrlSchema = z.object({
  url: z.string().trim().min(8).max(200000),
  customName: z.string().trim().max(80).optional()
})

export const selectServerSchema = z.object({
  serverId: z.string().min(1),
  role: z.enum(['main', 'game'])
})

export const coreModeSchema = z.enum(['core', 'happ-bridge'])

export const aiProfileSchema = z.enum(['antigravity', 'claude', 'gemini'])

// --- Enums ---

export const routingModeSchema = z.enum(['hybrid', 'system-proxy', 'tun'])
export const guardModeSchema = z.enum(['takeover', 'coexist', 'disabled'])
export const tunStackSchema = z.enum(['mixed', 'gvisor', 'system'])
export const gameHudCornerSchema = z.enum(['top-right', 'top-left', 'bottom-right', 'bottom-left'])
export const connectButtonShapeSchema = z.enum([
  'circle',
  'heart',
  'star',
  'shield',
  'crystal',
  'hexagon',
  'custom'
])
export const wallpaperTypeSchema = z.enum(['none', 'image', 'gif', 'video'])
export const mediaItemTypeSchema = z.enum(['image', 'gif', 'video'])
export const tabTransitionModeSchema = z.enum(['fade', 'slide', 'zoom', 'blur-fade', 'none'])
export const pulseModeSchema = z.enum(['ripple', 'breathe', 'double-wave', 'heartbeat', 'off'])
export const animationPresetIdSchema = z.enum(['soft', 'dynamic', 'energetic', 'minimal', 'custom'])
export const cursorEffectTypeSchema = z.enum([
  'antigravity',
  'orb-follow',
  'particles-trail',
  'ribbon',
  'constellation',
  'gravity-grid',
  'hearts',
  'sparkles'
])
export const cursorColorModeSchema = z.enum(['accent', 'antigravity', 'rainbow'])
export const cursorLayerModeSchema = z.enum(['behind-ui', 'over-ui'])
export const serverGroupIconSchema = z.enum([
  'folder',
  'gamepad',
  'zap',
  'globe',
  'shield',
  'star',
  'rocket',
  'lock'
])
export const editableTabIdSchema = z.enum(['dashboard', 'servers', 'rules', 'speed', 'extras'])
export const sidebarCustomItemKindSchema = z.enum([
  'vpn-toggle',
  'routing-cycle',
  'speedtest',
  'zapret-toggle',
  'server-select'
])
export const widgetTypeSchema = z.enum([
  'page-header',
  'server-pill',
  'routing-mode-pill',
  'connect-button',
  'active-server-info',
  'action-speedtest-btn',
  'action-servers-btn',
  'metric-dl',
  'metric-ul',
  'metric-ping',
  'traffic-chart',
  'quick-server-picker',
  'quick-speedtest-btn',
  'zapret-status',
  'rl-tun-status',
  'ip-geo-badge',
  'custom-media',
  'servers-actions',
  'subscription-input',
  'sub-url-input',
  'sub-add-btn',
  'sub-json-btn',
  'sub-chips',
  'servers-list',
  'server-group',
  'traffic-canvas-only',
  'connect-orb-only',
  'connect-status-text',
  'rules-add-form',
  'rules-domains-list',
  'rules-apps-list',
  'rules-game-server',
  'speed-controls',
  'speed-results',
  'speed-history',
  'extras-zapret-card',
  'extras-rl-card',
  'extras-guard-card',
  'active-server-card',
  'servers-page-block',
  'rules-page-block',
  'speed-page-block',
  'extras-page-block'
])

// --- Sub-schemas ---

export const gameHudConfigSchema = z.object({
  enabled: z.boolean(),
  syncAccentColor: z.boolean(),
  corner: gameHudCornerSchema,
  durationMs: z.number().int().min(500).max(30000),
  showOnAutoConnect: z.boolean().optional()
})

const hotkeyBindingValueSchema = z
  .string()
  .max(64)
  .refine(noNul, 'Хоткей не должен содержать NUL-байт')

export const hotkeyBindingsSchema = z.object({
  toggleConnect: hotkeyBindingValueSchema,
  nextServer: hotkeyBindingValueSchema,
  cycleRoutingMode: hotkeyBindingValueSchema,
  toggleWindow: hotkeyBindingValueSchema,
  toggleZapret: hotkeyBindingValueSchema
})

export const hotkeysConfigSchema = z.object({
  enabled: z.boolean(),
  bindings: hotkeyBindingsSchema
})

export const hotkeysConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  bindings: hotkeyBindingsSchema.partial().optional()
})

export const mediaHistoryItemSchema = z.object({
  path: safeFilePathSchema.refine((s) => s.length > 0, 'Путь в истории не может быть пустым'),
  type: mediaItemTypeSchema,
  addedAt: z.number().finite().min(0)
})

export const wallpaperConfigSchema = z.object({
  type: wallpaperTypeSchema,
  localPath: safeNullablePathSchema,
  dualModeEnabled: z.boolean(),
  connectedType: wallpaperTypeSchema,
  connectedLocalPath: safeNullablePathSchema,
  history: z.array(mediaHistoryItemSchema).max(50),
  connectedHistory: z.array(mediaHistoryItemSchema).max(50),
  dimOpacity: z.number().finite().min(0).max(1),
  blurPx: z.number().finite().min(0).max(64),
  pauseWhenHidden: z.boolean()
})

export const ambilightConfigSchema = z.object({
  enabled: z.boolean(),
  intervalMs: z.number().int().min(50).max(10000),
  smoothingAlpha: z.number().finite().min(0.01).max(1),
  manualAccentHex: z.string().max(32).refine(noNul),
  lastLiveAccentHex: z.string().max(32).refine(noNul).nullable().optional()
})

export const connectButtonConfigSchema = z.object({
  shape: connectButtonShapeSchema,
  customSvgPath: safeNullablePathSchema,
  customImagePath: safeNullablePathSchema,
  dualModeEnabled: z.boolean(),
  connectedImagePath: safeNullablePathSchema,
  history: z.array(safeFilePathSchema).max(50),
  connectedHistory: z.array(safeFilePathSchema).max(50),
  customImagePulseAutoColor: z.boolean(),
  neonGlow: z.boolean(),
  pulseRing: z.boolean()
})

export const surfaceConfigSchema = z.object({
  cleanMode: z.boolean(),
  cardOpacity: z.number().finite().min(0).max(100),
  glassBlur: z.boolean(),
  lightEffects: z.boolean(),
  animations: z.boolean(),
  glowStrength: z.number().finite().min(0).max(100)
})

export const animationConfigSchema = z.object({
  enabled: z.boolean(),
  preset: animationPresetIdSchema,
  tabTransition: tabTransitionModeSchema,
  tabDurationMs: z.number().int().min(0).max(2000),
  pulseMode: pulseModeSchema,
  pulseSpeedSec: z.number().finite().min(0.3).max(15),
  pulseIntensity: z.number().finite().min(0).max(100),
  pulseWhenDisconnected: z.boolean(),
  microInteractions: z.boolean(),
  ambientOrbs: z.boolean(),
  speedMultiplier: z.number().finite().min(0.2).max(5)
})

export const cursorEffectsConfigSchema = z.object({
  enabled: z.boolean(),
  effect: cursorEffectTypeSchema,
  colorMode: cursorColorModeSchema,
  layer: cursorLayerModeSchema,
  intensity: z.number().finite().min(20).max(100),
  radius: z.number().finite().min(80).max(360),
  speed: z.number().finite().min(0.3).max(2.5),
  size: z.number().finite().min(0.5).max(2.0),
  clickBurst: z.boolean()
})

export const themeConfigSchema = z.object({
  wallpaper: wallpaperConfigSchema,
  ambilight: ambilightConfigSchema,
  connectButton: connectButtonConfigSchema,
  surface: surfaceConfigSchema,
  animations: animationConfigSchema,
  cursorEffects: cursorEffectsConfigSchema
})

export const themeConfigPartialSchema = z.object({
  wallpaper: wallpaperConfigSchema.partial().optional(),
  ambilight: ambilightConfigSchema.partial().optional(),
  connectButton: connectButtonConfigSchema.partial().optional(),
  surface: surfaceConfigSchema.partial().optional(),
  animations: animationConfigSchema.partial().optional(),
  cursorEffects: cursorEffectsConfigSchema.partial().optional()
})

export const networkConfigSchema = z.object({
  routingMode: routingModeSchema,
  autoFailoverEnabled: z.boolean(),
  mixedPort: safePortSchema,
  clashApiPort: safePortSchema,
  happSocksPort: safePortSchema,
  happExePath: safeFilePathSchema,
  happAutoStartMinimized: z.boolean(),
  singBoxPath: safeFilePathSchema,
  pacFilePath: safeFilePathSchema,
  tunEnabled: z.boolean(),
  tunStack: tunStackSchema,
  tunMtu: safeMtuSchema,
  guardMode: guardModeSchema,
  syncChromePolicies: z.boolean()
})

export const zapretConfigSchema = z.object({
  rootDir: safeFilePathSchema,
  serviceName: safeServiceNameSchema,
  userListPath: safeFilePathSchema,
  preserveGameFilterPorts: z
    .string()
    .regex(/^[0-9,\-\s]{0,128}$/, 'Недопустимый формат портов Zapret'),
  activeStrategyFile: safeStrategyFileSchema
})

// --- Layout schemas ---

export const widgetStyleOverridesSchema = z.object({
  frameless: z.boolean().optional(),
  textColor: z.string().max(32).refine(noNul).optional(),
  accentColor: z.string().max(32).refine(noNul).optional(),
  bgColor: z.string().max(32).refine(noNul).optional(),
  bgOpacity: z.number().finite().min(0).max(100).optional(),
  borderRadius: z.number().finite().min(0).max(48).optional(),
  fontScale: z.number().finite().min(0.5).max(2.0).optional()
})

export const widgetVpnVisibilitySchema = z.object({
  enabled: z.boolean(),
  showWhenDisconnected: z.boolean(),
  showWhenConnected: z.boolean()
})

export const widgetPropsSchema = z.object({
  serverIds: z.array(z.string().max(128)).max(200).optional(),
  serverId: z.string().max(128).optional(),
  groupId: z.string().max(128).optional(),
  showPing: z.boolean().optional(),
  showProtocol: z.boolean().optional(),
  defaultTitle: z.string().max(120).optional(),
  defaultSubtitle: z.string().max(240).optional(),
  compact: z.boolean().optional(),
  mediaPath: safeFilePathSchema.optional(),
  mediaType: mediaItemTypeSchema.optional(),
  dualModeEnabled: z.boolean().optional(),
  connectedMediaPath: safeFilePathSchema.optional(),
  connectedMediaType: mediaItemTypeSchema.optional(),
  objectFit: z.enum(['cover', 'contain']).optional()
})

export const widgetInstanceSchema = z.object({
  id: z.string().min(1).max(128),
  type: widgetTypeSchema,
  nx: z.number().finite().min(-0.5).max(1.5),
  ny: z.number().finite().min(-0.5).max(50),
  nw: z.number().finite().min(0.01).max(2),
  nh: z.number().finite().min(0.01).max(50),
  zIndex: z.number().int().min(-100).max(10000),
  hasCustomSize: z.boolean(),
  hasCustomHeight: z.boolean().optional(),
  customTitle: z.string().max(120).optional(),
  customSubtitle: z.string().max(240).optional(),
  style: widgetStyleOverridesSchema.optional(),
  props: widgetPropsSchema.optional(),
  vpnVisibility: widgetVpnVisibilitySchema.optional()
})

/** Accepts both v6 normalized (nx/ny/nw/nh) and legacy v1-v5 (x/y/w/h) widgets for import/migration */
const importedWidgetInstanceSchema = z.object({
  id: z.string().min(1).max(128),
  type: widgetTypeSchema,
  nx: z.number().finite().min(-0.5).max(1.5).optional(),
  ny: z.number().finite().min(-0.5).max(50).optional(),
  nw: z.number().finite().min(0.01).max(2).optional(),
  nh: z.number().finite().min(0.01).max(50).optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  w: z.number().finite().optional(),
  h: z.number().finite().optional(),
  zIndex: z.number().int().min(-100).max(10000).optional(),
  hasCustomSize: z.boolean().optional(),
  hasCustomHeight: z.boolean().optional(),
  customTitle: z.string().max(120).optional(),
  customSubtitle: z.string().max(240).optional(),
  style: widgetStyleOverridesSchema.optional(),
  props: widgetPropsSchema.optional(),
  vpnVisibility: widgetVpnVisibilitySchema.optional()
})

export const sidebarCustomItemSchema = z.object({
  id: z.string().min(1).max(128),
  kind: sidebarCustomItemKindSchema,
  label: z.string().max(64).optional(),
  serverId: z.string().max(128).optional()
})

export const sidebarLayoutConfigSchema = z.object({
  width: z.number().finite().min(48).max(480),
  hasCustomWidth: z.boolean(),
  iconOnly: z.boolean(),
  hiddenTabs: z.array(editableTabIdSchema).max(10),
  tabLabels: z.record(editableTabIdSchema, z.string().max(64)),
  customItems: z.array(sidebarCustomItemSchema).max(30).optional()
})

export const tabLayoutStateSchema = z.object({
  mode: z.enum(['flow', 'freeform']),
  widgets: z.array(widgetInstanceSchema).max(200)
})

const importedTabLayoutStateSchema = z.object({
  mode: z.enum(['flow', 'freeform']).optional(),
  designWidth: z.number().finite().min(100).max(10000).optional(),
  widgets: z.array(importedWidgetInstanceSchema).max(200)
})

export const layoutProfileSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  builtin: z.boolean().optional(),
  sidebar: sidebarLayoutConfigSchema,
  tabs: z.object({
    dashboard: tabLayoutStateSchema,
    servers: tabLayoutStateSchema,
    rules: tabLayoutStateSchema,
    speed: tabLayoutStateSchema,
    extras: tabLayoutStateSchema
  }),
  themeSnapshot: themeConfigPartialSchema.optional(),
  uiScale: safeUiScaleSchema.optional()
})

const importedLayoutProfileSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  builtin: z.boolean().optional(),
  sidebar: sidebarLayoutConfigSchema.partial().optional(),
  tabs: z
    .object({
      dashboard: importedTabLayoutStateSchema.optional(),
      servers: importedTabLayoutStateSchema.optional(),
      rules: importedTabLayoutStateSchema.optional(),
      speed: importedTabLayoutStateSchema.optional(),
      extras: importedTabLayoutStateSchema.optional()
    })
    .optional(),
  themeSnapshot: themeConfigPartialSchema.optional(),
  uiScale: safeUiScaleSchema.optional()
})

export const layoutStateConfigSchema = z.object({
  layoutVersion: z.literal(6),
  activeProfileId: z.string().min(1).max(128),
  snapToGrid: z.boolean(),
  gridSize: z.number().int().min(1).max(128),
  profiles: z.array(layoutProfileSchema).min(1).max(50)
})

const importedLayoutStateConfigSchema = z.object({
  layoutVersion: z.number().int().min(1).max(20).optional(),
  activeProfileId: z.string().min(1).max(128).optional(),
  snapToGrid: z.boolean().optional(),
  gridSize: z.number().int().min(1).max(128).optional(),
  profiles: z.array(importedLayoutProfileSchema).max(50).optional()
})

// --- Servers & Subscriptions ---

export const serverGroupSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  color: z.string().max(32).refine(noNul),
  icon: serverGroupIconSchema,
  collapsed: z.boolean(),
  serverIds: z.array(z.string().max(128)).max(500),
  order: z.number().int().min(0).max(10000),
  subscriptionId: z.string().min(1).max(128).optional()
})

export const serverCustomizationSchema = z.object({
  customName: z.string().max(120).refine(noNul).optional(),
  accentColor: z.string().max(32).refine(noNul).optional(),
  badge: z.string().max(32).refine(noNul).optional()
})

export const subscriptionTrafficSchema = z.object({
  uploadBytes: z.number().finite().min(0),
  downloadBytes: z.number().finite().min(0),
  totalBytes: z.number().finite().min(0),
  expireTimestamp: z.number().finite().min(0).optional()
})

export const subscriptionMetaSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  url: z.string().min(1).max(200000).refine(noNul),
  updatedAt: z.number().finite().min(0),
  autoUpdateHours: z.number().finite().min(0).max(720),
  traffic: subscriptionTrafficSchema.optional()
})

// --- Root AppConfig schemas ---

export const appConfigSchema = z.object({
  schemaVersion: z.literal(1),
  mode: coreModeSchema,
  activeMainServerId: z.string().max(128).nullable(),
  defaultGameServerId: z.string().max(128).nullable(),
  autoSwitchGameServer: z.boolean().optional(),
  gameHud: gameHudConfigSchema,
  autoStartMinimized: z.boolean(),
  autoConnectOnLaunch: z.boolean(),
  minimizeToTrayOnClose: z.boolean(),
  onboardingCompleted: z.boolean().optional(),
  lastSeenChangelogVersion: z.string().max(32).nullable().optional(),
  hotkeys: hotkeysConfigSchema,
  uiScale: safeUiScaleSchema,
  layout: layoutStateConfigSchema,
  serverGroups: z.array(serverGroupSchema).max(100),
  ungroupedServersCollapsed: z.boolean().optional(),
  serverCustomizations: z.record(safeRecordKeySchema, serverCustomizationSchema),
  network: networkConfigSchema,
  zapret: zapretConfigSchema,
  theme: themeConfigSchema,
  subscriptions: z.array(subscriptionMetaSchema).max(200),
  domainRules: z.array(storedDomainRuleSchema).max(5000),
  appTunRules: z.array(storedAppTunRuleSchema).max(500),
  gameRules: z.array(gameAppRuleSchema).max(500)
})

export const appConfigPatchSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  mode: coreModeSchema.optional(),
  activeMainServerId: z.string().max(128).nullable().optional(),
  defaultGameServerId: z.string().max(128).nullable().optional(),
  autoSwitchGameServer: z.boolean().optional(),
  gameHud: gameHudConfigSchema.partial().optional(),
  autoStartMinimized: z.boolean().optional(),
  autoConnectOnLaunch: z.boolean().optional(),
  minimizeToTrayOnClose: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
  lastSeenChangelogVersion: z.string().max(32).nullable().optional(),
  hotkeys: hotkeysConfigPatchSchema.optional(),
  uiScale: safeUiScaleSchema.optional(),
  layout: layoutStateConfigSchema.partial().optional(),
  serverGroups: z.array(serverGroupSchema).max(100).optional(),
  ungroupedServersCollapsed: z.boolean().optional(),
  serverCustomizations: z.record(safeRecordKeySchema, serverCustomizationSchema).optional(),
  network: networkConfigSchema.partial().optional(),
  zapret: zapretConfigSchema.partial().optional(),
  theme: themeConfigPartialSchema.optional(),
  subscriptions: z.array(subscriptionMetaSchema).max(200).optional(),
  domainRules: z.array(storedDomainRuleSchema).max(5000).optional(),
  appTunRules: z.array(storedAppTunRuleSchema).max(500).optional(),
  gameRules: z.array(gameAppRuleSchema).max(500).optional()
})

const KNOWN_CONFIG_KEYS = new Set(Object.keys(appConfigSchema.shape))

const importedDomainRuleSchema = storedDomainRuleSchema.extend({
  syncToZapret: z.boolean().optional().default(false)
})

const importedAppTunRuleSchema = storedAppTunRuleSchema.extend({
  preferredServerId: z.string().max(128).nullable().optional().default(null),
  autoActivateTun: z.boolean().optional().default(true)
})

export const importedAppConfigSchema = z
  .object({
    schemaVersion: z.literal(1).optional(),
    mode: coreModeSchema.optional(),
    activeMainServerId: z.string().max(128).nullable().optional(),
    defaultGameServerId: z.string().max(128).nullable().optional(),
    autoSwitchGameServer: z.boolean().optional(),
    gameHud: gameHudConfigSchema.partial().optional(),
    autoStartMinimized: z.boolean().optional(),
    autoConnectOnLaunch: z.boolean().optional(),
    minimizeToTrayOnClose: z.boolean().optional(),
    onboardingCompleted: z.boolean().optional(),
    lastSeenChangelogVersion: z.string().max(32).nullable().optional(),
    hotkeys: hotkeysConfigPatchSchema.optional(),
    uiScale: safeUiScaleSchema.optional(),
    layout: importedLayoutStateConfigSchema.optional(),
    serverGroups: z.array(serverGroupSchema).max(100).optional(),
    ungroupedServersCollapsed: z.boolean().optional(),
    serverCustomizations: z.record(safeRecordKeySchema, serverCustomizationSchema).optional(),
    network: networkConfigSchema.partial().optional(),
    zapret: zapretConfigSchema.partial().optional(),
    theme: themeConfigPartialSchema.optional(),
    subscriptions: z.array(subscriptionMetaSchema).max(200).optional(),
    domainRules: z.array(importedDomainRuleSchema).max(5000).optional(),
    appTunRules: z.array(importedAppTunRuleSchema).max(500).optional(),
    gameRules: z.array(gameAppRuleSchema).max(500).optional()
  })
  .refine(
    (obj) => Object.keys(obj).some((k) => KNOWN_CONFIG_KEYS.has(k)),
    'Файл не содержит распознанных полей конфигурации wdskClient'
  )

// --- Helpers ---

export function formatZodIssues(error: z.ZodError, maxIssues = 4): string {
  return error.issues
    .slice(0, maxIssues)
    .map((issue) => {
      const loc = issue.path.length > 0 ? issue.path.join('.') : 'root'
      return `${loc}: ${issue.message}`
    })
    .join('; ')
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function unwrapSchema(schema: z.ZodTypeAny): z.ZodTypeAny {
  let current: z.ZodTypeAny = schema
  while (
    current instanceof z.ZodOptional ||
    current instanceof z.ZodNullable ||
    current instanceof z.ZodDefault ||
    current instanceof z.ZodEffects
  ) {
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      current = current.unwrap()
    } else if (current instanceof z.ZodDefault) {
      current = current._def.innerType
    } else if (current instanceof z.ZodEffects) {
      current = current._def.schema
    }
  }
  return current
}

function sanitizeValueBySchema(
  schema: z.ZodTypeAny,
  raw: unknown,
  fallback: unknown,
  pathPrefix: string,
  repairedPaths: string[]
): unknown {
  const direct = schema.safeParse(raw)
  if (direct.success) {
    return direct.data
  }

  const inner = unwrapSchema(schema)

  // Recurse into nested objects to preserve sibling valid fields
  if (inner instanceof z.ZodObject && isPlainRecord(raw)) {
    const fallbackObj = isPlainRecord(fallback) ? fallback : {}
    const shape = inner.shape as Record<string, z.ZodTypeAny>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(shape)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) continue
      const fieldPath = pathPrefix ? `${pathPrefix}.${key}` : key
      if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) {
        if (Object.prototype.hasOwnProperty.call(fallbackObj, key)) {
          out[key] = structuredClone(fallbackObj[key])
        }
        continue
      }
      out[key] = sanitizeValueBySchema(
        shape[key],
        raw[key],
        fallbackObj[key],
        fieldPath,
        repairedPaths
      )
    }
    const recheck = schema.safeParse(out)
    if (recheck.success) {
      return recheck.data
    }
    repairedPaths.push(pathPrefix || '<root>')
    return structuredClone(fallback)
  }

  // Filter arrays element-by-element to salvage valid rules / subscriptions / groups
  if (inner instanceof z.ZodArray && Array.isArray(raw)) {
    const elemSchema = inner.element as z.ZodTypeAny
    const salvaged: unknown[] = []
    raw.forEach((item, idx) => {
      const parsed = elemSchema.safeParse(item)
      if (parsed.success) {
        salvaged.push(parsed.data)
      } else {
        repairedPaths.push(`${pathPrefix}[${idx}]`)
      }
    })
    const recheck = schema.safeParse(salvaged)
    if (recheck.success) {
      return recheck.data
    }
    repairedPaths.push(pathPrefix || '<root>')
    return structuredClone(fallback)
  }

  // Filter records key-by-key (skipping forbidden keys) to salvage valid entries
  if (inner instanceof z.ZodRecord && isPlainRecord(raw)) {
    const keySchema = inner.keySchema as z.ZodTypeAny
    const valueSchema = inner.valueSchema as z.ZodTypeAny
    const salvaged: Record<string, unknown> = {}
    for (const k of Object.keys(raw)) {
      if (FORBIDDEN_OBJECT_KEYS.has(k)) {
        repairedPaths.push(`${pathPrefix}.${k}`)
        continue
      }
      if (!Object.prototype.hasOwnProperty.call(raw, k)) continue
      const kRes = keySchema.safeParse(k)
      const vRes = valueSchema.safeParse(raw[k])
      if (kRes.success && vRes.success) {
        salvaged[kRes.data as string] = vRes.data
      } else {
        repairedPaths.push(`${pathPrefix}.${k}`)
      }
    }
    const recheck = schema.safeParse(salvaged)
    if (recheck.success) {
      return recheck.data
    }
    repairedPaths.push(pathPrefix || '<root>')
    return structuredClone(fallback)
  }

  repairedPaths.push(pathPrefix || '<root>')
  return structuredClone(fallback)
}

/**
 * Per-field soft sanitization for loading config.json from disk.
 * Invalid primitive fields fall back to defaults without wiping unrelated user data
 * (subscriptions, rules, layouts, themes).
 */
export function sanitizeConfigWithSchema(
  raw: unknown,
  defaults: AppConfig
): { config: AppConfig; repairedPaths: string[] } {
  const repairedPaths: string[] = []
  if (!isPlainRecord(raw)) {
    return {
      config: structuredClone(defaults),
      repairedPaths: ['<root>']
    }
  }
  const sanitized = sanitizeValueBySchema(
    appConfigSchema,
    raw,
    defaults,
    '',
    repairedPaths
  ) as AppConfig
  return { config: sanitized, repairedPaths }
}
