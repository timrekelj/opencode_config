import { batch, createComputed, createEffect, createMemo, createSignal, onCleanup, untrack } from "./reactive"
import { WallpaperCatalog, type Catalog, type WallpaperEntry, type WallpaperRef } from "../contract"
import { createErrorReporter, type ToastLike } from "./errors"
import { decodePreferences, samePreferences, sanitizePreferences, type Preferences } from "./preferences"

/** The part of the setup context the controller uses; the real `ctx` satisfies it, and tests fake it. */
export interface ControllerContext {
  readonly signal: AbortSignal
  readonly desktop: unknown
  readonly stores: {
    readonly preferences: { readonly value: unknown; set(next: Preferences): void }
  }
  readonly toast: ToastLike
  t(key: string): string
  main(token: typeof WallpaperCatalog): CatalogClient
}

export interface CatalogClient {
  state(): Catalog | undefined
  refresh(options?: { signal?: AbortSignal }): Promise<boolean>
  setFolder(input: string, options?: { signal?: AbortSignal }): Promise<boolean>
  upload(input: { name: string; data: string }, options?: { signal?: AbortSignal }): Promise<WallpaperEntry>
  remove(input: { id: string }, options?: { signal?: AbortSignal }): Promise<boolean>
  read(input: WallpaperRef, options?: { signal?: AbortSignal }): Promise<string>
  source(input: WallpaperRef, options?: { signal?: AbortSignal }): Promise<string>
}

/** The things the controller needs from the browser; injectable so tests need no DOM or real timers. */
export interface ControllerEnv {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
  visible(): boolean
  /** Calls `fn` when the page is shown or hidden. Returns the unsubscribe. */
  onVisibility(fn: () => void): () => void
  /** Whether the user prefers reduced motion, and the way to hear about changes. */
  motion(): { matches: boolean; subscribe(fn: () => void): () => void }
}

export function browserEnv(): ControllerEnv {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
    onVisibility(fn) {
      if (typeof document === "undefined") return () => {}
      document.addEventListener("visibilitychange", fn)
      return () => document.removeEventListener("visibilitychange", fn)
    },
    motion() {
      if (typeof matchMedia === "undefined") return { matches: false, subscribe: () => () => {} }
      const query = matchMedia("(prefers-reduced-motion: reduce)")
      return {
        get matches() {
          return query.matches
        },
        subscribe(fn) {
          query.addEventListener("change", fn)
          return () => query.removeEventListener("change", fn)
        },
      }
    },
  }
}

const key = (entry: WallpaperEntry) => `${entry.id}\0${entry.version}`

function combine(...signals: (AbortSignal | undefined)[]): AbortSignal {
  const list = signals.filter((signal): signal is AbortSignal => !!signal)
  return list.length === 1 ? list[0] : AbortSignal.any(list)
}

export function createWallpaperController(ctx: ControllerContext, env: ControllerEnv = browserEnv()) {
  const client = ctx.desktop ? ctx.main(WallpaperCatalog) : undefined

  // Preferences
  const prefs = createMemo(() => decodePreferences(ctx.stores.preferences.value), undefined, {
    equals: samePreferences,
  })

  function update(patch: Partial<Preferences>) {
    const clean = sanitizePreferences(patch)
    if (Object.keys(clean).length === 0) return
    ctx.stores.preferences.set({ ...untrack(prefs), ...clean })
  }

  // Catalog
  const catalog = (): Catalog | undefined => client?.state()

  let known = new Map<string, WallpaperEntry>()
  const entries = createMemo<readonly WallpaperEntry[]>(
    (previous) => {
      const next = catalog()?.entries ?? []
      const cache = new Map<string, WallpaperEntry>()
      const list = next.map((entry) => {
        const old = known.get(entry.id)
        const kept = old && old.version === entry.version ? old : entry
        cache.set(entry.id, kept)
        return kept
      })
      known = cache
      return previous.length === list.length && previous.every((entry, index) => entry === list[index])
        ? previous
        : list
    },
    [],
  )

  const find = (id: string) => (id ? entries().find((entry) => entry.id === id) : undefined)
  const selected = createMemo(() => find(prefs().selected))
  const base = () => selected() ?? entries()[0]

  // Slideshow: the position lives in memory only.
  const [position, setPosition] = createSignal<string | undefined>()
  const [epoch, setEpoch] = createSignal(0)
  const [shownKey, setShownKey] = createSignal<string | undefined>()
  const [visible, setVisible] = createSignal(env.visible())
  const stopVisibility = env.onVisibility(() => setVisible(env.visible()))
  onCleanup(stopVisibility)

  const sliding = () => prefs().enabled && prefs().slideshow && entries().length >= 2

  let lastIndex = 0
  const slide = createMemo(() => {
    if (!sliding()) return undefined
    const list = entries()
    const id = position()
    if (id === undefined) {
      const first = base()
      lastIndex = first ? list.indexOf(first) : 0
      return first
    }
    const index = list.findIndex((entry) => entry.id === id)
    if (index >= 0) {
      lastIndex = index
      return list[index]
    }
    // The entry went away: continue from the one that took its place.
    const next = list[lastIndex % list.length] ?? list[0]
    lastIndex = list.indexOf(next)
    return next
  })

  const current = createMemo(() => {
    if (!prefs().enabled) return undefined
    return slide() ?? (prefs().selected === "" ? entries()[0] : selected())
  })

  function restart() {
    batch(() => {
      setPosition(undefined)
      setEpoch((value) => value + 1)
    })
  }

  function shown(entry: WallpaperEntry) {
    setShownKey(key(entry))
  }

  function advance() {
    const list = untrack(entries)
    const now = untrack(slide)
    if (!now || list.length < 2) return
    const index = list.indexOf(now)
    setPosition(list[(index + 1) % list.length].id)
  }

  let remaining = 0
  let resetKey = ""
  createComputed(() => {
    const id = slide()?.id ?? ""
    const next = `${epoch()}|${id}|${prefs().duration}|${sliding()}`
    if (next === resetKey) return
    resetKey = next
    remaining = prefs().duration * 1000
  })

  createEffect(() => {
    const now = slide()
    if (!now || !visible() || shownKey() !== key(now)) return
    epoch()
    prefs().duration
    const started = env.now()
    const startKey = resetKey
    const handle = env.setTimeout(advance, remaining)
    onCleanup(() => {
      env.clearTimeout(handle)
      // Only a pause (hidden page) carries the elapsed time over; any reset starts a full countdown.
      if (resetKey === startKey) remaining = Math.max(0, remaining - (env.now() - started))
    })
  })

  // Selection
  function select(id: string) {
    batch(() => {
      update({ selected: id, enabled: true })
      restart()
    })
  }

  function setEnabled(on: boolean) {
    const valid = !!find(untrack(prefs).selected)
    const first = untrack(entries)[0]
    batch(() => {
      update(on && !valid && first ? { enabled: true, selected: first.id } : { enabled: on })
      if (on) restart()
    })
  }

  createComputed((previous: boolean | undefined) => {
    const on = prefs().slideshow
    if (previous !== undefined && previous !== on) untrack(restart)
    return on
  })

  // Reduced motion
  const motion = env.motion()
  const [reducedMotion, setReducedMotion] = createSignal(motion.matches)
  onCleanup(motion.subscribe(() => setReducedMotion(env.motion().matches)))

  // Errors
  const errors = createErrorReporter(ctx.toast)
  onCleanup(errors.clear)

  const missing = () => {
    const state = catalog()
    const id = prefs().selected
    return !!state && state.ready && prefs().enabled && id !== "" && !find(id)
  }

  createEffect(() => {
    const state = catalog()
    errors.report("folder", ctx.t("error.folder.title"), state?.error ? state.error.split("\n") : [])
  })
  createEffect(() => {
    errors.report("missing", ctx.t("error.missing.title"), missing() ? [ctx.t("error.missing.message")] : [])
  })

  // Calls into main
  const call = <T>(run: (signal: AbortSignal, client: CatalogClient) => Promise<T>, signal?: AbortSignal) => {
    if (!client) return Promise.reject(new Error("The wallpaper catalog is only available in the desktop app."))
    return run(combine(signal, ctx.signal), client)
  }

  return {
    /** The catalog state; undefined on the web and until main's first snapshot. */
    catalog,
    /** Every entry, uploads first. The same object is reused while an entry's id and version are unchanged. */
    entries,
    /** The current preferences. */
    prefs,
    /** Changes preferences. Invalid fields are dropped, numbers are rounded and clamped. */
    update,
    /** The entry named by `prefs().selected`, if it exists. */
    selected,
    /** The entry that should be on screen now; undefined while disabled or when there are no entries. */
    current,
    /** Selects an entry, enables wallpapers and restarts the slideshow from it. */
    select,
    /** Turns wallpapers on or off. Turning on without a valid selection selects the first entry. */
    setEnabled,
    /** The renderer calls this once `entry` is on screen; the slideshow countdown starts then. */
    shown,
    /** Whether the user prefers reduced motion. */
    reducedMotion,
    /** True when wallpapers are on, the catalog is ready and the selected entry no longer exists. */
    missing,
    /** Shows an error toast once per distinct message set under `key`; empty messages close it. */
    report: errors.report,
    /** Closes the toasts of keys not in `keys`. */
    retain: errors.retain,
    /** Reads an image entry or poster as a data: URL. */
    read: (ref: WallpaperRef, signal?: AbortSignal) => call((s, c) => c.read(ref, { signal: s }), signal),
    /** Gets the local URL of a video or HTML entry. */
    source: (ref: WallpaperRef, signal?: AbortSignal) => call((s, c) => c.source(ref, { signal: s }), signal),
    /** Rescans the wallpaper folder. */
    refresh: (signal?: AbortSignal) => call((s, c) => c.refresh({ signal: s }), signal),
    /** Saves the wallpaper folder and rescans it. */
    setFolder: (path: string, signal?: AbortSignal) => call((s, c) => c.setFolder(path, { signal: s }), signal),
    /** Stores a data: URL image as an upload and returns its entry. */
    upload: (name: string, dataUrl: string, signal?: AbortSignal) =>
      call((s, c) => c.upload({ name, data: dataUrl }, { signal: s }), signal),
    /** Deletes an upload; if it was selected, selects the next entry or disables wallpapers when none remain. */
    async remove(id: string, signal?: AbortSignal) {
      const list = untrack(entries)
      const index = list.findIndex((entry) => entry.id === id)
      const wasSelected = untrack(prefs).selected === id
      const result = await call((s, c) => c.remove({ id }, { signal: s }), signal)
      if (!wasSelected) return result
      const rest = list.filter((entry) => entry.id !== id)
      const next = rest[index >= 0 ? index % rest.length : 0]
      if (next) select(next.id)
      else
        batch(() => {
          update({ selected: "", enabled: false })
          restart()
        })
      return result
    },
  }
}

export type WallpaperController = ReturnType<typeof createWallpaperController>
