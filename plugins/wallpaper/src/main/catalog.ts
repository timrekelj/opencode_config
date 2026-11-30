import { watch, type FSWatcher } from "node:fs"
import { readFile, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, resolve as resolvePath, sep } from "node:path"
import type { Catalog, WallpaperEntry, WallpaperKind, WallpaperRef } from "../contract"
import { limitFor, scan, versionOf, within, type Scan } from "./scan"
import { createUploads } from "./uploads"
import { createMediaServer, type Streamable } from "./server"

export interface CatalogOptions {
  /** The `folder` plugin option, as written. */
  option: string
  /** The folder saved with `setFolder`; "" when none. */
  stored: { get(): string; set(folder: string): void }
  log: (level: "debug" | "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void
  /** Called after every state change. */
  changed: () => void
  /** Where uploaded images are stored; outside the wallpaper folder. */
  uploadsDir: string
  home?: string
  debounceMs?: number
  /** How often a missing folder is checked for coming back. */
  recoverMs?: number
}

export const folderLabel = (folder: string, home: string) => {
  if (!folder) return ""
  if (folder === home) return "~"
  return folder.startsWith(home + sep) ? `~${folder.slice(home.length)}` : folder
}

const empty = (): Scan => ({ ok: true, entries: [], files: new Map(), errors: [] })

export function createCatalog(options: CatalogOptions) {
  const home = options.home ?? homedir()
  const debounceMs = options.debounceMs ?? 300
  const recoverMs = options.recoverMs ?? 3000

  let folder = ""
  let configError = ""
  let notice = ""
  let current: Scan = empty()
  let ready = false
  let generation = 0
  let watcher: FSWatcher | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let recover: ReturnType<typeof setInterval> | undefined
  let closed = false
  const uploads = createUploads(options.uploadsDir)
  let uploaded: WallpaperEntry[] = []
  let heartbeat: ReturnType<typeof setInterval> | undefined

  const resolveFolder = () => {
    configError = ""
    const saved = options.stored.get().trim()
    const raw = saved || options.option.trim()
    if (!raw) return (folder = "")
    const expanded = raw === "~" ? home : raw.startsWith("~/") ? home + raw.slice(1) : raw
    if (!isAbsolute(expanded)) {
      configError = `The wallpaper folder must be an absolute path: ${raw}`
      return (folder = "")
    }
    return (folder = resolvePath(expanded))
  }

  const state = (): Catalog => ({
    folder,
    folderLabel: folderLabel(folder, home),
    ready,
    entries: [...uploaded, ...current.entries],
    error: [configError, notice, ...current.errors].filter(Boolean).join("\n"),
  })

  const stopWatching = () => {
    watcher?.close()
    watcher = undefined
  }
  const stopRecovering = () => {
    if (recover) clearInterval(recover)
    recover = undefined
  }

  const schedule = () => {
    if (closed) return
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => void rescan(), debounceMs)
  }

  const startWatching = () => {
    if (watcher || !folder) return
    try {
      watcher = watch(folder, { recursive: true, persistent: false }, schedule)
      watcher.on("error", () => {
        stopWatching()
        schedule()
      })
    } catch (error) {
      options.log("warn", "wallpaper folder watch failed", { error: String(error) })
      startRecovering()
    }
  }

  /** Polls cheaply while the folder is unreadable (or cannot be watched) until a scan works again. */
  const startRecovering = () => {
    if (recover || closed) return
    recover = setInterval(() => void rescan(), recoverMs)
    recover.unref?.()
  }

  async function rescan(): Promise<boolean> {
    if (closed) return false
    const mine = ++generation
    await uploadsLoaded
    resolveFolder()
    notice = ""
    let next = empty()
    if (folder) next = await scan(folder)
    if (mine !== generation || closed) return next.ok
    current = next
    ready = true
    if (!folder) {
      stopWatching()
      stopRecovering()
    } else if (next.ok) {
      stopRecovering()
      startWatching()
    } else {
      stopWatching()
      startRecovering()
    }
    if (next.errors.length) options.log("warn", "wallpaper scan problems", { folder, errors: next.errors })
    options.changed()
    return !configError && next.ok
  }

  const reloadUploads = async () => {
    uploaded = await uploads.list().catch((error) => {
      options.log("warn", "wallpaper uploads unreadable", { error: String(error) })
      return uploaded
    })
  }

  /** Resolves a ref to a file that is safe to read right now, or throws why not. */
  async function locate(ref: WallpaperRef, kinds: readonly (WallpaperKind | "poster")[]) {
    if (ref.id.startsWith("upload:")) {
      if (!kinds.includes("image")) throw new Error("That wallpaper cannot be read this way.")
      const stored = await uploads.locate(ref.id, ref.version)
      if (!stored) throw new Error("Unknown wallpaper.")
      if (stored.size === 0 || stored.size > limitFor("image")) throw new Error("The wallpaper is empty or over the size limit.")
      return { located: { abs: stored.abs, kind: "image" as const, mime: stored.mime }, real: stored.abs, size: stored.size }
    }
    const located = current.files.get(ref.id)
    if (!located || !folder) throw new Error("Unknown wallpaper.")
    if (!kinds.includes(located.kind)) throw new Error("That wallpaper cannot be read this way.")
    const info = await stat(located.abs).catch(() => undefined)
    if (!info?.isFile()) throw new Error("The wallpaper file is gone.")
    if (versionOf(info) !== ref.version) throw new Error("The wallpaper changed; refresh the list.")
    const real = await realpath(located.abs).catch(() => undefined)
    const root = await realpath(folder).catch(() => undefined)
    if (!real || !root || !within(root, real)) throw new Error("The wallpaper is outside the wallpaper folder.")
    const kind: WallpaperKind = located.kind === "poster" ? "image" : located.kind
    if (info.size === 0 || info.size > limitFor(kind)) throw new Error("The wallpaper is empty or over the size limit.")
    return { located, real, size: info.size }
  }

  const media = createMediaServer(async (ref): Promise<Streamable | undefined> => {
    const found = await locate(ref, ["video", "html"]).catch(() => undefined)
    if (!found) return undefined
    return { abs: found.real, size: found.size, mime: found.located.mime, html: found.located.kind === "html" }
  })

  // fs.watch does not always report the watched folder itself going away, so check that it still exists.
  heartbeat = setInterval(() => {
    if (!folder || !current.ok || closed) return
    void stat(folder).then(
      (info) => info.isDirectory() || void rescan(),
      () => void rescan(),
    )
  }, recoverMs)
  heartbeat.unref?.()

  resolveFolder()
  ready = !folder
  const uploadsLoaded = reloadUploads().then(options.changed)
  void rescan()

  return {
    state,
    refresh: () => rescan(),
    async setFolder(input: string) {
      const raw = input.trim()
      const expanded = raw === "~" ? home : raw.startsWith("~/") ? home + raw.slice(1) : raw
      if (!isAbsolute(expanded)) {
        notice = "The wallpaper folder must be an absolute path."
        options.changed()
        return false
      }
      const target = resolvePath(expanded)
      const info = await stat(target).catch(() => undefined)
      if (!info?.isDirectory()) {
        notice = `Not a folder: ${target}`
        options.changed()
        return false
      }
      options.stored.set(target)
      return rescan()
    },
    async upload(input: { name: string; data: string }) {
      const taken = (title: string) => current.entries.some((e) => e.title.toLowerCase() === title.toLowerCase())
      const entry = await uploads.add(input.name, input.data, taken)
      await reloadUploads()
      options.changed()
      return entry
    },
    async remove(input: { id: string }) {
      await uploads.remove(input.id)
      await reloadUploads()
      options.changed()
      return true
    },
    async read(ref: WallpaperRef) {
      const { located, real } = await locate(ref, ["image", "poster"])
      const data = await readFile(real)
      return `data:${located.mime};base64,${data.toString("base64")}`
    },
    source: (ref: WallpaperRef) =>
      locate(ref, ["video", "html"]).then(() => media.url(ref)),
    close() {
      closed = true
      generation++
      if (debounce) clearTimeout(debounce)
      stopWatching()
      stopRecovering()
      if (heartbeat) clearInterval(heartbeat)
      media.close()
    },
  }
}
