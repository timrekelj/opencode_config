import { describe, expect, test } from "bun:test"
import type { WallpaperEntry } from "../src/contract"
import { MAX_IMAGE_BYTES } from "../src/contract"
import {
  checkUpload,
  countColumns,
  filterEntries,
  hasMore,
  parseDuration,
  pickerCurrent,
  pickerOptions,
  visibleCount,
} from "../src/gui/ui/logic"

const make = (id: string, animated = false): WallpaperEntry => ({
  id,
  title: id,
  version: "1",
  kind: "image",
  mime: "image/png",
  origin: "folder",
  animated,
})

describe("filterEntries", () => {
  const list = [make("a"), make("b", true), make("c")]
  test("all keeps everything", () => expect(filterEntries(list, "all")).toBe(list))
  test("static drops animated", () => expect(filterEntries(list, "static").map((e) => e.id)).toEqual(["a", "c"]))
  test("live keeps animated", () => expect(filterEntries(list, "live").map((e) => e.id)).toEqual(["b"]))
})

describe("visibleCount", () => {
  test("two rows minus the add tile", () => expect(visibleCount(50, 4, false)).toBe(7))
  test("never more than the total", () => expect(visibleCount(3, 4, false)).toBe(3))
  test("expanded shows all", () => expect(visibleCount(50, 4, true)).toBe(50))
  test("one column still shows one", () => expect(visibleCount(5, 1, false)).toBe(1))
  test("hasMore", () => {
    expect(hasMore(7, 4)).toBe(false)
    expect(hasMore(8, 4)).toBe(true)
  })
  test("countColumns", () => {
    expect(countColumns("150px 150px 150px")).toBe(3)
    expect(countColumns("none")).toBe(1)
    expect(countColumns("")).toBe(1)
  })
})

describe("checkUpload", () => {
  const file = (name: string, type: string, size: number) => ({ name, type, size })
  test("accepts images", () => expect(checkUpload(file("a.png", "image/png", 10))).toEqual({ ok: true }))
  test("accepts by extension when the type is empty", () => expect(checkUpload(file("a.APNG", "", 10)).ok).toBe(true))
  test("rejects non-images", () => expect(checkUpload(file("a.mp4", "video/mp4", 10))).toEqual({ ok: false, reason: "type" }))
  test("rejects empty files", () => expect(checkUpload(file("a.png", "image/png", 0))).toEqual({ ok: false, reason: "empty" }))
  test("size limit is inclusive", () => {
    expect(checkUpload(file("a.png", "image/png", MAX_IMAGE_BYTES)).ok).toBe(true)
    expect(checkUpload(file("a.png", "image/png", MAX_IMAGE_BYTES + 1))).toEqual({ ok: false, reason: "size" })
  })
})

describe("parseDuration", () => {
  test("accepts the range", () => {
    expect(parseDuration("5")).toBe(5)
    expect(parseDuration(" 86400 ")).toBe(86400)
  })
  test("rejects the rest", () => {
    for (const text of ["", "4", "86401", "1.5", "-5", "abc", "10s"]) expect(parseDuration(text)).toBeUndefined()
  })
})

describe("picker", () => {
  const labels = { live: "Live", current: "Current", off: "Off", on: "On", settings: "Settings", wallpapers: "W", actions: "A" }
  const list = [make("a"), make("b", true)]

  test("lists entries then actions", () => {
    const options = pickerOptions(list, true, "b", labels)
    expect(options.map((o) => o.title)).toEqual(["a", "b", "Off", "Settings"])
    expect(options[0].description).toBeUndefined()
    expect(options[1].description).toBe("Live · Current")
  })
  test("offers on when disabled and marks nothing current", () => {
    const options = pickerOptions(list, false, "a", labels)
    expect(options[2].title).toBe("On")
    expect(options[0].description).toBeUndefined()
  })
  test("current highlights the entry, else the first option", () => {
    const options = pickerOptions(list, true, "b", labels)
    expect(pickerCurrent(options, "b")).toBe(options[1].value)
    expect(pickerCurrent(options, "zzz")).toBe(options[0].value)
    expect(pickerCurrent([], undefined)).toBeUndefined()
  })
})
