import type { LimitsResult } from "../src/types.ts"
import { percent, until } from "./format.ts"

/** The Anthropic usage endpoint is rate limited per token: check every few minutes, not more. */
export const CHECK_MS = 5 * 60 * 1000
export const FIRST_CHECK_MS = 20 * 1000
const DEFAULT_THRESHOLDS = [80, 95]

export interface Alert {
  /** One key per window, threshold and reset, so each crossing warns once. */
  key: string
  title: string
  description: string
  danger: boolean
}

export function parseThresholds(value: unknown): number[] {
  if (value === false) return []
  const list = Array.isArray(value) ? value : typeof value === "number" ? [value] : DEFAULT_THRESHOLDS
  return [...new Set(list.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 100))].sort((a, b) => a - b)
}

/** The windows at or past a threshold, each with only the highest threshold it crossed. */
export function alertsFor(result: LimitsResult, thresholds: number[]): Alert[] {
  const alerts: Alert[] = []
  const highest = thresholds.at(-1)
  for (const provider of result.providers) {
    if (provider.error) continue
    for (const window of provider.windows) {
      const crossed = thresholds.filter((t) => window.usedPercent >= t).at(-1)
      if (crossed === undefined) continue
      const left = percent(Math.max(0, 1 - window.usedPercent / 100))
      alerts.push({
        key: `${provider.id}:${window.id}:${window.resetsAt ?? "none"}:${crossed}`,
        title: `${provider.label}: ${Math.round(window.usedPercent)}% of ${window.label} used`,
        description: window.resetsAt ? `${left} left, resets ${until(window.resetsAt)}.` : `${left} left.`,
        danger: crossed === highest || window.usedPercent >= 100,
      })
    }
  }
  return alerts
}

