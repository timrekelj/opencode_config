import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import type { RepoStatus } from "../src/types"
import { BRANCHES_PANEL, COMMIT_DIALOG, type App } from "./app"
import { checkoutFlow, newBranchFlow } from "./flows"
import { makeGitApi } from "./git"
import { createPanel } from "./panel"
import { errorMessage } from "./util"

const BRANCH_REFRESH_MS = 3000
const COMMAND_GROUP = "GitHub"

interface CommitView {
  dir: string
  hash: string
  subject: string
  author: string
  text?: string
  error?: string
}

interface Options {
  limit?: number
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")

  const changed = ctx.CreateSignal()
  let commitView: CommitView | undefined
  let branchTick = 0

  const optionLimit = Number(ctx.options.limit)

  // The pill reads this cache; `pill.Refresh()` redraws it when a directory's status changes.
  const branchByDir = new Map<string, RepoStatus | null>()
  const branchSeq = new Map<string, number>()
  let pill: Contribution | undefined

  const app: App = {
    ctx,
    git: makeGitApi(Server),
    Dialog,
    Toast: ctx.GetService("Toast"),
    Menu: ctx.GetService("Menu"),
    Layout,
    Sessions,
    System: ctx.GetService("System"),
    graphLimit: Number.isFinite(optionLimit) && optionLimit > 0 ? optionLimit : 300,
    changed,
    tick: () => branchTick,
    bumpBranch: () => {
      branchTick++
      changed.Fire()
      const session = Sessions.Routed()
      if (session) void refreshBranch(session.directory)
    },
    openBranches: (sessionId) => Layout.OpenPanel(BRANCHES_PANEL, { sessionId, mode: "select" }),
    openCommit: (dir, commit) => {
      const shown: CommitView = { dir, ...commit }
      commitView = shown
      changed.Fire()
      Dialog.Open(COMMIT_DIALOG)
      task.spawn(async () => {
        try {
          const text = await app.git.show(dir, commit.hash)
          if (commitView === shown) commitView = { ...shown, text }
        } catch (error) {
          if (commitView === shown) commitView = { ...shown, error: errorMessage(error) }
        }
        changed.Fire()
      })
    },
  }

  // --- composer pill: the session's current branch ---------------------------------------------------------------------

  /** Latest request per directory wins, so a slow response can't overwrite a newer one. */
  const refreshBranch = async (dir: string) => {
    const seq = (branchSeq.get(dir) ?? 0) + 1
    branchSeq.set(dir, seq)
    let status: RepoStatus | null
    try {
      status = await app.git.repo(dir)
    } catch {
      status = null
    }
    if (branchSeq.get(dir) !== seq) return
    const before = branchByDir.get(dir)
    branchByDir.set(dir, status)
    if (before?.branch !== status?.branch || before?.detached !== status?.detached || before?.hash !== status?.hash) {
      pill?.Refresh()
    }
  }

  let focused = true
  const pollBranch = () => {
    const session = Sessions.Routed()
    if (session && focused) void refreshBranch(session.directory)
  }
  // Reading the branch is a few local git calls, so poll it often while the window is focused.
  const timer = setInterval(pollBranch, BRANCH_REFRESH_MS)
  ctx.FocusChanged.Connect((isFocused) => {
    focused = isFocused
    if (isFocused) pollBranch()
  })
  Sessions.RoutedChanged.Connect((session) => {
    if (session) void refreshBranch(session.directory)
  })
  ctx.Disposing.Connect(() => clearInterval(timer))
  task.defer(pollBranch)

  // --- panel -------------------------------------------------------------------------------------------------------

  const panel = createPanel(app)

  ctx.AddPanel({
    id: BRANCHES_PANEL,
    title: "Branches",
    icon: "branch",
    wide: true,
    mobile: { title: "Branches", order: 60, kind: "menu", icon: "github" },
    render: (view, props) => panel.render(view, props),
    onClose: (props) => panel.close(props.sessionId),
  })

  // --- commands ----------------------------------------------------------------------------------------------------

  const hasSession = () => !!Sessions.Routed()

  ctx.AddCommand({
    id: "branches",
    title: "Open branches",
    group: COMMAND_GROUP,
    keywords: "git branch graph history commits",
    enabled: hasSession,
    run: () => app.openBranches(),
  })

  ctx.AddCommand({
    id: "checkout",
    title: "Checkout branch…",
    group: COMMAND_GROUP,
    keywords: "git branch switch checkout",
    enabled: hasSession,
    run: () => {
      const session = Sessions.Routed()
      if (session) void checkoutFlow(app, session.directory)
    },
  })

  ctx.AddCommand({
    id: "newBranch",
    title: "New branch…",
    group: COMMAND_GROUP,
    keywords: "git branch create new",
    enabled: hasSession,
    run: () => {
      const session = Sessions.Routed()
      if (session) void newBranchFlow(app, session.directory)
    },
  })

  // --- composer pill -----------------------------------------------------------------------------------------------

  pill = ctx.AddComposerPill({
    id: "branch",
    order: 5,
    show: (props) => {
      const status = branchByDir.get(props.directory)
      if (!status) return undefined
      const name = status.detached ? `${status.hash} (detached)` : status.branch
      return {
        icon: "branch",
        label: name,
        title: `Current branch: ${status.detached ? `detached at ${status.hash}` : status.branch}`,
        rows: [
          {
            id: "open",
            label: "Open branches",
            icon: "branch",
            detail: status.detached ? "detached HEAD" : status.branch,
            run: () => app.openBranches(props.sessionId),
          },
          { id: "checkout", label: "Checkout branch…", icon: "branch-out", run: () => void checkoutFlow(app, props.directory) },
          { id: "new", label: "New branch…", icon: "plus", run: () => void newBranchFlow(app, props.directory) },
        ],
      }
    },
  })

  // --- commit details dialog ---------------------------------------------------------------------------------------

  ctx.AddDialog({
    id: COMMIT_DIALOG,
    size: "large",
    render: (view) =>
      view.Memo("commit", `${changed.Version()}`, () => {
        const c = commitView
        if (!c) return ui.col({}, [])
        return ui.col({ w: "full", gap: 12, pad: 16 }, [
          ui.dialogHeader({ title: c.subject, description: `${c.hash} — ${c.author}` }),
          c.error ? ui.text(c.error, { color: "status-danger", wrap: true, selectable: true }) : null,
          !c.error && c.text === undefined ? ui.col({ w: "full", center: true, py: 24 }, [ui.loader()]) : null,
          c.text
            ? ui.col({ w: "full", maxH: 420, scrollY: true, pad: 10, radius: 6, fill: "surface-1" }, [
                ui.text(c.text, { mono: true, size: 11, wrap: true, selectable: true }),
              ])
            : null,
          ui.row({ w: "full", justify: "end" }, [
            ui.button({ key: "close", text: "Close", onPress: view.Handler(() => Dialog.Close()) }),
          ]),
        ])
      }),
  })
})
