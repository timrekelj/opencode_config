import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import type { WallpaperContext } from "../../gui"
import type { WallpaperController } from "../controller"
import { FILTERS, UPLOAD_ACCEPT, checkUpload, countColumns, filterEntries, hasMore, visibleCount, type Filter } from "./logic"
import { Tile } from "./tile"
import { createThumbnails } from "./thumbs"

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("unreadable")))
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"))
    reader.readAsDataURL(file)
  })
}

/** The gallery: filter, thumbnail grid, upload tile and "show more". */
export function Gallery(props: { ctx: WallpaperContext; controller: WallpaperController }) {
  const { ctx, controller } = props
  const thumbs = createThumbnails(controller)
  onCleanup(thumbs.dispose)

  const [filter, setFilter] = createSignal<Filter>("all")
  const [expanded, setExpanded] = createSignal(false)
  const [columns, setColumns] = createSignal(3)
  const [status, setStatus] = createSignal("")
  const [error, setError] = createSignal("")
  let grid!: HTMLDivElement
  let input!: HTMLInputElement

  // Measure the columns of the responsive grid.
  onMount(() => {
    const measure = () => setColumns(countColumns(getComputedStyle(grid).gridTemplateColumns))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    onCleanup(() => observer.disconnect())
  })

  // One observer for every tile: a tile loads its still only when it is near the viewport.
  const waiting = new Map<Element, () => void>()
  const visibility =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(
          (items) => {
            for (const item of items) {
              if (!item.isIntersecting) continue
              const near = waiting.get(item.target)
              if (!near) continue
              waiting.delete(item.target)
              visibility?.unobserve(item.target)
              near()
            }
          },
          { rootMargin: "240px" },
        )
  onCleanup(() => visibility?.disconnect())
  const observe = (element: Element, near: () => void) => {
    if (!visibility) {
      near()
      return () => {}
    }
    waiting.set(element, near)
    visibility.observe(element)
    return () => {
      waiting.delete(element)
      visibility.unobserve(element)
    }
  }

  const all = controller.entries
  const filtered = createMemo(() => filterEntries(all(), filter()))
  const shown = createMemo(() => filtered().slice(0, visibleCount(filtered().length, columns(), expanded())))
  const more = () => hasMore(filtered().length, columns())
  const selectedId = () => (controller.prefs().enabled ? controller.prefs().selected : "")

  const message = (error: unknown, fallback: string) =>
    error instanceof Error && error.message ? error.message : fallback

  async function upload(file: File) {
    setError("")
    const check = checkUpload(file)
    if (!check.ok) {
      setError(ctx.t(`upload.${check.reason}`))
      return
    }
    try {
      setStatus(ctx.t("gallery.reading"))
      const data = await readAsDataUrl(file).catch(() => {
        throw new Error(ctx.t("upload.read"))
      })
      setStatus(ctx.t("gallery.uploading"))
      const entry = await controller.upload(file.name, data, ctx.signal)
      setFilter("all")
      controller.select(entry.id)
    } catch (cause) {
      setError(message(cause, ctx.t("upload.failed")))
    } finally {
      setStatus("")
    }
  }

  async function remove(id: string, title: string) {
    const ok = await ctx.dialogs.confirm({
      title: ctx.t("gallery.remove.title"),
      description: ctx.t("gallery.remove.description", { title }),
      confirm: ctx.t("gallery.remove.confirm"),
      danger: true,
    })
    if (!ok) return
    setError("")
    try {
      await controller.remove(id, ctx.signal)
    } catch (cause) {
      setError(message(cause, ctx.t("remove.failed")))
    }
  }

  const label = (value: Filter) => ctx.t(`gallery.filter.${value}`)

  return (
    <div class="wp-root wp-gallery" data-action="wallpaper-gallery">
      <div class="wp-toolbar">
        <div class="wp-segment" role="radiogroup" aria-label={ctx.t("gallery.filter")}>
          <For each={FILTERS}>
            {(value) => (
              <button
                type="button"
                role="radio"
                aria-checked={filter() === value}
                onClick={() => {
                  setFilter(value)
                  setExpanded(false)
                }}
              >
                {label(value)}
              </button>
            )}
          </For>
        </div>
      </div>

      <div class="wp-grid" ref={grid}>
        <div class="wp-tile">
          <button type="button" class="wp-add" disabled={!!status()} onClick={() => input.click()}>
            <span class="wp-thumb">
              <ctx.ui.Icon name="plus" size="large" />
            </span>
            <span class="wp-name">{ctx.t("gallery.add")}</span>
          </button>
          <input
            ref={input}
            class="wp-file"
            type="file"
            accept={UPLOAD_ACCEPT}
            tabindex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (file) void upload(file)
            }}
          />
        </div>
        <For each={shown()}>
          {(entry) => (
            <Tile
              ctx={ctx}
              controller={controller}
              thumbs={thumbs}
              entry={entry}
              selected={selectedId() === entry.id}
              observe={observe}
              onSelect={() => controller.select(entry.id)}
              onRemove={() => void remove(entry.id, entry.title)}
            />
          )}
        </For>
      </div>

      <Show when={status()}>
        <p class="wp-status" role="status">
          {status()}
        </p>
      </Show>
      <Show when={error()}>
        <p class="wp-message" data-tone="error" role="alert">
          {error()}
        </p>
      </Show>
      <Show when={filtered().length === 0}>
        <p class="wp-message">{all().length === 0 ? ctx.t("gallery.none") : ctx.t("gallery.empty")}</p>
      </Show>
      <Show when={more()}>
        <button type="button" class="wp-more" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
          {expanded() ? ctx.t("gallery.less") : ctx.t("gallery.more")}
        </button>
      </Show>
      <p class="wp-hint">{ctx.t("gallery.hint")}</p>
    </div>
  )
}
