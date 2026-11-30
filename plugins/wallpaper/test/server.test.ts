import { afterEach, describe, expect, test } from "bun:test"
import { createCatalog } from "../src/main/catalog"
import { parseRange } from "../src/main/server"
import { join } from "node:path"
import { put, tempDir } from "./helpers"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})

async function setup() {
  const t = await tempDir()
  cleanups.push(t.cleanup)
  await put(t.dir, "v.mp4", "0123456789")
  await put(t.dir, "page.html", "<script>1</script>")
  await put(t.dir, "a.png", "img")
  const catalog = createCatalog({ option: t.dir, uploadsDir: join(t.dir, "..", `wallpaper-uploads-${crypto.randomUUID()}`), stored: { get: () => "", set() {} }, log: () => {}, changed: () => {}, debounceMs: 20 })
  cleanups.push(() => catalog.close())
  await catalog.refresh()
  const by = Object.fromEntries(catalog.state().entries.map((e) => [e.title, e]))
  const ref = (name: string) => ({ id: by[name]!.id, version: by[name]!.version })
  return { catalog, ref, url: await catalog.source(ref("v")) }
}

describe("media server", () => {
  test("serves a video with headers and rejects bad requests", async () => {
    const { url, catalog, ref } = await setup()
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\?id=/)
    const res = await fetch(url)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("0123456789")
    expect(res.headers.get("content-type")).toBe("video/mp4")
    expect(res.headers.get("content-length")).toBe("10")
    expect(res.headers.get("accept-ranges")).toBe("bytes")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    expect(res.headers.get("content-security-policy")).toBeNull()

    const u = new URL(url)
    expect((await fetch(`${u.origin}/wrongtoken${u.search}`)).status).toBe(404)
    expect((await fetch(`${u.origin}/${u.pathname.slice(1)}?id=file:zzz.mp4&version=1`)).status).toBe(404)
    expect((await fetch(`${u.origin}${u.pathname}?id=${encodeURIComponent(ref("v").id)}&version=stale`)).status).toBe(404)
    expect((await fetch(`${u.origin}${u.pathname}?id=${encodeURIComponent(ref("a").id)}&version=${ref("a").version}`)).status).toBe(404)
    expect((await fetch(url, { method: "POST" })).status).toBe(404)
    expect((await fetch(`${u.origin}${u.pathname}`)).status).toBe(404)
    void catalog
  })

  test("HEAD", async () => {
    const { url } = await setup()
    const res = await fetch(url, { method: "HEAD" })
    expect(res.status).toBe(200)
    expect(res.headers.get("content-length")).toBe("10")
    expect(await res.text()).toBe("")
  })

  test("Range 206 and 416", async () => {
    const { url } = await setup()
    const part = await fetch(url, { headers: { Range: "bytes=2-5" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(await part.text()).toBe("2345")
    const tail = await fetch(url, { headers: { Range: "bytes=-3" } })
    expect(await tail.text()).toBe("789")
    const open = await fetch(url, { headers: { Range: "bytes=8-" } })
    expect(await open.text()).toBe("89")
    const bad = await fetch(url, { headers: { Range: "bytes=20-30" } })
    expect(bad.status).toBe(416)
    expect(bad.headers.get("content-range")).toBe("bytes */10")
  })

  test("HTML gets a locked-down CSP", async () => {
    const { catalog, ref } = await setup()
    const res = await fetch(await catalog.source(ref("page")))
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")
    const csp = res.headers.get("content-security-policy")!
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("sandbox allow-scripts")
    expect(csp).toContain("base-uri 'none'")
    expect(csp).toContain("form-action 'none'")
    expect(res.headers.get("permissions-policy")).toContain("camera=()")
    expect(res.headers.get("referrer-policy")).toBe("no-referrer")
  })

  test("closed on cleanup", async () => {
    const { catalog, url } = await setup()
    catalog.close()
    await expect(fetch(url)).rejects.toThrow()
  })
})

describe("parseRange", () => {
  test("parses and ignores", () => {
    expect(parseRange(undefined, 10)).toBeUndefined()
    expect(parseRange("bytes=0-99", 10)).toEqual({ start: 0, end: 9 })
    expect(parseRange("bytes=1-2,4-5", 10)).toBeUndefined()
    expect(parseRange("items=1-2", 10)).toBeUndefined()
    expect(parseRange("bytes=5-2", 10)).toBe("unsatisfiable")
  })
})
