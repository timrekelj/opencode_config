import ui from "@opencode/ui"
import { dateLong, monthShort, weekdayShort } from "./fmt.ts"
import type { Price } from "../src/types.ts"
import {
  addDays,
  loadActivity,
  loadUsage,
  modelKey,
  RANGES,
  startOfDay,
  type ActivityData,
  type Machine,
  type RangeId,
  type Scope,
  type UsageData,
} from "./api.ts"
import {
  box,
  empty,
  ensure,
  failure,
  FAINT,
  loader,
  MUTED,
  none,
  notice,
  reload,
  section,
  segmented,
  table,
  type Column,
  type Env,
  type Metric,
  type Target,
} from "./common.ts"
import {
  cacheSavings,
  costParts,
  dollars,
  duration,
  emptyParts,
  estimate,
  exact,
  percent,
  tokens,
  totalTokens,
  type CostParts,
  type Tokens,
} from "./format.ts"
import { createLimitsView } from "./limits.ts"

const TOOL_LIMIT = 12
const CHART_H = 150
/** Below this pane width the tables drop their secondary columns, as the old panel did. */
const NARROW = 520
/** The settings page does not report its width; the heatmap lays out for this. */
const PAGE_WIDTH = 760

interface Costed {
  est: number
  parts: CostParts
  savings: number
  partial: boolean
  unknown: boolean
}

function costOf(models: { model: { providerID: string; id: string }; tokens: Tokens }[], prices: Record<string, Price | null>): Costed {
  let est = 0
  let savings = 0
  const parts = emptyParts()
  let priced = 0
  let unpriced = 0
  for (const m of models) {
    const price = prices[modelKey(m.model)]
    const split = costParts(m.tokens, price)
    if (split === undefined) {
      if (totalTokens(m.tokens) > 0) unpriced++
    } else {
      parts.input += split.input
      parts.cacheRead += split.cacheRead
      parts.cacheWrite += split.cacheWrite
      parts.output += split.output
      est += split.input + split.cacheRead + split.cacheWrite + split.output
      savings += cacheSavings(m.tokens, price)
      priced++
    }
  }
  return { est, parts, savings, partial: unpriced > 0 && priced > 0, unknown: unpriced > 0 && priced === 0 }
}

const costLabel = (c: Costed) => (c.unknown ? "—" : `${c.partial ? "≥" : ""}${dollars(c.est)}`)

const COST_TYPES: { key: keyof CostParts; label: string; color: SemanticToken }[] = [
  { key: "input", label: "Input", color: "accent" },
  { key: "cacheRead", label: "Cache read", color: "status-info" },
  { key: "cacheWrite", label: "Cache write", color: "status-warning" },
  { key: "output", label: "Output", color: "status-success" },
]

const SUB = Object.freeze({ ...MUTED, w: "full", wrap: true } as const)
const SUB_FAINT = Object.freeze({ ...FAINT, w: "full", wrap: true } as const)

const card = (label: string, value: string, sub: UiNode[], hero = false): UiNode =>
  ui.col(
    {
      w: "full",
      minW: 0,
      shrink: true,
      pad: 12,
      gap: 4,
      fill: "surface-1",
      border: "border-weak",
      radius: 8,
    },
    [
      ui.text(label, { ...MUTED, noWrap: true, truncate: true }),
      ui.text(value, { size: hero ? 24 : 20, truncate: true, weight: "semibold", color: "text-strong", tabular: true }),
      ...sub,
    ],
  )

/* heatmap ----------------------------------------------------------------------------------------------------------*/

const GAP = 3
const STEP_MIN = 10 + GAP
const STEP_MAX = 16 + GAP
const MAX_WEEKS = 53
const MIN_WEEKS = 8
const LABEL_W = 34
const LABEL_H = 16

const LEVELS: Color[] = [
  "surface-3",
  ui.hex("#30a14e40"),
  ui.hex("#30a14e80"),
  ui.hex("#30a14ec0"),
  ui.hex("#30a14e"),
]

const dayKey = (time: number) => {
  const d = new Date(time)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** Jan 7 2024 was a Sunday, so row 0 is Sunday like GitHub's graph. */
const weekday = (row: number) => weekdayShort(new Date(2024, 0, 7 + row))
const plural = (n: number, word: string) => `${exact(n)} ${word}${n === 1 ? "" : "s"}`

interface DayTotals {
  est: number
  unknown: boolean
  tokens: number
  steps: number
}

interface DayCell extends DayTotals {
  time: number
  col: number
  row: number
  value: number
}

interface Heat {
  step: number
  weeks: number
  days: DayCell[]
  months: { col: number; label: string }[]
}

/** The Usage tab. One instance per host surface (panel, settings page) so each keeps its own loads and hover state. */
export function createUsageView(env: Env) {
  const usage = loader<UsageData>()
  const activity = loader<ActivityData>()
  const limitsView = createLimitsView(env)
  let showAllTools = false
  let hoverBucket: number | undefined
  let hoverDay: number | undefined

  const refresh = () => {
    reload(usage)
    reload(activity)
    env.changed.Fire()
  }
  const setPrefs = (patch: Partial<typeof env.prefs>) => {
    Object.assign(env.prefs, patch)
    hoverBucket = undefined
    hoverDay = undefined
    env.changed.Fire()
  }

  /* chart --------------------------------------------------------------------------------------------------------*/

  function chart(view: View, data: UsageData): UiNode {
    const metric = env.prefs.metric
    const entries = data.buckets
      .filter((bucket) => bucket.stats)
      .map((bucket) => {
        const stats = bucket.stats!
        const cost = costOf(stats.models, data.prices)
        const size = totalTokens(stats.tokens)
        return { bucket, cost, tokens: size, steps: stats.steps, value: metric === "cost" ? cost.est : size }
      })
    const peak = Math.max(0, ...entries.map((e) => e.value))
    const hovered = hoverBucket === undefined ? undefined : entries[hoverBucket]
    const hoverBucketHandler = view.Handler((event) => {
      const index = Number(event.key?.replace("bucket-", ""))
      if (!Number.isInteger(index)) return
      if (event.entered === false) {
        if (hoverBucket !== index) return
        hoverBucket = undefined
      } else {
        if (hoverBucket === index) return
        hoverBucket = index
      }
      env.changed.Fire()
    })
    return section(
      "Over time",
      `peak ${metric === "cost" ? dollars(peak) : tokens(peak)}`,
      segmented(view, "Chart metric", [{ id: "cost", label: "Cost" }, { id: "tokens", label: "Tokens" }], metric, (next) =>
        setPrefs({ metric: next as Metric }),
      ),
      [
        box([
          ui.row(
            { key: "chart-bars", w: "full", h: CHART_H, gap: 2, align: "end" },
            entries.map((e, i) =>
              ui.col(
                {
                  key: `bucket-${i}`,
                  grow: 1,
                  h: CHART_H,
                  justify: "end",
                  hover: "surface-2",
                  radius: 2,
                  onHover: hoverBucketHandler,
                },
                [
                  ui.box({
                    w: "full",
                    h: Math.max(peak > 0 && e.value > 0 ? 2 : 0, Math.round((peak > 0 ? e.value / peak : 0) * CHART_H)),
                    fill: "accent",
                    radius: 2,
                    opacity: hoverBucket === undefined || hoverBucket === i ? 1 : 0.6,
                  }),
                ],
              ),
            ),
          ),
          entries.length > 1
            ? ui.row({ w: "full" }, [
                ui.text(entries[0]!.bucket.short, FAINT),
                ui.spacer({}),
                ui.text(entries[entries.length - 1]!.bucket.short, FAINT),
              ])
            : ui.spacer({}),
          hovered
            ? ui.row({ w: "full", gap: 8, wrap: true }, [
                ui.text(hovered.bucket.label, { size: 12, weight: "semibold" }),
                ui.text(
                  `${costLabel(hovered.cost)} est. · ${tokens(hovered.tokens)} tokens · ${exact(hovered.steps)} steps`,
                  MUTED,
                ),
              ])
            : ui.text("Hover the chart for a day's figures", FAINT),
        ]),
      ],
    )
  }

  /* heatmap ------------------------------------------------------------------------------------------------------*/

  function layoutHeat(data: ActivityData, target: Target): Heat {
    const metric = env.prefs.metric
    const width = Math.max(0, (target.width ?? PAGE_WIDTH) - 56)
    const step = Math.max(STEP_MIN, Math.min(STEP_MAX, Math.floor((width - LABEL_W + GAP) / MAX_WEEKS)))
    const weeks = Math.max(MIN_WEEKS, Math.min(MAX_WEEKS, Math.floor((width - LABEL_W + GAP) / step)))
    const end = startOfDay(data.to)

    const totals = new Map<string, DayTotals>()
    for (const [key, day] of Object.entries(data.days)) {
      const cost = costOf(day.models, data.prices)
      totals.set(key, {
        est: cost.est,
        unknown: cost.unknown,
        tokens: day.models.reduce((n, m) => n + totalTokens(m.tokens), 0),
        steps: day.models.reduce((n, m) => n + m.steps, 0),
      })
    }

    const first = addDays(end, -((weeks - 1) * 7 + new Date(end).getDay()))
    const days: DayCell[] = []
    for (let col = 0; col < weeks; col++) {
      for (let row = 0; row < 7; row++) {
        const time = addDays(first, col * 7 + row)
        if (time > end) break
        const t = totals.get(dayKey(time))
        days.push({
          time,
          col,
          row,
          est: t?.est ?? 0,
          unknown: t?.unknown ?? false,
          tokens: t?.tokens ?? 0,
          steps: t?.steps ?? 0,
          value: metric === "cost" ? (t?.est ?? 0) : (t?.tokens ?? 0),
        })
      }
    }
    // A month label where a column starts a new month; the first goes if the next is right behind it.
    const months: { col: number; label: string }[] = []
    for (let col = 0; col < weeks - 1; col++) {
      const start = new Date(addDays(first, col * 7))
      const previous = col > 0 ? new Date(addDays(first, (col - 1) * 7)).getMonth() : -1
      if (start.getMonth() !== previous) months.push({ col, label: monthShort(start) })
    }
    // Skip a label closer than its text width (about 28 points) to the previous kept one, or to the right edge.
    const need = Math.ceil(28 / step)
    const kept: { col: number; label: string }[] = []
    for (const m of months) {
      const last = kept[kept.length - 1]
      if (last && m.col - last.col < need) continue
      if (weeks - m.col < need) continue
      kept.push(m)
    }
    return { step, weeks, days, months: kept }
  }

  function heatmap(view: View, data: ActivityData, target: Target): UiNode {
    const metric = env.prefs.metric
    const layout = layoutHeat(data, target)
    const { step, weeks } = layout
    const cell = step - GAP

    // Quartiles of the active days, so one huge day does not flatten the rest.
    const values = layout.days.map((d) => d.value).filter((v) => v > 0).sort((a, b) => a - b)
    const q = (p: number) => values[Math.min(values.length - 1, Math.floor(p * values.length))]!
    const cuts = values.length ? [q(0.25), q(0.5), q(0.75)] : undefined
    const level = (value: number) => (value <= 0 || !cuts ? 0 : value < cuts[0]! ? 1 : value < cuts[1]! ? 2 : value < cuts[2]! ? 3 : 4)

    // The streak may still be alive when today has no usage yet.
    const all = Object.values(data.days)
    const yearCost = costOf(all.flatMap((day) => day.models), data.prices)
    const steps = (key: string) => data.days[key]?.models.reduce((n, m) => n + m.steps, 0) ?? 0
    const active = all.filter((day) => day.models.some((m) => m.steps > 0)).length
    let cursor = startOfDay(data.to)
    if (!steps(dayKey(cursor))) cursor = addDays(cursor, -1)
    let streak = 0
    while (steps(dayKey(cursor))) {
      streak++
      cursor = addDays(cursor, -1)
    }

    const hovered = hoverDay === undefined ? undefined : layout.days.find((d) => d.time === hoverDay)
    const meta =
      active > 0
        ? `${costLabel(yearCost)} est. · ${plural(active, "active day")}${streak > 0 ? ` · ${exact(streak)}-day streak` : ""}`
        : "no usage yet"

    const byCell = new Map(layout.days.map((d) => [`${d.col}:${d.row}`, d]))
    const hoverHandler = view.Handler((event) => {
      const time = Number(event.key?.replace("day-", ""))
      if (!Number.isFinite(time)) return
      if (event.entered === false) {
        if (hoverDay !== time) return
        hoverDay = undefined
      } else {
        if (hoverDay === time) return
        hoverDay = time
      }
      env.changed.Fire()
    })
    // Month labels sit in boxes as wide as the columns up to the next label, so they line up without positioning.
    const monthRow = layout.months.map((m, i) => {
      const next = layout.months[i + 1]?.col ?? weeks
      return ui.box({ w: (next - m.col) * step }, [ui.text(m.label, { size: 10, color: "text-weaker", noWrap: true })])
    })
    const lead = layout.months[0]?.col ?? 0
    const grid = ui.row(
      { gap: GAP },
      Array.from({ length: weeks }, (_, col) =>
        ui.col(
          { gap: GAP },
          Array.from({ length: 7 }, (_, row) => {
            const day = byCell.get(`${col}:${row}`)
            if (!day) return ui.box({ w: cell, h: cell })
            return ui.box({
              key: `day-${day.time}`,
              w: cell,
              h: cell,
              radius: 2,
              fill: LEVELS[level(day.value)],
              ...(hovered && hovered.time === day.time ? { border: "text-base" as const, borderWidth: 1 } : {}),
              onHover: hoverHandler,
            })
          }),
        ),
      ),
    )
    const heatBody = ui.row({ gap: GAP, align: "start" }, [
      ui.col({ w: LABEL_W - GAP, gap: GAP, pt: LABEL_H }, [
        ...Array.from({ length: 7 }, (_, row) =>
          ui.row({ h: cell, align: "center" }, [
            row % 2 === 1 ? ui.text(weekday(row), { size: 10, color: "text-weaker", noWrap: true, truncate: true }) : ui.spacer({}),
          ]),
        ),
      ]),
      ui.col({ gap: 0 }, [
        ui.row({ h: LABEL_H }, [...(lead > 0 ? [ui.box({ w: lead * step })] : []), ...monthRow]),
        grid,
      ]),
    ])

    return section("Past year", meta, undefined, [
      box(
        [
          ...(data.pricesError ? [notice(`Prices unavailable: ${data.pricesError}`)] : []),
          ui.box({ scrollX: true, w: "full", label: `${metric === "cost" ? "Estimated cost" : "Tokens"} per day over the last ${weeks} weeks` }, [
            heatBody,
          ]),
          hovered
            ? ui.row({ w: "full", gap: 8, wrap: true }, [
                ui.text(
                  `${weekdayShort(new Date(hovered.time))}, ${dateLong(new Date(hovered.time))}`,
                  { size: 12, weight: "semibold" },
                ),
                ui.text(
                  hovered.steps > 0
                    ? `${hovered.unknown ? "—" : dollars(hovered.est)} est. · ${tokens(hovered.tokens)} tokens · ${plural(hovered.steps, "step")}`
                    : "No usage",
                  MUTED,
                ),
              ])
            : ui.row({ w: "full", gap: 8, align: "center" }, [
                ui.text(`${metric === "cost" ? "est. cost" : "tokens"} per day`, FAINT),
                ui.spacer({}),
                ui.text("Less", FAINT),
                ...LEVELS.map((color) => ui.box({ w: 10, h: 10, radius: 2, fill: color })),
                ui.text("More", FAINT),
              ]),
        ],
        { key: "heat-box" },
      ),
    ])
  }

  /* summary ------------------------------------------------------------------------------------------------------*/

  function summary(data: UsageData, cost: Costed, target: Target): UiNode {
    const t = data.totals
    const all = totalTokens(t.tokens)
    const cacheShare = all > 0 ? t.tokens.cache.read / all : 0
    const out = t.tokens.output + t.tokens.reasoning

    const costSub: UiNode[] = [ui.text(`Billed ${dollars(t.cost)}`, t.cost > 0 ? { size: 12, color: "text-base", w: "full", wrap: true } : SUB)]
    if (cost.est > 0) {
      costSub.push(
        ui.row({ w: "full", h: 6, radius: 3, clip: true, mt: 4 }, COST_TYPES.map((type) =>
          ui.box({ grow: Math.max(cost.parts[type.key], 0.000001), fill: type.color, help: `${percent(cost.parts[type.key] / cost.est)} of est. cost` }),
        )),
        ui.row({ w: "full", gap: 10, wrap: true, align: "center" }, COST_TYPES.map((type) =>
          ui.row({ gap: 4, align: "center", help: `${percent(cost.parts[type.key] / cost.est)} of est. cost` }, [
            ui.box({ w: 8, h: 8, radius: 4, fill: type.color }),
            ui.text(`${type.label} ${dollars(cost.parts[type.key])}`, { ...FAINT, noWrap: true }),
          ]),
        )),
      )
    }

    // Under "All machines": what each machine contributed.
    const split = (data.machines ?? []).map((m) => {
      const c = costOf(m.totals.models, data.prices)
      return { name: m.machine.name, cost: c, tokens: totalTokens(m.totals.tokens) }
    })
    const costSplit: UiNode[] = split.length
      ? split.map((m) => ui.text(`${m.name} · ${costLabel(m.cost)} · ${percent(cost.est > 0 ? m.cost.est / cost.est : 0)}`, SUB_FAINT))
      : []
    const tokenSplit: UiNode[] = split.length
      ? split.map((m) => ui.text(`${m.name} · ${tokens(m.tokens)} · ${percent(all > 0 ? m.tokens / all : 0)}`, SUB_FAINT))
      : []

    // Equal-width cards in a grid that drops to fewer columns as the pane narrows.
    const width = target.width ?? PAGE_WIDTH
    const cols = width >= 1000 ? 4 : width >= 480 ? 2 : 1
    return ui.row({ w: "full", gap: 8, cols }, [
      card("Est. API cost", costLabel(cost), [...costSub, ...costSplit], true),
      card("Cache savings", cost.unknown ? "—" : dollars(cost.savings), [
        ui.text(`${percent(cacheShare)} of tokens were cache reads`, SUB),
      ]),
      card("Tokens", tokens(all), [
        ui.text(`in ${tokens(t.tokens.input)} · out ${tokens(out)}`, {
          ...SUB,
          help: `${exact(all)} tokens (${exact(t.tokens.reasoning)} reasoning counted as output)`,
        }),
        ui.text(`cache read ${tokens(t.tokens.cache.read)} · write ${tokens(t.tokens.cache.write)}`, SUB),
        ...tokenSplit,
      ]),
      card("Sessions", exact(t.sessions), [
        ui.text(`${exact(t.prompts)} prompts · ${exact(t.steps)} steps`, SUB),
        ...(t.subagents > 0 ? [ui.text(`${exact(t.subagents)} subagents`, SUB)] : []),
        ...(data.retained
          ? [
              ui.text(`incl. ${exact(data.retained.sessions)} deleted`, {
                ...SUB,
                help: "Usage kept from sessions that were deleted. Prompts and tools are not kept.",
              }),
            ]
          : []),
      ]),
    ])
  }

  /* tables -------------------------------------------------------------------------------------------------------*/

  function models(data: UsageData, cost: Costed, target: Target): UiNode {
    const narrow = (target.width ?? PAGE_WIDTH) < NARROW
    const all = totalTokens(data.totals.tokens)
    const useCost = cost.est > 0
    const rows = data.totals.models
      .map((m) => {
        const price = data.prices[modelKey(m.model)]
        const est = estimate(m.tokens, price)
        const size = totalTokens(m.tokens)
        const t = m.tokens
        const cached = t.cache.read > 0 || t.cache.write > 0
        const input = t.input + t.cache.read + t.cache.write
        const variant = m.model.variant && m.model.variant !== "default" ? ` · ${m.model.variant}` : ""
        return {
          est,
          size,
          row: {
            id: modelKey(m.model) + (m.model.variant ?? ""),
            model: `${m.model.id} (${m.model.providerID}${variant})`,
            steps: exact(m.steps),
            tokens: tokens(size),
            cache: cached ? tokens(t.cache.read) : "–",
            hit: cached && input > 0 ? percent(t.cache.read / input) : "–",
            cost: dollars(est),
            share: percent(useCost ? (est ?? 0) / cost.est : all > 0 ? size / all : 0),
          },
        }
      })
      .sort((a, b) => (b.est ?? -1) - (a.est ?? -1) || b.size - a.size)
      .map((r) => r.row)
    const columns: Column[] = [
      { key: "model", title: "Model" },
      ...(narrow ? [] : [{ key: "steps", title: "Steps", w: 56, align: "end" as const }]),
      { key: "tokens", title: "Tokens", w: 72, align: "end" },
      ...(narrow
        ? []
        : [
            { key: "cache", title: "Cache read", w: 78, align: "end" as const },
            { key: "hit", title: "Hit rate", w: 64, align: "end" as const },
          ]),
      { key: "cost", title: "Est. cost", w: 92, align: "end" },
      { key: "share", title: "Share", w: 56, align: "end" },
    ]
    return section("By model", `share of ${useCost ? "est. cost" : "tokens"}`, undefined, [
      rows.length > 0
        ? table(columns, rows)
        : none("No model usage in this range."),
    ])
  }

  function tools(view: View, data: UsageData): UiNode {
    const t = data.totals.tools
    const list = t.mode === "detail" ? [...t.usage].sort((a, b) => b.calls - a.calls) : []
    const totals = t.mode === "none" ? undefined : t.totals
    const visible = showAllTools ? list : list.slice(0, TOOL_LIMIT)
    const rows = visible.map((tool) => ({
      id: tool.name,
      name: tool.name,
      calls: exact(tool.calls),
      failed: tool.failed > 0 ? `${percent(tool.failed / tool.calls)} (${exact(tool.failed)})` : "–",
      p50: duration(tool.durationP50),
    }))
    return section(
      "Tools",
      totals ? `${exact(totals.calls)} calls · ${percent(totals.calls > 0 ? totals.failed / totals.calls : 0)} failed` : undefined,
      undefined,
      list.length > 0
        ? [
            table(
              [
                { key: "name", title: "Tool", mono: true },
                { key: "calls", title: "Calls", w: 60, align: "end" },
                { key: "failed", title: "Failed", w: 90, align: "end" },
                { key: "p50", title: "p50", w: 60, align: "end" },
              ],
              rows,
            ),
            ...(list.length > TOOL_LIMIT
              ? [
                  ui.button({
                    text: showAllTools ? "Show fewer" : `Show all ${list.length}`,
                    size: "small",
                    variant: "ghost",
                    onPress: view.Handler(() => {
                      showAllTools = !showAllTools
                      env.changed.Fire()
                    }),
                  }),
                ]
              : []),
          ]
        : [none("No tool calls in this range.")],
    )
  }

  /* page ---------------------------------------------------------------------------------------------------------*/

  /** The machines the view loads and the control's options. */
  function machinesFor(target: Target, scope: Scope) {
    const listed = env.machines()
    const label = (m: Machine) => m.name
    // A session lives on one server, so Session scope shows that server alone.
    if (scope === "session") {
      const owner = listed.find((m) => m.key === target.serverId)
      const only = owner ? [owner] : listed.slice(0, 1)
      return { load: only, options: only.map((m) => ({ id: m.key ?? "", label: label(m) })), active: only[0]?.key ?? "", show: listed.length > 1 }
    }
    const chosen = listed.find((m) => m.key === env.prefs.machine)
    const active = listed.length > 1 ? (chosen ? chosen.key! : "all") : (listed[0]?.key ?? "")
    return {
      load: listed.length > 1 && !chosen ? listed : chosen ? [chosen] : listed,
      options: [{ id: "all", label: "All machines" }, ...listed.map((m) => ({ id: m.key ?? "", label: label(m) }))],
      active,
      show: listed.length > 1,
    }
  }

  function usageBody(view: View, target: Target, scope: Scope): UiNode {
    const project = scope === "project" ? target.projectId : undefined
    const session = scope === "session" ? target.sessionId : undefined
    const machines = machinesFor(target, scope).load
    const where = { directory: target.directory, directoryServer: target.serverId, machines }
    // The directory only routes the RPC, so switching sessions within a project does not reload.
    const machineKey = machines.map((m) => `${m.key}:${m.unavailable ?? ""}`).join(",")
    ensure(usage, JSON.stringify({ r: env.prefs.range, project, session, machineKey }), env, () =>
      loadUsage(env.api, { range: env.prefs.range, project, session, ...where }),
    )
    ensure(activity, JSON.stringify({ project, session, machineKey }), env, () =>
      loadActivity(env.api, { project, session, ...where }),
    )
    const data = usage.data
    if (usage.error && !data) return failure(view, usage.error, refresh)
    if (!data) return empty([ui.loader({})])
    const cost = costOf(data.totals.models, data.prices)
    return ui.col({ w: "full", gap: 16, opacity: usage.loading ? 0.6 : 1 }, [
      ...(usage.error ? [failure(view, usage.error, refresh)] : []),
      ...(data.pricesError ? [notice(`Prices unavailable: ${data.pricesError}`)] : []),
      ...(data.retainedError ? [notice(`Usage of deleted sessions unavailable: ${data.retainedError}`)] : []),
      ...(data.skipped.length > 0
        ? [notice(`Skipped ${data.skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}`)]
        : []),
      ...data.notes.map((note) => notice(note)),
      summary(data, cost, target),
      chart(view, data),
      activity.data
        ? heatmap(view, activity.data, target)
        : section("Past year", undefined, undefined, [
            box(activity.error ? [failure(view, activity.error, refresh)] : [empty([ui.loader({})])]),
          ]),
      ui.col({ w: "full", gap: 16 }, [models(data, cost, target), tools(view, data)]),
      ui.text(
        "Estimated cost uses public API list prices from models.dev and counts reasoning tokens as output. It is what this usage would cost on pay-as-you-go API billing, not what you were charged.",
        SUB_FAINT,
      ),
    ])
  }

  return {
    refresh,
    render(view: View, target: Target): UiNode {
      const prefs = env.prefs
      // A saved scope that needs a session or project falls back to all projects when there is none.
      const scope: Scope =
        prefs.scope === "session" && target.sessionId
          ? "session"
          : prefs.scope === "project" && target.projectId
            ? "project"
            : "all"
      const scopes: { id: Scope; label: string }[] = [
        ...(target.sessionId ? [{ id: "session" as const, label: "Session" }] : []),
        ...(target.projectId ? [{ id: "project" as const, label: "Project" }] : []),
        { id: "all", label: "All projects" },
      ]
      const machineControl = machinesFor(target, scope)
      // The controls wrap as whole groups; the refresh button stays right-aligned beside the first line.
      const toolbar = ui.row({ w: "full", gap: 8, align: "start" }, [
        ui.row({ grow: 1, shrink: true, minW: 0, gap: 8, wrap: true, align: "center" }, [
          segmented(view, "View", [{ id: "usage", label: "Usage" }, { id: "limits", label: "Limits" }], prefs.view, (next) =>
            setPrefs({ view: next }),
          ),
          ...(prefs.view === "usage"
            ? [
                segmented(
                  view,
                  "Range",
                  RANGES.map((r) => ({ id: r.value, label: r.short })),
                  prefs.range,
                  (next) => setPrefs({ range: next as RangeId }),
                ),
                segmented(view, "Scope", scopes, scope, (next) => setPrefs({ scope: next })),
                ...(machineControl.show
                  ? [segmented(view, "Machine", machineControl.options, machineControl.active, (next) => setPrefs({ machine: next }))]
                  : []),
              ]
            : []),
        ]),
        ...(prefs.view === "usage"
          ? [
              ui.iconButton({
                icon: "refresh",
                label: "Refresh",
                help: scope === "session" && target.title ? `Refresh (session: ${target.title})` : "Refresh",
                size: "small",
                variant: "ghost",
                disabled: usage.loading || activity.loading,
                onPress: view.Handler(refresh),
              }),
            ]
          : []),
      ])
      return ui.col({ w: "full", pad: 16, gap: 16 }, [
        toolbar,
        prefs.view === "limits" ? limitsView.render(view, target) : usageBody(view, target, scope),
      ])
    },
  }
}
