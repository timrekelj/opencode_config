import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { alertsFor, CHECK_MS, FIRST_CHECK_MS, parseThresholds } from "./alerts.ts"
import { createApi, loadLimits } from "./api.ts"
import type { Env, Target } from "./common.ts"
import { createLimitsView } from "./limits.ts"

const PANEL = "limits"
const ICON = "window-analytics"

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const Dialog = ctx.GetService("Dialog")
  const System = ctx.GetService("System")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal<[]>()
  const api = createApi(Server, Sessions)
  const env: Env = { api, changed, toast: Toast, dialog: Dialog, system: System }

  const panelView = createLimitsView(env)
  const pageView = createLimitsView(env)

  Sessions.RoutedChanged.Connect(() => changed.Fire())
  Server.Connected.Connect(() => changed.Fire())

  const targetFor = (sessionId: string | undefined, directory: string | undefined, width: number | undefined): Target => {
    const session = sessionId ? Sessions.Get(sessionId) : null
    return {
      sessionId,
      directory: directory ?? session?.directory,
      projectId: session?.projectId,
      serverId: session?.serverId,
      title: session?.title,
      width,
    }
  }
  const minute = () => Math.floor(Date.now() / 60_000)

  const open = () => {
    if (Sessions.Routed()) Layout.OpenPanel(PANEL)
    else Layout.OpenSettings(PANEL)
  }

  ctx.AddPanel({
    id: PANEL,
    title: "Limits",
    icon: ICON,
    fallback: true,
    mobile: { title: "Limits", order: 70, kind: "menu", icon: ICON },
    render: (view, props) => {
      const target = targetFor(props.sessionId, props.directory, props.width)
      const session = props.sessionId ? Sessions.Get(props.sessionId) : null
      return view.Memo(
        "limits-panel",
        `${props.sessionId}:${props.width}:${session?.projectId}:${session?.title}:${minute()}:${changed.Version()}`,
        () => ui.box({ w: "full", h: "full", scrollY: true }, [panelView.render(view, target)]),
      )
    },
  })

  ctx.AddSettingsPage({
    id: PANEL,
    title: "Limits",
    icon: ICON,
    entries: [
      {
        id: PANEL,
        title: "Limits",
        description: "Subscription limits for Claude Code, Codex and OpenCode Go",
        keywords: "limits subscription quota rate limit usage",
      },
    ],
    render: (view) => {
      const routed = Sessions.Routed()
      const target = targetFor(routed?.id, undefined, undefined)
      return view.Memo(
        "limits-page",
        `${routed?.id}:${routed?.projectId}:${routed?.title}:${minute()}:${changed.Version()}`,
        () => pageView.render(view, target),
      )
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Show limits",
    group: "Limits",
    keywords: "limits subscription quota rate limit",
    run: open,
  })

  // Limit alerts: toasts when a Claude Code, Codex or OpenCode Go window crosses a threshold, panel open or not.
  const thresholds = parseThresholds(ctx.options.alerts)
  if (thresholds.length > 0) {
    // Shared by every window, so a crossing warns once however many windows are open.
    const seen = Store.Memory("alerts", { keys: {} as Record<string, true> })
    let stopped = false
    ctx.Disposing.Connect(() => {
      stopped = true
    })

    const showLimits = () => open()
    const check = async () => {
      try {
        const result = await loadLimits(api, { directory: Sessions.Routed()?.directory })
        for (const alert of alertsFor(result, thresholds)) {
          const keys = seen.Get().keys
          if (keys[alert.key]) continue
          seen.Set({ keys: { ...keys, [alert.key]: true } })
          Toast.Show({
            title: alert.title,
            description: alert.description,
            variant: alert.danger ? "error" : "default",
            icon: "warning",
            persistent: true,
            actions: [{ label: "Show limits", run: showLimits }],
          })
        }
      } catch {
        // Not signed in, offline or rate limited: the Limits view shows why; stay quiet here.
      }
    }
    const loop = async () => {
      if (stopped) return
      if (Server.IsLive()) await check()
      if (!stopped) task.delay(CHECK_MS / 1000, loop)
    }
    task.delay(FIRST_CHECK_MS / 1000, loop)
  }
})
