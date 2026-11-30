import { Plugin, Store } from "@opencode/plugin/gui"
import { main } from "./main"
import { createWallpaperController } from "./gui/controller"
import { en } from "./gui/i18n/en"
import { DEFAULT_PREFERENCES, Preferences } from "./gui/preferences"
import { mountRenderer } from "./gui/render"
import { registerUi } from "./gui/ui"

const definition = Plugin.define({
  stores: { preferences: Store.global(Preferences, DEFAULT_PREFERENCES) },
})

/** The window context of this plugin's `setup`, with its declared stores. */
export type WallpaperContext = Parameters<Plugin.Setup<typeof definition>>[0]

export type { WallpaperController } from "./gui/controller"

export default Plugin.define({
  ...definition,
  i18n: { en },
  main,
  setup(ctx) {
    const controller = createWallpaperController(ctx)
    mountRenderer(ctx, controller)
    registerUi(ctx, controller)
  },
})
