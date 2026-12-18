import ui from "@opencode/ui"
import type { BranchInfo, Graph, GraphCommit, GraphScope, RepoStatus } from "../src/types"
import type { App } from "./app"
import { describeError } from "./classify"
import { newBranchFlow, runAction, switchTo } from "./flows"
import { laneColor, layoutGraph, ROW_H } from "./graph"
import { ago, ellipsizeMiddle } from "./util"

const SCOPES: { id: GraphScope; label: string; icon: string }[] = [
  { id: "local", label: "Local", icon: "branch" },
  { id: "current", label: "Current", icon: "branch-out" },
  { id: "all", label: "All", icon: "globe" },
]

const agoUnix = (time: number) => ago(new Date(time * 1000).toISOString())

type Layout = ReturnType<typeof layoutGraph>

/** Everything one open Branches tab shows, kept per session so it survives re-renders. */
interface PanelData {
  dir: string
  editor: Editor
  scope: GraphScope
  showRemotes: boolean
  busy: boolean
  /** Which error panels have their raw details open. */
  details: Set<string>
  repo?: RepoStatus
  branches?: BranchInfo[]
  graph?: Graph
  layout?: Layout
  repoError?: unknown
  branchesError?: unknown
  graphError?: unknown
  loading: boolean
  graphLoading: boolean
  /** Bumped by the refresh button. */
  version: number
  loadedKey?: string
  /** Latest request wins, so a slow response can't overwrite a newer one. */
  seq: number
  graphSeq: number
}

export function createPanel(app: App) {
  const panels = new Map<string, PanelData>()

  const data = (sessionId: string, dir: string): PanelData => {
    let d = panels.get(sessionId)
    if (!d) {
      const editor = app.ctx.CreateEditor("")
      editor.Changed.Connect(() => app.changed.Fire())
      d = {
        dir,
        editor,
        scope: "all",
        showRemotes: false,
        busy: false,
        details: new Set(),
        loading: false,
        graphLoading: false,
        version: 0,
        seq: 0,
        graphSeq: 0,
      }
      panels.set(sessionId, d)
    }
    d.dir = dir
    return d
  }

  // --- loading -----------------------------------------------------------------------------------------------------

  const loadGraph = async (d: PanelData) => {
    const seq = ++d.graphSeq
    const dir = d.dir
    d.graphLoading = true
    app.changed.Fire()
    try {
      const graph = await app.git.graph(dir, d.scope, app.graphLimit)
      if (seq !== d.graphSeq) return
      d.graph = graph
      d.layout = layoutGraph(graph.commits)
      d.graphError = undefined
    } catch (error) {
      if (seq !== d.graphSeq) return
      d.graphError = error
    }
    d.graphLoading = false
    app.changed.Fire()
  }

  const load = async (d: PanelData) => {
    const seq = ++d.seq
    const dir = d.dir
    d.loading = true
    app.changed.Fire()
    const [repo, branches] = await Promise.allSettled([app.git.repo(dir), app.git.branches(dir)])
    if (seq !== d.seq) return
    if (repo.status === "fulfilled") {
      d.repo = repo.value
      d.repoError = undefined
    } else d.repoError = repo.reason
    if (branches.status === "fulfilled") {
      d.branches = branches.value
      d.branchesError = undefined
    } else d.branchesError = branches.reason
    d.loading = false
    app.changed.Fire()
    // The graph waits for the branches, as a failed repo would only fail it again.
    if (branches.status === "fulfilled") void loadGraph(d)
  }

  const ensureLoaded = (d: PanelData) => {
    const key = `${d.dir}\n${d.version}\n${app.tick()}`
    if (d.loadedKey === key) return
    d.loadedKey = key
    task.defer(() => void load(d))
  }

  const refresh = (d: PanelData) => {
    d.version++
    app.changed.Fire()
  }

  // --- actions -----------------------------------------------------------------------------------------------------

  const run = async (d: PanelData, action: string, fn: () => Promise<unknown>, success?: string) => {
    d.busy = true
    app.changed.Fire()
    try {
      // runAction bumps the tick, which every panel's load key reads: one refresh round per action.
      await runAction(app, d.dir, action, fn, success)
    } finally {
      d.busy = false
      app.changed.Fire()
    }
  }

  const renameBranch = async (d: PanelData, b: BranchInfo) => {
    const name = await app.Dialog.PromptAsync({ title: `Rename ${b.name}`, initial: b.name, placeholder: "new-name" })
    if (name == null || name === b.name) return
    await run(d, "Rename branch", () => app.git.rename(d.dir, name, b.current ? undefined : b.name), `Renamed to ${name}`)
  }

  const deleteBranch = async (d: PanelData, b: BranchInfo) => {
    const ok = await app.Dialog.ConfirmAsync({
      title: `Delete ${b.name}?`,
      body: b.merged
        ? "The branch is merged into the current branch; deleting it loses no commits."
        : "The branch is NOT merged into the current branch; deleting it discards its unmerged commits.",
      confirmLabel: "Delete",
      destructive: true,
    })
    if (!ok) return
    await run(d, "Delete branch", () => app.git.delete(d.dir, b.name, !b.merged), `Deleted ${b.name}`)
  }

  const mergeBranch = async (d: PanelData, b: BranchInfo) => {
    if (b.current) return
    const current = d.branches?.find((x) => !x.remote && x.current)?.name ?? "HEAD"
    const ok = await app.Dialog.ConfirmAsync({
      title: `Merge ${b.name} into ${current}?`,
      body: "Runs git merge --no-edit. Conflicts are reported and left for you to resolve.",
      confirmLabel: "Merge",
    })
    if (!ok) return
    await run(d, "Merge", () => app.git.merge(d.dir, b.name), `Merged ${b.name} into ${current}`)
  }

  type Entry = MenuEntry & { run?: () => void }

  /** Opens a menu beside the element with `anchorKey` and runs the picked entry. */
  const openMenu = (anchorKey: string, entries: Entry[], align: "start" | "end" = "end") => {
    task.spawn(async () => {
      const id = await app.Menu.OpenAsync({
        anchorKey,
        side: "bottom",
        align,
        items: entries.map(({ run: _run, ...entry }) => entry),
      })
      if (id == null) return
      entries.find((e) => e.id === id)?.run?.()
    })
  }

  const separator: Entry = { kind: "separator" }

  const branchEntries = (d: PanelData, b: BranchInfo): Entry[] =>
    b.remote
      ? [{ id: "checkout", title: "Checkout as local branch", icon: "branch", run: () => void switchTo(app, d.dir, b) }]
      : [
          {
            id: "checkout",
            title: b.current ? "Current branch" : "Checkout",
            icon: "branch",
            enabled: !(b.current || b.worktree),
            run: () => void switchTo(app, d.dir, b),
          },
          { id: "rename", title: "Rename", icon: "edit", run: () => void renameBranch(d, b) },
          {
            id: "merge",
            title: "Merge into current",
            icon: "branch-out",
            enabled: !(b.current || b.worktree),
            run: () => void mergeBranch(d, b),
          },
          separator,
          { id: "delete", title: "Delete", icon: "trash", danger: true, enabled: !b.current, run: () => void deleteBranch(d, b) },
        ]

  const commitEntries = (d: PanelData, c: GraphCommit): Entry[] => [
    {
      id: "copy",
      title: "Copy hash",
      icon: "copy",
      run: () => {
        app.System.CopyText(c.hash)
        app.Toast.Show({ variant: "success", title: "Copied commit hash" })
      },
    },
    {
      id: "branch",
      title: "New branch here…",
      icon: "plus",
      run: () =>
        void (async () => {
          const name = await app.Dialog.PromptAsync({ title: "New branch", placeholder: "feature/my-change" })
          if (name == null) return
          await run(d, "Create branch", () => app.git.create(d.dir, name, c.hash), `Created ${name} at ${c.hash.slice(0, 7)}`)
        })(),
    },
    { id: "show", title: "Show details", icon: "eye", run: () => app.openCommit(d.dir, c) },
  ]

  // --- view --------------------------------------------------------------------------------------------------------

  const errorState = (view: View, d: PanelData, scopeKey: string, error: unknown, loading: boolean): UiNode => {
    const info = describeError(error, d.dir)
    const open = d.details.has(scopeKey)
    const danger = info.kind === "unknown" || info.kind === "unavailable"
    return ui.col({ align: "center", gap: 10, maxW: 440, px: 20, py: 32, role: "alert" }, [
      ui.col({ w: 44, h: 44, radius: 22, center: true, fill: danger ? "status-danger-bg" : "surface-2" }, [
        ui.icon(info.icon, { size: 20, color: danger ? "status-danger" : "text-weak" }),
      ]),
      ui.text(info.title, { size: 15, weight: "medium", textAlign: "center", wrap: true }),
      ui.text(info.hint, { size: 12, color: "text-weak", textAlign: "center", wrap: true }),
      info.command
        ? ui.row({ align: "center", gap: 4, pl: 10, pr: 4, py: 3, radius: 6, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
            ui.text(info.command, { mono: true, size: 12, noWrap: true }),
            ui.iconButton({
              key: `${scopeKey}:copy-command`,
              icon: "copy",
              label: "Copy command",
              help: "Copy",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => {
                app.System.CopyText(info.command!)
                app.Toast.Show({ variant: "success", title: "Copied" })
              }),
            }),
          ])
        : null,
      ui.row({ gap: 6, wrap: true, justify: "center" }, [
        info.retry
          ? ui.button({
              key: `${scopeKey}:retry`,
              text: "Retry",
              icon: "refresh",
              size: "small",
              variant: "contrast",
              loading,
              onPress: view.Handler(() => refresh(d)),
            })
          : null,
        ui.button({
          key: `${scopeKey}:details`,
          text: open ? "Hide details" : "Details",
          size: "small",
          variant: "ghost-muted",
          onPress: view.Handler(() => {
            if (open) d.details.delete(scopeKey)
            else d.details.add(scopeKey)
            app.changed.Fire()
          }),
        }),
      ]),
      open
        ? ui.row({ align: "start", gap: 4, w: "full", pl: 10, pr: 4, py: 8, radius: 6, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
            ui.text(info.raw, { mono: true, size: 12, color: "text-weak", wrap: true, selectable: true, grow: 1, shrink: true }),
            ui.iconButton({
              key: `${scopeKey}:copy-error`,
              icon: "copy",
              label: "Copy error",
              variant: "ghost",
              size: "small",
              onPress: view.Handler(() => app.System.CopyText(info.raw)),
            }),
          ])
        : null,
    ])
  }

  const sectionTitle = (title: string, count: number, trailing: UiNode | null): UiNode =>
    ui.row({ align: "center", gap: 6, px: 8, pt: 8, pb: 6 }, [
      ui.text(title, { size: 12, weight: "medium", color: "text-weak" }),
      ui.badge({ text: String(count) }),
      ui.spacer({ grow: 1 }),
      trailing,
    ])

  const loader = () => ui.col({ w: "full", center: true, py: 48 }, [ui.loader()])
  const empty = (text: string) => ui.col({ w: "full", center: true, py: 48, px: 20 }, [ui.text(text, { color: "text-weak" })])

  const branchRow = (view: View, d: PanelData, b: BranchInfo): UiNode => {
    const track =
      b.upstream || b.remote
        ? [
            b.ahead > 0
              ? ui.row({ align: "center", gap: 1 }, [
                  ui.icon("arrow-up", { size: 12, color: "status-success" }),
                  ui.text(String(b.ahead), { size: 11, color: "status-success", tabular: true }),
                ])
              : null,
            b.behind > 0
              ? ui.row({ align: "center", gap: 1 }, [
                  ui.icon("arrow-down-to-line", { size: 12, color: "status-warning" }),
                  ui.text(String(b.behind), { size: 11, color: "status-warning", tabular: true }),
                ])
              : null,
          ]
        : []
    return ui.row(
      {
        key: `b:${b.name}`,
        align: "center",
        gap: 7,
        px: 8,
        py: 5,
        radius: 6,
        fill: b.current ? "surface-1" : undefined,
        hover: "surface-hover",
        help: b.subject,
      },
      [
        ui.icon(b.remote ? "globe" : "branch", { size: 14, color: "icon-weak" }),
        ui.text(b.name, { mono: true, size: 12, truncate: true, maxW: 220 }),
        b.current ? ui.badge({ text: "current" }) : null,
        b.worktree ? ui.badge({ text: "worktree", help: "Checked out in another worktree" }) : null,
        ...track,
        ui.spacer({ grow: 1 }),
        ui.text(b.subject, { size: 11, color: "text-weak", truncate: true, shrink: true }),
        ui.iconButton({
          key: `bm:${b.name}`,
          icon: "dot-grid",
          label: `Actions for ${b.name}`,
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => openMenu(`bm:${b.name}`, branchEntries(d, b))),
        }),
      ],
    )
  }

  const refBadge = (ref: string): UiNode =>
    ui.badge({
      text: ref.startsWith("HEAD -> ") ? `HEAD → ${ref.slice(8)}` : ref,
    })

  const commitRow = (view: View, d: PanelData, c: GraphCommit, lane?: UiNode): UiNode =>
    ui.row({ key: `c:${c.hash}`, h: ROW_H, align: "center", gap: 6, pr: 4, radius: 6, hover: "surface-hover" }, [
      lane ?? null,
      ui.text(c.subject, { size: 12, truncate: true, shrink: true, help: c.subject }),
      ...c.refs.map(refBadge),
      ui.spacer({ grow: 1 }),
      ui.text(`${c.author} · ${agoUnix(c.time)} · ${c.hash.slice(0, 7)}`, {
        size: 11,
        color: "text-weak",
        truncate: true,
        shrink: true,
      }),
      ui.iconButton({
        key: `cm:${c.hash}`,
        icon: "dot-grid",
        label: `Actions for ${c.hash.slice(0, 7)}`,
        variant: "ghost",
        size: "small",
        onPress: view.Handler(() => openMenu(`cm:${c.hash}`, commitEntries(d, c))),
      }),
    ])

  /** Per-row lane cells for one layout, built once: verticals, merge/join bars and the commit dot. */
  const cellCache = new WeakMap<Layout, Map<number, UiNode[]>>()
  const gutterCells = (g: Layout): Map<number, UiNode[]> => {
    const hit = cellCache.get(g)
    if (hit) return hit
    const rows = new Map<number, UiNode[]>()
    const add = (row: number, node: UiNode) => {
      const list = rows.get(row)
      if (list) list.push(node)
      else rows.set(row, [node])
    }
    const half = ROW_H / 2
    const LINE = 2
    for (const v of g.verticals) {
      const fill = ui.hex(laneColor(v.lane))
      for (let r = v.fromRow; r <= Math.min(v.toRow, g.rows.length - 1); r++) {
        const top = r === v.fromRow ? half : 0
        const bottom = r === v.toRow ? half : ROW_H
        add(r, ui.box({ key: `v${v.lane}:${r}`, w: LINE, h: bottom - top, fill, pin: { left: g.x(v.lane) - LINE / 2, top } }, []))
      }
    }
    for (const e of g.edges) {
      if (e.fromLane === e.toLane) continue
      const row = g.rows[e.fromRow]?.lane === e.fromLane ? e.fromRow : e.toRow
      if (row >= g.rows.length) continue
      const fill = ui.hex(laneColor(e.fromLane))
      const left = Math.min(g.x(e.fromLane), g.x(e.toLane))
      add(row, ui.box({ key: `h${e.fromLane}-${e.toLane}:${row}`, w: Math.abs(g.x(e.toLane) - g.x(e.fromLane)), h: LINE, fill, pin: { left, top: half - LINE / 2 } }, []))
    }
    for (const r of g.rows) {
      const size = r.commit.head ? 10 : 8
      add(
        r.index,
        ui.box({
          key: `d${r.index}`,
          w: size,
          h: size,
          radius: size / 2,
          fill: ui.hex(laneColor(r.lane)),
          pin: { left: g.x(r.lane) - size / 2, top: half - size / 2 },
        }, []),
      )
    }
    cellCache.set(g, rows)
    return rows
  }

  /** The lane lines, merge bars and commit dot of one row, as pinned boxes in a fixed-size gutter. */
  const gutter = (g: Layout, row: number): UiNode =>
    ui.box({ key: `g:${row}`, w: g.width, h: ROW_H, shrink: false }, gutterCells(g).get(row) ?? [])

  const build = (view: View, d: PanelData): UiNode => {
    const q = d.editor.Text().trim().toLowerCase()
    const branches = d.branches ?? []
    const locals = branches.filter((b) => !b.remote)
    const remotes = branches.filter((b) => b.remote)
    const failure = d.repoError ?? d.branchesError
    const shownBranches = branches.filter((b) => {
      if (b.remote && !d.showRemotes) return false
      if (!q) return true
      return b.name.toLowerCase().includes(q) || b.subject.toLowerCase().includes(q)
    })

    // The graph is laid out over the full history; a search lists the matching rows without it, as their lanes
    // wouldn't connect.
    const rows = d.layout?.rows ?? []
    const shownRows = !q
      ? rows
      : rows.filter(
          ({ commit: c }) =>
            c.subject.toLowerCase().includes(q) ||
            c.hash.startsWith(q) ||
            c.author.toLowerCase().includes(q) ||
            c.refs.some((r) => r.toLowerCase().includes(q)),
        )

    const toolbar = ui.row({ align: "center", gap: 6, pl: 14, pr: 10, pt: 10, pb: 6 }, [
      ui.button({
        key: "branch-picker",
        icon: "branch",
        text: ellipsizeMiddle(d.repo?.branch ?? "…"),
        size: "small",
        variant: "neutral",
        disabled: d.loading,
        menuTrigger: true,
        onPress: view.Handler(() =>
          openMenu(
            "branch-picker",
            [
              ...locals.map(
                (b): Entry => ({
                  id: `co:${b.name}`,
                  title: b.name,
                  icon: b.current ? "check" : "branch",
                  run: () => void switchTo(app, d.dir, b),
                }),
              ),
              separator,
              { id: "new", title: "New branch…", icon: "plus", run: () => void newBranchFlow(app, d.dir) },
            ],
            "start",
          ),
        ),
      }),
      d.repo?.nameWithOwner ? ui.text(d.repo.nameWithOwner, { size: 12, color: "text-weak", truncate: true, shrink: true }) : null,
      ui.spacer({ grow: 1 }),
      ui.iconButton({
        key: "repo-actions",
        icon: "cloud-upload",
        label: "Repository actions",
        help: "Fetch, pull, push",
        variant: "ghost",
        size: "small",
        disabled: d.busy,
        menuTrigger: true,
        onPress: view.Handler(() =>
          openMenu("repo-actions", [
            { id: "fetch", title: "Fetch", icon: "download", run: () => void run(d, "Fetch", () => app.git.fetch(d.dir)) },
            { id: "pull", title: "Pull", icon: "download", run: () => void run(d, "Pull", () => app.git.pull(d.dir), "Up to date") },
            { id: "push", title: "Push", icon: "cloud-upload", run: () => void run(d, "Push", () => app.git.push(d.dir)) },
          ]),
        ),
      }),
      ui.iconButton({
        key: "refresh",
        icon: "refresh",
        label: "Refresh",
        help: "Refresh",
        variant: "ghost",
        size: "small",
        disabled: d.loading,
        onPress: view.Handler(() => refresh(d)),
      }),
      ui.iconButton({
        key: "new-branch",
        icon: "plus",
        label: "New branch",
        help: "New branch",
        variant: "ghost",
        size: "small",
        disabled: d.busy,
        onPress: view.Handler(() => void newBranchFlow(app, d.dir)),
      }),
    ])

    const search = failure
      ? null
      : ui.col({ px: 10, pb: 8 }, [
          ui.field({
            key: "search",
            editor: d.editor,
            label: "Search branches and commits",
            placeholder: "Search branches, commits, authors",
            variant: "filter",
            clearable: true,
            w: "full",
          }),
        ])

    const branchesSection = ui.col({ px: 6, pt: 4, pb: 10 }, [
      sectionTitle(
        "Branches",
        shownBranches.length,
        remotes.length > 0
          ? ui.button({
              key: "toggle-remotes",
              text: d.showRemotes ? "Hide remotes" : `Remotes (${remotes.length})`,
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                d.showRemotes = !d.showRemotes
                app.changed.Fire()
              }),
            })
          : null,
      ),
      d.branches === undefined && !d.branchesError ? loader() : null,
      ...shownBranches.map((b) => branchRow(view, d, b)),
      d.branches && shownBranches.length === 0 ? empty(q ? "No branches match your search." : "No branches yet.") : null,
    ])

    const historySection = ui.col({ px: 6, pt: 4, pb: 10 }, [
      sectionTitle(
        "History",
        shownRows.length,
        ui.segmented({
          key: "scope",
          items: SCOPES,
          value: d.scope,
          onChange: view.Handler((ev) => {
            const scope = SCOPES.find((s) => s.id === ev.value)?.id
            if (!scope || scope === d.scope) return
            d.scope = scope
            void loadGraph(d)
          }),
        }),
      ),
      d.graphError ? errorState(view, d, "graph", d.graphError, d.graphLoading) : null,
      !d.graphError && d.graph === undefined ? loader() : null,
      d.graph && shownRows.length === 0 ? empty(q ? "No commits match your search." : "No commits.") : null,
      d.graph && shownRows.length > 0
        ? ui.col({ px: 2, pb: 8 }, shownRows.map((r) => commitRow(view, d, r.commit, !q && d.layout ? gutter(d.layout, r.index) : undefined)))
        : null,
    ])

    return ui.col({ w: "full", h: "full" }, [
      toolbar,
      search,
      ui.col({ grow: 1, shrink: true, scrollY: true }, failure
        ? [ui.col({ w: "full", align: "center" }, [errorState(view, d, "main", failure, d.loading)])]
        : [branchesSection, historySection]),
    ])
  }

  return {
    render(view: View, props: PanelProps): UiNode {
      const d = data(props.sessionId, props.directory)
      ensureLoaded(d)
      return view.Memo(`branches:${props.sessionId}`, `${app.changed.Version()}:${d.editor.Version()}:${view.dark}`, () =>
        build(view, d),
      )!
    },
    /** Forget a closed tab's state. */
    close(sessionId: string) {
      panels.delete(sessionId)
    },
  }
}
