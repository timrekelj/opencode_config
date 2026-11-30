import { Style } from "@opencode/plugin/gui"
import type { WallpaperContext } from "../../gui"
import type { WallpaperEntry } from "../../contract"
import type { WallpaperController } from "../controller"
import { createEffect, onCleanup, untrack } from "../reactive"
import { look, stylesheet } from "./css"
import { decodeImage, errorMessage, posterUrl } from "./media"
import { failed, gone, empty, ready, settle, slots, want, type Motion, type Scene } from "./scene"
import { createView, type Media } from "./view"

const reportKey = (entry: WallpaperEntry) => `load:${entry.id}`

/**
 * Paints the current wallpaper behind the app's home and session panels, with tint, brightness and fit, and fades
 * between wallpapers (honoring `controller.reducedMotion()`). Video plays muted and looped, HTML runs sandboxed.
 * It calls `controller.shown(entry)` once an entry is on screen and `controller.report` for load failures.
 */
export function mountRenderer(ctx: WallpaperContext, controller: WallpaperController): void {
  if (typeof document === "undefined") return
  ctx.add(Style, stylesheet())

  let scene: Scene = empty
  let appearance = look(untrack(controller.prefs))
  const media = new Map<number, Media>()
  const entries = new Map<number, WallpaperEntry>()
  const announced = new Set<number>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const settling = new Set<number>()
  let goneTimer: ReturnType<typeof setTimeout> | undefined
  let abort: AbortController | undefined
  let reported: WallpaperEntry | undefined
  let closed = false

  const motion = (): Motion => {
    const prefs = untrack(controller.prefs)
    return {
      reduced: controller.reducedMotion() || document.documentElement.dataset.motion === "reduce",
      crossfade: prefs.slideshow && prefs.transition === "fade",
    }
  }

  const fail = (id: number, message: string) => {
    const entry = entries.get(id)
    if (!entry) return
    controller.report(reportKey(entry), ctx.t("error.load.title"), [message])
    reported = entry
    // The slideshow keeps moving after a failure.
    if (!announced.has(id)) {
      announced.add(id)
      controller.shown(entry)
    }
  }

  const loaded = (id: number) => {
    const entry = entries.get(id)
    if (!entry || announced.has(id) || scene.shown?.id !== id) return
    announced.add(id)
    controller.report(reportKey(entry), ctx.t("error.load.title"), [])
    controller.shown(entry)
  }

  const view = createView(
    {
      shown: loaded,
      failed: fail,
      // Images count as shown once a panel can display them; video and HTML report themselves.
      attached() {
        const slot = scene.shown
        if (slot?.kind === "image" && scene.on) loaded(slot.id)
      },
    },
    document,
    window,
  )

  const timer = (ms: number, fn: () => void) => {
    const handle: ReturnType<typeof setTimeout> = setTimeout(() => {
      timers.delete(handle)
      if (!closed) fn()
    }, ms)
    timers.add(handle)
    return handle
  }

  function release() {
    const live = new Set(slots(scene).map((slot) => slot.id))
    for (const [id, item] of [...media]) {
      if (live.has(id)) continue
      if (item.url) URL.revokeObjectURL(item.url)
      if (item.poster) URL.revokeObjectURL(item.poster)
      media.delete(id)
    }
    for (const id of [...entries.keys()]) {
      if (live.has(id) || scene.pending?.id === id) continue
      entries.delete(id)
      announced.delete(id)
      settling.delete(id)
    }
  }

  function commit() {
    if (closed) return
    view.render(scene, media, appearance)
    release()
    for (const item of scene.leaving) {
      if (settling.has(item.slot.id)) continue
      settling.add(item.slot.id)
      timer(item.ms, () => {
        scene = settle(scene, item.slot.id)
        commit()
      })
    }
    if (scene.on && goneTimer !== undefined) {
      clearTimeout(goneTimer)
      timers.delete(goneTimer)
      goneTimer = undefined
    } else if (!scene.on && scene.shown && goneTimer === undefined) {
      goneTimer = timer(scene.fadeMs, () => {
        goneTimer = undefined
        scene = gone(scene)
        commit()
      })
    }
  }

  async function load(entry: WallpaperEntry, id: number, signal: AbortSignal) {
    const ref = { id: entry.id, version: entry.version }
    const made: string[] = []
    try {
      let item: Media
      if (entry.kind === "image") {
        const url = await decodeImage(await controller.read(ref, signal), signal)
        made.push(url)
        item = { kind: "image", url }
      } else {
        const src = await controller.source(ref, signal)
        const poster = entry.poster
          ? await posterUrl(() => controller.read(entry.poster!, signal), signal)
          : undefined
        if (poster) made.push(poster)
        signal.throwIfAborted()
        item = { kind: entry.kind, src, poster }
      }
      signal.throwIfAborted()
      media.set(id, item)
      scene = ready(scene, id, motion())
      commit()
    } catch (error) {
      for (const url of made) URL.revokeObjectURL(url)
      if (signal.aborted || closed) return
      fail(id, errorMessage(error))
      scene = failed(scene, id)
      commit()
    }
  }

  function show(entry: WallpaperEntry | undefined) {
    abort?.abort()
    abort = undefined
    if (reported && reported.id !== entry?.id) {
      controller.report(reportKey(reported), ctx.t("error.load.title"), [])
      reported = undefined
    }
    scene = want(scene, entry && { key: `${entry.id}\0${entry.version}`, kind: entry.kind }, motion())
    const pending = scene.pending
    if (entry && pending) entries.set(pending.id, entry)
    commit()
    if (!entry || !pending) return
    const own = new AbortController()
    abort = own
    void load(entry, pending.id, own.signal)
  }

  createEffect(() => {
    const entry = controller.current()
    untrack(() => show(entry))
  })

  createEffect(() => {
    appearance = look(controller.prefs())
    untrack(commit)
  })

  onCleanup(() => {
    closed = true
    abort?.abort()
    for (const handle of timers) clearTimeout(handle)
    timers.clear()
    view.destroy()
    for (const item of media.values()) {
      if (item.url) URL.revokeObjectURL(item.url)
      if (item.poster) URL.revokeObjectURL(item.poster)
    }
    media.clear()
  })
}
