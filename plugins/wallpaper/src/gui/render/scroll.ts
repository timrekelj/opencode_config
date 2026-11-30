import { PINNED_ATTR, SCROLLED_ATTR } from "./css"

export const VIEWPORT = ".scroll-view__viewport"
export const GROUP_HEADER = '[data-slot="home-sessions-list"] .sticky.bg-v2-background-bg-base'

/**
 * The pinned header among sticky headers that share one offset: every header whose natural spot has passed sticks
 * there, stacked in document order, so the last one is the one on top. `tops` are the headers' distances from the top
 * of the scrollport. Returns -1 when none has reached `offset`.
 */
export function pinnedIndex(tops: readonly number[], offset: number): number {
  let found = -1
  for (let index = 0; index < tops.length; index++) if (tops[index] <= offset + 0.5) found = index
  return found
}

/**
 * While a home surface's scroll viewport is scrolled, marks the surface with SCROLLED_ATTR and the group header that is
 * pinned with PINNED_ATTR, so CSS can frost them only then. It runs on scroll events, at most once per frame, and does
 * nothing while idle. Returns the function that removes the listener and the marks.
 */
export function watchHomeScroll(surface: HTMLElement, win: Window): () => void {
  let frame = 0
  let viewport: HTMLElement | undefined
  let pinned: HTMLElement | undefined

  const setPinned = (next: HTMLElement | undefined) => {
    if (next === pinned) return
    pinned?.removeAttribute(PINNED_ATTR)
    next?.setAttribute(PINNED_ATTR, "")
    pinned = next
  }

  const measure = () => {
    frame = 0
    const scroller = viewport
    if (!scroller || !scroller.isConnected) return setPinned(undefined)
    const scrolled = scroller.scrollTop > 0
    if (scrolled) surface.setAttribute(SCROLLED_ATTR, "")
    else surface.removeAttribute(SCROLLED_ATTR)
    if (!scrolled) return setPinned(undefined)
    const headers = Array.from(scroller.querySelectorAll<HTMLElement>(GROUP_HEADER))
    if (headers.length === 0) return setPinned(undefined)
    const base = scroller.getBoundingClientRect().top
    const offset = parseFloat(win.getComputedStyle(headers[0]).top) || 0
    const index = pinnedIndex(
      headers.map((header) => header.getBoundingClientRect().top - base),
      offset,
    )
    setPinned(index >= 0 ? headers[index] : undefined)
  }

  const onScroll = (event: Event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches(VIEWPORT)) return
    viewport = target
    if (!frame) frame = win.requestAnimationFrame(measure)
  }

  surface.addEventListener("scroll", onScroll, { capture: true, passive: true })
  return () => {
    surface.removeEventListener("scroll", onScroll, { capture: true })
    if (frame) win.cancelAnimationFrame(frame)
    frame = 0
    pinned?.removeAttribute(PINNED_ATTR)
    pinned = undefined
    surface.removeAttribute(SCROLLED_ATTR)
  }
}
