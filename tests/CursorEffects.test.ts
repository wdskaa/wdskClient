import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG } from '../src/shared/constants'
import { sanitizeThemeForExport, validateAndMergeThemePreset } from '../src/main/storage/ThemePresetIO'
import {
  hslToRgbInto,
  lerpAngle,
  sampleAntigravityRgb
} from '../src/renderer/services/cursorEffectsEngine'

describe('CursorEffects palettes and ThemePresetIO integration', () => {
  it('interpolates Antigravity gradient from coral-red (left) through violet to sky-cyan (right)', () => {
    const out: [number, number, number] = [0, 0, 0]
    sampleAntigravityRgb(0, out)
    expect(out).toEqual([244, 63, 94])

    sampleAntigravityRgb(0.5, out)
    expect(out).toEqual([168, 85, 247])

    sampleAntigravityRgb(1, out)
    expect(out).toEqual([56, 189, 248])
  })

  it('converts HSL to valid RGB channels', () => {
    const out: [number, number, number] = [0, 0, 0]
    hslToRgbInto(0, 1, 0.5, out)
    expect(out).toEqual([255, 0, 0])

    hslToRgbInto(240, 1, 0.5, out)
    expect(out).toEqual([0, 0, 255])
  })

  it('preserves cursorEffects during theme export/import and fills defaults for older presets', () => {
    const cfg = structuredClone(DEFAULT_CONFIG)
    cfg.theme.cursorEffects = {
      enabled: true,
      effect: 'sparkles',
      colorMode: 'rainbow',
      layer: 'behind-ui',
      intensity: 85,
      radius: 280,
      speed: 1.6,
      size: 1.4,
      clickBurst: false
    }

    const exported = sanitizeThemeForExport(cfg)
    const merged = validateAndMergeThemePreset(exported, structuredClone(DEFAULT_CONFIG))
    expect(merged.theme.cursorEffects).toEqual(cfg.theme.cursorEffects)

    // Backward compatibility: older exported theme without cursorEffects
    const legacy = structuredClone(exported) as unknown as Record<string, unknown>
    const legacyTheme = legacy.theme as Record<string, unknown>
    delete legacyTheme.cursorEffects
    const mergedLegacy = validateAndMergeThemePreset(legacy, structuredClone(DEFAULT_CONFIG))
    expect(mergedLegacy.theme.cursorEffects).toEqual(DEFAULT_CONFIG.theme.cursorEffects)

    // Clamps out-of-range / invalid values safely
    const malformed = structuredClone(exported) as unknown as { theme: { cursorEffects: Record<string, unknown> } }
    malformed.theme.cursorEffects = {
      enabled: true,
      effect: 'invalid-effect',
      colorMode: 'bad-color',
      layer: 'bad-layer',
      intensity: 9999,
      radius: -50,
      speed: Number.NaN,
      size: 12,
      clickBurst: true
    }
    const sanitized = validateAndMergeThemePreset(malformed, structuredClone(DEFAULT_CONFIG))
    expect(sanitized.theme.cursorEffects).toEqual({
      enabled: true,
      effect: DEFAULT_CONFIG.theme.cursorEffects.effect,
      colorMode: DEFAULT_CONFIG.theme.cursorEffects.colorMode,
      layer: DEFAULT_CONFIG.theme.cursorEffects.layer,
      intensity: 100,
      radius: 80,
      speed: DEFAULT_CONFIG.theme.cursorEffects.speed,
      size: 2.0,
      clickBurst: true
    })
  })

  it('interpolates angles across the +/-PI wrap-around via shortest arc', () => {
    const a = Math.PI - 0.1
    const b = -Math.PI + 0.1
    const mid = lerpAngle(a, b, 0.5)
    // Midpoint between +3.04 and -3.04 should be ~PI (not 0!)
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(0.05)
  })
})
