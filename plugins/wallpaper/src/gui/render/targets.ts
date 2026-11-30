export type PanelKind = "home" | "session" | "new"

export const HOME = '[data-slot="home-panel"]'
export const SESSION = '[data-slot="session-chat-panel"]'
export const NEW_SESSION = '[data-component="new-session"]'
export const ANY_PANEL = `${HOME}, ${SESSION}, ${NEW_SESSION}`

export interface Candidate<T> {
  readonly el: T
  readonly visible: boolean
  readonly area: number
}

/** The one panel that hosts a video or iframe: the largest visible one; the first wins a tie. */
export function chooseHost<T>(candidates: readonly Candidate<T>[]): T | undefined {
  let best: Candidate<T> | undefined
  for (const item of candidates) {
    if (!item.visible || item.area <= 0) continue
    if (!best || item.area > best.area) best = item
  }
  return best?.el
}

/** Whether a node added to or removed from the page may have changed which panels exist. */
export function mayAffectPanels(node: Element, parent: Element | null, isOwn: (el: Element) => boolean): boolean {
  if (isOwn(node)) return false
  if (node.matches(ANY_PANEL) || node.querySelector(ANY_PANEL)) return true
  // The session panel's surface is a child of the chat panel that appears once a session is open.
  return !!parent && parent.matches(SESSION)
}

/** The element of a chat panel that carries its rounded background. */
export function sessionSurface(panel: Element): HTMLElement | undefined {
  for (const child of Array.from(panel.children)) {
    if (child instanceof HTMLElement && child.classList.contains("rounded-[10px]")) return child
  }
  return undefined
}

/** The elements that should show a wallpaper behind their content. */
export function findSurfaces(doc: ParentNode): { el: HTMLElement; kind: PanelKind }[] {
  const out: { el: HTMLElement; kind: PanelKind }[] = []
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(HOME))) out.push({ el, kind: "home" })
  for (const el of Array.from(doc.querySelectorAll<HTMLElement>(NEW_SESSION))) out.push({ el, kind: "new" })
  for (const panel of Array.from(doc.querySelectorAll(SESSION))) {
    const el = sessionSurface(panel)
    if (el) out.push({ el, kind: "session" })
  }
  return out
}
