import type { GitApi } from "./git"

export const BRANCHES_PANEL = "branches"
export const COMMIT_DIALOG = "commit"

/** Everything the panel, flows and pill share. Built once per window in `init.ts`. */
export interface App {
  ctx: WindowContext
  git: GitApi
  Dialog: DialogService
  Toast: ToastService
  Menu: MenuService
  Layout: LayoutService
  Sessions: SessionsService
  System: SystemService
  /** Commit graph size cap, from the plugin's `limit` option. */
  graphLimit: number
  /** Fire it after changing anything a render reads; its version goes into every memo key. */
  changed: ScriptSignal<any[]>
  /** Counts branch actions; the panel reloads and the pill refreshes when it moves. */
  tick(): number
  /** Call after a branch action: reloads the panel and the composer pill. */
  bumpBranch(): void
  openBranches(sessionId?: string): void
  openCommit(dir: string, commit: { hash: string; subject: string; author: string }): void
}
