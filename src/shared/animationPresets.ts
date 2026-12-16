import type { AnimationConfig, AnimationPresetId } from './types/config'

export const ANIMATION_PRESETS: Record<
  Exclude<AnimationPresetId, 'custom'>,
  Omit<AnimationConfig, 'enabled' | 'preset'>
> = {
  soft: {
    tabTransition: 'blur-fade',
    tabDurationMs: 280,
    pulseMode: 'breathe',
    pulseSpeedSec: 3.0,
    pulseIntensity: 60,
    pulseWhenDisconnected: false,
    microInteractions: true,
    ambientOrbs: true,
    speedMultiplier: 1.15
  },
  dynamic: {
    tabTransition: 'slide',
    tabDurationMs: 220,
    pulseMode: 'ripple',
    pulseSpeedSec: 2.2,
    pulseIntensity: 75,
    pulseWhenDisconnected: false,
    microInteractions: true,
    ambientOrbs: true,
    speedMultiplier: 1.0
  },
  energetic: {
    tabTransition: 'zoom',
    tabDurationMs: 180,
    pulseMode: 'double-wave',
    pulseSpeedSec: 1.5,
    pulseIntensity: 95,
    pulseWhenDisconnected: true,
    microInteractions: true,
    ambientOrbs: true,
    speedMultiplier: 0.8
  },
  minimal: {
    tabTransition: 'fade',
    tabDurationMs: 140,
    pulseMode: 'off',
    pulseSpeedSec: 2.4,
    pulseIntensity: 40,
    pulseWhenDisconnected: false,
    microInteractions: false,
    ambientOrbs: false,
    speedMultiplier: 0.7
  }
}

export const DEFAULT_ANIMATION_CONFIG: AnimationConfig = {
  enabled: true,
  preset: 'dynamic',
  ...ANIMATION_PRESETS.dynamic
}
