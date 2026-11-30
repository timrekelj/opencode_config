import { describe, expect, test } from "bun:test"
import {
  CROSSFADE_MS,
  TOGGLE_MS,
  crossfadeMs,
  empty,
  failed,
  gone,
  ready,
  settle,
  slots,
  want,
  type Motion,
  type Scene,
} from "../src/gui/render/scene"

const still: Motion = { reduced: false, crossfade: false }
const fade: Motion = { reduced: false, crossfade: true }
const reduced: Motion = { reduced: true, crossfade: true }
const image = (key: string) => ({ key, kind: "image" as const })
const video = (key: string) => ({ key, kind: "video" as const })

function show(scene: Scene, target: { key: string; kind: "image" | "video" | "html" }, motion: Motion) {
  const next = want(scene, target, motion)
  return ready(next, next.pending!.id, motion)
}

describe("crossfadeMs", () => {
  test("only images fade into images, when asked", () => {
    expect(crossfadeMs("image", "image", fade)).toBe(CROSSFADE_MS)
    expect(crossfadeMs("image", "video", fade)).toBe(0)
    expect(crossfadeMs("video", "image", fade)).toBe(0)
    expect(crossfadeMs("image", "image", still)).toBe(0)
    expect(crossfadeMs("image", "image", reduced)).toBe(0)
  })
})

describe("scene", () => {
  test("turning on fades the whole wallpaper in", () => {
    const scene = show(empty, image("a"), still)
    expect(scene.on).toBe(true)
    expect(scene.fadeMs).toBe(TOGGLE_MS)
    expect(scene.shown?.enter).toBe(0)
  })

  test("reduced motion shows at once", () => {
    expect(show(empty, image("a"), reduced).fadeMs).toBe(0)
  })

  test("the previous layer stays until the new one is ready", () => {
    const a = show(empty, image("a"), fade)
    const loading = want(a, image("b"), fade)
    expect(loading.shown?.key).toBe("a")
    expect(loading.pending?.key).toBe("b")
    const b = ready(loading, loading.pending!.id, fade)
    expect(b.shown?.key).toBe("b")
    expect(b.shown?.enter).toBe(CROSSFADE_MS)
    expect(b.leaving.map((item) => item.slot.key)).toEqual(["a"])
    expect(slots(b).map((slot) => slot.key)).toEqual(["a", "b"])
    expect(settle(b, b.leaving[0].slot.id).leaving).toEqual([])
  })

  test("without a slideshow fade a switch is instant", () => {
    const a = show(empty, image("a"), still)
    const b = show(a, image("b"), still)
    expect(b.leaving).toEqual([])
    expect(b.shown?.enter).toBe(0)
  })

  test("video switches instantly", () => {
    const a = show(empty, image("a"), fade)
    const b = show(a, video("v"), fade)
    expect(b.leaving).toEqual([])
    expect(b.shown?.enter).toBe(0)
  })

  test("a newer request replaces the pending one and stale results are ignored", () => {
    const a = show(empty, image("a"), fade)
    const toB = want(a, image("b"), fade)
    const toC = want(toB, image("c"), fade)
    expect(toC.pending?.key).toBe("c")
    expect(ready(toC, toB.pending!.id, fade)).toBe(toC)
  })

  test("asking for what is shown or pending changes nothing", () => {
    const a = show(empty, image("a"), fade)
    expect(want(a, image("a"), fade)).toBe(a)
    const toB = want(a, image("b"), fade)
    expect(want(toB, image("b"), fade)).toBe(toB)
  })

  test("a failure keeps what was shown", () => {
    const a = show(empty, image("a"), fade)
    const toB = want(a, image("b"), fade)
    const after = failed(toB, toB.pending!.id)
    expect(after.pending).toBeUndefined()
    expect(after.shown?.key).toBe("a")
  })

  test("turning off fades out and then goes", () => {
    const a = show(empty, image("a"), still)
    const off = want(a, undefined, still)
    expect(off.on).toBe(false)
    expect(off.fadeMs).toBe(TOGGLE_MS)
    expect(off.shown?.key).toBe("a")
    expect(gone(off).shown).toBeUndefined()
    expect(gone(a)).toBe(a)
  })

  test("turning off with reduced motion removes at once", () => {
    const a = show(empty, image("a"), reduced)
    expect(want(a, undefined, reduced).shown).toBeUndefined()
  })

  test("turning back on while fading out reuses the shown layer", () => {
    const a = show(empty, image("a"), still)
    const off = want(a, undefined, still)
    const on = want(off, image("a"), still)
    expect(on.on).toBe(true)
    expect(on.shown).toBe(a.shown)
    expect(on.pending).toBeUndefined()
  })

  test("a wallpaper loaded while off does not crossfade from the faded one", () => {
    const a = show(empty, image("a"), fade)
    const off = want(a, undefined, fade)
    const b = show(off, image("b"), fade)
    expect(b.leaving).toEqual([])
    expect(b.on).toBe(true)
  })
})
