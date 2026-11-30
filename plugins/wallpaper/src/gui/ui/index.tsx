import { Command, SettingsPage, Style } from "@opencode/plugin/gui"
import type { WallpaperContext } from "../../gui"
import type { WallpaperController } from "../controller"
import { pickerCurrent, pickerOptions } from "./logic"
import { PAGE, WallpaperPage } from "./page"
import css from "./style.css?inline"

const REFRESH_WAIT_MS = 1500

/**
 * Registers the user interface: the Settings › Wallpapers page (on/off, folder, gallery, slideshow, tint, brightness,
 * fit), the /wallpaper command and its picker.
 */
export function registerUi(ctx: WallpaperContext, controller: WallpaperController): void {
  ctx.add(Style, css)

  const entries = (id: string, title: string, description: string) => ({
    id,
    title,
    description,
    keywords: ctx.t("settings.keywords"),
  })

  ctx.add(SettingsPage, {
    id: PAGE,
    get title() {
      return ctx.t("settings.title")
    },
    icon: "photo",
    get entries() {
      return [
        entries(PAGE, ctx.t("settings.title"), ctx.t("enabled.description")),
        entries("wallpaper-enabled", ctx.t("enabled.title"), ctx.t("enabled.description")),
        ...(ctx.desktop ? [entries("wallpaper-folder", ctx.t("folder.title"), ctx.t("folder.description"))] : []),
        entries("wallpaper-gallery", ctx.t("gallery.title"), ctx.t("gallery.hint")),
        entries("wallpaper-slideshow", ctx.t("slideshow.title"), ctx.t("slideshow.description")),
        entries("wallpaper-transition", ctx.t("transition.title"), ctx.t("transition.description")),
        entries("wallpaper-duration", ctx.t("duration.title"), ctx.t("duration.description")),
        entries("wallpaper-tint", ctx.t("tint.title"), ctx.t("tint.description")),
        entries("wallpaper-brightness", ctx.t("brightness.title"), ctx.t("brightness.description")),
        entries("wallpaper-fit", ctx.t("fit.title"), ctx.t("fit.description")),
      ]
    },
    render: () => <WallpaperPage ctx={ctx} controller={controller} />,
  })

  const openSettings = () => ctx.layout.settings(PAGE)

  ctx.add(Command, {
    id: "settings",
    get title() {
      return ctx.t("command.settings")
    },
    get description() {
      return ctx.t("command.settings.description")
    },
    get group() {
      return ctx.t("command.group")
    },
    keywords: ctx.t("settings.keywords"),
    run: openSettings,
  })

  async function choose() {
    // Pick up folder changes, but never wait long on a slow or failing scan.
    if (ctx.desktop) {
      await Promise.race([
        controller.refresh(ctx.signal).catch(() => false),
        new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_MS)),
      ])
    }
    const prefs = controller.prefs()
    const currentId = controller.current()?.id
    const options = pickerOptions(controller.entries(), prefs.enabled, currentId, {
      live: ctx.t("picker.live"),
      current: ctx.t("picker.current"),
      off: ctx.t("picker.off"),
      on: ctx.t("picker.on"),
      settings: ctx.t("picker.settings"),
      wallpapers: ctx.t("picker.wallpapers"),
      actions: ctx.t("picker.actions"),
    })
    const picked = await ctx.dialogs.select({
      title: ctx.t("picker.title"),
      placeholder: ctx.t("picker.placeholder"),
      options,
      current: pickerCurrent(options, currentId),
    })
    if (!picked) return
    if (picked.type === "entry") controller.select(picked.id)
    else if (picked.type === "toggle") controller.setEnabled(!controller.prefs().enabled)
    else openSettings()
  }

  ctx.add(Command, {
    id: "choose",
    get title() {
      return ctx.t("command.choose")
    },
    get description() {
      return ctx.t("command.choose.description")
    },
    get group() {
      return ctx.t("command.group")
    },
    keywords: ctx.t("settings.keywords"),
    slash: { name: "wallpaper" },
    run: choose,
  })
}
