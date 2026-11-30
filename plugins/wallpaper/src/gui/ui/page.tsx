import { For, Show, createEffect, createSignal } from "solid-js"
import type { WallpaperContext } from "../../gui"
import type { WallpaperController } from "../controller"
import { BRIGHTNESS_RANGE, TINT_RANGE, type Preferences } from "../preferences"
import { Gallery } from "./gallery"
import { parseDuration } from "./logic"

export const PAGE = "wallpaper"

function Slider(props: {
  ctx: WallpaperContext
  label: string
  range: { min: number; max: number }
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div class="wp-root wp-slider">
      <input
        class="wp-range"
        type="range"
        min={props.range.min}
        max={props.range.max}
        step={1}
        value={props.value}
        aria-label={props.label}
        onInput={(event) => props.onChange(event.currentTarget.valueAsNumber)}
      />
      <span class="wp-value" aria-hidden="true">
        {props.value}%
      </span>
    </div>
  )
}

function DurationField(props: { ctx: WallpaperContext; controller: WallpaperController }) {
  const { ctx, controller } = props
  const [text, setText] = createSignal(String(controller.prefs().duration))
  const [invalid, setInvalid] = createSignal(false)
  createEffect(() => {
    setText(String(controller.prefs().duration))
    setInvalid(false)
  })

  const commit = () => {
    const value = parseDuration(text())
    if (value === undefined) {
      setText(String(controller.prefs().duration))
      setInvalid(false)
      return
    }
    controller.update({ duration: value })
    setText(String(value))
    setInvalid(false)
  }

  return (
    <div class="wp-root wp-inline" onFocusOut={commit}>
      <ctx.ui.TextInput
        class="wp-duration"
        label={ctx.t("duration.label")}
        value={text()}
        invalid={invalid()}
        onInput={(value) => {
          setText(value)
          setInvalid(parseDuration(value) === undefined)
        }}
        onSubmit={commit}
      />
      <span class="wp-value">{ctx.t("duration.unit")}</span>
      <Show when={invalid()}>
        <span class="wp-message" data-tone="error" role="alert">
          {ctx.t("duration.invalid")}
        </span>
      </Show>
    </div>
  )
}

function FolderRow(props: { ctx: WallpaperContext; controller: WallpaperController }) {
  const { ctx, controller } = props
  const [busy, setBusy] = createSignal<"" | "pick" | "refresh">("")
  const fail = (message: string) => ctx.toast.show({ title: message, variant: "error" })

  async function change() {
    const desktop = ctx.desktop
    if (!desktop || busy()) return
    setBusy("pick")
    try {
      const [folder] = await desktop.pick({ directory: true, title: ctx.t("folder.pick") })
      if (folder && !(await controller.setFolder(folder, ctx.signal))) fail(ctx.t("folder.failed"))
    } catch (cause) {
      fail(cause instanceof Error && cause.message ? cause.message : ctx.t("folder.failed"))
    } finally {
      setBusy("")
    }
  }

  async function refresh() {
    if (busy()) return
    setBusy("refresh")
    try {
      if (!(await controller.refresh(ctx.signal))) fail(ctx.t("folder.refreshFailed"))
    } catch {
      fail(ctx.t("folder.refreshFailed"))
    } finally {
      setBusy("")
    }
  }

  return (
    <ctx.ui.SettingsRow
      id="wallpaper-folder"
      title={ctx.t("folder.title")}
      description={
        <>
          <span class="wp-path" title={controller.catalog()?.folder || undefined}>
            {controller.catalog()?.folderLabel || ctx.t("folder.none")}
          </span>
          {ctx.t("folder.description")}
        </>
      }
    >
      <div class="wp-root wp-inline">
        <ctx.ui.Button size="small" busy={busy() === "pick"} disabled={busy() !== ""} onClick={() => void change()}>
          {ctx.t("folder.change")}
        </ctx.ui.Button>
        <ctx.ui.Tooltip value={ctx.t("folder.refresh")}>
          <ctx.ui.IconButton
            icon="refresh"
            size="small"
            variant="neutral"
            label={ctx.t("folder.refresh")}
            busy={busy() === "refresh"}
            disabled={busy() !== ""}
            onClick={() => void refresh()}
          />
        </ctx.ui.Tooltip>
      </div>
    </ctx.ui.SettingsRow>
  )
}

/** The Settings › Wallpapers page. */
export function WallpaperPage(props: { ctx: WallpaperContext; controller: WallpaperController }) {
  const { ctx, controller } = props
  const prefs = controller.prefs
  const set = (patch: Partial<Preferences>) => controller.update(patch)
  const errors = () => (controller.catalog()?.error ?? "").split("\n").filter((line) => line.trim())

  return (
    <ctx.ui.SettingsLayout title={ctx.t("settings.title")}>
      <ctx.ui.SettingsSection
        footer={
          <Show when={ctx.desktop && errors().length}>
            <ul class="wp-root wp-errors" role="alert">
              <For each={errors()}>{(line) => <li>{line}</li>}</For>
            </ul>
          </Show>
        }
      >
        <ctx.ui.SettingsRow id="wallpaper-enabled" title={ctx.t("enabled.title")} description={ctx.t("enabled.description")}>
          <ctx.ui.Switch
            label={ctx.t("enabled.title")}
            hideLabel
            checked={prefs().enabled}
            onChange={(on) => controller.setEnabled(on)}
          />
        </ctx.ui.SettingsRow>
        <Show when={ctx.desktop}>
          <FolderRow ctx={ctx} controller={controller} />
        </Show>
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection title={ctx.t("gallery.title")}>
        <Gallery ctx={ctx} controller={controller} />
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection>
        <ctx.ui.SettingsRow id="wallpaper-slideshow" title={ctx.t("slideshow.title")} description={ctx.t("slideshow.description")}>
          <ctx.ui.Switch
            label={ctx.t("slideshow.title")}
            hideLabel
            checked={prefs().slideshow}
            onChange={(on) => set({ slideshow: on })}
          />
        </ctx.ui.SettingsRow>
        <Show when={prefs().slideshow}>
          <ctx.ui.SettingsRow id="wallpaper-transition" title={ctx.t("transition.title")} description={ctx.t("transition.description")}>
            <ctx.ui.Select
              label={ctx.t("transition.title")}
              value={prefs().transition}
              options={[
                { value: "none", label: ctx.t("transition.none") },
                { value: "fade", label: ctx.t("transition.fade") },
              ]}
              onChange={(transition) => set({ transition })}
            />
          </ctx.ui.SettingsRow>
          <ctx.ui.SettingsRow id="wallpaper-duration" title={ctx.t("duration.title")} description={ctx.t("duration.description")}>
            <DurationField ctx={ctx} controller={controller} />
          </ctx.ui.SettingsRow>
        </Show>
      </ctx.ui.SettingsSection>

      <ctx.ui.SettingsSection>
        <ctx.ui.SettingsRow id="wallpaper-tint" title={ctx.t("tint.title")} description={ctx.t("tint.description")}>
          <Slider ctx={ctx} label={ctx.t("tint.title")} range={TINT_RANGE} value={prefs().tint} onChange={(tint) => set({ tint })} />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow id="wallpaper-brightness" title={ctx.t("brightness.title")} description={ctx.t("brightness.description")}>
          <Slider
            ctx={ctx}
            label={ctx.t("brightness.title")}
            range={BRIGHTNESS_RANGE}
            value={prefs().brightness}
            onChange={(brightness) => set({ brightness })}
          />
        </ctx.ui.SettingsRow>
        <ctx.ui.SettingsRow id="wallpaper-fit" title={ctx.t("fit.title")} description={ctx.t("fit.description")}>
          <ctx.ui.Select
            label={ctx.t("fit.title")}
            value={prefs().fit}
            options={[
              { value: "cover", label: ctx.t("fit.cover") },
              { value: "contain", label: ctx.t("fit.contain") },
            ]}
            onChange={(fit) => set({ fit })}
          />
        </ctx.ui.SettingsRow>
      </ctx.ui.SettingsSection>
    </ctx.ui.SettingsLayout>
  )
}
