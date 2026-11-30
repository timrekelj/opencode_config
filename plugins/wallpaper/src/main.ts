import type { MainContext } from "@opencode/plugin/gui/main"
import { app } from "electron"
import { Schema } from "effect"
import { join } from "node:path"
import { WallpaperCatalog } from "./contract"
import { createCatalog } from "./main/catalog"

/** Keeps the wallpaper folder's catalog and serves its video and HTML files over loopback. */
export function main(ctx: MainContext) {
  const stored = ctx.storage.store("folder", { schema: Schema.String, initial: "" })
  const option = typeof ctx.options.folder === "string" ? ctx.options.folder : ""

  let provider: ReturnType<typeof ctx.provide<typeof WallpaperCatalog.spec>> | undefined
  const catalog = createCatalog({
    option,
    // The host gives main plugins no data directory, so uploads live under the app's userData.
    uploadsDir: join(app.getPath("userData"), "plugins", "wallpaper", "uploads"),
    stored: { get: () => stored.value, set: (folder) => stored.set(folder) },
    log: (level, message, data) => ctx.log.write(level, message, data),
    changed: () => provider?.changed(),
  })

  provider = ctx.provide(WallpaperCatalog, {
    state: () => catalog.state(),
    refresh: () => catalog.refresh(),
    setFolder: (folder) => catalog.setFolder(folder),
    upload: (input) => catalog.upload(input),
    remove: (input) => catalog.remove(input),
    read: (ref) => catalog.read(ref),
    source: (ref) => catalog.source(ref),
  })
  ctx.onCleanup(() => catalog.close())
}
