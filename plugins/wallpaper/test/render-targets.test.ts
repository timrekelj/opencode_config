import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { chooseHost, findSurfaces, mayAffectPanels, sessionSurface } from "../src/gui/render/targets"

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

describe("chooseHost", () => {
  test("picks the largest visible panel; the first wins a tie", () => {
    expect(
      chooseHost([
        { el: "a", visible: true, area: 10 },
        { el: "b", visible: true, area: 30 },
        { el: "c", visible: true, area: 30 },
        { el: "d", visible: false, area: 99 },
      ]),
    ).toBe("b")
  })

  test("no visible panel, no host", () => {
    expect(chooseHost([{ el: "a", visible: false, area: 10 }])).toBeUndefined()
    expect(chooseHost([{ el: "a", visible: true, area: 0 }])).toBeUndefined()
    expect(chooseHost([])).toBeUndefined()
  })
})

function page(html: string) {
  window.document.body.innerHTML = html
  return window.document.body as unknown as HTMLElement
}

describe("findSurfaces", () => {
  test("finds home, new-session and the session panel's rounded surface", () => {
    const body = page(`
      <div data-slot="home-panel" id="h"></div>
      <div data-component="new-session" id="n"></div>
      <div data-slot="session-chat-panel">
        <div id="drag"></div>
        <div class="relative rounded-[10px] bg-v2-background-bg-base" id="s"></div>
      </div>
      <div data-slot="side-panel" class="rounded-[10px]"></div>`)
    expect(findSurfaces(body).map((item) => [item.kind, item.el.id])).toEqual([
      ["home", "h"],
      ["new", "n"],
      ["session", "s"],
    ])
  })

  test("a session panel without a surface yet yields nothing", () => {
    const body = page(`<div data-slot="session-chat-panel"><div></div></div>`)
    expect(findSurfaces(body)).toEqual([])
    expect(sessionSurface(body.firstElementChild!)).toBeUndefined()
  })
})

describe("mayAffectPanels", () => {
  const own = (el: Element) => el.hasAttribute("data-wallpaper-layers")

  test("panels, their ancestors and the session surface count; other nodes and our own layers do not", () => {
    const body = page(`
      <section id="route"><div data-slot="home-panel"></div></section>
      <div data-slot="session-chat-panel" id="chat"><div id="frame"></div></div>
      <p id="text">hi</p>
      <div data-wallpaper-layers id="mine"></div>`)
    const get = (id: string) => window.document.getElementById(id) as unknown as Element
    expect(mayAffectPanels(get("route"), body, own)).toBe(true)
    expect(mayAffectPanels(get("frame"), get("chat"), own)).toBe(true)
    expect(mayAffectPanels(get("text"), body, own)).toBe(false)
    expect(mayAffectPanels(get("mine"), body, own)).toBe(false)
  })
})
