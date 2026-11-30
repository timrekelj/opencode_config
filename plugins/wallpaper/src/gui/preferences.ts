import { Schema } from "effect"

export const TINT_RANGE = { min: 0, max: 100 } as const
export const BRIGHTNESS_RANGE = { min: 25, max: 150 } as const
export const DURATION_RANGE = { min: 5, max: 86400 } as const

export const FITS = ["cover", "contain"] as const
export const TRANSITIONS = ["none", "fade"] as const

const range = (r: { min: number; max: number }) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: r.min, maximum: r.max }))

export const Preferences = Schema.Struct({
  enabled: Schema.Boolean,
  /** An entry id; "" means none. */
  selected: Schema.String,
  tint: range(TINT_RANGE),
  brightness: range(BRIGHTNESS_RANGE),
  fit: Schema.Literals(FITS),
  slideshow: Schema.Boolean,
  transition: Schema.Literals(TRANSITIONS),
  /** Seconds each wallpaper stays up in the slideshow. */
  duration: range(DURATION_RANGE),
})
export type Preferences = typeof Preferences.Type

export const DEFAULT_PREFERENCES: Preferences = {
  enabled: false,
  selected: "",
  tint: 80,
  brightness: 100,
  fit: "cover",
  slideshow: false,
  transition: "fade",
  duration: 60,
}

const clampInt = (value: unknown, r: { min: number; max: number }): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  return Math.min(r.max, Math.max(r.min, Math.round(value)))
}

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | undefined =>
  options.find((option) => option === value)

const fields: { [K in keyof Preferences]: (value: unknown) => Preferences[K] | undefined } = {
  enabled: (value) => (typeof value === "boolean" ? value : undefined),
  selected: (value) => (typeof value === "string" ? value : undefined),
  tint: (value) => clampInt(value, TINT_RANGE),
  brightness: (value) => clampInt(value, BRIGHTNESS_RANGE),
  fit: (value) => oneOf(FITS, value),
  slideshow: (value) => (typeof value === "boolean" ? value : undefined),
  transition: (value) => oneOf(TRANSITIONS, value),
  duration: (value) => clampInt(value, DURATION_RANGE),
}

/** The valid fields of `input`, with numbers rounded and clamped. Invalid or missing fields are left out. */
export function sanitizePreferences(input: unknown): Partial<Preferences> {
  if (typeof input !== "object" || input === null) return {}
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(fields) as (keyof Preferences)[]) {
    const value = fields[key]((input as Record<string, unknown>)[key])
    if (value !== undefined) out[key] = value
  }
  return out as Partial<Preferences>
}

/** Decodes each field on its own: an invalid or missing one takes its default and leaves the others alone. */
export function decodePreferences(input: unknown): Preferences {
  return { ...DEFAULT_PREFERENCES, ...sanitizePreferences(input) }
}

export function samePreferences(a: Preferences, b: Preferences): boolean {
  return (Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]).every((key) => a[key] === b[key])
}
