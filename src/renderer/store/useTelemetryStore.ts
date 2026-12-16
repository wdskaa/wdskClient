import { create } from 'zustand'
import type { TrafficTick } from '../../shared/types/telemetry'

interface TelemetryState {
  latest: TrafficTick
  history: TrafficTick[]
  pushTick: (tick: TrafficTick) => void
  reset: () => void
}

const ZERO_TICK: TrafficTick = {
  upBps: 0,
  downBps: 0,
  sessionUpBytes: 0,
  sessionDownBytes: 0,
  pingMs: null,
  jitterMs: null,
  timestamp: 0
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  latest: ZERO_TICK,
  history: [],
  pushTick: (tick) =>
    set((s) => ({
      latest: tick,
      history: [...s.history.slice(-44), tick]
    })),
  reset: () => set({ latest: ZERO_TICK, history: [] })
}))
