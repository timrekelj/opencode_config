import { dateLong, dateShort, time as timeOfDay, weekdayShort } from "./fmt.ts"
import type {
  DailyResult,
  DailyUsage,
  LimitsResult,
  ModelKey,
  Price,
  PricesResult,
  RetainedRange,
  RetainedResult,
  SessionRange,
  SessionResult,
} from "../src/types.ts"
import type { Tokens } from "./format.ts"
import { mergeBuckets, mergeDays, mergePrices, mergeRetained, mergeStats } from "./merge.ts"

export const modelKey = (model: ModelKey) => `${model.providerID}/${model.id}`

/** The shape of `GET /api/experimental/session/stats`. */
export interface Stats {
  range: { from: number; to: number }
  sessions: number
  subagents: number
  prompts: number
  steps: number
  tokens: Tokens
  cost: number
  tools:
    | { mode: "none" }
    | { mode: "summary"; totals: ToolTotals }
    | { mode: "detail"; totals: ToolTotals; usage: ToolUsage[] }
  activeDays: number
  streak: number
  activity: { date: string; steps: number }[]
  models: { model: ModelRef; steps: number; tokens: Tokens; cost: number }[]
}

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface ToolTotals {
  calls: number
  succeeded: number
  failed: number
  unfinished: number
}

export interface ToolUsage extends ToolTotals {
  name: string
  durationP50?: number
}

/** What the loaders need from the host; built once from the window's services. */
export interface Api {
  /** GET a server path and return its JSON; throws with the server's message on failure. `server` is a `ServerInfo.key`; without one, the window's active server answers. */
  get(path: string, query?: Record<string, string | number | undefined>, server?: string): Promise<any>
  /** Calls a method of this plugin's server part, routed to `directory`'s location when given. Throws an error with `unavailable` set when the server has no such plugin. */
  rpc(method: string, input: object, directory?: string, server?: string): Promise<any>
  /** The directory of any recent session of the server: the RPC is answered per location. */
  anyDirectory(server?: string): Promise<string | undefined>
}

const RPC_ID = "usage-view"

/** A server that is up but does not run this plugin's server part (RpcError type `rpc.unavailable`). */
export const isUnavailable = (error: unknown) => (error as { unavailable?: boolean } | undefined)?.unavailable === true

/** Whether a failed RPC response says the plugin is not there; the error type may sit in the body or only in its text. */
function rpcUnavailable(res: ServerResponse): boolean {
  const body = res.json as { type?: unknown; data?: { type?: unknown }; error?: { type?: unknown } } | undefined
  const type = body?.type ?? body?.data?.type ?? body?.error?.type
  return type === "rpc.unavailable" || (typeof res.text === "string" && res.text.includes("rpc.unavailable"))
}

export function createApi(server: ServerService, sessions: SessionsService): Api {
  const fail = (res: ServerResponse, unavailable = false): never => {
    const body = res.json as { message?: unknown; data?: { message?: unknown } } | undefined
    const message =
      typeof body?.data?.message === "string"
        ? body.data.message
        : typeof body?.message === "string"
          ? body.message
          : res.error || res.text || `Request failed (${res.status})`
    throw Object.assign(new Error(message), unavailable ? { unavailable: true } : {})
  }
  const options = (directory?: string, key?: string): ServerRequestOptions | undefined =>
    directory || key ? { ...(directory ? { directory } : {}), ...(key ? { server: key } : {}) } : undefined
  return {
    async get(path, query, key) {
      const params = Object.entries(query ?? {})
        .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
        .map(([name, value]) => `${name}=${server.EncodeUri(String(value))}`)
      const res = await server.RequestAsync("GET", params.length ? `${path}?${params.join("&")}` : path, undefined, options(undefined, key))
      return res.ok ? res.json : fail(res)
    },
    async rpc(method, input, directory, key) {
      const res = await server.RpcAsync(RPC_ID, method, input, options(directory, key))
      if (!res.ok) return fail(res, rpcUnavailable(res))
      const json = res.json as any
      return json && typeof json === "object" && "output" in json ? json.output : json
    },
    async anyDirectory(key) {
      const known = (key ? sessions.List({ server: key }) : sessions.List())[0]?.directory
      if (known) return known
      try {
        const recent = await this.get("/api/session", { limit: 1, order: "desc" }, key)
        return recent?.data?.[0]?.location?.directory as string | undefined
      } catch {
        return undefined
      }
    },
  }
}

const toMs = (value: unknown, fallback: number) => {
  const n = typeof value === "string" ? Date.parse(value) : Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

export type RangeId = "today" | "7d" | "30d" | "all"
export type Scope = "session" | "project" | "all"

export const RANGES: { value: RangeId; label: string; short: string }[] = [
  { value: "today", label: "Today", short: "Today" },
  { value: "7d", label: "7 days", short: "7d" },
  { value: "30d", label: "30 days", short: "30d" },
  { value: "all", label: "All time", short: "All" },
]

export interface Bucket {
  from: number
  to: number
  /** Full label for tooltips. */
  label: string
  /** Axis label. */
  short: string
  /** Undefined for buckets in the future. */
  stats?: Stats
}

export interface UsageData {
  range: RangeId
  from: number | undefined
  to: number
  totals: Stats
  buckets: Bucket[]
  prices: Record<string, Price | null>
  pricesError?: string
  /** Usage of deleted sessions included in the totals, if any. */
  retained?: RetainedRange
  retainedError?: string
  /** With several machines summed: what each contributed. */
  machines?: { machine: Machine; totals: Stats }[]
  /** Machines left out, and why. */
  skipped: Skipped[]
  /** Machines that answered with less than the full data. */
  notes: string[]
}

/** A server to load: `key` is its `ServerInfo.key`, undefined for the window's active server. */
export interface Machine {
  key?: string
  name: string
  /** Why it cannot be asked now (not ready); it is skipped without a request. */
  unavailable?: string
}

export interface Skipped {
  name: string
  reason: string
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** The heatmap shows up to 53 weeks; a spare week covers the Sunday alignment of the first column. */
const ACTIVITY_DAYS = 54 * 7

/** Left undefined: the plugin runtime has no reliable Intl, and the server then falls back to its own local zone. */
export const timezone = (): string | undefined => undefined

export const startOfDay = (time: number) => {
  const d = new Date(time)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}
export const addDays = (time: number, days: number) => {
  const d = new Date(time)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours()).getTime()
}

type DayStyle = "weekday" | "day" | "date" | "dateLong" | "full"
const fmtDay = (stamp: number, style: DayStyle) => {
  const d = new Date(stamp)
  if (style === "weekday") return weekdayShort(d)
  if (style === "day") return String(d.getDate())
  if (style === "date") return dateShort(d)
  if (style === "dateLong") return dateLong(d)
  return `${weekdayShort(d)}, ${dateShort(d)}`
}
const fmtHour = (stamp: number) => timeOfDay(new Date(stamp))

function rangeStart(range: RangeId, now = Date.now()): number | undefined {
  const today = startOfDay(now)
  if (range === "today") return today
  if (range === "7d") return addDays(today, -6)
  if (range === "30d") return addDays(today, -29)
  return undefined
}

function makeBuckets(range: RangeId, now: number, earliest: number): Omit<Bucket, "stats">[] {
  const today = startOfDay(now)
  if (range === "today") {
    const d = new Date(today)
    return Array.from({ length: 24 }, (_, h) => {
      const from = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime()
      const to = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1).getTime()
      return { from, to, label: `${fmtHour(from)} – ${fmtHour(to)}`, short: String(h) }
    })
  }
  const daily = (start: number, count: number, short: DayStyle) =>
    Array.from({ length: count }, (_, i) => {
      const from = addDays(start, i)
      return {
        from,
        to: addDays(start, i + 1),
        label: fmtDay(from, "full"),
        short: fmtDay(from, short),
      }
    })
  if (range === "7d") return daily(addDays(today, -6), 7, "weekday")
  if (range === "30d") return daily(addDays(today, -29), 30, "day")

  const start = startOfDay(Math.min(earliest, now))
  const days = Math.max(1, Math.round((today - start) / DAY) + 1)
  if (days <= 31) return daily(start, days, "date")
  // Roughly 12 buckets of whole weeks, ending today.
  const size = 7 * Math.ceil(days / 7 / 12)
  const count = Math.ceil(days / size)
  const first = addDays(today, 1 - count * size)
  return Array.from({ length: count }, (_, i) => {
    const from = addDays(first, i * size)
    const to = addDays(first, (i + 1) * size)
    const last = addDays(to, -1)
    return {
      from,
      to,
      label: `${fmtDay(from, "dateLong")} – ${fmtDay(last, "dateLong")}`,
      short: fmtDay(from, "date"),
    }
  })
}

export function errorMessage(error: unknown): string {
  if (!error) return "Unknown error"
  if (typeof error === "string") return error
  const value = error as { message?: unknown; data?: { message?: unknown } }
  if (typeof value.data?.message === "string") return value.data.message
  if (typeof value.message === "string") return value.message
  return String(error)
}

/** Adds the usage of deleted sessions to OpenCode's stats for the same range. */
function addRetained(stats: Stats, extra: RetainedRange | undefined): Stats {
  if (!extra || extra.steps === 0) return stats
  const add = <T extends Tokens>(a: T, b: Tokens): T => ({
    ...a,
    input: a.input + b.input,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
    cache: { ...a.cache, read: a.cache.read + b.cache.read, write: a.cache.write + b.cache.write },
  })
  const models = [...stats.models]
  for (const r of extra.models) {
    const index = models.findIndex((m) => modelKey(m.model) === modelKey(r.model))
    if (index === -1) {
      models.push({ model: r.model, steps: r.steps, cost: r.cost, tokens: r.tokens })
      continue
    }
    const m = models[index]!
    models[index] = { ...m, steps: m.steps + r.steps, cost: m.cost + r.cost, tokens: add(m.tokens, r.tokens) }
  }
  return {
    ...stats,
    sessions: stats.sessions + extra.sessions,
    subagents: stats.subagents + extra.subagents,
    steps: stats.steps + extra.steps,
    cost: stats.cost + extra.cost,
    tokens: add(stats.tokens, extra.tokens),
    models,
  }
}

/** The server's per-session aggregate in the shape of `session.stats`. */
const toStats = (r: SessionRange): Stats =>
  ({
    range: r.range,
    sessions: r.sessions,
    subagents: r.subagents,
    prompts: r.prompts,
    steps: r.steps,
    tokens: r.tokens,
    cost: r.cost,
    tools: r.tools ? { mode: "detail" as const, ...r.tools } : { mode: "none" as const },
    activeDays: r.activeDays,
    streak: r.streak,
    activity: r.activity,
    models: r.models,
  })

export interface ActivityData {
  from: number
  to: number
  /** Days with usage, keyed by local `YYYY-MM-DD`. */
  days: Record<string, DailyUsage>
  prices: Record<string, Price | null>
  pricesError?: string
}

/** The directory that routes an RPC to `machine`: the session's own, or any recent one of that machine. */
const directoryFor = (api: Api, machine: Machine, input: { directory?: string; directoryServer?: string }) =>
  input.directory && input.directoryServer === machine.key ? input.directory : api.anyDirectory(machine.key)

const reason = (error: unknown) => errorMessage(error)

/** Usage per day over the past year, for the heatmap. Independent of the selected range. Machines that fail are left out. */
export async function loadActivity(
  api: Api,
  input: { project?: string; session?: string; directory?: string; directoryServer?: string; machines?: Machine[] },
): Promise<ActivityData> {
  const now = Date.now()
  const from = addDays(startOfDay(now), 1 - ACTIVITY_DAYS)
  const machines = (input.machines?.length ? input.machines : [{ name: "this server" }]).filter((m) => !m.unavailable)

  const one = async (machine: Machine) => {
    const directory = await directoryFor(api, machine, input)
    const result = (await api.rpc(
      "daily",
      { from, to: now, project: input.project, session: input.session, timezone: timezone() },
      directory,
      machine.key,
    )) as DailyResult
    const days: Record<string, DailyUsage> = {}
    const models = new Map<string, ModelKey>()
    for (const day of result.days) {
      days[day.date] = day
      for (const m of day.models) models.set(modelKey(m.model), { providerID: m.model.providerID, id: m.model.id })
    }
    let prices: Record<string, Price | null> = {}
    let pricesError: string | undefined
    if (models.size > 0) {
      try {
        prices = ((await api.rpc("prices", { models: [...models.values()] }, directory, machine.key)) as PricesResult).prices
      } catch (error) {
        pricesError = errorMessage(error)
      }
    }
    return { days, prices, pricesError }
  }

  const settled = await Promise.allSettled(machines.map(one))
  const ok = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
  if (ok.length === 0) {
    if (machines.length === 0) throw new Error("No server is ready")
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected")
    throw failed ? failed.reason : new Error("No server answered")
  }
  return {
    from,
    to: now,
    days: mergeDays(ok.map((r) => r.days)),
    prices: mergePrices(ok.map((r) => r.prices)),
    pricesError: ok.find((r) => r.pricesError)?.pricesError,
  }
}

/** Subscription limits from the providers (Claude Code, Codex, OpenCode Go), not from local history. */
export async function loadLimits(api: Api, input: { refresh?: boolean; directory?: string }): Promise<LimitsResult> {
  const directory = input.directory ?? (await api.anyDirectory())
  return api.rpc("limits", { refresh: input.refresh === true }, directory)
}

/** Spends a banked Codex reset and returns the refreshed limits. It refreshes the Codex windows and cannot be undone. */
export async function redeemReset(
  api: Api,
  input: { provider: "codex"; creditId: string; directory?: string },
): Promise<LimitsResult> {
  const directory = input.directory ?? (await api.anyDirectory())
  return api.rpc("redeemReset", { provider: input.provider, creditId: input.creditId }, directory)
}

const normalize = (stats: Stats, now: number): Stats => ({
  ...stats,
  range: { from: toMs(stats.range?.from, 0), to: toMs(stats.range?.to, now) },
})

interface Loaded {
  totals: Stats
  earliest: number
  retained?: RetainedRange
  retainedError?: string
  /** Set when the server has no usage-view server part. */
  noRpc: boolean
  /** Loads the buckets and prices once the layout is known. */
  finish(shells: Omit<Bucket, "stats">[]): Promise<{
    buckets: (Stats | undefined)[]
    prices: Record<string, Price | null>
    pricesError?: string
  }>
}

type UsageInput = { range: RangeId; project?: string; session?: string; directory?: string; directoryServer?: string }

/** One server's usage: the totals now, and a `finish` for the buckets, which may need the earliest usage of all servers. */
async function loadServer(api: Api, input: UsageInput, machine: Machine, now: number): Promise<Loaded> {
  const from = rangeStart(input.range, now)
  const tz = timezone()
  const base = { project: input.project, timezone: tz }
  const stats = async (query: { from?: number; to: number; tools: "none" | "detail" }): Promise<Stats> =>
    normalize((await api.get("/api/experimental/session/stats", { ...base, ...query }, machine.key)).data, now)

  // The RPC is answered per location; without a session, borrow the directory of any recent one.
  const directory = await directoryFor(api, machine, input)
  let noRpc = false
  const rpc = (method: string, body: object) => api.rpc(method, body, directory, machine.key)

  // A session and its subagents come from the server part alone: OpenCode's stats cannot filter by session.
  const sessionRanges = async (ranges: { from?: number; to: number }[], tools: boolean): Promise<SessionResult> => {
    try {
      return await rpc("session", { sessionID: input.session, ranges, timezone: tz, tools })
    } catch (error) {
      if (isUnavailable(error)) throw new Error("session usage needs the usage-view server plugin, which is not available on this server")
      throw error
    }
  }

  // Deleted sessions are optional extra data: a failure here must not break the view.
  let retainedError: string | undefined
  const retained = async (ranges: { from?: number; to: number }[]) => {
    if (noRpc) return undefined
    try {
      return (await rpc("retained", { ranges, project: input.project })) as RetainedResult
    } catch (error) {
      if (isUnavailable(error)) noRpc = true
      else retainedError = errorMessage(error)
      return undefined
    }
  }

  // Subagents filed under another project than their root session are missing from the stats; add them back.
  const addExtra = (stats: Stats, result: RetainedResult | undefined, index: number) =>
    addRetained(addRetained(stats, result?.ranges[index]), result?.adopted?.[index])

  const loadBuckets = (shells: Omit<Bucket, "stats">[], withRetained: boolean) =>
    Promise.all([
      Promise.all(
        shells.map((bucket) =>
          bucket.from > now ? undefined : stats({ from: bucket.from, to: Math.min(bucket.to, now), tools: "none" }),
        ),
      ),
      withRetained ? retained(shells.map((bucket) => ({ from: bucket.from, to: Math.min(bucket.to, now) }))) : undefined,
    ])

  const prices = async (list: (Stats | undefined)[], totals: Stats) => {
    const models = new Map<string, ModelKey>()
    const addModel = (m: { providerID: string; id: string } | undefined) => {
      if (m) models.set(modelKey(m), { providerID: m.providerID, id: m.id })
    }
    totals.models.forEach((m) => addModel(m.model))
    list.forEach((b) => b?.models.forEach((m) => addModel(m.model)))
    if (models.size === 0 || noRpc) return { prices: {} as Record<string, Price | null> }
    try {
      return { prices: ((await rpc("prices", { models: [...models.values()] })) as PricesResult).prices }
    } catch (error) {
      if (isUnavailable(error)) {
        noRpc = true
        return { prices: {} as Record<string, Price | null> }
      }
      return { prices: {} as Record<string, Price | null>, pricesError: errorMessage(error) }
    }
  }

  if (input.session) {
    const bucketRanges = (shells: Omit<Bucket, "stats">[]) =>
      shells.filter((bucket) => bucket.from <= now).map((bucket) => ({ from: bucket.from, to: Math.min(bucket.to, now) }))
    const fill = (shells: Omit<Bucket, "stats">[], ranges: SessionRange[]) => {
      let next = 0
      return shells.map((bucket) => (bucket.from > now ? undefined : toStats(ranges[next++]!)))
    }
    let totals: Stats
    let earliest = now
    let known: (Stats | undefined)[] | undefined
    if (input.range === "all") {
      // The first call gives the earliest message, which lays out the buckets of the second.
      const first = await sessionRanges([{ to: now }], true)
      totals = toStats(first.ranges[0]!)
      earliest = first.earliest ?? now
    } else {
      const shells = makeBuckets(input.range, now, now)
      const result = await sessionRanges([{ from, to: now }, ...bucketRanges(shells)], true)
      totals = toStats(result.ranges[0]!)
      known = fill(shells, result.ranges.slice(1).map((r) => ({ ...r, tools: undefined })))
    }
    return {
      totals,
      earliest,
      noRpc,
      finish: async (shells) => {
        const buckets = known ?? fill(shells, (await sessionRanges(bucketRanges(shells), false)).ranges)
        return { buckets, ...(await prices(buckets, totals)) }
      },
    }
  }

  // Only "all" needs the earliest usage to lay out its buckets; the other ranges load them alongside the totals.
  const knownShells = input.range === "all" ? undefined : makeBuckets(input.range, now, now)
  const [liveTotals, retainedTotal, knownBuckets] = await Promise.all([
    stats({ from, to: now, tools: "detail" }),
    retained([{ from, to: now }]),
    knownShells && loadBuckets(knownShells, true),
  ])
  const totals = addExtra(liveTotals, retainedTotal, 0)
  const retainedRange = retainedTotal?.ranges[0]
  return {
    totals,
    earliest: Math.min(liveTotals.range.from || now, retainedTotal?.earliest ?? now),
    retained: retainedRange && retainedRange.steps > 0 ? retainedRange : undefined,
    get retainedError() {
      return retainedError
    },
    get noRpc() {
      return noRpc
    },
    finish: async (shells) => {
      const [bucketStats, retainedBuckets] = knownBuckets ?? (await loadBuckets(shells, retainedTotal?.earliest !== undefined))
      const buckets = shells.map((bucket, index) => {
        const bucketTotals = bucketStats[index]
        return bucketTotals ? addExtra(bucketTotals, retainedBuckets, index) : undefined
      })
      return { buckets, ...(await prices(buckets, totals)) }
    },
  } as Loaded
}

/**
 * Usage of one machine or the sum of several. Machines that fail are skipped and reported in `skipped`; the load
 * fails only when none answers.
 */
export async function loadUsage(api: Api, input: UsageInput & { machines?: Machine[] }): Promise<UsageData> {
  const now = Date.now()
  const from = rangeStart(input.range, now)
  const listed: Machine[] = input.machines?.length ? input.machines : [{ name: "this server" }]
  const machines = listed.filter((machine) => !machine.unavailable)
  const skipped: Skipped[] = listed.filter((m) => m.unavailable).map((m) => ({ name: m.name, reason: m.unavailable! }))

  const started = await Promise.allSettled(machines.map((machine) => loadServer(api, input, machine, now)))
  let ok: { machine: Machine; loaded: Loaded }[] = []
  started.forEach((result, i) => {
    if (result.status === "fulfilled") ok.push({ machine: machines[i]!, loaded: result.value })
    else skipped.push({ name: machines[i]!.name, reason: reason(result.reason) })
  })
  const failAll = () => {
    throw new Error(listed.length === 1 ? skipped[0]!.reason : skipped.map((s) => `${s.name}: ${s.reason}`).join("; "))
  }
  if (ok.length === 0) failAll()

  // Every server's buckets share one layout, from the earliest usage of any of them.
  const earliest = Math.min(...ok.map((s) => s.loaded.earliest))
  const shells = makeBuckets(input.range, now, earliest)
  const finished = await Promise.allSettled(ok.map((s) => s.loaded.finish(shells)))
  const parts: { machine: Machine; loaded: Loaded; done: Awaited<ReturnType<Loaded["finish"]>> }[] = []
  finished.forEach((result, i) => {
    const s = ok[i]!
    if (result.status === "fulfilled") parts.push({ ...s, done: result.value })
    else skipped.push({ name: s.machine.name, reason: reason(result.reason) })
  })
  ok = parts
  if (parts.length === 0) failAll()

  const totals = mergeStats(parts.map((p) => p.loaded.totals), now)
  const buckets = mergeBuckets(parts.map((p) => p.done.buckets), now)
  const retained = mergeRetained(parts.map((p) => p.loaded.retained))
  return {
    range: input.range,
    from,
    to: now,
    totals,
    buckets: shells.map((shell, i) => (buckets[i] ? { ...shell, stats: buckets[i] } : shell)),
    prices: mergePrices(parts.map((p) => p.done.prices)),
    pricesError: parts.find((p) => p.done.pricesError)?.done.pricesError,
    retained: retained && retained.steps > 0 ? retained : undefined,
    retainedError: parts.find((p) => p.loaded.retainedError)?.loaded.retainedError,
    machines: parts.length > 1 ? parts.map((p) => ({ machine: p.machine, totals: p.loaded.totals })) : undefined,
    skipped,
    notes: parts
      .filter((p) => p.loaded.noRpc)
      .map(
        (p) =>
          `${p.machine.name}: the usage-view server plugin is not available, so deleted-session data${
            input.session ? "" : " and session scope"
          } are missing for it`,
      ),
  }
}
