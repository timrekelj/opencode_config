import { mock } from "bun:test"
import type { Catalog, WallpaperEntry } from "../src/contract"
import type { ControllerContext, ControllerEnv } from "../src/gui/controller"
import { DEFAULT_PREFERENCES, type Preferences } from "../src/gui/preferences"

// Bun resolves "solid-js" to its server build, which has no reactivity. The controller gets the browser build.
// @ts-ignore no declarations for the dist file
const solid = (await import("solid-js/dist/solid.js")) as typeof import("solid-js")
mock.module("../src/gui/reactive", () => solid)

export const { createRoot, createSignal } = solid
export const { createWallpaperController } = await import("../src/gui/controller")

export function entry(id: string, version = "1"): WallpaperEntry {
  return { id, title: id, version, kind: "image", mime: "image/png", origin: "folder", animated: false }
}

/** A clock and timers that only move when the test says so. */
export function fakeEnv() {
  let now = 0
  let visible = true
  let next = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  const listeners = new Set<() => void>()
  const env: ControllerEnv = {
    setTimeout(fn, ms) {
      const id = next++
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout: (id) => void timers.delete(id as number),
    now: () => now,
    visible: () => visible,
    onVisibility(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    motion: () => ({ matches: false, subscribe: () => () => {} }),
  }
  return {
    env,
    pending: () => timers.size,
    advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = end
    },
    setVisible(value: boolean) {
      visible = value
      for (const fn of [...listeners]) fn()
    },
  }
}

export function fakeContext(initial: Partial<Preferences> = {}, entries: WallpaperEntry[] = []) {
  const [prefs, setPrefs] = createSignal<Preferences>({ ...DEFAULT_PREFERENCES, ...initial })
  const [catalog, setCatalog] = createSignal<Catalog | undefined>({
    folder: "/w",
    folderLabel: "/w",
    ready: true,
    entries,
    error: "",
  })
  const toasts: { title: string; description?: string; dismissed: boolean }[] = []
  const calls: string[] = []
  const ctx: ControllerContext = {
    signal: new AbortController().signal,
    desktop: {},
    stores: {
      preferences: {
        get value() {
          return prefs()
        },
        set: (next) => setPrefs(next),
      },
    },
    toast: {
      show(options) {
        const toast: (typeof toasts)[number] = { ...options, dismissed: false }
        toasts.push(toast)
        return { dismiss: () => void (toast.dismissed = true) }
      },
    },
    t: (key) => key,
    main: () => ({
      state: catalog,
      refresh: async () => true,
      setFolder: async () => true,
      upload: async () => entry("upload:x"),
      read: async () => "data:",
      source: async () => "http://127.0.0.1/",
      remove: async ({ id }) => {
        calls.push(`remove ${id}`)
        return true
      },
    }),
  }
  return {
    ctx,
    toasts,
    calls,
    prefs,
    setEntries: (list: WallpaperEntry[]) => setCatalog((c) => c && { ...c, entries: list }),
    setCatalog,
  }
}
