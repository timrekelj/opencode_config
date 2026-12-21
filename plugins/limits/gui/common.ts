import ui from "@opencode/ui"
import type { Api } from "./api.ts"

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
export const STRONG = Object.freeze({ size: 13, weight: "semibold", color: "text-strong" } as const)

/** A horizontal bar `percent` full (0-100), drawn from boxes because this host has no progress bar node. */
export const bar = (percent: number, color: Color, height = 6): UiNode =>
  ui.row({ w: "full", h: height, radius: height / 2, clip: true, fill: "surface-3" }, [
    ui.box({ w: `${Math.max(0, Math.min(100, percent))}%`, h: height, fill: color }),
  ])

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

export const empty = (children: UiNode[]): UiNode =>
  ui.col({ w: "full", py: 32, gap: 10, align: "center", justify: "center" }, children)

export const failure = (view: View, error: string, retry: () => void): UiNode =>
  empty([
    ui.icon("circle-exclamation", { size: 18, color: "status-danger" }),
    ui.text(error, { size: 13, color: "status-danger", textAlign: "center", w: "full", wrap: true }),
    ui.button({ text: "Try again", size: "small", variant: "ghost", onPress: view.Handler(retry) }),
  ])

export const none = (text: string): UiNode => ui.text(text, { ...MUTED, py: 8, w: "full", wrap: true })
