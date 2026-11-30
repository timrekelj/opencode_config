import { describe, expect, test } from "bun:test"
import { PINNED_ATTR, ROOT_ATTR, SCROLLED_ATTR, SURFACE_ATTR, look, stylesheet } from "../src/gui/render/css"

describe("look", () => {
  test("turns prefs into custom properties", () => {
    const result = look({ tint: 40, brightness: 80, fit: "contain" })
    expect(result.vars).toEqual({ "--wp-brightness": "80%", "--wp-tint": "40%" })
    expect(result.fit).toBe("contain")
  })

  test("clamps out-of-range values", () => {
    expect(look({ tint: 500, brightness: 1, fit: "cover" }).vars).toEqual({
      "--wp-brightness": "25%",
      "--wp-tint": "100%",
    })
  })
})

describe("stylesheet", () => {
  const css = stylesheet()

  test("every host rule is keyed on the surface attribute", () => {
    for (const rule of css.split("\n").filter((line) => line.includes("{") && !line.startsWith(`[${ROOT_ATTR}`))) {
      expect(rule.startsWith(`[${SURFACE_ATTR}]`)).toBe(true)
    }
  })

  test("brightness applies to the layer only and the tint mixes the theme color", () => {
    expect(css).toContain("filter:brightness(var(--wp-brightness")
    expect(css).toContain("color-mix(in srgb, var(--v2-background-bg-base) var(--wp-tint")
    expect(css.match(/filter:brightness/g)).toHaveLength(1)
  })

  test("layers never take pointer events and sit under content", () => {
    expect(css).toContain("z-index:-1")
    expect(css).toContain("pointer-events:none")
  })

  test("sticky headers are frosted and base fades dropped", () => {
    expect(css).toContain("backdrop-filter:blur")
    expect(css).toContain(".session-header-fade")
    expect(css).toContain(".bg-gradient-to-t.from-v2-background-bg-base")
  })

  describe("home view", () => {
    test("the projects column is a frosted card with a hairline border", () => {
      expect(css).toContain(`[${SURFACE_ATTR}] [data-slot="home-projects-scroll"]{padding:4px;border-radius:12px;border:1px solid`)
      expect(css).toContain("var(--v2-border-border-base) 60%")
    })

    test("there is no full-height sessions card", () => {
      expect(css).not.toContain("section:has(>[data-slot=\"home-sessions-list\"]){")
    })

    test("the search field is glass and its sticky header is clear until scrolled", () => {
      expect(css).toContain(`[data-slot="home-session-search-field"]{background-color:color-mix(in srgb, var(--v2-background-bg-base) 72%`)
      expect(css).toMatch(/\)>\.sticky\.bg-v2-background-bg-base\{background-color:transparent!important/)
      expect(css).toMatch(new RegExp(`\\[${SCROLLED_ATTR}\\] section:has\\([^{]*\\{background-color:color-mix\\(in srgb, var\\(--v2-background-bg-base\\) 72%`))
    })

    test("each group of rows is a content-height card, and the empty state gets none", () => {
      expect(css).toContain(`[data-slot="home-sessions-list"] div:has(>[data-component="home-session-row-container"]){padding:4px;border-radius:12px;border:1px solid`)
      expect(css).toContain(`[data-component="home-session-row"]:is(:hover,:focus-visible,[aria-expanded="true"]){background-color:color-mix(in srgb, var(--v2-background-bg-layer-01)`)
      expect(css).toContain(`[data-slot="home-sessions-list"]>*,`)
    })

    test("group headers are clear in flow and frosted only when pinned", () => {
      expect(css).toMatch(/\.sticky\.bg-v2-background-bg-base\{background-color:transparent!important/)
      expect(css).toMatch(new RegExp(`\\[${PINNED_ATTR}\\]\\{background-color:color-mix\\(in srgb, var\\(--v2-background-bg-base\\) 72%`))
      expect(css).toContain(".home-session-group-header::before")
    })

    test("rows are transparent, with translucent hover and selected states set through the host's variable", () => {
      expect(css).toContain(`[data-home-row]{--home-row-background:transparent}`)
      expect(css).toMatch(/:has\(\[data-menu="true"\]\)\)\{--home-row-background:color-mix\(in srgb, var\(--v2-background-bg-layer-01\) var\(--wp-row-hover, 70%\)/)
      expect(css).toMatch(/\[data-selected\]\{--home-row-background:color-mix\(in srgb, var\(--v2-background-bg-layer-03\) var\(--wp-row-selected, 85%\)/)
      expect(css).toContain(`[data-dimmed="true"]{--wp-row-hover:42%;--wp-row-selected:51%}`)
    })

    test("labels on the wallpaper get a text shadow, but not the cards", () => {
      expect(css).toContain(`>:not([data-slot="home-projects-scroll"]){text-shadow:`)
    })
  })
})
