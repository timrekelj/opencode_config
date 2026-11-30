export type Kind = "image" | "video" | "html"

export const CROSSFADE_MS = 800
export const TOGGLE_MS = 250

export interface Motion {
  /** Reduced motion is on: nothing fades. */
  readonly reduced: boolean
  /** Slideshow is on and its transition is "fade". */
  readonly crossfade: boolean
}

export interface Slot {
  readonly id: number
  readonly key: string
  readonly kind: Kind
  /** How long this slot's layer fades in over the one it replaces; 0 is instant. */
  readonly enter: number
}

export interface Leaving {
  readonly slot: Slot
  readonly ms: number
}

export interface Scene {
  readonly next: number
  /** What is on screen (or fading out as a whole when `on` is false). */
  readonly shown?: Slot
  /** Being loaded; replaces `shown` once ready. */
  readonly pending?: Slot
  /** Replaced layers still fading out. */
  readonly leaving: readonly Leaving[]
  /** False while the whole wallpaper fades out or after it is gone. */
  readonly on: boolean
  /** Duration of the whole-wallpaper fade, applied when `on` changes. */
  readonly fadeMs: number
}

export const empty: Scene = { next: 1, leaving: [], on: false, fadeMs: 0 }

/** The duration for crossfading between two wallpapers: only images fade into each other, only when asked to. */
export function crossfadeMs(prev: Kind | undefined, next: Kind, motion: Motion): number {
  if (motion.reduced || !motion.crossfade) return 0
  return prev === "image" && next === "image" ? CROSSFADE_MS : 0
}

export const toggleMs = (motion: Motion) => (motion.reduced ? 0 : TOGGLE_MS)

/** The wallpaper that should be shown changed. `undefined` means none. */
export function want(scene: Scene, target: { key: string; kind: Kind } | undefined, motion: Motion): Scene {
  if (!target) {
    const fadeMs = toggleMs(motion)
    const hidden = !scene.shown || fadeMs === 0
    return {
      ...scene,
      pending: undefined,
      leaving: hidden ? [] : scene.leaving,
      shown: hidden ? undefined : scene.shown,
      on: false,
      fadeMs,
    }
  }
  if (scene.pending?.key === target.key) return scene
  if (scene.shown?.key === target.key && !scene.pending) {
    return scene.on ? scene : { ...scene, on: true, fadeMs: toggleMs(motion) }
  }
  return { ...scene, next: scene.next + 1, pending: { id: scene.next, key: target.key, kind: target.kind, enter: 0 } }
}

/** The pending slot finished loading and goes on screen. */
export function ready(scene: Scene, id: number, motion: Motion): Scene {
  const pending = scene.pending
  if (!pending || pending.id !== id) return scene
  const previous = scene.on ? scene.shown : undefined
  const ms = crossfadeMs(previous?.kind, pending.kind, motion)
  const slot = { ...pending, enter: previous ? ms : 0 }
  return {
    ...scene,
    shown: slot,
    pending: undefined,
    leaving: previous && ms > 0 ? [...scene.leaving, { slot: previous, ms }] : [],
    on: true,
    fadeMs: previous ? scene.fadeMs : toggleMs(motion),
  }
}

/** The pending slot failed; whatever was shown stays. */
export function failed(scene: Scene, id: number): Scene {
  return scene.pending?.id === id ? { ...scene, pending: undefined } : scene
}

/** A leaving layer finished fading. */
export function settle(scene: Scene, id: number): Scene {
  return scene.leaving.some((item) => item.slot.id === id)
    ? { ...scene, leaving: scene.leaving.filter((item) => item.slot.id !== id) }
    : scene
}

/** The whole-wallpaper fade-out finished. */
export function gone(scene: Scene): Scene {
  return scene.on || !scene.shown ? scene : { ...scene, shown: undefined, leaving: [] }
}

/** Every slot with a layer, bottom first. */
export function slots(scene: Scene): Slot[] {
  return [...scene.leaving.map((item) => item.slot), ...(scene.shown ? [scene.shown] : [])]
}
