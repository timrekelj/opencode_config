import ui from "@opencode/ui"
import type { Api, Machine, RangeId, Scope } from "./api.ts"

export type Metric = "cost" | "tokens"
export type ViewId = "usage" | "limits"

export interface Prefs {
  view: ViewId
  range: RangeId
  scope: Scope
  metric: Metric
  /** The machine the Usage view shows: a server key, or `all` for the sum of every listed server. */
  machine: string
}

/** What a view is drawn for: the session the panel belongs to, or the routed one on the settings page. */
export interface Target {
  sessionId?: string
  directory?: string
  projectId?: string
  /** The key of the server that owns the session. */
  serverId?: string
  title?: string
  /** The pane's width in points, when the host reports it. */
  width?: number
}

export interface Env {
  api: Api
  prefs: Prefs
  /** The servers the app lists, as the loaders take them. */
  machines: () => Machine[]
  /** Fire after any state a render reads changes. */
  changed: ScriptSignal<[]>
  toast: ToastService
  dialog: DialogService
  system: SystemService
}

/** Latest-wins async state: a newer key makes an older answer arrive unseen. */
export interface Loader<T> {
  key?: string
  attempt: number
  loading: boolean
  data?: T
  error?: string
}

export const loader = <T>(): Loader<T> => ({ attempt: 0, loading: false })

export function message(error: unknown): string {
  if (!error) return "Unknown error"
  if (typeof error === "string") return error
  const value = error as { message?: unknown }
  return typeof value.message === "string" ? value.message : String(error)
}

/**
 * Starts a load when `key` differs from the loaded one. Safe to call from a render: it only records the new key and
 * starts the task; `changed` fires when the answer lands.
 */
export function ensure<T>(state: Loader<T>, key: string, env: Env, run: () => Promise<T>) {
  if (state.key === key) return
  state.key = key
  const attempt = ++state.attempt
  state.loading = true
  state.error = undefined
  task.spawn(async () => {
    try {
      const data = await run()
      if (state.attempt !== attempt) return
      state.data = data
    } catch (error) {
      if (state.attempt !== attempt) return
      state.error = message(error)
    }
    state.loading = false
    env.changed.Fire()
  })
}

/** Forgets the loaded key so the next render loads again; the old data stays up meanwhile. */
export const reload = (state: Loader<unknown>) => {
  state.key = undefined
}

// Shared styles, frozen so the host decodes each once.
export const MUTED = Object.freeze({ size: 12, color: "text-weak" })
export const FAINT = Object.freeze({ size: 11, color: "text-weaker" })
export const STRONG = Object.freeze({ size: 13, weight: "semibold", color: "text-strong" } as const)

type Option<T extends string> = { id: T; label: string }

/** `ui.segmented` is icon-only in this host, so a labelled switch is a row of buttons with the active one filled. */
export function segmented<T extends string>(
  view: View,
  key: string,
  options: Option<T>[],
  value: T,
  onChange: (value: T) => void,
): UiNode {
  return ui.row(
    { key, gap: 2, pad: 2, radius: 6, fill: "surface-2", align: "center", label: key },
    options.map((option) =>
      ui.button({
        key: `${key}-${option.id}`,
        text: option.label,
        size: "small",
        variant: option.id === value ? "neutral" : "ghost",
        onPress: view.Handler(() => {
          if (option.id !== value) onChange(option.id)
        }),
      }),
    ),
  )
}

/** A horizontal bar `percent` full (0-100), drawn from boxes because this host has no progress bar node. */
export const bar = (percent: number, color: Color, height = 6): UiNode =>
  ui.row({ w: "full", h: height, radius: height / 2, clip: true, fill: "surface-3" }, [
    ui.box({ w: `${Math.max(0, Math.min(100, percent))}%`, h: height, fill: color }),
  ])

export interface Column {
  key: string
  title: string
  /** Fixed width; without one the column takes the free space. */
  w?: number
  align?: "start" | "end"
  mono?: boolean
}

/** A table drawn from rows and text, because this host has no table node. */
export function table(columns: Column[], rows: Record<string, string>[]): UiNode {
  const cell = (column: Column, content: UiNode): UiNode =>
    ui.row(
      column.w ? { w: column.w, justify: column.align === "end" ? "end" : "start" } : { grow: 1, shrink: true, minW: 0, justify: "start" },
      [content],
    )
  return ui.col({ w: "full", gap: 0 }, [
    ui.row(
      { w: "full", gap: 8, py: 4 },
      columns.map((c) => cell(c, ui.text(c.title, { ...FAINT, noWrap: true, truncate: true }))),
    ),
    ui.divider({}),
    ...rows.map((row, i) =>
      ui.row(
        { key: `row-${row.id ?? i}`, w: "full", gap: 8, py: 4, align: "center" },
        columns.map((c) => cell(c, ui.text(row[c.key] ?? "", { size: 12, noWrap: true, truncate: true, tabular: true, mono: c.mono }))),
      ),
    ),
  ])
}

export function section(title: string, meta: string | undefined, right: UiNode | undefined, children: UiNode[]): UiNode {
  return ui.col({ w: "full", gap: 8 }, [
    ui.row({ w: "full", gap: 8, align: "center" }, [
      ui.text(title, { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
      ...(meta ? [ui.text(meta, { ...MUTED, shrink: true, minW: 0, truncate: true })] : []),
      ui.spacer({}),
      ...(right ? [right] : []),
    ]),
    ...children,
  ])
}

export const box = (children: UiNode[], props: UiBoxProps = {}): UiNode =>
  ui.col({ w: "full", pad: 12, gap: 8, fill: "surface-1", border: "border-weak", radius: 8, ...props }, children)

export const notice = (text: string, tone: "warning" | "danger" = "warning"): UiNode =>
  ui.row(
    { w: "full", px: 10, py: 8, gap: 8, align: "center", fill: `status-${tone}-bg`, radius: 6 },
    [ui.icon("warning", { size: 14, color: `status-${tone}` }), ui.text(text, { size: 12, grow: 1, shrink: true, minW: 0, wrap: true })],
  )

export const empty = (children: UiNode[]): UiNode =>
  ui.col({ w: "full", py: 32, gap: 10, align: "center", justify: "center" }, children)

export const failure = (view: View, error: string, retry: () => void): UiNode =>
  empty([
    ui.icon("circle-exclamation", { size: 18, color: "status-danger" }),
    ui.text(error, { size: 13, color: "status-danger", textAlign: "center", w: "full", wrap: true }),
    ui.button({ text: "Try again", size: "small", variant: "ghost", onPress: view.Handler(retry) }),
  ])

export const none = (text: string): UiNode => ui.text(text, { ...MUTED, py: 8, w: "full", wrap: true })
