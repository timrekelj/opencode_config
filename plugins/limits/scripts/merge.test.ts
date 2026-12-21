import { describe, expect, test } from "bun:test"
import { loadUsage, type Api, type Stats } from "../gui/api.ts"
import { activityStats, mergeBuckets, mergeDays, mergePrices, mergeRetained, mergeStats } from "../gui/merge.ts"

const tokens = (input: number, output = 0, read = 0, write = 0, reasoning = 0) => ({
  input,
  output,
  reasoning,
  cache: { read, write },
})

const stats = (extra: Partial<Stats> = {}): Stats => ({
  range: { from: 100, to: 200 },
  sessions: 0,
  subagents: 0,
  prompts: 0,
  steps: 0,
  tokens: tokens(0),
  cost: 0,
  tools: { mode: "none" },
  activeDays: 0,
  streak: 0,
  activity: [],
  models: [],
  ...extra,
})

const NOW = new Date(2026, 5, 10, 12).getTime()

describe("mergeStats", () => {
  const a = stats({
    range: { from: 100, to: 200 },
    sessions: 2,
    subagents: 1,
    prompts: 5,
    steps: 10,
    tokens: tokens(100, 50, 20, 10, 5),
    cost: 1.5,
    tools: {
      mode: "detail",
      totals: { calls: 4, succeeded: 3, failed: 1, unfinished: 0 },
      usage: [
        { name: "bash", calls: 3, succeeded: 2, failed: 1, unfinished: 0, durationP50: 100 },
        { name: "read", calls: 1, succeeded: 1, failed: 0, unfinished: 0 },
      ],
    },
    activity: [
      { date: "2026-06-09", steps: 4 },
      { date: "2026-06-10", steps: 6 },
    ],
    models: [{ model: { providerID: "anthropic", id: "opus" }, steps: 10, tokens: tokens(100, 50, 20, 10, 5), cost: 1.5 }],
  })
  const b = stats({
    range: { from: 50, to: 300 },
    sessions: 1,
    subagents: 0,
    prompts: 2,
    steps: 3,
    tokens: tokens(10, 5, 2, 1, 1),
    cost: 0.25,
    tools: {
      mode: "detail",
      totals: { calls: 2, succeeded: 2, failed: 0, unfinished: 0 },
      usage: [{ name: "bash", calls: 1, succeeded: 1, failed: 0, unfinished: 0, durationP50: 300 }],
    },
    activity: [
      { date: "2026-06-08", steps: 1 },
      { date: "2026-06-10", steps: 2 },
    ],
    models: [
      { model: { providerID: "anthropic", id: "opus" }, steps: 2, tokens: tokens(8, 4, 2, 1, 1), cost: 0.2 },
      { model: { providerID: "anthropic", id: "opus", variant: "high" }, steps: 1, tokens: tokens(2, 1), cost: 0.05 },
    ],
  })

  const merged = mergeStats([a, b], NOW)

  test("sums counts, tokens and cost", () => {
    expect(merged.sessions).toBe(3)
    expect(merged.subagents).toBe(1)
    expect(merged.prompts).toBe(7)
    expect(merged.steps).toBe(13)
    expect(merged.cost).toBeCloseTo(1.75)
    expect(merged.tokens).toEqual(tokens(110, 55, 22, 11, 6))
    expect(merged.range).toEqual({ from: 50, to: 300 })
  })

  test("merges tools by name", () => {
    if (merged.tools.mode !== "detail") throw new Error("expected detail")
    expect(merged.tools.totals).toEqual({ calls: 6, succeeded: 5, failed: 1, unfinished: 0 })
    const bash = merged.tools.usage.find((u) => u.name === "bash")!
    expect(bash).toMatchObject({ calls: 4, succeeded: 3, failed: 1 })
    expect(bash.durationP50).toBe(150)
    expect(merged.tools.usage.find((u) => u.name === "read")!.durationP50).toBeUndefined()
    expect(merged.tools.usage).toHaveLength(2)
  })

  test("merges models by provider/id/variant", () => {
    expect(merged.models).toHaveLength(2)
    const base = merged.models.find((m) => !m.model.variant)!
    expect(base.steps).toBe(12)
    expect(base.cost).toBeCloseTo(1.7)
    expect(base.tokens).toEqual(tokens(108, 54, 22, 11, 6))
  })

  test("merges activity by date and recomputes active days and streak", () => {
    expect(merged.activity).toEqual([
      { date: "2026-06-08", steps: 1 },
      { date: "2026-06-09", steps: 4 },
      { date: "2026-06-10", steps: 8 },
    ])
    expect(merged.activeDays).toBe(3)
    expect(merged.streak).toBe(3)
  })

  test("tool modes: none is ignored, summary wins over detail", () => {
    expect(mergeStats([stats(), stats()], NOW).tools).toEqual({ mode: "none" })
    const summary = stats({ tools: { mode: "summary", totals: { calls: 1, succeeded: 1, failed: 0, unfinished: 0 } } })
    expect(mergeStats([summary, a], NOW).tools).toMatchObject({ mode: "summary", totals: { calls: 5 } })
    expect(mergeStats([stats(), a], NOW).tools).toMatchObject({ mode: "detail" })
  })

  test("one list returns it untouched", () => {
    expect(mergeStats([a], NOW)).toBe(a)
  })
})

describe("activityStats", () => {
  const days = (...dates: string[]) => dates.map((date) => ({ date, steps: 1 }))
  test("a streak survives a quiet today", () => {
    expect(activityStats(days("2026-06-08", "2026-06-09"), "2026-06-10")).toEqual({ activeDays: 2, streak: 2 })
  })
  test("a gap ends the streak", () => {
    expect(activityStats(days("2026-06-05", "2026-06-09", "2026-06-10"), "2026-06-10")).toEqual({ activeDays: 3, streak: 2 })
    expect(activityStats(days("2026-06-05"), "2026-06-10")).toEqual({ activeDays: 1, streak: 0 })
  })
  test("zero-step days are not active and month borders work", () => {
    expect(activityStats([{ date: "2026-05-31", steps: 2 }, { date: "2026-06-01", steps: 0 }], "2026-06-01")).toEqual({ activeDays: 1, streak: 1 })
    expect(activityStats(days("2026-05-31", "2026-06-01"), "2026-06-01")).toEqual({ activeDays: 2, streak: 2 })
  })
})

describe("buckets, retained, days, prices", () => {
  test("buckets are summed per index; future buckets stay empty", () => {
    const x = stats({ steps: 1, cost: 1 })
    const y = stats({ steps: 2, cost: 2 })
    const merged = mergeBuckets([[x, y, undefined], [x, undefined, undefined]], NOW)
    expect(merged.map((m) => m?.steps)).toEqual([2, 2, undefined])
    expect(merged[0]!.cost).toBe(2)
  })

  test("retained ranges sum, models merge", () => {
    const r = (steps: number) => ({
      sessions: 1,
      subagents: 0,
      steps,
      cost: steps,
      tokens: tokens(steps),
      models: [{ model: { providerID: "p", id: "m" }, steps, cost: steps, tokens: tokens(steps) }],
    })
    expect(mergeRetained([undefined, undefined])).toBeUndefined()
    const merged = mergeRetained([r(2), undefined, r(3)])!
    expect(merged.sessions).toBe(2)
    expect(merged.steps).toBe(5)
    expect(merged.tokens.input).toBe(5)
    expect(merged.models).toHaveLength(1)
    expect(merged.models[0]!.steps).toBe(5)
  })

  test("days merge per date", () => {
    const model = { providerID: "p", id: "m" }
    const day = (date: string, steps: number) => ({ date, models: [{ model, steps, cost: 0, tokens: tokens(steps) }] })
    const merged = mergeDays([{ "2026-06-01": day("2026-06-01", 1) }, { "2026-06-01": day("2026-06-01", 2), "2026-06-02": day("2026-06-02", 4) }])
    expect(Object.keys(merged)).toEqual(["2026-06-01", "2026-06-02"])
    expect(merged["2026-06-01"]!.models[0]!.steps).toBe(3)
  })

  test("a known price beats a missing one", () => {
    expect(mergePrices<number>([{ a: null, b: 1 }, { a: 2, b: null }])).toEqual({ a: 2, b: 1 })
  })
})

/* loadUsage with fake servers ---------------------------------------------------------------------------------------*/

const wire = (steps: number) => ({
  data: {
    range: { from: 1000, to: NOW },
    sessions: 1,
    subagents: 0,
    prompts: 1,
    steps,
    tokens: tokens(steps * 10),
    cost: steps,
    tools: { mode: "none" },
    activeDays: 1,
    streak: 1,
    activity: [{ date: "2026-06-10", steps }],
    models: [{ model: { providerID: "p", id: "m" }, steps, tokens: tokens(steps * 10), cost: steps }],
  },
})

function fakeApi(servers: Record<string, { steps?: number; offline?: boolean; noRpc?: boolean }>): Api {
  const server = (key?: string) => {
    const s = servers[key ?? "local"]
    if (!s || s.offline) throw new Error("connect ECONNREFUSED")
    return s
  }
  return {
    async get(_path, _query, key) {
      return wire(server(key).steps ?? 0)
    },
    async rpc(method, _input, _directory, key) {
      const s = server(key)
      if (s.noRpc) throw Object.assign(new Error("no plugin"), { unavailable: true })
      if (method === "retained") return { ranges: [{ sessions: 1, subagents: 0, steps: 1, cost: 1, tokens: tokens(10), models: [] }], earliest: 1000 }
      if (method === "prices") return { fetchedAt: 0, prices: {} }
      throw new Error(`unexpected ${method}`)
    },
    async anyDirectory() {
      return "/repo"
    },
  }
}

describe("loadUsage across machines", () => {
  const machines = [{ key: "local", name: "This Mac" }, { key: "omarchy", name: "omarchy" }]

  test("sums the machines and reports the split", async () => {
    const data = await loadUsage(fakeApi({ local: { steps: 3 }, omarchy: { steps: 4 } }), { range: "7d", machines })
    // stats plus one retained step per machine
    expect(data.totals.steps).toBe(9)
    expect(data.totals.sessions).toBe(4)
    expect(data.totals.cost).toBe(9)
    expect(data.machines?.map((m) => m.machine.name)).toEqual(["This Mac", "omarchy"])
    expect(data.skipped).toEqual([])
    expect(data.retained?.steps).toBe(2)
    expect(data.buckets).toHaveLength(7)
    expect(data.buckets[0]!.stats!.steps).toBe(9)
  })

  test("an offline machine is skipped with its reason", async () => {
    const data = await loadUsage(fakeApi({ local: { steps: 3 }, omarchy: { offline: true } }), { range: "7d", machines })
    expect(data.totals.steps).toBe(4)
    expect(data.skipped).toEqual([{ name: "omarchy", reason: "connect ECONNREFUSED" }])
    expect(data.machines).toBeUndefined()
  })

  test("a machine without the server plugin still counts and is noted", async () => {
    const data = await loadUsage(fakeApi({ local: { steps: 3 }, omarchy: { steps: 4, noRpc: true } }), { range: "7d", machines })
    expect(data.totals.steps).toBe(8)
    expect(data.skipped).toEqual([])
    expect(data.retainedError).toBeUndefined()
    expect(data.pricesError).toBeUndefined()
    expect(data.notes).toHaveLength(1)
    expect(data.notes[0]).toContain("omarchy")
    expect(data.notes[0]).toContain("session scope")
  })

  test("all machines failing fails the load; unavailable ones are skipped without a request", async () => {
    await expect(loadUsage(fakeApi({}), { range: "7d", machines })).rejects.toThrow("This Mac: connect ECONNREFUSED; omarchy")
    const data = await loadUsage(fakeApi({ local: { steps: 3 } }), {
      range: "7d",
      machines: [machines[0]!, { key: "omarchy", name: "omarchy", unavailable: "not responding" }],
    })
    expect(data.skipped).toEqual([{ name: "omarchy", reason: "not responding" }])
  })

  test("session scope on a server without the plugin is skipped with a reason", async () => {
    await expect(
      loadUsage(fakeApi({ omarchy: { noRpc: true } }), { range: "7d", session: "ses_1", machines: [machines[1]!] }),
    ).rejects.toThrow("usage-view server plugin")
  })
})
