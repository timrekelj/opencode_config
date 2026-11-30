import { createHash, randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { MAX_IMAGE_BYTES, type WallpaperEntry } from "../contract"
import { sniffAnimated } from "./scan"

const BAD_TYPE = "Choose a PNG, JPEG, WebP, GIF or APNG image."
const BAD_SIZE = "Choose a non-empty image up to 8 MiB."
const DUPLICATE = "This image is already added, even under a different name."
const NAME_TAKEN = "A wallpaper with this name already exists."

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" }
const FILE = /^([0-9a-f]{64})\.(png|jpg|webp|gif)$/
const INDEX = "index.json"

/** The image type from the bytes themselves; the data URL's declared type and the file name are not trusted. */
export function sniffType(data: Uint8Array): "png" | "jpg" | "webp" | "gif" | undefined {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, n) => data[i + n] === b)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png"
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg"
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp"
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (data[4] === 0x37 || data[4] === 0x39) && data[5] === 0x61) return "gif"
  return undefined
}

/** Decodes a base64 or percent-encoded data: URL. */
export function decodeDataUrl(url: string): Buffer | undefined {
  const match = /^data:([^,]*),/i.exec(url)
  if (!match) return undefined
  const body = url.slice(match[0].length)
  if (/;base64$/i.test(match[1]!)) {
    // Refuse before allocating when the text alone is clearly over the limit.
    if (body.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) return Buffer.alloc(MAX_IMAGE_BYTES + 1)
    return Buffer.from(body, "base64")
  }
  try {
    return Buffer.from(decodeURIComponent(body), "latin1")
  } catch {
    return undefined
  }
}

const titleOf = (name: string) => {
  const base = name.split(/[\\/]/).pop()!.trim()
  const dot = base.lastIndexOf(".")
  return (dot > 0 ? base.slice(0, dot) : base).trim()
}

interface Record_ {
  file: string
  sha: string
  title: string
  added: number
  version: string
  animated: boolean
  type: "png" | "jpg" | "webp" | "gif"
}

const toEntry = (r: Record_): WallpaperEntry => ({
  id: `upload:${r.sha.slice(0, 16)}`,
  title: r.title,
  version: r.version,
  kind: "image",
  mime: MIME[r.type]!,
  origin: "upload",
  animated: r.animated,
})

async function writeAtomic(path: string, data: string | Uint8Array) {
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`
  try {
    await writeFile(temp, data)
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/** User-uploaded images, stored as `<sha256>.<ext>` files in `dir`, with display names in a small JSON index. */
export function createUploads(dir: string) {
  let records: Record_[] = []
  let loaded: Promise<void> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const saveIndex = () =>
    writeAtomic(
      join(dir, INDEX),
      JSON.stringify(Object.fromEntries(records.map((r) => [r.file, { title: r.title, added: r.added }]))),
    )

  const load = async () => {
    let names: string[] = []
    try {
      names = await readdir(dir)
    } catch {}
    let index: Record<string, { title?: unknown; added?: unknown }> = {}
    try {
      const parsed = JSON.parse(await readFile(join(dir, INDEX), "utf8"))
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) index = parsed
    } catch {}
    const found: Record_[] = []
    for (const file of names) {
      const match = FILE.exec(file)
      if (!match) continue
      try {
        const data = await readFile(join(dir, file))
        const info = await stat(join(dir, file))
        const type = match[2] as Record_["type"]
        if (!data.length || sniffType(data) !== type || createHash("sha256").update(data).digest("hex") !== match[1]) continue
        const saved = index[file]
        const title = typeof saved?.title === "string" && saved.title.trim() ? saved.title : `Upload ${match[1]!.slice(0, 8)}`
        found.push({
          file,
          sha: match[1]!,
          title,
          added: typeof saved?.added === "number" ? saved.added : info.mtimeMs,
          version: match[1]!.slice(0, 12),
          animated: sniffAnimated(data, type === "jpg" ? "jpg" : type),
          type,
        })
      } catch {}
    }
    records = found.sort((a, b) => b.added - a.added || (a.sha < b.sha ? -1 : 1))
  }

  const ready = () => (loaded ??= load())
  const serial = <T>(fn: () => Promise<T>) => {
    const run = queue.then(fn, fn)
    queue = run.catch(() => {})
    return run
  }

  return {
    async list(): Promise<WallpaperEntry[]> {
      await ready()
      return records.map(toEntry)
    },
    /** `taken` says whether another wallpaper already uses the title. */
    add(name: string, url: string, taken: (title: string) => boolean) {
      return serial(async () => {
        await ready()
        const data = decodeDataUrl(url)
        if (!data) throw new Error(BAD_TYPE)
        if (data.length === 0 || data.length > MAX_IMAGE_BYTES) throw new Error(BAD_SIZE)
        const type = sniffType(data)
        if (!type) throw new Error(BAD_TYPE)
        const sha = createHash("sha256").update(data).digest("hex")
        if (records.some((r) => r.sha === sha)) throw new Error(DUPLICATE)
        const title = titleOf(name) || "Upload"
        const lower = title.toLowerCase()
        if (records.some((r) => r.title.toLowerCase() === lower) || taken(title)) throw new Error(NAME_TAKEN)
        const file = `${sha}.${type}`
        try {
          await mkdir(dir, { recursive: true })
          await writeAtomic(join(dir, file), data)
        } catch {
          throw new Error("Could not save the image.")
        }
        const record: Record_ = {
          file,
          sha,
          title,
          added: Date.now(),
          version: sha.slice(0, 12),
          animated: sniffAnimated(data, type),
          type,
        }
        records = [record, ...records]
        try {
          await saveIndex()
        } catch {
          // The file is stored; a missing index entry only costs the display name after a restart.
        }
        return toEntry(record)
      })
    },
    remove(id: string) {
      return serial(async () => {
        await ready()
        const record = records.find((r) => toEntry(r).id === id)
        if (!record) throw new Error("Only uploaded images can be removed.")
        await rm(join(dir, record.file), { force: true })
        records = records.filter((r) => r !== record)
        await saveIndex().catch(() => {})
        return true
      })
    },
    /** The stored file for a ref; undefined when unknown. Throws when the version is stale. */
    async locate(id: string, version: string) {
      await ready()
      const record = records.find((r) => toEntry(r).id === id)
      if (!record) return undefined
      if (record.version !== version) throw new Error("The wallpaper changed; refresh the list.")
      return { abs: join(dir, record.file), mime: MIME[record.type]!, size: (await stat(join(dir, record.file))).size }
    },
  }
}
