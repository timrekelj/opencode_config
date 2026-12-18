import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { HistoryPoint, PortInfo, ProcessInfo, Snapshot } from "../src/types"
import { append, bytes, duration, minutes, pct, powerLine, powerSource, pressureLabel, rate } from "./format"

type ViewId = "overview" | "processes" | "opencode" | "ports"
type SortKey = "pid" | "name" | "cpu" | "memory" | "user" | "elapsed"
type Selection = { pid: number; name: string; command: string; self: boolean; port?: number }

const RPC_ID = "task-manager"
const PANEL = "main"
const PAGE = "task-manager"
const ICON = "window-analytics"
const LIMIT = 200
/** The panel counts as visible while it rendered within this many milliseconds. */
const VISIBLE_MS = 6000

const ALERT_CHECK_S = 30
const ALERT_FIRST_S = 10
const CPU_LIMIT = 90
const CPU_CHECKS = 3
/** Seconds a process must have been running, so short compiler jobs don't fire. */
const MIN_ELAPSED = 60

const VIEWS = [
  { id: "overview", label: "Overview" },
  { id: "processes", label: "Processes" },
  { id: "opencode", label: "OpenCode" },
  { id: "ports", label: "Ports" },
]

function errorMessage(error: unknown): string {
  if (!error) return "Unknown error"
  if (typeof error === "string") return error
  const value = error as { message?: unknown; data?: { message?: unknown } }
  if (typeof value.data?.message === "string") return value.data.message
  if (typeof value.message === "string") return value.message
  return String(error)
}

function compact(nodes: (ui.Node | null | undefined | false)[]): ui.Node[] {
  return nodes.filter((n): n is ui.Node => !!n)
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const Store = ctx.GetService("Store")

  const changed = ctx.CreateSignal()
  const refresh = () => changed.Fire()

  // ---------------------------------------------------------------- state
  let stopped = false
  ctx.Disposing.Connect(() => {
    stopped = true
  })

  let view: ViewId = "overview"
  let lastRender = 0
  let lastDir: string | undefined

  let snapshot: Snapshot | undefined
  let history: HistoryPoint[] = []
  let snapshotError: string | undefined
  let processes: ProcessInfo[] | undefined
  let total = 0
  let processError: string | undefined
  let ports: PortInfo[] | undefined
  let portError: string | undefined

  let procSort: SortKey = "cpu"
  let procDir: 1 | -1 = -1
  let ocOnly = false
  let selected: Selection | undefined
  let selectedAddress = ""
  const procQuery = ctx.CreateEditor("")
  const portQuery = ctx.CreateEditor("")
  /** Process ids collapsed in the OpenCode tree; everything starts expanded. */
  let collapsed: string[] = []

  /** The plugin option `alerts: false` turns the alerts off for good and hides the toggle. */
  const alertsAllowed = ctx.options.alerts !== false
  const alertsOn = Store.Value("alerts", true)

  // ------------------------------------------------------------------ rpc
  /** The RPC is answered per location; without a panel, borrow the directory of the routed or any recent session. */
  function directory(): string | undefined {
    const dir = lastDir ?? Sessions.Routed()?.directory ?? Sessions.List()[0]?.directory
    if (dir) lastDir = dir
    return dir
  }

  async function rpc<T>(method: string, input: Record<string, unknown>): Promise<T> {
    const dir = directory()
    const res = await Server.RpcAsync(RPC_ID, method, input, dir ? { directory: dir, timeout: 20 } : { timeout: 20 })
    if (!res.ok) {
      // The remembered directory may be gone; forget it so the next call picks another.
      lastDir = undefined
      const body = res.json as { message?: unknown; data?: { message?: unknown } } | undefined
      throw new Error(errorMessage(body && (body.message || body.data) ? body : res.error || res.text || `HTTP ${res.status}`))
    }
    const json = res.json as any
    return (json && typeof json === "object" && "output" in json ? json.output : json) as T
  }

  // -------------------------------------------------------------- polling
  type Poller = { every: number; wanted: () => boolean; run: () => Promise<void>; last: number; running: boolean }
  const visible = () => System.Now() - lastRender < VISIBLE_MS
  const pollers: Poller[] = []
  const poller = (every: number, wanted: () => boolean, run: () => Promise<void>) => {
    const p: Poller = { every: every * 1000, wanted, run, last: 0, running: false }
    pollers.push(p)
    return () => {
      p.last = 0
    }
  }

  poller(2, visible, async () => {
    // Ask for history on the first load and after a gap (hidden panel); otherwise append the new point.
    const last = history[history.length - 1]
    const needHistory = !last || System.Now() - last.t > 6000
    try {
      const next = await rpc<Snapshot>("snapshot", { history: needHistory })
      snapshot = next
      history = needHistory && next.history ? next.history : append(history, next)
      snapshotError = undefined
    } catch (error) {
      snapshotError = errorMessage(error)
    }
    refresh()
  })

  const refreshProcesses = poller(3, () => visible() && (view === "processes" || view === "opencode"), async () => {
    try {
      const next = await rpc<{ total: number; processes: ProcessInfo[] }>("processes", {})
      processes = next.processes
      total = next.total
      processError = undefined
    } catch (error) {
      processError = errorMessage(error)
    }
    refresh()
  })

  const refreshPorts = poller(5, () => visible() && view === "ports", async () => {
    try {
      const next = await rpc<{ ports: PortInfo[] }>("ports", {})
      ports = next.ports
      portError = undefined
    } catch (error) {
      portError = errorMessage(error)
    }
    refresh()
  })

  task.spawn(async () => {
    while (!stopped) {
      const now = System.Now()
      for (const p of pollers) {
        if (p.running || !p.wanted() || now - p.last < p.every) continue
        p.running = true
        p.last = now
        task.spawn(async () => {
          try {
            await p.run()
          } catch {
            // run records its own error
          } finally {
            p.running = false
          }
        })
      }
      await task.wait(0.5)
    }
  })

  // --------------------------------------------------------------- alerts
  function openPanel() {
    view = "overview"
    if (Sessions.Routed()) Layout.OpenPanel(PANEL)
    else Layout.OpenSettings(PAGE)
    refresh()
  }

  if (alertsAllowed) {
    // Memory pressure and CPU hog alerts: toasts, panel open or not.
    let critical = false
    const hot = new Map<number, number>()
    const told = new Set<number>()
    let first = true
    task.spawn(async () => {
      await task.wait(ALERT_FIRST_S)
      while (!stopped) {
        if (alertsOn.Get()) {
          try {
            const [snap, list] = await Promise.all([
              rpc<Snapshot>("snapshot", { history: false }),
              rpc<{ processes: ProcessInfo[] }>("processes", {}),
            ])

            const pressure = snap.memory?.pressure
            if (pressure === 4 && !critical) {
              critical = true
              Toast.Show({
                title: "Memory pressure is critical",
                description: snap.memory
                  ? `${Math.round((snap.memory.used / snap.memory.total) * 100)}% of memory in use, swap ${Math.round(snap.memory.swapUsed / 1024 ** 2)} MB.`
                  : undefined,
                variant: "error",
                icon: "warning",
                persistent: true,
                actions: [{ label: "Show Task Manager", run: openPanel }],
              })
            } else if (pressure !== undefined && pressure !== 4) critical = false

            const current = new Set<number>()
            for (const p of list.processes) {
              if (p.cpu < CPU_LIMIT || p.elapsed < MIN_ELAPSED) continue
              current.add(p.pid)
              const count = (hot.get(p.pid) ?? 0) + 1
              hot.set(p.pid, count)
              if (count < CPU_CHECKS || told.has(p.pid)) continue
              told.add(p.pid)
              Toast.Show({
                title: `${p.name} is using ${pct(p.cpu)} CPU`,
                description: `PID ${p.pid}${p.opencode ? ", started by OpenCode" : ""}. It has stayed above ${CPU_LIMIT}% for ${CPU_CHECKS} checks.`,
                variant: "error",
                icon: "warning",
                actions: [{ label: "Show Task Manager", run: openPanel }],
              })
            }
            // Only consecutive checks count; a process that cooled down starts over and may warn again later.
            for (const pid of Array.from(hot.keys())) if (!current.has(pid)) hot.delete(pid)
            for (const pid of Array.from(told)) if (!current.has(pid)) told.delete(pid)
          } catch {
            // The server is restarting or the RPC failed: the panel shows why; stay quiet here.
          }
        }
        first = false
        await task.wait(ALERT_CHECK_S)
      }
    })
    void first
  }

  // ----------------------------------------------------------------- kill
  async function kill(target: Selection, force: boolean) {
    const what = `${target.name} (${target.pid})`
    const ok = await Dialog.ConfirmAsync({
      title: force ? `Force quit ${what}?` : `Quit ${what}?`,
      body: force
        ? `Sends SIGKILL. The process can't clean up and unsaved work in it is lost.\n${target.command}`
        : `Sends SIGTERM and asks the process to exit.\n${target.command}`,
      confirmLabel: force ? "Force quit" : "Quit",
      destructive: true,
    })
    if (!ok) return
    try {
      const result = await rpc<{ ok: boolean; message: string }>("kill", { pid: target.pid, force })
      if (result.ok) Toast.Success("Signal sent", result.message)
      else Toast.Error("Could not quit the process", result.message)
    } catch (error) {
      Toast.Error("Could not quit the process", errorMessage(error))
    }
    selected = undefined
    refreshProcesses()
    refreshPorts()
    refresh()
  }

  // ------------------------------------------------------------ ui pieces
  const message = (text: string, tone: "weak" | "danger" = "weak") =>
    ui.row({ w: "full", pad: 16, gap: 8, center: true }, [
      tone === "danger" ? ui.icon("circle-exclamation", { color: "status-danger" }) : ui.box({}),
      ui.text(text, { color: tone === "danger" ? "status-danger" : "text-weak", size: 12 }),
    ])

  const stat = (label: string, value: string) =>
    ui.col({ gap: 1, minW: 0 }, [
      ui.text(label, { size: 11, color: "text-weaker" }),
      ui.text(value, { mono: true, size: 12, noWrap: true }),
    ])

  const stats = (items: (ui.Node | false | undefined)[]) => ui.row({ wrap: true, gap: 16 }, compact(items))

  const big = (text: string, color: ui.Color = "text-strong") => ui.text(text, { size: 20, weight: "semibold", color, tabular: true })

  /** A sparkline from boxes: one bar per sample, newest at the right, scaled to `range` or the series maximum. */
  const spark = (series: { values: (number | null | undefined)[]; color: ui.Color; name: string }[], range?: number[]) => {
    const BARS = 60
    const H = 40
    return ui.col({ w: "full", gap: 2 }, series.map((s) => {
      const values = s.values.slice(-BARS).map((v) => v ?? 0)
      const lo = range ? range[0] : 0
      const hi = range ? range[1] : Math.max(1, ...values)
      return ui.row({ w: "full", h: H, gap: 1, align: "end", fill: "surface-2", radius: 4, clip: true, help: series.length > 1 ? s.name : `${s.name} history` },
        values.map((v) => ui.col({ grow: 1, minW: 0, h: H, justify: "end" }, [
          ui.box({ h: Math.max(1, Math.round((Math.min(hi, Math.max(lo, v)) - lo) / Math.max(1e-9, hi - lo) * H)), fill: s.color }),
        ])),
      )
    }))
  }

  /** A progress bar from two boxes: a track and a fill sized as a percentage. */
  const progress = (value: number, max: number, color: ui.Color, label: string) =>
    ui.row({ w: "full", h: 6, radius: 3, clip: true, fill: "surface-3", help: label }, [
      ui.box({ w: `${Math.round(Math.min(100, Math.max(0, max > 0 ? (value / max) * 100 : 0)))}%`, h: 6, fill: color }),
    ])

  const card = (title: string, badge: ui.Node | undefined, error: string | undefined, body: (ui.Node | false | undefined)[]) =>
    ui.col({ grow: 1, minW: 0, gap: 8, pad: 12, fill: "surface-1", border: "border-weak", radius: 8 }, [
      ui.row({ align: "center", gap: 8 }, compact([ui.text(title, { size: 12, weight: "semibold", color: "text-weak" }), ui.spacer({ grow: 1 }), badge])),
      ...compact([error ? ui.text(error, { size: 12, color: "status-danger" }) : undefined]),
      ...compact(body),
    ])

  const segments = (parts: { label: string; value: number; color: ui.Color }[], totalBytes: number) => {
    const used = parts.reduce((n, p) => n + Math.max(0, p.value), 0)
    return ui.col({ gap: 6 }, [
      ui.row({ h: 8, radius: 4, clip: true, fill: "surface-3" }, [
        ...parts.map((p) => ui.box({ grow: Math.max(0, p.value), h: 8, fill: p.color })),
        ui.box({ grow: Math.max(0, totalBytes - used), h: 8 }),
      ]),
      ui.row(
        { wrap: true, gap: 12 },
        parts.map((p) =>
          ui.row({ gap: 4, align: "center" }, [
            ui.box({ w: 8, h: 8, radius: 4, fill: p.color }),
            ui.text(`${p.label} ${bytes(p.value)}`, { size: 11, color: "text-weak" }),
          ]),
        ),
      ),
    ])
  }

  // ------------------------------------------------------------- overview
  function overview(width: number): ui.Node {
    if (!snapshot) return snapshotError ? message(snapshotError, "danger") : message("Loading…")
    const snap = snapshot
    const errors = snap.errors ?? {}
    const cards: ui.Node[] = []
    const { cpu, memory: mem, gpu, network: net, power } = snap

    cards.push(
      card("CPU", cpu ? big(pct(cpu.total, 0)) : undefined, errors.cpu, [
        cpu && spark([{ name: "CPU", values: history.map((p) => p.cpu), color: "accent" }], [0, 100]),
        cpu &&
          stats([
            stat("User", pct(cpu.user, 1)),
            stat("System", pct(cpu.system, 1)),
            stat("Load 1/5/15", cpu.load.map((l) => l.toFixed(2)).join(" ")),
          ]),
        cpu &&
          ui.row(
            { gap: 2, h: 28, align: "end" },
            cpu.perCore.map((core, i) =>
              ui.col({ grow: 1, minW: 0, h: 28, justify: "end", fill: "surface-2", radius: 2, clip: true, help: `Core ${i + 1}: ${pct(core)}` }, [
                ui.box({ h: Math.max(1, (Math.min(100, Math.max(0, core)) / 100) * 28), fill: "accent" }),
              ]),
            ),
          ),
      ]),
    )

    cards.push(
      card(
        "Memory",
        mem ? ui.row({ px: 6, py: 1, radius: 4, fill: "surface-2" }, [ui.text(`Pressure: ${pressureLabel(mem.pressure)}`, { size: 11, weight: "semibold", color: ({ normal: "status-success", warning: "status-warning", critical: "status-danger" } as const)[pressureLabel(mem.pressure)] })]) : undefined,
        errors.memory,
        mem
          ? [
              ui.row({ gap: 8, align: "end" }, [big(bytes(mem.used)), ui.text(`of ${bytes(mem.total)}`, { size: 12, color: "text-weak" })]),
              segments(
                [
                  { label: "App", value: mem.app, color: "accent" },
                  { label: "Wired", value: mem.wired, color: "status-warning" },
                  { label: "Compressed", value: mem.compressed, color: "status-danger" },
                  { label: "Cached", value: mem.cached, color: "status-info" },
                ],
                mem.total,
              ),
              spark([{ name: "Memory", values: history.map((p) => p.memUsed), color: "status-success" }], [0, mem.total]),
              stats([
                stat("Swap used", mem.swapTotal > 0 ? `${bytes(mem.swapUsed)} / ${bytes(mem.swapTotal)}` : bytes(mem.swapUsed)),
                stat("Free", bytes(mem.free)),
              ]),
            ]
          : [],
      ),
    )

    if (gpu || errors.gpu) {
      cards.push(
        card("GPU", gpu ? big(pct(gpu.utilization, 0)) : undefined, errors.gpu, [
          gpu && ui.text(`${gpu.name ?? "GPU"}${gpu.cores ? ` · ${gpu.cores} cores` : ""}`, { size: 12, color: "text-weak" }),
          gpu && spark([{ name: "GPU", values: history.map((p) => p.gpu), color: "status-info" }], [0, 100]),
          gpu &&
            stats([
              gpu.memoryInUse !== undefined && stat("Memory in use", bytes(gpu.memoryInUse)),
              gpu.renderer !== undefined && stat("Renderer", pct(gpu.renderer)),
              gpu.tiler !== undefined && stat("Tiler", pct(gpu.tiler)),
            ]),
        ]),
      )
    }

    cards.push(
      card("Network", undefined, errors.network, [
        net &&
          ui.row({ wrap: true, gap: 16 }, [
            ui.text(`↓ ${rate(net.rxRate)}`, { mono: true, color: "status-success" }),
            ui.text(`↑ ${rate(net.txRate)}`, { mono: true, color: "status-warning" }),
          ]),
        net &&
          spark([
            { name: "Received", values: history.map((p) => p.netRx), color: "status-success" },
            { name: "Sent", values: history.map((p) => p.netTx), color: "status-warning" },
          ]),
        net && stats([stat("Received", bytes(net.rxTotal)), stat("Sent", bytes(net.txTotal))]),
      ]),
    )

    cards.push(
      card(
        "Disk",
        undefined,
        errors.disks,
        (snap.disks ?? []).map((disk) =>
          ui.col({ gap: 4 }, [
            ui.row({ gap: 8, align: "center" }, [
              ui.text(disk.mount, { size: 12, truncate: true, grow: 1, minW: 0, help: disk.mount }),
              ui.text(`${bytes(disk.used)} used · ${bytes(disk.free)} free`, { size: 11, color: "text-weak", noWrap: true }),
            ]),
            progress(disk.used, disk.total, disk.used / disk.total > 0.9 ? "status-danger" : "accent", `${disk.mount} usage`),
          ]),
        ),
      ),
    )

    if (power || errors.power) {
      const line = power ? powerLine(power) : undefined
      const low = power && (line!.warn || ((power.battery ?? 100) <= 20 && power.state !== "charging"))
      cards.push(
        card("Power", undefined, errors.power, [
          power &&
            power.hasBattery &&
            ui.row({ gap: 8, align: "end", wrap: true }, [
              big(pct(power.battery)),
              ui.text(line!.text, { size: 12, color: line!.warn ? "status-warning" : "text-weak", help: line!.hint }),
            ]),
          power && power.hasBattery && progress(Math.min(100, power.battery ?? 0), 100, low ? "status-danger" : "status-success", "Battery"),
          power && power.hasBattery && !!line!.warn && !!line!.hint && ui.text(line!.hint, { size: 11, color: "status-warning" }),
          power &&
            stats([
              stat("Source", powerSource(power)),
              power.adapter && stat("Adapter", power.adapter.name ? `${power.adapter.name} · ${power.adapter.watts} W` : `${power.adapter.watts} W`),
              power.systemPowerW !== undefined && stat("System draw", `${power.systemPowerW.toFixed(1)} W`),
              power.hasBattery && power.timeRemainingMin !== undefined && stat(power.state === "charging" ? "Until full" : "Remaining", minutes(power.timeRemainingMin)),
              power.health && stat("Cycles", String(power.health.cycleCount)),
              power.health && stat("Health", `${power.health.healthPercent.toFixed(0)}% · ${power.health.maxCapacity}/${power.health.designCapacity} mAh`),
              power.temperatureC !== undefined && stat("Temperature", `${power.temperatureC.toFixed(1)} °C`),
              stat("Thermal", power.thermalLevel === "warning" ? "Throttling" : "Nominal"),
              power.cpuSpeedLimit !== undefined && power.cpuSpeedLimit < 100 && stat("CPU limit", pct(power.cpuSpeedLimit)),
            ]),
        ]),
      )
    }

    // Two columns when the pane is wide enough, one otherwise.
    const columns = width >= 560 ? 2 : 1
    const rows: ui.Node[] = []
    for (let i = 0; i < cards.length; i += columns) {
      const chunk = cards.slice(i, i + columns)
      while (chunk.length < columns) chunk.push(ui.box({ grow: 1, minW: 0 }))
      rows.push(ui.row({ gap: 10, align: "stretch" }, chunk))
    }

    const host = snap.host
    return ui.col({ w: "full", gap: 10, pad: 12 }, [
      ui.row({ wrap: true, gap: 10 }, compact([
        ui.text(host.chip ?? host.model ?? host.hostname, { size: 12, weight: "semibold" }),
        host.chip && host.model ? ui.text(host.model, { size: 12, color: "text-weak" }) : undefined,
        ui.text(host.osVersion, { size: 12, color: "text-weak" }),
        ui.text(`${host.cores} cores`, { size: 12, color: "text-weak" }),
        ui.text(`up ${duration(host.uptime)}`, { size: 12, color: "text-weak" }),
      ])),
      ...rows,
    ])
  }

  // -------------------------------------------------------------- actions
  function actionBar(extra?: ui.Node): ui.Node {
    if (!selected) return ui.text("Select a row to quit it.", { size: 11, color: "text-weaker" })
    const target = selected
    const blocked = "The OpenCode server can't be quit from here"
    return ui.row({ w: "full", gap: 8, align: "center", wrap: true, pad: 8, fill: "surface-1", border: "border-weak", radius: 6 }, compact([
      ui.text(`${target.name} (${target.pid})`, { size: 12, weight: "semibold", truncate: true, minW: 0, grow: 1 }),
      extra,
      ui.button({ text: "Quit", size: "small", variant: "ghost", disabled: target.self, help: target.self ? blocked : "Quit (SIGTERM)", onPress: () => kill(target, false) }),
      target.port === undefined
        ? ui.button({ text: "Force quit", size: "small", variant: "ghost", disabled: target.self, help: target.self ? blocked : "Force quit (SIGKILL)", onPress: () => kill(target, true) })
        : undefined,
    ]))
  }

  const select = (p: ProcessInfo, port?: number) => {
    selected = { pid: p.pid, name: p.name, command: port !== undefined ? `${p.name} (port ${port})` : p.command, self: p.self, port }
  }

  type Col = { key: string; title: string; width: number | "full"; align?: "end"; mono?: boolean; sortable?: boolean }
  type Row = Record<string, string | number>

  /** A table from rows: a header of sort buttons and one pressable row per record. Row keys are `r:<id>`. */
  const table = (opts: { columns: Col[]; rows: Row[]; sortKey?: string; sortDir?: "asc" | "desc"; selectedKey?: string; onSort?: (key: string) => void; onRow: (id: string) => void }) => {
    const cell = (c: Col, node: ui.Node) =>
      ui.row({ w: c.width === "full" ? undefined : c.width, grow: c.width === "full" ? 1 : 0, minW: c.width === "full" ? 80 : undefined, shrink: true, justify: c.align === "end" ? "end" : "start" }, [node])
    return ui.col({ w: "full", gap: 0 }, [
      ui.row({ w: "full", gap: 8, px: 8, py: 4, align: "center" }, opts.columns.map((c) =>
        cell(c, c.sortable && opts.onSort
          ? ui.button({ key: `s:${c.key}`, text: c.title + (opts.sortKey === c.key ? (opts.sortDir === "asc" ? " ↑" : " ↓") : ""), size: "small", variant: "ghost-muted", onPress: () => opts.onSort!(c.key) })
          : ui.text(c.title, { size: 11, color: "text-weaker", noWrap: true })),
      )),
      ui.divider({}),
      ...opts.rows.map((row) =>
        ui.row({ key: `r:${row.id}`, w: "full", gap: 8, px: 8, py: 3, align: "center", radius: 4, cursor: "pointer", fill: opts.selectedKey === String(row.id) ? "surface-3" : undefined, onPress: () => opts.onRow(String(row.id)) },
          opts.columns.map((c) => cell(c, ui.text(String(row[c.key] ?? ""), { size: 12, mono: c.mono, noWrap: true, truncate: true, minW: 0 }))),
        ),
      ),
    ])
  }

  // ------------------------------------------------------------ processes
  function processesView(): ui.Node {
    if (!processes) return processError ? message(processError, "danger") : message("Loading…")
    const q = procQuery.Text().trim().toLowerCase()
    const key = procSort
    const d = procDir
    const matches = processes
      .filter(
        (p) =>
          (!ocOnly || p.opencode) &&
          (!q || p.name.toLowerCase().includes(q) || p.command.toLowerCase().includes(q) || String(p.pid) === q || String(p.pid).startsWith(q)),
      )
      .sort((a, b) => {
        const x = a[key]
        const y = b[key]
        const c = typeof x === "string" ? (x < (y as string) ? -1 : x > (y as string) ? 1 : 0) : (x as number) - (y as number)
        return c * d || a.pid - b.pid
      })
    const shown = matches.slice(0, LIMIT)
    const byPid = new Map<string, ProcessInfo>()
    const rows = shown.map((p) => {
      byPid.set(String(p.pid), p)
      return {
        id: String(p.pid),
        name: p.name + (p.self ? "  · server" : p.opencode ? "  · OpenCode" : ""),
        pid: p.pid,
        cpu: pct(p.cpu, 1),
        memory: bytes(p.memory),
        user: p.user,
        elapsed: duration(p.elapsed),
      }
    })

    return ui.col({ w: "full", gap: 8, pad: 12 }, [
      ui.row({ gap: 12, align: "center", wrap: true }, [
        ui.field({ editor: procQuery, placeholder: "Search name, command or PID", size: "small", grow: 1, minW: 160, label: "Search processes" }),
        ui.checkbox({
          text: "OpenCode only",
          checked: ocOnly,
          onChange: (ev) => {
            ocOnly = ev.checked === true
            refresh()
          },
        }),
      ]),
      actionBar(),
      table({
        sortKey: procSort,
        sortDir: procDir === 1 ? "asc" : "desc",
        selectedKey: selected && selected.port === undefined ? String(selected.pid) : undefined,
        columns: [
          { key: "name", title: "Name", width: "full", sortable: true },
          { key: "pid", title: "PID", width: 64, align: "end", mono: true, sortable: true },
          { key: "cpu", title: "CPU", width: 64, align: "end", mono: true, sortable: true },
          { key: "memory", title: "Memory", width: 80, align: "end", mono: true, sortable: true },
          { key: "user", title: "User", width: 80, sortable: true },
          { key: "elapsed", title: "Elapsed", width: 72, align: "end", sortable: true },
        ],
        rows,
        onSort: (next) => {
          const key = next as SortKey
          if (key === procSort) procDir = procDir === 1 ? -1 : 1
          else {
            procSort = key
            procDir = key === "name" || key === "user" || key === "pid" ? 1 : -1
          }
          refresh()
        },
        onRow: (id) => {
          const p = byPid.get(id)
          if (!p) return
          if (selected && selected.pid === p.pid && selected.port === undefined) selected = undefined
          else select(p)
          refresh()
        },
      }),
      ui.text(
        `Showing ${shown.length} of ${matches.length} matching (${total} processes in total)${matches.length > LIMIT ? ". Narrow the search to see the rest." : ""}`,
        { size: 11, color: "text-weak" },
      ),
    ])
  }

  // --------------------------------------------------------- OpenCode tree
  type TreeRow = { id: string; depth: number; p: ProcessInfo; hasKids: boolean }

  function buildTree(list: ProcessInfo[]) {
    const mine = list.filter((p) => p.opencode)
    const ids = new Set(mine.map((p) => p.pid))
    const children = new Map<number, ProcessInfo[]>()
    for (const p of mine) {
      if (!ids.has(p.ppid) || p.ppid === p.pid) continue
      const siblings = children.get(p.ppid) ?? []
      siblings.push(p)
      children.set(p.ppid, siblings)
    }
    const order = (a: ProcessInfo, b: ProcessInfo) => b.cpu - a.cpu || b.memory - a.memory
    const roots = mine.filter((p) => !ids.has(p.ppid) || p.ppid === p.pid).sort((a, b) => Number(b.self) - Number(a.self) || order(a, b))
    const seen = new Set<number>()
    const byPid = new Map<string, ProcessInfo>()
    const rows: TreeRow[] = []
    const walk = (p: ProcessInfo, depth: number) => {
      if (seen.has(p.pid)) return
      seen.add(p.pid)
      byPid.set(String(p.pid), p)
      const kids = (children.get(p.pid) ?? []).slice().sort(order)
      rows.push({ id: String(p.pid), depth, p, hasKids: kids.length > 0 })
      if (collapsed.indexOf(String(p.pid)) >= 0) return
      for (const child of kids) walk(child, depth + 1)
    }
    for (const root of roots) walk(root, 0)
    return { rows, byPid, list: mine }
  }

  function openCodeView(): ui.Node {
    if (!processes) return processError ? message(processError, "danger") : message("Loading…")
    const tree = buildTree(processes)
    const cpu = tree.list.reduce((n, p) => n + p.cpu, 0)
    const memory = tree.list.reduce((n, p) => n + p.memory, 0)
    return ui.col({ w: "full", gap: 8, pad: 12 }, [
      ui.row({ gap: 24 }, [
        ui.col({ gap: 1 }, [ui.text("Processes", { size: 11, color: "text-weaker" }), big(String(tree.list.length))]),
        ui.col({ gap: 1 }, [ui.text("CPU", { size: 11, color: "text-weaker" }), big(pct(cpu, 1))]),
        ui.col({ gap: 1 }, [ui.text("Memory", { size: 11, color: "text-weaker" }), big(bytes(memory))]),
      ]),
      ui.text("The OpenCode server and everything it started: shells, MCP servers, language servers and dev servers.", { size: 11, color: "text-weak" }),
      actionBar(),
      ui.col({ w: "full", gap: 0 }, tree.rows.map((r) => {
        const isSelected = !!selected && selected.port === undefined && selected.pid === r.p.pid
        return ui.row({ key: `n:${r.id}`, w: "full", gap: 6, pl: 8 + r.depth * 14, pr: 8, py: 3, align: "center", radius: 4, cursor: "pointer", fill: isSelected ? "surface-3" : undefined,
          onPress: () => {
            if (selected && selected.pid === r.p.pid && selected.port === undefined) selected = undefined
            else select(r.p)
            refresh()
          } }, [
          r.hasKids
            ? ui.iconButton({ key: `t:${r.id}`, icon: collapsed.indexOf(r.id) >= 0 ? "chevron-right" : "chevron-down", size: "small", variant: "ghost", label: "Toggle children",
                onPress: () => {
                  collapsed = collapsed.indexOf(r.id) >= 0 ? collapsed.filter((id) => id !== r.id) : collapsed.concat(r.id)
                  refresh()
                } })
            : ui.box({ w: 24 }),
          ui.col({ grow: 1, minW: 0, gap: 1 }, [
            ui.row({ gap: 6, align: "center" }, compact([
              ui.text(r.p.name, { size: 12, weight: "semibold", noWrap: true, truncate: true, minW: 0 }),
              r.p.self ? ui.text("server", { size: 11, color: "text-weak" }) : undefined,
            ])),
            ui.text(`PID ${r.p.pid} · CPU ${pct(r.p.cpu, 1)} · ${bytes(r.p.memory)} · ${r.p.user} · ${duration(r.p.elapsed)}`, { size: 11, color: "text-weak", noWrap: true, truncate: true, minW: 0 }),
          ]),
        ])
      })),
    ])
  }

  // ---------------------------------------------------------------- ports
  function portsView(): ui.Node {
    const body = (() => {
      if (!ports) return portError ? message(portError, "danger") : message("Loading…")
      const q = portQuery.Text().trim().toLowerCase()
      const list = ports
        .filter((p) => !q || String(p.port).includes(q) || p.name.toLowerCase().includes(q) || String(p.pid) === q || p.address.includes(q))
        .sort((a, b) => a.port - b.port || a.pid - b.pid)
      if (!list.length) return message("No listening ports found.")
      const byId = new Map<string, PortInfo>()
      const rows = list.map((p) => {
        const id = `${p.port}:${p.pid}:${p.address}`
        byId.set(id, p)
        return { id, port: p.port, address: p.address, name: p.name + (p.opencode ? "  · OpenCode" : ""), pid: p.pid }
      })
      return table({
        selectedKey: selected && selected.port !== undefined ? `${selected.port}:${selected.pid}:${selectedAddress}` : undefined,
        columns: [
          { key: "port", title: "Port", width: 64, align: "end", mono: true },
          { key: "address", title: "Address", width: 110, mono: true },
          { key: "name", title: "Process", width: "full" },
          { key: "pid", title: "PID", width: 64, align: "end", mono: true },
        ],
        rows,
        onRow: (id) => {
          const p = byId.get(id)
          if (!p) return
          if (selected && selected.port === p.port && selected.pid === p.pid) selected = undefined
          else {
            selected = { pid: p.pid, name: p.name, command: `${p.name} (port ${p.port})`, self: false, port: p.port }
            selectedAddress = p.address
          }
          refresh()
        },
      })
    })()

    const open =
      selected && selected.port !== undefined
        ? ui.button({ text: "Open", size: "small", variant: "ghost", help: `Open http://localhost:${selected.port}`, onPress: () => System.OpenExternal(`http://localhost:${selected!.port}`) })
        : undefined

    return ui.col({ w: "full", gap: 8, pad: 12 }, [
      ui.field({ editor: portQuery, placeholder: "Search port, process or PID", size: "small", w: "full", label: "Search ports" }),
      actionBar(open),
      body,
    ])
  }

  // ----------------------------------------------------------------- root
  function root(v: View, props: { width?: number; directory?: string }, variant: "panel" | "page"): ui.Node {
    lastRender = System.Now()
    if (props.directory) lastDir = props.directory
    const width = props.width ?? (variant === "page" ? 720 : 480)
    return v.Memo(
      `tm:${variant}`,
      `${changed.Version()}:${procQuery.Version()}:${portQuery.Version()}:${alertsOn.Version()}:${Math.round(width / 40)}:${v.dark}`,
      () =>
        ui.col({ w: "full", h: variant === "panel" ? "full" : undefined, gap: 0, fill: variant === "panel" ? "bg-base" : undefined }, [
          ui.row({ w: "full", px: 12, pt: 10, gap: 8, align: "center" }, compact([
            ui.row({ gap: 4 }, VIEWS.map((item) =>
              ui.button({
                key: `tab:${item.id}`,
                text: item.label,
                size: "small",
                variant: view === item.id ? "neutral" : "ghost",
                pressed: view === item.id,
                onPress: () => {
                  view = item.id as ViewId
                  selected = undefined
                  refreshProcesses()
                  refreshPorts()
                  refresh()
                },
              }),
            )),
            ui.spacer({ grow: 1 }),
            alertsAllowed
              ? ui.checkbox({
                  text: "Alerts",
                  checked: alertsOn.Get(),
                  help: "Notify when memory pressure is critical or a process stays above 90% CPU",
                  onChange: (ev) => alertsOn.Set(ev.checked === true),
                })
              : undefined,
          ])),
          ui.col({ w: "full", grow: 1, scrollY: true }, [
            view === "overview" ? overview(width) : view === "processes" ? processesView() : view === "opencode" ? openCodeView() : portsView(),
          ]),
        ]),
    ) as ui.Node
  }

  // ------------------------------------------------------- contributions
  ctx.AddPanel({
    id: PANEL,
    title: "Task Manager",
    description: "CPU, memory, GPU, network, processes and ports",
    icon: ICON,
    order: 71,
    fallback: true,
    mobile: { title: "Task Manager", order: 71, kind: "menu", icon: ICON },
    render: (v, props) => root(v, props, "panel"),
  })

  ctx.AddCommand({
    id: "open",
    title: "Show Task Manager",
    group: "Task Manager",
    keywords: "task manager activity monitor cpu memory gpu processes ports kill network disk battery",
    run: () => {
      if (Sessions.Routed()) Layout.OpenPanel(PANEL)
      else Layout.OpenSettings(PAGE)
    },
  })

  ctx.AddSettingsPage({
    id: PAGE,
    title: "Task Manager",
    icon: ICON,
    description: "CPU, memory, GPU, network, processes and ports",
    entries: [
      {
        id: PAGE,
        title: "Task Manager",
        description: "CPU, memory, GPU, network, processes and ports",
        keywords: "task manager activity monitor cpu memory gpu processes ports kill",
      },
    ],
    render: (v) => root(v, {}, "page"),
  })
})
