import type { WallpaperEntry } from "../../contract"
import { MAX_IMAGE_BYTES } from "../../contract"
import { DURATION_RANGE } from "../preferences"

export type Filter = "all" | "static" | "live"
export const FILTERS: readonly Filter[] = ["all", "static", "live"]

export function filterEntries(entries: readonly WallpaperEntry[], filter: Filter): readonly WallpaperEntry[] {
  if (filter === "all") return entries
  return entries.filter((entry) => entry.animated === (filter === "live"))
}

export const DEFAULT_ROWS = 2

/**
 * How many tiles to show. `columns` is measured from the grid; the "+" tile takes the first slot of the first row,
 * so one fewer wallpaper fits. Returns the whole list when expanded or when it fits.
 */
export function visibleCount(total: number, columns: number, expanded: boolean, rows = DEFAULT_ROWS): number {
  if (expanded) return total
  const slots = Math.max(1, Math.floor(columns)) * rows - 1
  return Math.min(total, Math.max(1, slots))
}

export function hasMore(total: number, columns: number, rows = DEFAULT_ROWS): boolean {
  return total > visibleCount(total, columns, false, rows)
}

/** Counts the columns of a CSS grid from its computed `grid-template-columns`. */
export function countColumns(template: string): number {
  const tracks = template.trim().split(/\s+/).filter((part) => part && part !== "none")
  return Math.max(1, tracks.length)
}

export const UPLOAD_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.apng,image/*"

export type UploadCheck = { ok: true } | { ok: false; reason: "type" | "size" | "empty" }

export function checkUpload(file: { name: string; type: string; size: number }): UploadCheck {
  if (file.size <= 0) return { ok: false, reason: "empty" }
  const image = file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|apng)$/i.test(file.name)
  if (!image) return { ok: false, reason: "type" }
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, reason: "size" }
  return { ok: true }
}

/** Parses the display-time field. Undefined when it is not a whole number of seconds within range. */
export function parseDuration(text: string): number | undefined {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const value = Number(trimmed)
  return value >= DURATION_RANGE.min && value <= DURATION_RANGE.max ? value : undefined
}

export type PickerValue =
  | { type: "entry"; id: string }
  | { type: "toggle" }
  | { type: "settings" }

export interface PickerOption {
  title: string
  value: PickerValue
  description?: string
  group?: string
}

export interface PickerLabels {
  live: string
  current: string
  off: string
  on: string
  settings: string
  wallpapers: string
  actions: string
}

/** The /wallpaper picker's options: every entry (live and current marked), then the toggle and the settings link. */
export function pickerOptions(
  entries: readonly WallpaperEntry[],
  enabled: boolean,
  currentId: string | undefined,
  labels: PickerLabels,
): PickerOption[] {
  const list: PickerOption[] = entries.map((entry) => {
    const notes = [entry.animated ? labels.live : "", enabled && entry.id === currentId ? labels.current : ""].filter(Boolean)
    return {
      title: entry.title,
      value: { type: "entry", id: entry.id },
      description: notes.length ? notes.join(" · ") : undefined,
      group: labels.wallpapers,
    }
  })
  list.push(
    { title: enabled ? labels.off : labels.on, value: { type: "toggle" }, group: labels.actions },
    { title: labels.settings, value: { type: "settings" }, group: labels.actions },
  )
  return list
}

/** The option to highlight first: the current entry when it exists, else the first option. */
export function pickerCurrent(options: readonly PickerOption[], currentId: string | undefined): PickerValue | undefined {
  const match = options.find((option) => option.value.type === "entry" && option.value.id === currentId)
  return (match ?? options[0])?.value
}
