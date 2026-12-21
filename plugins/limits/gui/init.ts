import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { alertsFor, CHECK_MS, FIRST_CHECK_MS, parseThresholds } from "./alerts.ts"
import { createApi, loadLimits } from "./api.ts"
import type { Env, Prefs, Target } from "./common.ts"
import type { Machine } from "./api.ts"
import { createUsageView } from "./usage.ts"

const PANEL = "usage"
const ICON = "window-analytics"

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Servers = ctx.GetService("Servers")
  const Layout = ctx.GetService("Layout")
  const Toast = ctx.GetService("Toast")
  const Dialog = ctx.GetService("Dialog")
  const System = ctx.GetService("System")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal<[]>()
  const api = createApi(Server, Sessions)
  // Shared by the panel and the settings page so both remember the same choices while the app runs.
  const prefs: Prefs = { view: "usage", range: "7d", scope: "project", metric: "cost", machine: "all" }
  // A server whose last health check failed is skipped without a request; any other failure shows up as one.
  const machines = (): Machine[] =>
    Servers.List().map((server) => {
      const health = Servers.Health(server.key)
      return {
        key: server.key,
        name: server.name || (server.isLocal ? "This Mac" : server.key),
        unavailable: health?.incompatible ? "incompatible version" : health && !health.healthy && !health.checking ? "not responding" : undefined,
      }
    })
  const env: Env = { api, prefs, machines, changed, toast: Toast, dialog: Dialog, system: System }

  const panelView = createUsageView(env)
  const pageView = createUsageView(env)

  Sessions.RoutedChanged.Connect(() => changed.Fire())
  Server.Connected.Connect(() => changed.Fire())
  Servers.Changed.Connect(() => changed.Fire())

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
    title: "Usage",
    icon: ICON,
    fallback: true,
    mobile: { title: "Usage", order: 70, kind: "menu", icon: ICON },
    render: (view, props) => {
      const target = targetFor(props.sessionId, props.directory, props.width)
      const session = props.sessionId ? Sessions.Get(props.sessionId) : null
      return view.Memo(
        "usage-panel",
        `${props.sessionId}:${props.width}:${session?.projectId}:${session?.title}:${minute()}:${changed.Version()}`,
        () => ui.box({ w: "full", h: "full", scrollY: true }, [panelView.render(view, target)]),
      )
    },
  })

  ctx.AddSettingsPage({
    id: PANEL,
    title: "Usage",
    icon: ICON,
    entries: [
      {
        id: PANEL,
        title: "Usage",
        description: "Token usage and estimated API cost",
        keywords: "usage tokens cost billing spend stats",
      },
    ],
    render: (view) => {
      const routed = Sessions.Routed()
      const target = targetFor(routed?.id, undefined, undefined)
      return view.Memo(
        "usage-page",
        `${routed?.id}:${routed?.projectId}:${routed?.title}:${minute()}:${changed.Version()}`,
        () => pageView.render(view, target),
      )
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Show usage",
    group: "Usage",
    keywords: "usage tokens cost billing spend stats models",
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

    const showLimits = () => {
      prefs.view = "limits"
      changed.Fire()
      open()
    }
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
