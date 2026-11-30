import { ROOT_ATTR, SURFACE_ATTR, type Look } from "./css"
import { watchHomeScroll } from "./scroll"
import { slots, type Kind, type Scene, type Slot } from "./scene"
import { chooseHost, findSurfaces, mayAffectPanels } from "./targets"

/** What the loader produced for a slot. */
export interface Media {
  readonly kind: Kind
  /** image: a decoded blob: URL */
  readonly url?: string
  /** video, html: the local http URL */
  readonly src?: string
  /** video: a blob: URL of the still to show until it plays */
  readonly poster?: string
}

export interface ViewHooks {
  /** A video can play or an iframe loaded. */
  shown(slotId: number): void
  failed(slotId: number, message: string): void
  /** Panels were attached, so a slot may be on screen now. */
  attached(): void
}

interface Surface {
  readonly el: HTMLElement
  readonly root: HTMLElement
  readonly layers: Map<number, HTMLElement>
  /** Removes what the surface's scroll watcher added. */
  readonly stop?: () => void
}

interface Player {
  readonly el: HTMLVideoElement | HTMLIFrameElement
  readonly src: string
  stall?: ReturnType<typeof setTimeout>
}

const play = (video: HTMLVideoElement) => {
  void video.play()?.catch(() => {})
}

/** Puts layers into the target panels and keeps them in step with the scene. All DOM work of the renderer is here. */
export function createView(hooks: ViewHooks, doc: Document = document, win: Window = window) {
  const surfaces = new Map<HTMLElement, Surface>()
  const players = new Map<number, Player>()
  const introduced = new Set<number>()
  let scene: Scene = { next: 1, leaving: [], on: false, fadeMs: 0 }
  let media: ReadonlyMap<number, Media> = new Map()
  let current: Look = { vars: {}, fit: "cover" }
  let hidden = doc.visibilityState === "hidden"
  let frame = 0
  let destroyed = false

  const isOwn = (el: Element) => el.hasAttribute(ROOT_ATTR)

  function createPlayer(slot: Slot, item: Media): Player | undefined {
    if (!item.src) return undefined
    if (item.kind === "video") {
      const el = doc.createElement("video")
      el.className = "wp-media"
      el.muted = true
      el.defaultMuted = true
      el.loop = true
      el.playsInline = true
      el.autoplay = true
      el.preload = "auto"
      el.disablePictureInPicture = true
      el.tabIndex = -1
      el.setAttribute("aria-hidden", "true")
      el.setAttribute("muted", "")
      if (item.poster) el.poster = item.poster
      const player: Player = { el, src: item.src }
      const clear = () => {
        if (player.stall) clearTimeout(player.stall)
        player.stall = undefined
      }
      el.addEventListener("playing", () => {
        clear()
        hooks.shown(slot.id)
      })
      el.addEventListener("canplay", () => hooks.shown(slot.id))
      el.addEventListener("error", () => hooks.failed(slot.id, el.error?.message || "The video could not be played."))
      // Playback can stop on its own, for example after the computer slept.
      el.addEventListener("pause", () => {
        if (!hidden && el.isConnected) play(el)
      })
      const waiting = () => {
        if (player.stall) return
        player.stall = setTimeout(() => {
          player.stall = undefined
          if (!hidden && el.isConnected && (el.paused || el.readyState < 3)) play(el)
        }, 4000)
      }
      el.addEventListener("waiting", waiting)
      el.addEventListener("stalled", waiting)
      el.src = item.src
      return player
    }
    const el = doc.createElement("iframe")
    el.className = "wp-media"
    el.setAttribute("sandbox", "allow-scripts")
    el.referrerPolicy = "no-referrer"
    el.tabIndex = -1
    el.setAttribute("aria-hidden", "true")
    el.addEventListener("load", () => {
      if (el.getAttribute("src") === item.src) hooks.shown(slot.id)
    })
    el.setAttribute("src", hidden ? "about:blank" : item.src)
    return { el, src: item.src }
  }

  function destroyPlayer(player: Player) {
    if (player.stall) clearTimeout(player.stall)
    if (player.el instanceof HTMLVideoElement) {
      player.el.pause()
      player.el.removeAttribute("src")
      player.el.load()
    }
    player.el.remove()
  }

  function createLayer(slot: Slot, item: Media, surface: Surface): HTMLElement | undefined {
    const layer = doc.createElement("div")
    layer.className = "wp-layer"
    layer.dataset.slot = String(slot.id)
    if (item.kind === "image") {
      if (!item.url) return undefined
      const image = doc.createElement("div")
      image.className = "wp-media"
      image.style.backgroundImage = `url("${item.url}")`
      layer.append(image)
    } else {
      let player = players.get(slot.id)
      if (!player) {
        player = createPlayer(slot, item)
        if (!player) return undefined
        players.set(slot.id, player)
      }
      layer.append(player.el)
      if (player.el instanceof HTMLVideoElement) play(player.el)
    }
    if (slot.enter > 0 && !introduced.has(slot.id)) {
      layer.style.opacity = "0"
      surface.root.append(layer)
      layer.getBoundingClientRect()
      layer.style.transition = `opacity ${slot.enter}ms linear`
      layer.style.opacity = "1"
    } else {
      surface.root.append(layer)
    }
    return layer
  }

  function detach(surface: Surface) {
    surface.stop?.()
    surface.root.remove()
    surface.el.removeAttribute(SURFACE_ATTR)
    resizes.unobserve(surface.el)
    surfaces.delete(surface.el)
  }

  function reconcile() {
    frame = 0
    if (destroyed) return
    const list = slots(scene)
    if (list.length === 0) {
      for (const surface of [...surfaces.values()]) detach(surface)
      for (const player of players.values()) destroyPlayer(player)
      players.clear()
      introduced.clear()
      mutations.takeRecords()
      return
    }

    const found = findSurfaces(doc)
    const live = new Set(found.map((item) => item.el))
    for (const surface of [...surfaces.values()]) if (!live.has(surface.el)) detach(surface)
    for (const { el, kind } of found) {
      let surface = surfaces.get(el)
      if (!surface) {
        const root = doc.createElement("div")
        root.setAttribute(ROOT_ATTR, "")
        root.setAttribute("aria-hidden", "true")
        surface = { el, root, layers: new Map(), stop: kind === "home" ? watchHomeScroll(el, win) : undefined }
        surfaces.set(el, surface)
        el.setAttribute(SURFACE_ATTR, "")
        resizes.observe(el)
      }
      if (surface.root.parentNode !== el) el.prepend(surface.root)
    }

    const host = chooseHost(
      [...surfaces.values()].map((surface) => {
        const rect = surface.el.getBoundingClientRect()
        return { el: surface, visible: surface.el.getClientRects().length > 0, area: rect.width * rect.height }
      }),
    )
    // The wallpaper turning on fades in once; panels that appear later show it at once.
    const fadeIn = scene.on && scene.fadeMs > 0 && !!scene.shown && !introduced.has(scene.shown.id)

    for (const surface of surfaces.values()) {
      const { root } = surface
      if (fadeIn && !root.dataset.state) {
        root.dataset.state = "off"
        root.getBoundingClientRect()
      }
      root.dataset.state = scene.on ? "on" : "off"
      root.dataset.fit = current.fit
      root.style.setProperty("--wp-fade", `${scene.fadeMs}ms`)
      for (const [name, value] of Object.entries(current.vars)) root.style.setProperty(name, value)

      for (const [id, layer] of [...surface.layers]) {
        const slot = list.find((item) => item.id === id)
        const stays = slot && (media.get(id)?.kind === "image" || surface === host)
        if (!slot || !stays) {
          layer.remove()
          surface.layers.delete(id)
        }
      }
      for (const slot of list) {
        const item = media.get(slot.id)
        if (!item) continue
        if (item.kind !== "image" && surface !== host) continue
        let layer = surface.layers.get(slot.id)
        if (layer && layer.parentNode !== surface.root) {
          surface.root.append(layer)
          const player = players.get(slot.id)
          if (player?.el instanceof HTMLVideoElement) play(player.el)
        }
        if (!layer) {
          layer = createLayer(slot, item, surface)
          if (layer) surface.layers.set(slot.id, layer)
        }
      }
    }
    for (const slot of list) if (media.has(slot.id)) introduced.add(slot.id)

    // Players of slots that are gone.
    for (const [id, player] of [...players]) {
      if (list.some((slot) => slot.id === id) && media.has(id)) continue
      destroyPlayer(player)
      players.delete(id)
    }
    mutations.takeRecords()
    if (surfaces.size > 0) hooks.attached()
  }

  function schedule() {
    if (destroyed || frame) return
    frame = win.requestAnimationFrame(reconcile)
  }

  const mutations = new MutationObserver((records) => {
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : null
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof Element && mayAffectPanels(node, target, isOwn)) return schedule()
      }
      for (const node of Array.from(record.removedNodes)) {
        if (node instanceof Element && (isOwn(node) || mayAffectPanels(node, target, isOwn))) return schedule()
      }
    }
  })
  const resizes = new ResizeObserver(schedule)
  mutations.observe(doc.documentElement, { childList: true, subtree: true })

  function visibility() {
    hidden = doc.visibilityState === "hidden"
    for (const player of players.values()) {
      if (player.el instanceof HTMLVideoElement) {
        if (hidden) player.el.pause()
        else play(player.el)
      } else {
        const want = hidden ? "about:blank" : player.src
        if (player.el.getAttribute("src") !== want) player.el.setAttribute("src", want)
      }
    }
  }
  const focus = () => {
    if (!hidden) for (const player of players.values()) if (player.el instanceof HTMLVideoElement) play(player.el)
  }
  doc.addEventListener("visibilitychange", visibility)
  win.addEventListener("focus", focus)

  return {
    render(next: Scene, items: ReadonlyMap<number, Media>, look: Look) {
      scene = next
      media = items
      current = look
      reconcile()
    },
    hasSurfaces: () => surfaces.size > 0,
    destroy() {
      destroyed = true
      if (frame) win.cancelAnimationFrame(frame)
      mutations.disconnect()
      resizes.disconnect()
      doc.removeEventListener("visibilitychange", visibility)
      win.removeEventListener("focus", focus)
      for (const player of players.values()) destroyPlayer(player)
      players.clear()
      for (const surface of [...surfaces.values()]) detach(surface)
    },
  }
}

export type View = ReturnType<typeof createView>
