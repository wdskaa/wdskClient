import { z } from 'zod'

export const domainRuleSchema = z.object({
  id: z.string().min(1).optional(),
  pattern: z.string().trim().min(1).max(255),
  matchType: z.enum(['domain_suffix', 'domain', 'domain_keyword']),
  action: z.enum(['vpn', 'direct_zapret', 'direct', 'block']),
  enabled: z.boolean(),
  syncToZapret: z.boolean(),
  note: z.string().max(120).optional()
})

export const appTunRuleSchema = z.object({
  id: z.string().min(1).optional(),
  processName: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(128),
  action: z.enum(['vpn', 'direct_zapret']).optional(),
  enabled: z.boolean(),
  preferredServerId: z.string().nullable(),
  autoActivateTun: z.boolean()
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
