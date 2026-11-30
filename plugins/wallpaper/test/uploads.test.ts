import { afterEach, describe, expect, test } from "bun:test"
import { readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { MAX_IMAGE_BYTES } from "../src/contract"
import { createCatalog } from "../src/main/catalog"
import { gif, png, put, tempDir, webp } from "./helpers"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})
const fresh = async () => {
  const t = await tempDir()
  cleanups.push(t.cleanup)
  return t.dir
}

const url = (data: Uint8Array, mime = "image/png") => `data:${mime};base64,${Buffer.from(data).toString("base64")}`
const jpeg = (n = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 1, 2, 3])

const make = (uploadsDir: string, option = "") => {
  const catalog = createCatalog({
    option,
    uploadsDir,
    stored: { get: () => "", set() {} },
    log: () => {},
    changed: () => {},
    debounceMs: 20,
  })
  cleanups.push(() => catalog.close())
  return catalog
}

describe("uploads", () => {
  test("accepts PNG, APNG, JPEG, WebP and GIF and sniffs animation", async () => {
    const catalog = make(await fresh())
    const png1 = await catalog.upload({ name: "a.png", data: url(png(false)) })
    const apng = await catalog.upload({ name: "b.png", data: url(png(true)) })
    const jpg = await catalog.upload({ name: "c.jpg", data: url(jpeg(), "application/octet-stream") })
    const web = await catalog.upload({ name: "d.webp", data: url(webp(true), "image/webp") })
    const still = await catalog.upload({ name: "e", data: url(webp(false), "image/webp") })
    const anim = await catalog.upload({ name: "f.gif", data: url(gif(3), "image/gif") })
    const one = await catalog.upload({ name: "g.gif", data: url(gif(1), "image/gif") })
    expect([png1, apng, jpg, web, still, anim, one].map((e) => e.animated)).toEqual([false, true, false, true, false, true, false])
    expect(png1).toMatchObject({ origin: "upload", kind: "image", mime: "image/png", title: "a" })
    expect(jpg.mime).toBe("image/jpeg")
    expect(png1.id).toMatch(/^upload:[0-9a-f]{16}$/)
    // newest first
    expect(catalog.state().entries.map((e) => e.title)).toEqual(["g", "f", "e", "d", "c", "b", "a"])
    const read = await catalog.read({ id: png1.id, version: png1.version })
    expect(read).toBe(`data:image/png;base64,${png(false).toString("base64")}`)
  })

  test("rejects other types by their bytes", async () => {
    const catalog = make(await fresh())
    const msg = "Choose a PNG, JPEG, WebP, GIF or APNG image."
    await expect(catalog.upload({ name: "x.png", data: url(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/png") })).rejects.toThrow(msg)
    await expect(catalog.upload({ name: "x.png", data: url(Buffer.from("<html></html>"), "image/png") })).rejects.toThrow(msg)
    await expect(catalog.upload({ name: "x.png", data: url(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]), "image/png") })).rejects.toThrow(msg)
    await expect(catalog.upload({ name: "x.mp4", data: url(Buffer.from("....ftypisom"), "video/mp4") })).rejects.toThrow(msg)
    await expect(catalog.upload({ name: "x.png", data: "not a data url" })).rejects.toThrow(msg)
    expect(catalog.state().entries).toEqual([])
  })

  test("enforces the size limit", async () => {
    const catalog = make(await fresh())
    const msg = "Choose a non-empty image up to 8 MiB."
    await expect(catalog.upload({ name: "e.png", data: "data:image/png;base64," })).rejects.toThrow(msg)
    const edge = Buffer.concat([png(false), Buffer.alloc(MAX_IMAGE_BYTES - png(false).length)])
    expect(edge.length).toBe(MAX_IMAGE_BYTES)
    await catalog.upload({ name: "edge.png", data: url(edge) })
    await expect(catalog.upload({ name: "big.png", data: url(Buffer.concat([edge, Buffer.alloc(1)])) })).rejects.toThrow(msg)
    await expect(catalog.upload({ name: "huge.png", data: `data:image/png;base64,${"A".repeat(MAX_IMAGE_BYTES * 2)}` })).rejects.toThrow(msg)
  })

  test("rejects duplicate content and duplicate names", async () => {
    const folder = await fresh()
    await put(folder, "Sunset.png")
    const catalog = make(await fresh(), folder)
    await catalog.refresh()
    await catalog.upload({ name: "one.png", data: url(png(false)) })
    await expect(catalog.upload({ name: "two.png", data: url(png(false)) })).rejects.toThrow("This image is already added, even under a different name.")
    const name = "A wallpaper with this name already exists."
    await expect(catalog.upload({ name: "ONE.jpg", data: url(jpeg()) })).rejects.toThrow(name)
    await expect(catalog.upload({ name: " sunset .jpg", data: url(jpeg()) })).rejects.toThrow(name)
    await catalog.upload({ name: "other.jpg", data: url(jpeg()) })
    expect(catalog.state().entries.map((e) => `${e.origin}:${e.title}`)).toEqual(["upload:other", "upload:one", "folder:Sunset"])
  })

  test("remove deletes uploads only", async () => {
    const folder = await fresh()
    const dir = await fresh()
    await put(folder, "f.png")
    const catalog = make(dir, folder)
    await catalog.refresh()
    const up = await catalog.upload({ name: "u.png", data: url(png(false)) })
    await expect(catalog.remove({ id: "file:f.png" })).rejects.toThrow()
    await expect(catalog.remove({ id: "upload:0000000000000000" })).rejects.toThrow()
    expect(await catalog.remove({ id: up.id })).toBe(true)
    expect(catalog.state().entries.map((e) => e.id)).toEqual(["file:f.png"])
    expect((await readdir(dir)).filter((f) => f.endsWith(".png"))).toEqual([])
    await expect(catalog.read({ id: up.id, version: up.version })).rejects.toThrow()
  })

  test("persists across instances and works with no folder", async () => {
    const dir = await fresh()
    const first = make(dir)
    const a = await first.upload({ name: "Alpha.png", data: url(png(false)) })
    await Bun.sleep(5)
    await first.upload({ name: "Beta.jpg", data: url(jpeg()) })
    first.close()
    const second = make(dir)
    await second.refresh()
    const state = second.state()
    expect(state.folder).toBe("")
    expect(state.ready).toBe(true)
    expect(state.entries.map((e) => [e.title, e.origin])).toEqual([["Beta", "upload"], ["Alpha", "upload"]])
    const again = state.entries[1]!
    expect(again.id).toBe(a.id)
    expect(again.version).toBe(a.version)
    expect(await second.read({ id: again.id, version: again.version })).toContain("data:image/png")
  })

  test("uploads show with a broken folder, and survive a corrupt index", async () => {
    const dir = await fresh()
    const first = make(dir)
    await first.upload({ name: "Keep.png", data: url(png(false)) })
    first.close()
    await writeFile(join(dir, "index.json"), "{not json")
    await writeFile(join(dir, "junk.png"), "ignored")
    const second = make(dir, "relative/folder")
    await second.refresh()
    const state = second.state()
    expect(state.error).toContain("absolute")
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]!.title).toMatch(/^Upload [0-9a-f]{8}$/)
    await rm(join(dir, "index.json"))
    const third = make(dir)
    await third.refresh()
    expect(third.state().entries).toHaveLength(1)
  })
})
