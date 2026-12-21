import type { DailyUsage, RetainedModel, RetainedRange } from "../src/types.ts"
import type { Stats, ToolTotals, ToolUsage } from "./api.ts"
import type { Tokens } from "./format.ts"

/** Pure sums of usage across servers. No host APIs, so it runs under bun test. */

const key = (model: { providerID: string; id: string; variant?: string }) =>
  `${model.providerID}/${model.id}/${model.variant ?? ""}`

export const emptyTokens = (): Tokens => ({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })

export function addTokens(a: Tokens, b: Tokens): Tokens {
  return {
    ...a,
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cache: { ...a.cache, read: a.cache.read + b.cache.read, write: a.cache.write + b.cache.write },
  }
}

const emptyTotals = (): ToolTotals => ({ calls: 0, succeeded: 0, failed: 0, unfinished: 0 })
const addTotals = (a: ToolTotals, b: ToolTotals): ToolTotals => ({
  calls: a.calls + b.calls,
  succeeded: a.succeeded + b.succeeded,
  failed: a.failed + b.failed,
  unfinished: a.unfinished + b.unfinished,
})

/** Models merged by provider/id/variant; the order of first appearance is kept. */
export function mergeModels<T extends { model: { providerID: string; id: string; variant?: string }; steps: number; cost: number; tokens: Tokens }>(
  lists: T[][],
): T[] {
  const merged = new Map<string, T>()
  for (const list of lists) {
    for (const m of list) {
      const k = key(m.model)
      const have = merged.get(k)
      merged.set(
        k,
        have ? { ...have, steps: have.steps + m.steps, cost: have.cost + m.cost, tokens: addTokens(have.tokens, m.tokens) } : m,
      )
    }
  }
  return [...merged.values()]
}

function mergeTools(list: Stats["tools"][]): Stats["tools"] {
  const present = list.filter((t) => t.mode !== "none") as Exclude<Stats["tools"], { mode: "none" }>[]
  if (present.length === 0) return { mode: "none" }
  const totals = present.reduce((n, t) => addTotals(n, t.totals), emptyTotals())
  if (present.some((t) => t.mode === "summary")) return { mode: "summary", totals }

  const usage = new Map<string, ToolUsage & { weighted: number; timed: number }>()
  for (const t of present) {
    if (t.mode !== "detail") continue
    for (const u of t.usage) {
      const have = usage.get(u.name) ?? { ...emptyTotals(), name: u.name, weighted: 0, timed: 0 }
      const sum = addTotals(have, u)
      usage.set(u.name, {
        ...sum,
        name: u.name,
        // Medians cannot be combined exactly; the call-weighted mean of the servers' medians stands in.
        weighted: have.weighted + (u.durationP50 ?? 0) * (u.durationP50 === undefined ? 0 : u.calls),
        timed: have.timed + (u.durationP50 === undefined ? 0 : u.calls),
      })
    }
  }
  return {
    mode: "detail",
    totals,
    usage: [...usage.values()].map(({ weighted, timed, ...u }) => (timed > 0 ? { ...u, durationP50: weighted / timed } : u)),
  }
}

const parseDay = (date: string) => {
  const [y, m, d] = date.split("-").map(Number)
  return Date.UTC(y!, m! - 1, d!)
}
const DAY = 24 * 60 * 60 * 1000
const fmt = (utc: number) => new Date(utc).toISOString().slice(0, 10)

/** Active days and the current streak of a merged activity list. A streak still counts when today has no usage yet. */
export function activityStats(activity: { date: string; steps: number }[], today: string) {
  const active = new Set(activity.filter((a) => a.steps > 0).map((a) => a.date))
  let cursor = parseDay(today)
  if (!active.has(fmt(cursor))) cursor -= DAY
  let streak = 0
  while (active.has(fmt(cursor))) {
    streak++
    cursor -= DAY
  }
  return { activeDays: active.size, streak }
}

const localDay = (time: number) => {
  const d = new Date(time)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Sums the stats of several servers for the same range. */
export function mergeStats(list: Stats[], now = Date.now()): Stats {
  if (list.length === 1) return list[0]!
  const activity = new Map<string, number>()
  for (const s of list) for (const a of s.activity) activity.set(a.date, (activity.get(a.date) ?? 0) + a.steps)
  const merged = [...activity.entries()].map(([date, steps]) => ({ date, steps })).sort((a, b) => a.date.localeCompare(b.date))
  const froms = list.map((s) => s.range.from).filter((n) => n > 0)
  return {
    range: { from: froms.length ? Math.min(...froms) : 0, to: Math.max(0, ...list.map((s) => s.range.to)) },
    sessions: list.reduce((n, s) => n + s.sessions, 0),
    subagents: list.reduce((n, s) => n + s.subagents, 0),
    prompts: list.reduce((n, s) => n + s.prompts, 0),
    steps: list.reduce((n, s) => n + s.steps, 0),
    tokens: list.reduce((n, s) => addTokens(n, s.tokens), emptyTokens()),
    cost: list.reduce((n, s) => n + s.cost, 0),
    tools: mergeTools(list.map((s) => s.tools)),
    ...activityStats(merged, localDay(now)),
    activity: merged,
    models: mergeModels(list.map((s) => s.models)),
  }
}

/** Sums deleted-session usage of several servers. */
export function mergeRetained(list: (RetainedRange | undefined)[]): RetainedRange | undefined {
  const present = list.filter((r): r is RetainedRange => !!r)
  if (present.length === 0) return undefined
  return {
    sessions: present.reduce((n, r) => n + r.sessions, 0),
    subagents: present.reduce((n, r) => n + r.subagents, 0),
    steps: present.reduce((n, r) => n + r.steps, 0),
    cost: present.reduce((n, r) => n + r.cost, 0),
    tokens: present.reduce((n, r) => addTokens(n, r.tokens), emptyTokens()),
    models: mergeModels<RetainedModel>(present.map((r) => r.models)),
  }
}

/** Sums per-bucket stats: `lists[server][bucket]` is undefined for buckets in the future. */
export function mergeBuckets(lists: (Stats | undefined)[][], now = Date.now()): (Stats | undefined)[] {
  const count = Math.max(0, ...lists.map((l) => l.length))
  return Array.from({ length: count }, (_, i) => {
    const present = lists.map((l) => l[i]).filter((s): s is Stats => !!s)
    return present.length ? mergeStats(present, now) : undefined
  })
}

/** Sums usage per local day, keyed by date, across servers. */
export function mergeDays(list: Record<string, DailyUsage>[]): Record<string, DailyUsage> {
  const out: Record<string, DailyUsage> = {}
  for (const days of list) {
    for (const [date, day] of Object.entries(days)) {
      out[date] = out[date] ? { date, models: mergeModels<RetainedModel>([out[date]!.models, day.models]) } : day
    }
  }
  return out
}

/** Union of price tables; a known price beats a null one. */
export function mergePrices<P>(list: Record<string, P | null>[]): Record<string, P | null> {
  const out: Record<string, P | null> = {}
  for (const prices of list) {
    for (const [k, price] of Object.entries(prices)) if (out[k] == null) out[k] = price
  }
  return out
}
