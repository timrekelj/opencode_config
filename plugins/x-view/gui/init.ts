import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { lockScript } from "./lock"

const PANEL = "x"
const DEFAULT_URL = "https://x.com/home"
const X_HOSTS = ["x.com", "twitter.com"]
/** Sign in with Google or Apple can redirect through these. */
const AUTH_HOSTS = ["accounts.google.com", "appleid.apple.com", "idmsa.apple.com"]

const host = (url: string) => {
  // No URL global in the plugin runtime: take the host of an https URL by hand (no userinfo allowed).
  const match = /^https:\/\/([a-z0-9.-]+)(?::\d+)?(?:[/?#]|$)/i.exec(url.trim())
  return match ? match[1].toLowerCase() : undefined
}
const within = (url: string, hosts: string[]) => {
  const name = host(url)
  return !!name && hosts.some((h) => name === h || name.endsWith(`.${h}`))
}
const isX = (url: string) => within(url, X_HOSTS)
const isAuth = (url: string) => within(url, AUTH_HOSTS)

export default plugin.defineWindow((ctx) => {
  const { Embeds, Layout, Sessions, System, Theme, Toast } = ctx.services
  const changed = ctx.CreateSignal()

  const option = typeof ctx.options.url === "string" ? ctx.options.url.trim() : ""
  const start = isX(option) ? option : DEFAULT_URL
  const idleLock = ctx.options.idleLock !== false

  let embed: string | undefined
  let creating = false
  let error: string | undefined
  /** What was last injected into the page, so an unchanged lock costs no script call. */
  let applied: { url: string; locked: boolean } | undefined
  let lockedNow = false

  const running = () => {
    const out: string[] = []
    for (const session of Sessions.List({ server: "*" })) {
      if (session.busy && !session.parentId) out.push(`${session.title || session.id}`)
    }
    return out
  }

  const applyLock = () => {
    if (!embed) return
    const state = Embeds.State(embed)
    const locked = idleLock && running().length === 0
    if (lockedNow !== locked) {
      lockedNow = locked
      changed.Fire()
    }
    if (state.status !== "ready" || state.loading || !isX(state.url)) return
    if (applied && applied.url === state.url && applied.locked === locked) return
    applied = { url: state.url, locked }
    const id = embed
    task.spawn(async () => {
      try {
        await Embeds.EvalAsync(id, lockScript(locked))
      } catch (e) {
        applied = undefined
      }
    })
  }

  /** Navigation stays on X (and its sign-in providers); other pages go back and open in the default browser. */
  const guard = () => {
    if (!embed) return
    const state = Embeds.State(embed)
    const url = state.url
    if (!url || url === "about:blank" || isX(url) || isAuth(url)) return
    Embeds.Back(embed)
    if (/^https?:/.test(url)) System.OpenExternal(url)
  }

  const open = () => {
    if (embed || creating) return
    if (!Embeds.Available()) return
    creating = true
    error = undefined
    task.spawn(async () => {
      try {
        embed = await Embeds.CreateAsync({ url: start, title: "X", backgroundColor: "bg-base" })
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
      }
      creating = false
      changed.Fire()
    })
  }

  const close = () => {
    if (embed) Embeds.Close(embed)
    embed = undefined
    applied = undefined
    lockedNow = false
    changed.Fire()
  }

  Embeds.Changed.Connect((id) => {
    if (id !== embed) return
    const state = Embeds.State(id)
    if (state.status === "closed") {
      embed = undefined
      applied = undefined
      changed.Fire()
      return
    }
    guard()
    applyLock()
  })
  Sessions.Changed.Connect(() => applyLock())

  const label = (text: string | undefined) => (text ? text.replace(/^https:\/\/(www\.)?/, "") : "x.com")

  const toolbar = (state: EmbedState | undefined) => {
    const id = embed
    const working = running()
    return ui.row({ w: "full", align: "center", gap: 4, px: 8, py: 6, border: "border-weak" }, [
      ui.iconButton({
        key: "back",
        icon: "arrow-left",
        label: "Back",
        size: "small",
        disabled: !state?.canGoBack,
        onPress: () => id && Embeds.Back(id),
      }),
      ui.iconButton({
        key: "forward",
        icon: "arrow-right",
        label: "Forward",
        size: "small",
        disabled: !state?.canGoForward,
        onPress: () => id && Embeds.Forward(id),
      }),
      ui.iconButton({
        key: "reload",
        icon: "refresh",
        label: "Reload",
        size: "small",
        disabled: !id,
        onPress: () => id && Embeds.Reload(id),
      }),
      ui.button({
        key: "home",
        text: label(state?.url),
        help: "Go to start page",
        size: "small",
        grow: 1,
        disabled: !id,
        onPress: () => id && Embeds.Navigate(id, start),
      }),
      lockedNow ? ui.icon("lock", { size: 14, color: "icon-weak", help: "Scrolling unlocks while an agent is working" }) : null,
      id && working.length > 0
        ? ui.text(`${working.length} working`, { size: 12, color: "text-weak", help: `Working:\n${working.join("\n")}` })
        : null,
      ui.iconButton({
        key: "external",
        icon: "square-arrow-top-right",
        label: "Open in browser",
        size: "small",
        disabled: !state?.url,
        onPress: () => state?.url && System.OpenExternal(state.url),
      }),
    ])
  }

  const body = (state: EmbedState | undefined) => {
    if (!Embeds.Available()) {
      return ui.col({ grow: 1, w: "full", align: "center", justify: "center", pad: 24 }, [
        ui.text("X needs OpenCode Desktop.", { color: "text-weak" }),
      ])
    }
    if (error) {
      return ui.col({ grow: 1, w: "full", align: "center", justify: "center", gap: 10, pad: 24 }, [
        ui.icon("warning"),
        ui.text("Couldn't open X."),
        ui.text(error, { size: 11, mono: true, color: "text-weak", wrap: true, selectable: true }),
      ])
    }
    if (!embed) return ui.col({ grow: 1, w: "full", align: "center", justify: "center" }, [ui.loader()])
    if (state?.status === "error" && state.error) {
      return ui.col({ grow: 1, w: "full", align: "center", justify: "center", gap: 10, pad: 24 }, [
        ui.icon("warning"),
        ui.text(state.error, { size: 11, mono: true, color: "text-weak", wrap: true }),
      ])
    }
    return ui.embed({ key: "view", embed, grow: 1, w: "full", label: "X" })
  }

  ctx.AddPanel({
    id: PANEL,
    title: "X",
    icon: "globe",
    wide: true,
    mobile: { title: "X", order: 80, kind: "menu", icon: "globe" },
    render: (view, props) => {
      if (props.active) task.defer(open)
      const state = embed ? Embeds.State(embed) : undefined
      return view.Memo(
        "x",
        `${changed.Version()}:${props.active}:${embed ?? ""}:${state?.url}:${state?.loading}:${state?.canGoBack}:${state?.canGoForward}:${state?.status}:${Theme.IsDark()}`,
        () =>
          ui.col({ w: "full", h: "full" }, [toolbar(state), body(state)]),
      )
    },
    onClose: close,
  })

  ctx.AddCommand({
    id: "open",
    title: "Open X",
    group: "X",
    keywords: "x twitter tweet social feed",
    requiresSession: true,
    enabled: () => Embeds.Available(),
    run: () => {
      if (!Sessions.Routed()) {
        Toast.Info("Open a session first")
        return
      }
      Layout.OpenPanel(PANEL)
    },
  })

  ctx.Disposing.Connect(() => {
    if (embed) Embeds.Close(embed)
  })
})
