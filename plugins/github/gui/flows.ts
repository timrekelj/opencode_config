import type { App } from "./app"
import { describeError } from "./classify"
import type { BranchInfo } from "../src/types"

/** A toast for a failed action, using the friendly title with the hint as the description. */
export function showErrorToast(app: App, action: string, error: unknown, directory?: string) {
  const info = describeError(error, directory)
  app.Toast.Show({
    variant: "error",
    title: `${action} failed: ${info.title}`,
    description: info.kind === "unknown" ? info.raw : info.hint,
    actions: info.command ? [{ label: "Copy fix", run: () => app.System.CopyText(info.command!) }] : undefined,
  })
}

export async function runAction(app: App, dir: string, action: string, fn: () => Promise<unknown>, success?: string) {
  const toast = app.Toast.Show({ variant: "loading", title: `${action}…`, persistent: true })
  try {
    await fn()
    toast.Dismiss()
    if (success) app.Toast.Show({ variant: "success", title: success })
    app.bumpBranch()
  } catch (error) {
    toast.Dismiss()
    showErrorToast(app, action, error, dir)
  }
}

/** Checks out a branch row: locals via `git checkout`, remotes via a new local tracking branch (never detached). */
export async function switchTo(app: App, dir: string, b: BranchInfo) {
  if (b.current) return
  if (b.remote) {
    const local = b.name.slice(b.name.indexOf("/") + 1)
    await runAction(app, dir, "Checkout", () => app.git.create(dir, local, b.name), `Created ${local} tracking ${b.name}`)
  } else {
    await runAction(app, dir, "Checkout", () => app.git.checkout(dir, b.name), `Switched to ${b.name}`)
  }
}

export async function checkoutFlow(app: App, dir: string) {
  const loading = app.Toast.Show({ variant: "loading", title: "Loading branches…", persistent: true })
  try {
    const branches = await app.git.branches(dir)
    loading.Dismiss()
    const current = branches.find((b) => b.current)?.name
    const picked = await app.Dialog.SelectAsync({
      title: "Checkout branch",
      placeholder: "Search branches",
      value: current,
      options: branches.map((b) => ({
        label: b.name,
        description: `${b.subject} — ${b.author}`,
        value: b.name,
        group: b.remote ? "Remote" : "Local",
      })),
    })
    if (picked == null || picked === current) return
    const branch = branches.find((b) => b.name === picked)
    if (branch) await switchTo(app, dir, branch)
  } catch (error) {
    loading.Dismiss()
    showErrorToast(app, "Loading branches", error, dir)
  }
}

export async function newBranchFlow(app: App, dir: string) {
  const name = await app.Dialog.PromptAsync({
    title: "New branch",
    placeholder: "feature/my-change",
    body: "The branch is created and checked out from the start point you pick.",
  })
  if (name == null) return
  const branches = await app.git.branches(dir).catch(() => [] as BranchInfo[])
  const start = await app.Dialog.SelectAsync({
    title: "Start from",
    placeholder: "Search branches and refs",
    options: [
      { label: "HEAD (current commit)", value: "" },
      ...branches.map((b) => ({ label: b.name, description: b.subject, value: b.name })),
    ],
  })
  if (start == null) return
  await runAction(app, dir, "Create branch", () => app.git.create(dir, name, start), `Created and switched to ${name}`)
}
