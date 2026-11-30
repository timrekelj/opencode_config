import { afterEach, describe, expect, test } from "bun:test"
import { rm, symlink, utimes, stat, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCatalog, folderLabel } from "../src/main/catalog"
import { put, tempDir } from "./helpers"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})
const fresh = async () => {
  const t = await tempDir()
  cleanups.push(t.cleanup)
  return t.dir
}

const make = (option: string, saved = "", uploadsDir = join(tmpdir(), `wallpaper-uploads-${crypto.randomUUID()}`)) => {
  let stored = saved
  const states: number[] = []
  const catalog = createCatalog({
    option,
    uploadsDir,
    stored: { get: () => stored, set: (v) => (stored = v) },
    log: () => {},
    changed: () => states.push(1),
    debounceMs: 20,
    recoverMs: 40,
  })
  cleanups.push(() => catalog.close())
  return { catalog, saved: () => stored }
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out")
    await Bun.sleep(15)
  }
}

describe("folderLabel", () => {
  test("uses ~ under home", () => {
    expect(folderLabel("/Users/x/Pics", "/Users/x")).toBe("~/Pics")
    expect(folderLabel("/Users/x", "/Users/x")).toBe("~")
    expect(folderLabel("/Users/xy/Pics", "/Users/x")).toBe("/Users/xy/Pics")
    expect(folderLabel("/opt/walls", "/Users/x")).toBe("/opt/walls")
    expect(folderLabel("", "/Users/x")).toBe("")
  })
})

describe("catalog", () => {
  test("no folder is ready and empty", async () => {
    const { catalog } = make("")
    expect(catalog.state()).toMatchObject({ folder: "", folderLabel: "", ready: true, entries: [], error: "" })
  })

  test("relative option is a state error, not a crash", async () => {
    const { catalog } = make("relative/path")
    await catalog.refresh()
    const state = catalog.state()
    expect(state.error).toContain("absolute")
    expect(state.entries).toEqual([])
    expect(state.ready).toBe(true)
  })

  test("option folder is scanned; saved folder takes precedence", async () => {
    const a = await fresh()
    const b = await fresh()
    await put(a, "a.png")
    await put(b, "b.png")
    const { catalog, saved } = make(a)
    expect(await catalog.refresh()).toBe(true)
    expect(catalog.state().entries.map((e) => e.id)).toEqual(["file:a.png"])
    expect(await catalog.setFolder(b)).toBe(true)
    expect(saved()).toBe(b)
    expect(catalog.state().folder).toBe(b)
    expect(catalog.state().entries.map((e) => e.id)).toEqual(["file:b.png"])
    const again = make(a, b)
    await again.catalog.refresh()
    expect(again.catalog.state().folder).toBe(b)
  })

  test("setFolder rejects relative paths and non-folders", async () => {
    const a = await fresh()
    const { catalog, saved } = make(a)
    expect(await catalog.setFolder("nope")).toBe(false)
    expect(await catalog.setFolder(join(a, "missing"))).toBe(false)
    expect(saved()).toBe("")
    expect(catalog.state().error).toContain("Not a folder")
  })

  test("read returns data URLs for images and posters only", async () => {
    const a = await fresh()
    await put(a, "a.png", "hello")
    await put(a, "v.mp4", "video")
    await put(a, "v.poster.png", "poster")
    const { catalog } = make(a)
    await catalog.refresh()
    const [img, vid] = catalog.state().entries
    expect(await catalog.read({ id: img!.id, version: img!.version })).toBe(`data:image/png;base64,${Buffer.from("hello").toString("base64")}`)
    expect(await catalog.read(vid!.poster!)).toBe(`data:image/png;base64,${Buffer.from("poster").toString("base64")}`)
    await expect(catalog.read({ id: vid!.id, version: vid!.version })).rejects.toThrow()
    await expect(catalog.source({ id: img!.id, version: img!.version })).rejects.toThrow()
    await expect(catalog.read({ id: "file:nope.png", version: "x" })).rejects.toThrow(/Unknown/)
  })

  test("rejects stale versions", async () => {
    const a = await fresh()
    const path = await put(a, "a.png", "one")
    const { catalog } = make(a)
    await catalog.refresh()
    const entry = catalog.state().entries[0]!
    await writeFile(path, "longer content")
    await expect(catalog.read({ id: entry.id, version: entry.version })).rejects.toThrow(/changed/)
  })

  test("rejects a file swapped for a link that escapes the folder", async () => {
    const a = await fresh()
    const outside = await fresh()
    const path = await put(a, "a.png", "inside")
    const target = await put(outside, "secret.png", "secret")
    const { catalog } = make(a)
    await catalog.refresh()
    const entry = catalog.state().entries[0]!
    const info = await stat(path)
    await utimes(target, info.atime, info.mtime)
    await rm(path)
    await symlink(target, path)
    // Same size and mtime, so only the real-path check can stop it.
    expect((await stat(path)).size).toBe(info.size)
    await expect(catalog.read({ id: entry.id, version: entry.version })).rejects.toThrow(/outside/)
  })

  test("picks up changes on disk", async () => {
    const a = await fresh()
    await put(a, "a.png")
    const { catalog } = make(a)
    await catalog.refresh()
    await Bun.sleep(100)
    await put(a, "sub/b.png")
    await until(() => catalog.state().entries.length === 2)
  })

  test("recovers when the folder is deleted and recreated", async () => {
    const a = await fresh()
    const root = join(a, "walls")
    await mkdir(root)
    await put(root, "a.png")
    const { catalog } = make(root)
    await catalog.refresh()
    expect(catalog.state().entries.length).toBe(1)
    await rm(root, { recursive: true })
    await until(() => catalog.state().error.includes("Cannot read"))
    expect(catalog.state().entries).toEqual([])
    await mkdir(root)
    await put(root, "b.png")
    await until(() => catalog.state().error === "" && catalog.state().entries.length === 1)
    expect(catalog.state().entries[0]!.id).toBe("file:b.png")
    await put(root, "c.png")
    await until(() => catalog.state().entries.length === 2)
  })
})
