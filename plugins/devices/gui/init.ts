import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { Device, DeviceList, HubStatus, Platform } from "./types"

const RPC_ID = "devices"
const PANEL = "devices"
const LIST_INSTANCE = "list"
const DEVICE_PREFIX = "device:"
const POLL_MS = 4000
const PLATFORMS: Platform[] = ["ios", "android"]

const deviceInstance = (key: string) => `${DEVICE_PREFIX}${key}`
const instanceKey = (instance: string | undefined) =>
  instance && instance.startsWith(DEVICE_PREFIX) ? instance.slice(DEVICE_PREFIX.length) : undefined

/** A readable name before the list loads: the AVD name of `android:<avd>`, else the key. */
const fallbackName = (key: string) =>
  key.startsWith("android:") ? key.slice("android:".length).split("_").join(" ") : key.split(":").slice(1).join(":")

const platformLabel = (platform: Platform) => (platform === "ios" ? "iOS Simulators" : "Android Emulators")

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

const sorted = (devices: readonly Device[], platform: Platform) =>
  devices
    .filter((d) => d.platform === platform)
    .sort(
      (a, b) =>
        Number(b.booted) - Number(a.booted) ||
        Number(!!a.unavailable) - Number(!!b.unavailable) ||
        a.name.localeCompare(b.name),
    )

/** Per-device page state: the hub's origin, the embed showing it and why it failed. */
interface Tab {
  /** `platform\0id` the hub was last asked for, so a late answer for an older one is dropped. */
  target?: string
  origin?: string
  embed?: string
  error?: string
  cssKey?: string
  loading: boolean
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Embeds = ctx.GetService("Embeds")
  const Theme = ctx.GetService("Theme")
  const System = ctx.GetService("System")
  const changed = ctx.CreateSignal()

  const state = {
    loaded: false,
    devices: [] as Device[],
    errors: [] as string[],
    platforms: [] as Platform[],
    /** Why the last list failed: the hub did not start, or it did not answer. */
    error: null as string | null,
    /** The last failed action, shown above the list until dismissed. */
    notice: null as string | null,
    restarting: false,
    warningsOpen: false,
  }
  const pending: Record<string, "starting" | "stopping" | undefined> = {}
  const tabs = new Map<string, Tab>()
  /** Device keys whose tab is open in this window. */
  const known = new Set<string>()
  const tab = (key: string) => {
    let entry = tabs.get(key)
    if (!entry) {
      entry = { loading: false }
      tabs.set(key, entry)
    }
    return entry
  }

  async function call<T>(method: string, input: object): Promise<T> {
    const res = await Server.RpcAsync(RPC_ID, method, input)
    if (!res.ok) {
      const body = res.json as { message?: string; error?: { message?: string } } | undefined
      throw new Error(body?.message ?? body?.error?.message ?? res.error ?? (res.text || `Request failed (${res.status})`))
    }
    const json = res.json as any
    return (json && typeof json === "object" && "output" in json ? json.output : json) as T
  }

  const device = (key: string) => state.devices.find((d) => d.key === key)

  // ---- Embeds ----

  /**
   * Restyles the hub's single-device page to sit inside the panel: the panel's background, no device name pill (the tab
   * toolbar shows it), no floating sidebar toggle (the tab toolbar's Inspector button clicks it), and a smaller, flatter
   * control bar. The hub's markup comes from react-native-web, so these hang on its test ids and ARIA labels.
   */
  const hubCss = () => {
    const background = Theme.Resolve("bg-base")
    const border = Theme.Resolve("border-weak")
    return `
html, body, #root, #root > div, #root section { background: ${background} !important; }
[data-testid="device-frame-anchor"] > div:not([role]):has(> button) { display: none !important; }
[data-floating-sidebar-toggle] { display: none !important; }
[role="toolbar"][aria-label="Device controls"] { zoom: 0.72; }
[role="toolbar"][aria-label="Device controls"] > * {
  background: transparent !important;
  border-color: ${border} !important;
  border-radius: 10px !important;
  box-shadow: none !important;
}
`
  }

  const restyle = (entry: Tab) => {
    if (!entry.embed) return
    const previous = entry.cssKey
    entry.cssKey = Embeds.InsertCss(entry.embed, hubCss()) ?? undefined
    if (previous) Embeds.RemoveCss(entry.embed, previous)
  }

  const closeEmbed = (key: string) => {
    const entry = tabs.get(key)
    if (!entry) return
    if (entry.embed) Embeds.Close(entry.embed)
    tabs.delete(key)
    changed.Fire()
  }

  // Each load drops inserted styles, reloads included: insert again when a load finishes.
  Embeds.Changed.Connect((id) => {
    for (const entry of tabs.values()) {
      if (entry.embed !== id) continue
      const st = Embeds.State(id)
      if (st.loading) entry.loading = true
      else if (entry.loading && st.status === "ready") {
        entry.loading = false
        entry.cssKey = undefined
        restyle(entry)
      }
      changed.Fire()
    }
  })
  Theme.Changed.Connect(() => {
    for (const entry of tabs.values()) restyle(entry)
    changed.Fire()
  })

  /** Starts the device's hub whenever the device runs under a new id (an emulator gets a new serial on each boot). */
  function sync(key: string) {
    const d = device(key)
    const entry = tab(key)
    const target = d?.booted ? `${d.platform}\u0000${d.id}` : undefined
    if (entry.target === target) return
    if (entry.embed) Embeds.Close(entry.embed)
    entry.target = target
    entry.origin = undefined
    entry.embed = undefined
    entry.cssKey = undefined
    entry.error = undefined
    changed.Fire()
    if (!target || !d) return
    task.spawn(async () => {
      try {
        const status = await call<HubStatus>("open", { platform: d.platform, id: d.id })
        if (entry.target !== target) return
        if (!status.origin) {
          entry.error = status.error ?? "The device hub did not start."
          return changed.Fire()
        }
        entry.origin = status.origin
        changed.Fire()
        const id = await Embeds.CreateAsync({
          url: `${status.origin}/`,
          title: d.name,
          backgroundColor: "bg-base",
          css: hubCss(),
        })
        if (entry.target !== target) return Embeds.Close(id)
        entry.embed = id
        entry.loading = true
        changed.Fire()
      } catch (error) {
        if (entry.target !== target) return
        entry.error = message(error)
        changed.Fire()
      }
    })
  }

  // ---- Device list ----

  let inflight: Promise<void> | undefined
  const refresh = () =>
    (inflight ??= (async () => {
      try {
        const list = await call<DeviceList>("list", {})
        state.devices = list.devices
        state.errors = list.errors
        state.platforms = list.platforms
        state.error = null
        state.loaded = true
        for (const key of known) sync(key)
      } catch (error) {
        state.loaded = true
        state.error = message(error)
      } finally {
        inflight = undefined
        changed.Fire()
      }
    })())

  const openList = () => Layout.OpenPanel(PANEL, { instance: LIST_INSTANCE, mode: "select" })

  const openTab = (key: string) => {
    known.add(key)
    Layout.OpenPanel(PANEL, { instance: deviceInstance(key), mode: "select" })
    sync(key)
  }

  /** Boots the device if it is stopped, then opens its tab. */
  async function start(target: Device, open = true) {
    if (pending[target.key]) return
    if (target.booted) return open ? openTab(target.key) : undefined
    if (target.unavailable) {
      state.notice = `${target.name} can't start: ${target.unavailable}`
      return changed.Fire()
    }
    pending[target.key] = "starting"
    changed.Fire()
    try {
      await call("boot", { platform: target.platform, id: target.id })
      await refresh()
      if (open) openTab(target.key)
    } catch (error) {
      state.notice = `Couldn't start ${target.name}: ${message(error)}`
    } finally {
      pending[target.key] = undefined
      changed.Fire()
    }
  }

  async function stop(target: Device) {
    if (pending[target.key]) return
    pending[target.key] = "stopping"
    changed.Fire()
    try {
      await call("shutdown", { platform: target.platform, id: target.id })
      await refresh()
    } catch (error) {
      state.notice = `Couldn't stop ${target.name}: ${message(error)}`
    } finally {
      pending[target.key] = undefined
      changed.Fire()
    }
  }

  async function restart() {
    state.restarting = true
    changed.Fire()
    try {
      await call("restart", {})
    } catch {}
    state.restarting = false
    await refresh()
  }

  // Refresh the list while a panel tab is on screen.
  setInterval(() => {
    const shown = Layout.PanelState(PANEL)
    if (shown === "visible" || shown === "selected") task.spawn(refresh)
  }, POLL_MS)

  // ---- Views ----

  const dot = (running: boolean, starting: boolean) =>
    ui.box({ w: 7, h: 7, radius: 4, fill: starting ? "status-warning" : running ? "status-success" : "text-weak" })

  const phone = (size = 16) => ui.icon("devices:phone", { size, color: "icon-weak" })

  const message_ = (children: (ui.Node | null)[]) =>
    ui.col({ grow: 1, w: "full", align: "center", justify: "center", gap: 10, pad: 24 }, children)

  const status = (d: Device) => {
    const p = pending[d.key]
    return p === "starting" ? "Starting…" : p === "stopping" ? "Stopping…" : d.booted ? "Running" : d.unavailable ? "Unavailable" : "Stopped"
  }

  function deviceRow(view: View, d: Device) {
    const p = pending[d.key]
    const unavailable = !d.booted && !!d.unavailable
    return ui.row(
      {
        key: `row:${d.key}`,
        w: "full",
        align: "center",
        gap: 10,
        px: 10,
        py: 8,
        radius: 8,
        opacity: unavailable ? 0.55 : 1,
        hover: unavailable ? undefined : "surface-hover",
        focusable: !unavailable,
        cursor: unavailable ? "default" : "pointer",
        help: d.booted ? `Open ${d.name}` : (d.unavailable ?? `Start ${d.name}`),
        onPress: unavailable ? undefined : view.Handler(() => void start(d)),
      },
      [
        phone(),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.text(d.name, { weight: "medium", truncate: true, noWrap: true }),
          ui.row({ align: "center", gap: 6 }, [
            dot(d.booted, !!p),
            ui.text([d.version, status(d)].filter(Boolean).join(" · "), {
              size: 12,
              color: "text-weak",
              truncate: true,
              noWrap: true,
            }),
          ]),
        ]),
        unavailable
          ? null
          : ui.row({ align: "center", gap: 4 }, [
              d.booted && !p
                ? ui.iconButton({
                    key: `stop:${d.key}`,
                    icon: "stop",
                    label: `Stop ${d.name}`,
                    help: `Stop ${d.name}`,
                    size: "small",
                    onPress: view.Handler(() => void stop(d)),
                  })
                : null,
              ui.button({
                key: `go:${d.key}`,
                text: d.booted ? "Open" : "Start",
                icon: d.booted ? "square-arrow-top-right" : undefined,
                size: "small",
                loading: !!p,
                onPress: view.Handler(() => void start(d)),
              }),
            ]),
      ],
    )
  }

  function listView(view: View) {
    const hasUnavailable = state.devices.some((d) => d.unavailable && !d.booted)
    const body = !state.loaded
      ? message_([ui.text("Finding devices…", { color: "text-weak" })])
      : state.error
        ? message_([
            ui.icon("warning", { size: 20 }),
            ui.text("The device hub isn't running."),
            ui.text(state.error, { mono: true, size: 12, color: "text-weak", selectable: true, textAlign: "center" }),
            ui.button({
              text: "Restart",
              loading: state.restarting,
              onPress: view.Handler(() => void restart()),
            }),
          ])
        : state.devices.length === 0
          ? message_([phone(28), ui.text("No simulators or emulators were found.", { color: "text-weak" })])
          : ui.col({ w: "full", gap: 16, pad: 10 }, [
              ...PLATFORMS.map((platform) => {
                const devices = sorted(state.devices, platform)
                if (devices.length === 0) return null
                return ui.col({ key: `section:${platform}`, w: "full", gap: 4 }, [
                  ui.row({ align: "center", gap: 6, px: 10, py: 4 }, [
                    phone(14),
                    ui.text(platformLabel(platform), { size: 12, weight: "semibold", color: "text-weak" }),
                  ]),
                  ...devices.map((d) => deviceRow(view, d)),
                ])
              }),
              state.platforms.includes("android") && !state.devices.some((d) => d.platform === "android")
                ? ui.text("No Android virtual devices found. Create one in Android Studio's Device Manager, then refresh.", {
                    size: 12,
                    color: "text-weak",
                    px: 10,
                  })
                : null,
              hasUnavailable
                ? ui.text(
                    `Unavailable simulators can't load their iOS runtime ("${state.devices.find((d) => d.unavailable)?.unavailable}"). This usually happens after an Xcode update; opening Xcode once, or restarting the Mac, reloads the runtimes.`,
                    { size: 12, color: "text-weak", px: 10 },
                  )
                : null,
              state.errors.length > 0
                ? ui.col({ key: "warnings", w: "full", gap: 4 }, [
                    ui.row(
                      {
                        w: "full",
                        align: "center",
                        px: 10,
                        py: 4,
                        radius: 8,
                        hover: "surface-hover",
                        focusable: true,
                        cursor: "pointer",
                        onPress: view.Handler(() => {
                          state.warningsOpen = !state.warningsOpen
                          changed.Fire()
                        }),
                      },
                      [
                        ui.text(`${state.warningsOpen ? "▾" : "▸"} Device discovery warnings (${state.errors.length})`, {
                          size: 12,
                          weight: "medium",
                          color: "text-weak",
                        }),
                      ],
                    ),
                    state.warningsOpen
                      ? ui.text(state.errors.join("\n"), { mono: true, size: 12, color: "text-weak", selectable: true, px: 10 })
                      : null,
                  ])
                : null,
            ])

    return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
      ui.row({ w: "full", align: "center", gap: 4, px: 12, py: 6, border: "border-weak", borderWidth: 1 }, [
        ui.text("Devices", { weight: "medium" }),
        ui.spacer({}),
        ui.iconButton({
          icon: "refresh",
          label: "Refresh devices",
          help: "Refresh devices",
          size: "small",
          onPress: view.Handler(() => void refresh()),
        }),
      ]),
      state.notice
        ? ui.row({ w: "full", align: "center", gap: 8, px: 12, py: 8, fill: "status-danger-bg", role: "alert" }, [
            ui.icon("circle-exclamation", { size: 16, color: "status-danger" }),
            ui.text(state.notice, { grow: 1, shrink: true, size: 12, selectable: true }),
            ui.iconButton({
              icon: "close-small",
              label: "Dismiss",
              size: "small",
              onPress: view.Handler(() => {
                state.notice = null
                changed.Fire()
              }),
            }),
          ])
        : null,
      ui.col({ grow: 1, w: "full", scrollY: true }, [body]),
    ])
  }

  async function powerOff(key: string) {
    const d = device(key)
    if (!d) return
    await stop(d)
    closeEmbed(key)
  }

  function deviceView(view: View, key: string) {
    const d = device(key)
    const entry = tabs.get(key)
    const p = pending[key]
    const name = d?.name ?? fallbackName(key)
    const embed = entry?.embed
    const origin = entry?.origin

    const content = !state.loaded
      ? message_([ui.text(`Finding ${name}…`, { color: "text-weak" })])
      : !d
        ? message_([
            ui.icon("warning", { size: 20 }),
            ui.text(`${name} isn't installed on this machine anymore.`),
            ui.button({ text: "All devices", onPress: view.Handler(openList) }),
          ])
        : p === "starting"
          ? message_([ui.text(`Starting ${name}… This can take a minute.`, { color: "text-weak" })])
          : !d.booted
            ? message_([
                ui.text(`${name} isn't running.`),
                ui.button({
                  text: "Start",
                  variant: "contrast",
                  loading: !!p,
                  onPress: view.Handler(() => void start(d, false)),
                }),
              ])
            : entry?.error
              ? message_([
                  ui.icon("warning", { size: 20 }),
                  ui.text(`Couldn't open ${name}.`),
                  ui.text(entry.error, { mono: true, size: 12, color: "text-weak", selectable: true, textAlign: "center" }),
                ])
              : !embed
                ? message_([ui.text(`Opening ${name}…`, { color: "text-weak" })])
                : ui.embed({ embed, w: "full", grow: 1, label: name })

    return ui.col({ w: "full", h: "full", fill: "bg-base" }, [
      ui.row({ w: "full", align: "center", gap: 4, px: 12, py: 6, border: "border-weak", borderWidth: 1 }, [
        dot(!!d?.booted, !!p),
        ui.text(name, { weight: "medium", truncate: true, noWrap: true, shrink: true, ml: 4 }),
        ui.text(d?.version ?? "", { color: "text-weak", truncate: true, noWrap: true, shrink: true }),
        ui.spacer({}),
        ui.iconButton({ icon: "bullet-list", label: "All devices", help: "All devices", size: "small", onPress: view.Handler(openList) }),
        ui.iconButton({
          icon: "sliders",
          label: "Inspector",
          help: "Inspector",
          size: "small",
          disabled: !embed,
          onPress: view.Handler(() => {
            if (!embed) return
            task.spawn(async () => {
              try {
                await Embeds.EvalAsync(embed, `document.querySelector('[aria-label="Toggle sidebar"]')?.click()`)
              } catch {}
            })
          }),
        }),
        ui.iconButton({
          icon: "refresh",
          label: "Reload",
          help: "Reload",
          size: "small",
          disabled: !embed,
          onPress: view.Handler(() => embed && Embeds.Reload(embed)),
        }),
        ui.iconButton({
          icon: "stop",
          label: "Power off",
          help: "Power off",
          size: "small",
          disabled: !d?.booted || p === "stopping",
          onPress: view.Handler(() => void powerOff(key)),
        }),
        ui.iconButton({
          icon: "square-arrow-top-right",
          label: "Open in browser",
          help: "Open in browser",
          size: "small",
          disabled: !origin,
          onPress: view.Handler(() => origin && System.OpenExternal(origin)),
        }),
      ]),
      content,
    ])
  }

  // ---- Contributions ----

  ctx.AddPanel({
    id: PANEL,
    title: "Devices",
    icon: "monitor",
    wide: true,
    mobile: { title: "Devices", order: 70, kind: "menu", icon: "monitor" },
    list: (_sessionId, open) => {
      const result = open
        .filter((id) => id === LIST_INSTANCE || instanceKey(id) !== undefined)
        .map((id): PanelTab => {
          const key = instanceKey(id)
          if (key === undefined) return { instance: id, title: "Devices", icon: "monitor", fallback: true }
          known.add(key)
          return { instance: id, title: device(key)?.name ?? fallbackName(key), icon: "devices:phone" }
        })
      return result.length > 0 ? result : [{ instance: LIST_INSTANCE, title: "Devices", icon: "monitor", fallback: true }]
    },
    render: (view, props) => {
      const key = instanceKey(props.instance)
      if (!state.loaded && !inflight) task.spawn(refresh)
      const version = `${changed.Version()}:${props.width}:${props.height}`
      return view.Memo(`panel:${props.instance ?? LIST_INSTANCE}`, version, () =>
        key === undefined ? listView(view) : deviceView(view, key),
      )
    },
    onFocus: (props) => {
      const key = instanceKey(props.instance)
      task.spawn(refresh)
      if (key !== undefined) {
        known.add(key)
        sync(key)
      }
    },
    onClose: (props) => {
      const key = instanceKey(props.instance)
      if (key === undefined) return
      known.delete(key)
      closeEmbed(key)
    },
  })

  ctx.AddCommand({
    id: "open",
    title: "Open devices",
    group: "Devices",
    keywords: "simulator emulator ios android device hub",
    requiresSession: true,
    run: openList,
  })

  ctx.AddCommand({
    id: "openDevice",
    title: "Open device…",
    group: "Devices",
    keywords: "simulator emulator ios android device start boot",
    requiresSession: true,
    run: async () => {
      await refresh()
      const key = await Dialog.SelectAsync({
        title: "Open device…",
        placeholder: "Search devices",
        options: state.devices.map((d) => ({
          label: d.name,
          description: `${d.version} · ${d.booted ? "Running" : "Stopped"}`,
          value: d.key,
          group: platformLabel(d.platform),
        })),
      })
      const target = key ? device(key) : undefined
      if (target) void start(target)
    },
  })

  ctx.AddCommand({
    id: "restart",
    title: "Restart device hub",
    group: "Devices",
    keywords: "simulator emulator device hub restart",
    run: () => void restart(),
  })
})
