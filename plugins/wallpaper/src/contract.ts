import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

/** Size limit for images, posters and HTML wallpapers. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** Size limit for video wallpapers. */
export const MAX_VIDEO_BYTES = 256 * 1024 * 1024

/** Names one version of one wallpaper file. A ref whose version no longer matches the file is stale and rejected. */
export const WallpaperRef = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
})
export type WallpaperRef = typeof WallpaperRef.Type

export const WallpaperKind = Schema.Literals(["image", "video", "html"])
export type WallpaperKind = typeof WallpaperKind.Type

export const WallpaperEntry = Schema.Struct({
  /** "file:" + the POSIX path relative to the folder, or "upload:" + the first 16 hex digits of the image's SHA-256. */
  id: Schema.String,
  /** The file name without its extension. */
  title: Schema.String,
  /** Derived from the file's mtime and size; changes when the file changes. */
  version: Schema.String,
  kind: WallpaperKind,
  mime: Schema.String,
  /** "upload": an image added in the app and stored by main; "folder": a file in the wallpaper folder. */
  origin: Schema.Literals(["folder", "upload"]),
  /** Video, HTML, and multi-frame GIF, APNG or WebP. */
  animated: Schema.Boolean,
  /** A still shown in place of a video or HTML wallpaper. Readable with `read`. */
  poster: Schema.optional(WallpaperRef),
})
export type WallpaperEntry = typeof WallpaperEntry.Type

export const Catalog = Schema.Struct({
  /** The absolute folder; "" when none is configured. */
  folder: Schema.String,
  /** "~/..." when the folder is under the home directory, else the absolute path; "" when none. */
  folderLabel: Schema.String,
  ready: Schema.Boolean,
  /** Uploads first (newest first), then the folder's entries. Uploads show even when the folder is missing or broken. */
  entries: Schema.Array(WallpaperEntry),
  /** "" when fine. May hold several newline-separated messages. */
  error: Schema.String,
})
export type Catalog = typeof Catalog.Type

/** The wallpaper folder's catalog, kept by main, plus the way to read the files. */
export const WallpaperCatalog = Ipc.define({
  id: "wallpaper.catalog.v1",
  state: Catalog,
  methods: {
    /** Rescans the folder. Returns true on success. */
    refresh: { output: Schema.Boolean },
    /** Saves an absolute folder path (it takes precedence over the `folder` option) and rescans. Returns true on success. */
    setFolder: { input: Schema.String, output: Schema.Boolean },
    /** Stores a data: URL image as an upload and returns its entry. Throws a user-facing message when it is refused. */
    upload: { input: Schema.Struct({ name: Schema.String, data: Schema.String }), output: WallpaperEntry },
    /** Deletes an upload. Throws for anything that is not an upload. */
    remove: { input: Schema.Struct({ id: Schema.String }), output: Schema.Boolean },
    /** A data: URL for an image entry (folder or upload) or a poster. */
    read: { input: WallpaperRef, output: Schema.String },
    /** An http://127.0.0.1 URL for a video or HTML entry. */
    source: { input: WallpaperRef, output: Schema.String },
  },
})
