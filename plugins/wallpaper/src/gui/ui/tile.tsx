import { Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { WallpaperContext } from "../../gui"
import type { WallpaperEntry } from "../../contract"
import type { WallpaperController } from "../controller"
import type { Thumbnails } from "./thumbs"

interface TileProps {
  ctx: WallpaperContext
  controller: WallpaperController
  thumbs: Thumbnails
  entry: WallpaperEntry
  selected: boolean
  observe: (element: Element, near: () => void) => () => void
  onSelect: () => void
  onRemove: () => void
}

type Preview = { type: "image" | "video" | "html"; url: string }

/** One wallpaper in the gallery: a lazily made still, and a live preview while hovered or focused. */
export function Tile(props: TileProps) {
  const { ctx, controller, thumbs } = props
  const [still, setStill] = createSignal<string | undefined>(thumbs.cached(props.entry))
  const [preview, setPreview] = createSignal<Preview | undefined>()
  let root!: HTMLDivElement
  let near = false
  let session = 0

  const loadStill = () => {
    const entry = props.entry
    void thumbs.load(entry).then((url) => {
      if (props.entry === entry) setStill(url)
    })
  }

  createEffect(() => {
    // A changed entry (new version) needs a new still.
    const entry = props.entry
    setStill(thumbs.cached(entry))
    if (near && !thumbs.cached(entry)) loadStill()
  })

  createEffect(() => {
    const stop = props.observe(root, () => {
      near = true
      if (!still()) loadStill()
    })
    onCleanup(stop)
  })

  const canPreview = () => {
    const entry = props.entry
    return entry.animated && !controller.reducedMotion()
  }

  const start = () => {
    if (!canPreview() || preview()) return
    const entry = props.entry
    const mine = ++session
    const done = (next: Preview) => {
      if (mine === session) setPreview(next)
    }
    if (entry.kind === "image") void controller.read(entry).then((url) => done({ type: "image", url }), () => {})
    else void controller.source(entry).then((url) => done({ type: entry.kind, url }), () => {})
  }

  const stop = () => {
    session++
    setPreview(undefined)
  }
  onCleanup(stop)

  // Reduced motion turned on while a preview plays.
  createEffect(() => {
    if (controller.reducedMotion()) stop()
  })

  const title = () => props.entry.title

  return (
    <div class="wp-tile" ref={root} data-selected={props.selected} data-id={props.entry.id}>
      <button
        type="button"
        class="wp-tile-main"
        title={title()}
        aria-label={ctx.t("gallery.select", { title: title() })}
        aria-pressed={props.selected}
        onClick={props.onSelect}
        onMouseEnter={start}
        onMouseLeave={stop}
        onFocus={start}
        onBlur={stop}
      >
        <span class="wp-thumb">
          <Show
            when={still()}
            fallback={
              <Show when={props.entry.kind === "html"}>
                <span class="wp-placeholder">{ctx.t("gallery.html")}</span>
              </Show>
            }
          >
            {(url) => <img src={url()} alt="" draggable={false} onError={() => (setStill(undefined), loadStill())} />}
          </Show>
          <Show when={preview()}>
            {(shown) => (
              <>
                <Show when={shown().type === "image"}>
                  <img src={shown().url} alt="" draggable={false} />
                </Show>
                <Show when={shown().type === "video"}>
                  <video src={shown().url} muted loop autoplay playsinline />
                </Show>
                <Show when={shown().type === "html"}>
                  <iframe src={shown().url} sandbox="allow-scripts" tabindex={-1} aria-hidden="true" title="" />
                </Show>
              </>
            )}
          </Show>
          <Show when={props.entry.animated}>
            <span class="wp-badge">{ctx.t("gallery.live")}</span>
          </Show>
          <Show when={props.selected}>
            <span class="wp-check" role="img" aria-label={ctx.t("gallery.selected")}>
              <ctx.ui.Icon name="check" size="small" />
            </span>
          </Show>
        </span>
        <span class="wp-name">{title()}</span>
      </button>
      <Show when={props.entry.origin === "upload"}>
        <button type="button" class="wp-remove" aria-label={ctx.t("gallery.remove", { title: title() })} onClick={props.onRemove}>
          <ctx.ui.Icon name="trash" size="small" />
        </button>
      </Show>
    </div>
  )
}
