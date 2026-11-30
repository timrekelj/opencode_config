import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { PINNED_ATTR, SCROLLED_ATTR } from "../src/gui/render/css"
import { pinnedIndex, watchHomeScroll } from "../src/gui/render/scroll"

describe("pinnedIndex", () => {
  test("none pinned before any header reaches its offset", () => {
    expect(pinnedIndex([120, 400], 108)).toBe(-1)
    expect(pinnedIndex([], 108)).toBe(-1)
  })

  test("the last header that has reached the offset is the pinned one", () => {
    expect(pinnedIndex([108, 300], 108)).toBe(0)
    expect(pinnedIndex([40, 108, 500], 108)).toBe(1)
    expect(pinnedIndex([-300, -20, 108.4], 108)).toBe(2)
  })
})

const names = ["Element", "HTMLElement", "Node"] as const
const saved = new Map<string, unknown>()
let window: Window

beforeAll(() => {
  window = new Window()
  for (const name of names) {
    saved.set(name, (globalThis as any)[name])
    ;(globalThis as any)[name] = (window as any)[name]
  }
})

afterAll(() => {
  for (const name of names) {
    if (saved.get(name) === undefined) delete (globalThis as any)[name]
    else (globalThis as any)[name] = saved.get(name)
  }
  window.close()
})

describe("watchHomeScroll", () => {
  test("marks the surface once scrolled, ignores other scrollers, and cleans up", () => {
    const doc = window.document
    doc.body.innerHTML = `<div id="s"><div class="scroll-view__viewport" id="v"></div><div id="other"></div></div>`
    const surface = doc.getElementById("s") as unknown as HTMLElement
    const viewport = doc.getElementById("v") as unknown as HTMLElement
    const frames: (() => void)[] = []
    const win: any = {
      requestAnimationFrame: (fn: () => void) => frames.push(fn),
      cancelAnimationFrame: () => frames.splice(0),
      getComputedStyle: () => ({ top: "108px" }),
    } as any

    const stop = watchHomeScroll(surface, win)
    ;(doc.getElementById("other") as any).dispatchEvent(new (window as any).Event("scroll") as Event)
    expect(frames).toHaveLength(0)

    ;(viewport as any).scrollTop = 40
    viewport.dispatchEvent(new (window as any).Event("scroll") as Event)
    viewport.dispatchEvent(new (window as any).Event("scroll") as Event)
    expect(frames).toHaveLength(1) // throttled to one frame
    frames.shift()!()
    expect(surface.hasAttribute(SCROLLED_ATTR)).toBe(true)

    ;(viewport as any).scrollTop = 0
    viewport.dispatchEvent(new (window as any).Event("scroll") as Event)
    frames.shift()!()
    expect(surface.hasAttribute(SCROLLED_ATTR)).toBe(false)

    ;(viewport as any).scrollTop = 10
    viewport.dispatchEvent(new (window as any).Event("scroll") as Event)
    frames.shift()!()
    stop()
    expect(surface.hasAttribute(SCROLLED_ATTR)).toBe(false)
    expect(doc.querySelector(`[${PINNED_ATTR}]`)).toBeNull()
    viewport.dispatchEvent(new (window as any).Event("scroll") as Event)
    expect(frames).toHaveLength(0)
  })
})
