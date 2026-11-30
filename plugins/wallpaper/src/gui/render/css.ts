/** Marks a host panel that currently shows a wallpaper. Everything below is keyed on it, so removing it restores the host. */
export const SURFACE_ATTR = "data-wallpaper-surface"
/** Marks the container this plugin inserts into a panel. */
/** Set on a home surface while its scroll viewport is scrolled down. */
export const SCROLLED_ATTR = "data-wallpaper-scrolled"
/** Set on the sticky group header that is currently pinned. */
export const PINNED_ATTR = "data-wallpaper-pinned"
export const ROOT_ATTR = "data-wallpaper-layers"

export interface LookPrefs {
  readonly tint: number
  readonly brightness: number
  readonly fit: "cover" | "contain"
}

export interface Look {
  /** Custom properties for the layer container. */
  readonly vars: Readonly<Record<string, string>>
  readonly fit: "cover" | "contain"
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min))

/** The live look: values that change without reloading media. */
export function look(prefs: LookPrefs): Look {
  return {
    vars: {
      "--wp-brightness": `${clamp(prefs.brightness, 25, 150)}%`,
      "--wp-tint": `${clamp(prefs.tint, 0, 100)}%`,
    },
    fit: prefs.fit === "contain" ? "contain" : "cover",
  }
}

const FROST = "color-mix(in srgb, var(--v2-background-bg-base) 72%, transparent)"
const BORDER = "color-mix(in srgb, var(--v2-border-border-base) 60%, transparent)"
const HOVER = "color-mix(in srgb, var(--v2-background-bg-layer-01) var(--wp-row-hover, 70%), transparent)"
const SELECTED = "color-mix(in srgb, var(--v2-background-bg-layer-03) var(--wp-row-selected, 85%), transparent)"
const SHADOW =
  "0 1px 2px color-mix(in srgb, var(--v2-background-bg-base) 90%, transparent), 0 0 10px color-mix(in srgb, var(--v2-background-bg-base) 70%, transparent)"

/**
 * The static stylesheet. The layers sit at z-index -1 inside a panel made a stacking context, so they paint over the
 * panel's own background and under all of its content. Base-colored sticky headers become frosted and base-colored
 * fades are dropped, so the wallpaper is neither hidden nor cut. Nothing here applies without SURFACE_ATTR.
 */
export function stylesheet(): string {
  const s = `[${SURFACE_ATTR}]`
  const r = `[${ROOT_ATTR}]`
  return `
${s}{position:relative;isolation:isolate}
${r}{position:absolute;inset:0;z-index:-1;overflow:hidden;border-radius:inherit;pointer-events:none;contain:layout paint;opacity:1;transition:opacity var(--wp-fade,0ms) linear}
${r}[data-state="off"]{opacity:0}
${r}::after{content:"";position:absolute;inset:0;pointer-events:none;background:color-mix(in srgb, var(--v2-background-bg-base) var(--wp-tint,0%), transparent)}
${r} .wp-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden;filter:brightness(var(--wp-brightness,100%))}
${r} .wp-media{position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;background-position:center;background-repeat:no-repeat;background-size:cover;object-fit:cover}
${r}[data-fit="contain"] .wp-media{background-size:contain;object-fit:contain}
${r} iframe.wp-media{background:transparent;color-scheme:normal}
${s} [data-session-title]>.bg-v2-background-bg-base,
${s} .sticky.bg-v2-background-bg-base,
${s} [data-slot="session-turn-diffs-header"]{background-color:${FROST}!important;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} .session-header-fade,
${s} .bg-gradient-to-t.from-v2-background-bg-base{background:none!important}
${s} [data-component="home-projects-dropdown"]{background-color:${FROST};-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} [data-slot="home-projects-scroll"]{padding:4px;border-radius:12px;border:1px solid ${BORDER};background-color:${FROST};-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} [data-home-row]{--home-row-background:transparent}
${s} [data-home-row]:is(:hover,:focus-within,:has([data-menu="true"])){--home-row-background:${HOVER}}
${s} [data-home-row][data-selected]{--home-row-background:${SELECTED}}
${s} [data-home-row][data-dimmed="true"]{--wp-row-hover:42%;--wp-row-selected:51%}
${s} [data-slot="home-project-nav-button"]:is(:hover,:focus-visible){background-color:${HOVER}!important}
${s} [data-slot="home-project-nav-button"][data-selected]{background-color:${SELECTED}!important}
${s} [data-home-row]>[data-slot="home-project-nav-button"][data-slot]{background-color:transparent!important}
${s} section:has(>[data-slot="home-sessions-list"])>.sticky.bg-v2-background-bg-base{background-color:transparent!important;-webkit-backdrop-filter:none;backdrop-filter:none}
${s}[${SCROLLED_ATTR}] section:has(>[data-slot="home-sessions-list"])>.sticky.bg-v2-background-bg-base{background-color:${FROST}!important;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} [data-slot="home-session-search-field"]{background-color:${FROST}!important;border:1px solid ${BORDER};border-radius:10px;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} [data-slot="home-session-search-field"]:is(:hover,:focus-within){background-color:${HOVER}!important}
${s} [data-slot="home-sessions-list"] div:has(>[data-component="home-session-row-container"]){padding:4px;border-radius:12px;border:1px solid ${BORDER};background-color:${FROST};-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);text-shadow:none}
${s} [data-component="home-session-row"]:is(:hover,:focus-visible,[aria-expanded="true"]){background-color:${HOVER}}
${s} [data-slot="home-sessions-list"]>*,
${s} .home-session-group-header,
${s} [data-slot="home-sessions-list"] .sticky.bg-v2-background-bg-base{text-shadow:${SHADOW}}
${s} [data-slot="home-sessions-list"] .sticky.bg-v2-background-bg-base{background-color:transparent!important;-webkit-backdrop-filter:none;backdrop-filter:none}
${s} [data-slot="home-sessions-list"] .sticky.bg-v2-background-bg-base[${PINNED_ATTR}]{background-color:${FROST}!important;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
${s} .home-session-group-header::before,
${s} .home-session-group-header::after{background:none!important}
${s} [data-slot="home-sessions-list"] [data-action="home-new-session"]{background-color:${FROST}!important;border:1px solid ${BORDER};-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);text-shadow:none}
${s} [data-slot="home-sessions-list"] [data-action="home-new-session"]:is(:hover,:focus-visible){background-color:${HOVER}!important}
${s} aside:has(>[data-slot="home-projects-scroll"])>:not([data-slot="home-projects-scroll"]){text-shadow:${SHADOW}}
`
}
