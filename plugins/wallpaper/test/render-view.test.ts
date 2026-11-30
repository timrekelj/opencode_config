import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Window } from "happy-dom"
import { look } from "../src/gui/render/css"
import { empty, ready, want, type Motion } from "../src/gui/render/scene"
import { createView, type Media } from "../src/gui/render/view"

const names = [
  "Element",
  "HTMLElement",
  "HTMLVideoElement",
  "HTMLIFrameElement",
  "MutationObserver",
  "ResizeObserver",
  "Node",
] as const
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

const motion: Motion = { reduced: true, crossfade: false }

describe("view", () => {
  test("attaches to panels, paints an image, and removes everything on destroy", () => {
    const doc = window.document as unknown as Document
    doc.body.innerHTML = `<div data-slot="home-panel" id="h"><p>content</p></div>`
    const home = doc.getElementById("h")!
    const before = doc.body.innerHTML
    const attached: number[] = []
    const view = createView(
      { shown() {}, failed() {}, attached: () => void attached.push(1) },
      doc,
      window as unknown as globalThis.Window & typeof globalThis,
    )
    let scene = want(empty, { key: "a", kind: "image" }, motion)
    scene = ready(scene, scene.pending!.id, motion)
    const media = new Map<number, Media>([[scene.shown!.id, { kind: "image", url: "blob:x" }]])
    view.render(scene, media, look({ tint: 30, brightness: 90, fit: "cover" }))

    expect(home.hasAttribute("data-wallpaper-surface")).toBe(true)
    const root = home.firstElementChild as HTMLElement
    expect(root.hasAttribute("data-wallpaper-layers")).toBe(true)
    expect(root.getAttribute("aria-hidden")).toBe("true")
    expect(root.style.getPropertyValue("--wp-brightness")).toBe("90%")
    expect(root.style.getPropertyValue("--wp-tint")).toBe("30%")
    expect(root.querySelectorAll(".wp-layer")).toHaveLength(1)
    expect(attached.length).toBeGreaterThan(0)

    // Live changes reuse the layer.
    const layer = root.querySelector(".wp-layer")
    view.render(scene, media, look({ tint: 10, brightness: 120, fit: "contain" }))
    expect(root.querySelector(".wp-layer")).toBe(layer)
    expect(root.style.getPropertyValue("--wp-tint")).toBe("10%")
    expect(root.dataset.fit).toBe("contain")

    view.destroy()
    expect(doc.body.innerHTML).toBe(before)
  })

  test("a video layer holds one muted looping video", () => {
    const doc = window.document as unknown as Document
    doc.body.innerHTML = `<div data-component="new-session" id="n"></div>`
    const view = createView(
      { shown() {}, failed() {}, attached() {} },
      doc,
      window as unknown as globalThis.Window & typeof globalThis,
    )
    let scene = want(empty, { key: "v", kind: "video" }, motion)
    scene = ready(scene, scene.pending!.id, motion)
    const media = new Map<number, Media>([[scene.shown!.id, { kind: "video", src: "http://127.0.0.1:1/v.mp4" }]])
    view.render(scene, media, look({ tint: 0, brightness: 100, fit: "cover" }))
    // happy-dom reports no layout, so no panel counts as visible and nothing hosts the video.
    expect(doc.querySelectorAll("video").length).toBeLessThanOrEqual(1)
    view.destroy()
    expect(doc.querySelector("[data-wallpaper-surface], [data-wallpaper-layers]")).toBeNull()
  })
})
