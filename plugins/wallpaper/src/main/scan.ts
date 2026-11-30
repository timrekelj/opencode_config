import { open, readdir, realpath, stat } from "node:fs/promises"
import { join, relative, sep } from "node:path"
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, type WallpaperEntry, type WallpaperKind } from "../contract"

interface Format {
  kind: WallpaperKind
  mime: string
}

const FORMATS: Record<string, Format> = {
  png: { kind: "image", mime: "image/png" },
  apng: { kind: "image", mime: "image/png" },
  jpg: { kind: "image", mime: "image/jpeg" },
  jpeg: { kind: "image", mime: "image/jpeg" },
  webp: { kind: "image", mime: "image/webp" },
  svg: { kind: "image", mime: "image/svg+xml" },
  gif: { kind: "image", mime: "image/gif" },
  mp4: { kind: "video", mime: "video/mp4" },
  webm: { kind: "video", mime: "video/webm" },
  html: { kind: "html", mime: "text/html; charset=utf-8" },
  htm: { kind: "html", mime: "text/html; charset=utf-8" },
}

const POSTER = /^(.+)\.poster\.(png|jpe?g|webp)$/i

export const limitFor = (kind: WallpaperKind) => (kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)

export const versionOf = (info: { mtimeMs: number; size: number }) =>
  `${Math.floor(info.mtimeMs).toString(36)}-${info.size.toString(36)}`

/** What a catalog id points at, for reading it later. `poster` files are images that are not entries. */
export interface Located {
  abs: string
  kind: WallpaperKind | "poster"
  mime: string
}

export interface Scan {
  /** False when the folder itself could not be read. */
  ok: boolean
  entries: WallpaperEntry[]
  files: Map<string, Located>
  errors: string[]
}

export const within = (root: string, target: string) => {
  const rel = relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel))
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" })
const compare = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

const extOf = (name: string) => {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""
}

async function head(path: string, bytes: number) {
  const file = await open(path, "r")
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await file.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

/** A GIF with more than one image descriptor. Walks the block structure. */
export function gifAnimated(data: Uint8Array) {
  if (data.length < 13 || String.fromCharCode(...data.subarray(0, 3)) !== "GIF") return false
  let at = 13
  const flags = data[10]!
  if (flags & 0x80) at += 3 * (1 << ((flags & 7) + 1))
  const skip = () => {
    while (at < data.length) {
      const size = data[at]!
      at += size + 1
      if (size === 0) return
    }
  }
  let frames = 0
  while (at < data.length) {
    const block = data[at++]!
    if (block === 0x3b) break
    if (block === 0x21) {
      at++
      skip()
    } else if (block === 0x2c) {
      frames++
      if (frames > 1) return true
      const local = data[at + 8]!
      at += 9
      if (local & 0x80) at += 3 * (1 << ((local & 7) + 1))
      at++
      skip()
    } else return false
  }
  return false
}

/** A PNG with an acTL chunk before the first IDAT. */
export function pngAnimated(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data.length < 8 || view.getUint32(0) !== 0x89504e47) return false
  let at = 8
  while (at + 8 <= data.length) {
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8))
    if (type === "acTL") return true
    if (type === "IDAT" || type === "IEND") return false
    at += 12 + view.getUint32(at)
  }
  return false
}

/** A WebP with an ANIM chunk. */
export function webpAnimated(data: Uint8Array) {
  const text = (from: number) => String.fromCharCode(...data.subarray(from, from + 4))
  if (data.length < 12 || text(0) !== "RIFF" || text(8) !== "WEBP") return false
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let at = 12
  while (at + 8 <= data.length) {
    const type = text(at)
    if (type === "ANIM") return true
    if (type === "VP8 " || type === "VP8L") return false
    at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) & 1)
  }
  return false
}

export const sniffAnimated = (data: Uint8Array, ext: string) =>
  ext === "gif" ? gifAnimated(data) : ext === "png" ? pngAnimated(data) : ext === "webp" ? webpAnimated(data) : false

async function animated(path: string, ext: string, kind: WallpaperKind, size: number) {
  if (kind !== "image") return true
  try {
    if (ext === "gif") return gifAnimated(await head(path, size))
    if (ext === "png" || ext === "apng") return pngAnimated(await head(path, Math.min(size, 65536)))
    if (ext === "webp") return webpAnimated(await head(path, Math.min(size, 65536)))
  } catch {}
  return false
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Scans `root` recursively. Never throws; a failure to read the folder is reported in `errors` with `ok: false`. */
export async function scan(root: string): Promise<Scan> {
  const result: Scan = { ok: true, entries: [], files: new Map(), errors: [] }
  let real: string
  try {
    real = await realpath(root)
    if (!(await stat(real)).isDirectory()) throw new Error("not a folder")
  } catch (error) {
    result.ok = false
    result.errors.push(`Cannot read the wallpaper folder ${root}: ${message(error)}`)
    return result
  }

  const visited = new Set<string>()
  const oversize: string[] = []

  const walk = async (dir: string, rel: string[]): Promise<void> => {
    let names: string[]
    try {
      const here = await realpath(dir)
      if (visited.has(here) || !within(real, here)) return
      visited.add(here)
      names = await readdir(dir)
    } catch (error) {
      if (rel.length === 0) {
        result.ok = false
        result.errors.push(`Cannot read the wallpaper folder ${root}: ${message(error)}`)
      }
      return
    }
    names.sort(compare)

    const files = new Map<string, { name: string; ext: string; format: Format; abs: string; size: number; mtimeMs: number }>()
    const subdirs: string[] = []
    for (const name of names) {
      if (name.startsWith(".")) continue
      const abs = join(dir, name)
      let info
      try {
        info = await stat(abs)
      } catch {
        continue
      }
      if (info.isDirectory()) {
        subdirs.push(name)
        continue
      }
      if (!info.isFile() || info.size === 0) continue
      const ext = extOf(name)
      const format = FORMATS[ext]
      if (!format) continue
      const shown = [...rel, name].join("/")
      if (info.size > limitFor(format.kind)) {
        oversize.push(shown)
        continue
      }
      try {
        if (!within(real, await realpath(abs))) continue
      } catch {
        continue
      }
      files.set(name, { name, ext, format, abs, size: info.size, mtimeMs: info.mtimeMs })
    }

    // Posters: `<name>.poster.<img>` beside `<name>.<video|html ext>`.
    const posters = new Map<string, string>()
    const isPoster = new Set<string>()
    for (const file of files.values()) {
      const match = POSTER.exec(file.name)
      if (!match) continue
      const base = match[1]!
      const owner = [...files.values()].find((f) => f !== file && f.format.kind !== "image" && f.name.slice(0, f.name.length - f.ext.length - 1) === base)
      if (!owner) continue
      isPoster.add(file.name)
      posters.set(owner.name, file.name)
    }

    for (const file of files.values()) {
      const id = `file:${[...rel, file.name].join("/")}`
      const version = versionOf(file)
      if (isPoster.has(file.name)) {
        result.files.set(id, { abs: file.abs, kind: "poster", mime: file.format.mime })
        continue
      }
      const entry: WallpaperEntry = {
        id,
        title: file.name.slice(0, file.name.length - file.ext.length - 1),
        version,
        kind: file.format.kind,
        mime: file.format.mime,
        origin: "folder",
        animated: await animated(file.abs, file.ext, file.format.kind, file.size),
      }
      const poster = posters.get(file.name)
      if (poster) {
        const info = files.get(poster)!
        result.entries.push({ ...entry, poster: { id: `file:${[...rel, poster].join("/")}`, version: versionOf(info) } })
      } else result.entries.push(entry)
      result.files.set(id, { abs: file.abs, kind: file.format.kind, mime: file.format.mime })
    }

    for (const name of subdirs) await walk(join(dir, name), [...rel, name])
  }

  await walk(root, [])
  result.entries.sort((a, b) => compare(a.id.slice(5), b.id.slice(5)))
  if (oversize.length) {
    result.errors.push(`Skipped ${oversize.length} file${oversize.length === 1 ? "" : "s"} over the size limit: ${oversize.join(", ")}`)
  }
  return result
}
