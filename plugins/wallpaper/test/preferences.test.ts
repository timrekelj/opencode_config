import { expect, test } from "bun:test"
import { Schema } from "effect"
import { DEFAULT_PREFERENCES, Preferences, decodePreferences, sanitizePreferences } from "../src/gui/preferences"

test("defaults for nothing or garbage", () => {
  expect(decodePreferences(undefined)).toEqual(DEFAULT_PREFERENCES)
  expect(decodePreferences("x")).toEqual(DEFAULT_PREFERENCES)
  expect(decodePreferences({})).toEqual(DEFAULT_PREFERENCES)
})

test("an invalid field falls back alone", () => {
  const out = decodePreferences({ enabled: true, selected: "file:a.png", tint: "dark", fit: "stretch", duration: 30 })
  expect(out).toEqual({ ...DEFAULT_PREFERENCES, enabled: true, selected: "file:a.png", duration: 30 })
})

test("numbers are rounded and clamped", () => {
  const out = decodePreferences({ tint: 150, brightness: 1, duration: 1.4 })
  expect(out.tint).toBe(100)
  expect(out.brightness).toBe(25)
  expect(out.duration).toBe(5)
  expect(decodePreferences({ duration: 1e9 }).duration).toBe(86400)
  expect(decodePreferences({ tint: 49.6 }).tint).toBe(50)
  expect(decodePreferences({ tint: NaN }).tint).toBe(80)
})

test("sanitize drops invalid fields", () => {
  expect(sanitizePreferences({ tint: 10, fit: "nope", enabled: 1 })).toEqual({ tint: 10 })
})

test("the schema accepts the defaults and rejects out of range values", () => {
  const decode = Schema.decodeUnknownSync(Preferences)
  expect(decode(DEFAULT_PREFERENCES)).toEqual(DEFAULT_PREFERENCES)
  expect(() => decode({ ...DEFAULT_PREFERENCES, tint: 101 })).toThrow()
  expect(() => decode({ ...DEFAULT_PREFERENCES, duration: 4 })).toThrow()
})
