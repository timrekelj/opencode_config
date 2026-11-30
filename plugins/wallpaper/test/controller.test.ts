import { describe, expect, test } from "bun:test"
import { createRoot, createWallpaperController, entry, fakeContext, fakeEnv } from "./gui-helpers"

const a = entry("file:a.png")
const b = entry("file:b.png")
const c = entry("file:c.png")

function setup(prefs = {}, entries = [a, b, c]) {
  const clock = fakeEnv()
  const fake = fakeContext(prefs, entries)
  let dispose = () => {}
  const controller = createRoot((d) => {
    dispose = d
    return createWallpaperController(fake.ctx, clock.env)
  })
  return { ...fake, clock, controller, dispose }
}

describe("current", () => {
  test("undefined while disabled", () => {
    const t = setup({ enabled: false, selected: a.id })
    expect(t.controller.current()).toBeUndefined()
    expect(t.controller.selected()).toBe(a)
    t.dispose()
  })

  test("the selected entry when enabled", () => {
    const t = setup({ enabled: true, selected: b.id })
    expect(t.controller.current()).toBe(b)
    t.dispose()
  })

  test("the first entry when enabled with no selection", () => {
    const t = setup({ enabled: true, selected: "" })
    expect(t.controller.current()).toBe(a)
    expect(t.controller.missing()).toBe(false)
    t.dispose()
  })

  test("a selection that is gone is missing and shows nothing", () => {
    const t = setup({ enabled: true, selected: "file:gone.png" })
    expect(t.controller.current()).toBeUndefined()
    expect(t.controller.missing()).toBe(true)
    expect(t.toasts.map((x) => x.title)).toEqual(["error.missing.title"])
    t.dispose()
  })

  test("not missing while disabled or before the catalog is ready", () => {
    const t = setup({ enabled: false, selected: "file:gone.png" })
    expect(t.controller.missing()).toBe(false)
    t.dispose()
    const u = setup({ enabled: true, selected: "file:gone.png" })
    u.setCatalog((x) => x && { ...x, ready: false })
    expect(u.controller.missing()).toBe(false)
    u.dispose()
  })

  test("setEnabled picks the first entry without a valid selection", () => {
    const t = setup({ selected: "file:gone.png" })
    t.controller.setEnabled(true)
    expect(t.prefs().enabled).toBe(true)
    expect(t.prefs().selected).toBe(a.id)
    t.controller.setEnabled(false)
    expect(t.prefs().enabled).toBe(false)
    t.dispose()
  })

  test("select enables and selects", () => {
    const t = setup()
    t.controller.select(c.id)
    expect(t.prefs()).toMatchObject({ enabled: true, selected: c.id })
    expect(t.controller.current()).toBe(c)
    t.dispose()
  })

  test("update clamps and ignores invalid values", () => {
    const t = setup()
    t.controller.update({ tint: 500, fit: "bogus" as never })
    expect(t.prefs().tint).toBe(100)
    expect(t.prefs().fit).toBe("cover")
    t.dispose()
  })

  test("entries keep their identity while id and version are unchanged", () => {
    const t = setup({}, [a, b])
    const before = t.controller.entries()
    t.setEntries([{ ...a }, { ...b, version: "2" }])
    const after = t.controller.entries()
    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    t.setEntries([{ ...a }, { ...b, version: "2" }])
    expect(t.controller.entries()).toBe(after)
    t.dispose()
  })
})

describe("remove", () => {
  test("selects the next entry", async () => {
    const t = setup({ enabled: true, selected: a.id }, [a, b])
    await t.controller.remove(a.id)
    expect(t.prefs().selected).toBe(b.id)
    t.dispose()
  })

  test("disables when it was the last", async () => {
    const t = setup({ enabled: true, selected: a.id }, [a])
    await t.controller.remove(a.id)
    expect(t.prefs()).toMatchObject({ enabled: false, selected: "" })
    t.dispose()
  })
})

describe("errors", () => {
  test("a catalog error toasts once and closes when cleared", () => {
    const t = setup({}, [])
    t.setCatalog((x) => x && { ...x, error: "bad folder" })
    expect(t.toasts).toHaveLength(1)
    t.setCatalog((x) => x && { ...x, error: "bad folder" })
    expect(t.toasts).toHaveLength(1)
    t.setCatalog((x) => x && { ...x, error: "" })
    expect(t.toasts[0].dismissed).toBe(true)
    t.dispose()
  })
})

describe("slideshow", () => {
  const shownNow = (t: ReturnType<typeof setup>) => {
    const now = t.controller.current()
    if (now) t.controller.shown(now)
  }

  test("starts from the selected entry and waits for shown()", () => {
    const t = setup({ enabled: true, slideshow: true, selected: b.id, duration: 10 })
    expect(t.controller.current()).toBe(b)
    expect(t.clock.pending()).toBe(0)
    t.clock.advance(60_000)
    expect(t.controller.current()).toBe(b)
    t.dispose()
  })

  test("cycles in order and wraps", () => {
    const t = setup({ enabled: true, slideshow: true, selected: b.id, duration: 10 })
    const seen = [t.controller.current()]
    for (let i = 0; i < 3; i++) {
      shownNow(t)
      t.clock.advance(9_999)
      expect(t.controller.current()).toBe(seen.at(-1))
      t.clock.advance(1)
      seen.push(t.controller.current())
    }
    expect(seen).toEqual([b, c, a, b])
    // prefs are not written by the slideshow
    expect(t.prefs().selected).toBe(b.id)
    t.dispose()
  })

  test("the countdown does not start until the new entry is shown", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.clock.advance(10_000)
    expect(t.controller.current()).toBe(b)
    t.clock.advance(100_000)
    expect(t.controller.current()).toBe(b)
    shownNow(t)
    t.clock.advance(10_000)
    expect(t.controller.current()).toBe(c)
    t.dispose()
  })

  test("select restarts the countdown and the position", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.clock.advance(6_000)
    t.controller.select(c.id)
    expect(t.controller.current()).toBe(c)
    shownNow(t)
    t.clock.advance(9_999)
    expect(t.controller.current()).toBe(c)
    t.clock.advance(1)
    expect(t.controller.current()).toBe(a)
    t.dispose()
  })

  test("changing the duration resets the countdown", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.clock.advance(8_000)
    t.controller.update({ duration: 20 })
    t.clock.advance(19_999)
    expect(t.controller.current()).toBe(a)
    t.clock.advance(1)
    expect(t.controller.current()).toBe(b)
    t.dispose()
  })

  test("pauses while the page is hidden", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.clock.advance(4_000)
    t.clock.setVisible(false)
    expect(t.clock.pending()).toBe(0)
    t.clock.advance(100_000)
    expect(t.controller.current()).toBe(a)
    t.clock.setVisible(true)
    t.clock.advance(5_999)
    expect(t.controller.current()).toBe(a)
    t.clock.advance(1)
    expect(t.controller.current()).toBe(b)
    t.dispose()
  })

  test("skips an entry that disappeared", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.clock.advance(10_000)
    expect(t.controller.current()).toBe(b)
    t.setEntries([a, c])
    expect(t.controller.current()).toBe(c)
    shownNow(t)
    t.clock.advance(10_000)
    expect(t.controller.current()).toBe(a)
    t.dispose()
  })

  test("falls back to the selected entry with fewer than two entries", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id }, [a])
    expect(t.controller.current()).toBe(a)
    shownNow(t)
    expect(t.clock.pending()).toBe(0)
    t.dispose()
  })

  test("turning the slideshow off stops the timer", () => {
    const t = setup({ enabled: true, slideshow: true, selected: a.id, duration: 10 })
    shownNow(t)
    t.controller.update({ slideshow: false })
    expect(t.clock.pending()).toBe(0)
    expect(t.controller.current()).toBe(a)
    t.dispose()
  })
})
