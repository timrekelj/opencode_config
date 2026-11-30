import { afterEach, describe, expect, test } from "bun:test"
import { symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MAX_IMAGE_BYTES } from "../src/contract"
import { scan } from "../src/main/scan"
import { gif, png, put, tempDir, webp } from "./helpers"

const cleanups: (() => Promise<void>)[] = []
const fresh = async () => {
  const t = await tempDir()
  cleanups.push(t.cleanup)
  return t.dir
}
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

describe("scan", () => {
  test("lists supported formats recursively, sorted naturally", async () => {
    const dir = await fresh()
    for (const name of ["b.png", "a.JPG", "c.jpeg", "d.webp", "e.svg", "f.gif", "g.apng", "img10.png", "img2.png", "sub/deep/x.png"]) await put(dir, name)
    for (const name of ["v.mp4", "w.webm"]) await put(dir, name)
    for (const name of ["h.html", "i.htm"]) await put(dir, name)
    await put(dir, "notes.txt")
    const result = await scan(dir)
    expect(result.ok).toBe(true)
    expect(result.entries.map((e) => e.id)).toEqual([
      "file:a.JPG", "file:b.png", "file:c.jpeg", "file:d.webp", "file:e.svg", "file:f.gif", "file:g.apng",
      "file:h.html", "file:i.htm", "file:img2.png", "file:img10.png", "file:sub/deep/x.png", "file:v.mp4", "file:w.webm",
    ])
    const by = Object.fromEntries(result.entries.map((e) => [e.id, e]))
    expect(by["file:v.mp4"]).toMatchObject({ kind: "video", mime: "video/mp4", animated: true, title: "v" })
    expect(by["file:h.html"]).toMatchObject({ kind: "html", animated: true })
    expect(by["file:b.png"]).toMatchObject({ kind: "image", mime: "image/png", animated: false })
    expect(by["file:e.svg"]!.mime).toBe("image/svg+xml")
    expect(by["file:b.png"]!.version).toMatch(/\S/)
  })

  test("skips hidden, empty and oversize files and reports oversize", async () => {
    const dir = await fresh()
    await put(dir, ".hidden.png")
    await put(dir, ".dir/inner.png")
    await put(dir, "empty.png", "")
    await put(dir, "big.png", Buffer.alloc(MAX_IMAGE_BYTES + 1))
    await put(dir, "ok.png")
    const result = await scan(dir)
    expect(result.entries.map((e) => e.id)).toEqual(["file:ok.png"])
    expect(result.errors.join("\n")).toContain("big.png")
  })

  test("attaches and hides posters", async () => {
    const dir = await fresh()
    await put(dir, "clip.mp4")
    await put(dir, "clip.poster.jpg")
    await put(dir, "page.html")
    await put(dir, "page.poster.png")
    await put(dir, "lonely.poster.png")
    const result = await scan(dir)
    expect(result.entries.map((e) => e.id)).toEqual(["file:clip.mp4", "file:lonely.poster.png", "file:page.html"])
    expect(result.entries[0]!.poster?.id).toBe("file:clip.poster.jpg")
    expect(result.entries[2]!.poster?.id).toBe("file:page.poster.png")
    expect(result.files.get("file:clip.poster.jpg")?.kind).toBe("poster")
  })

  test("detects animated GIF, APNG and WebP", async () => {
    const dir = await fresh()
    await put(dir, "one.gif", gif(1))
    await put(dir, "many.gif", gif(3))
    await put(dir, "still.png", png(false))
    await put(dir, "moving.png", png(true))
    await put(dir, "still.webp", webp(false))
    await put(dir, "moving.webp", webp(true))
    const animated = Object.fromEntries((await scan(dir)).entries.map((e) => [e.title, e.animated]))
    expect(animated).toEqual({ one: false, many: true, still: false, moving: true })
  })

  test("detects animation by extension and title", async () => {
    const dir = await fresh()
    await put(dir, "a.gif", gif(2))
    await put(dir, "b.webp", webp(true))
    await put(dir, "c.webp", webp(false))
    const result = await scan(dir)
    expect(result.entries.map((e) => e.animated)).toEqual([true, true, false])
  })

  test("survives symlink cycles and skips links out of the folder", async () => {
    const dir = await fresh()
    const outside = await fresh()
    await put(dir, "sub/a.png")
    await put(outside, "secret.png")
    await symlink(dir, join(dir, "sub", "loop"))
    await symlink(outside, join(dir, "out"))
    await symlink(join(outside, "secret.png"), join(dir, "link.png"))
    const result = await scan(dir)
    expect(result.entries.map((e) => e.id)).toEqual(["file:sub/a.png"])
  })

  test("reports a missing folder", async () => {
    const result = await scan(join(tmpdir(), "wallpaper-does-not-exist-xyz"))
    expect(result.ok).toBe(false)
    expect(result.errors[0]).toContain("Cannot read")
  })
})

