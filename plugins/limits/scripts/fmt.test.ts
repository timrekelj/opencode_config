import { describe, expect, test } from "bun:test"
import { dateLong, dateShort, dateTime, monthShort, time } from "../gui/fmt.ts"

describe("fmt", () => {
  test("dates", () => {
    const d = new Date(2026, 11, 18, 15, 4)
    expect(monthShort(d)).toBe("Dec")
    expect(dateShort(d)).toBe("Dec 18")
    expect(dateLong(d)).toBe("Dec 18, 2026")
    expect(time(d)).toBe("15:04")
    expect(time(new Date(2026, 0, 1, 5, 7))).toBe("05:07")
    expect(dateTime(d)).toBe("Dec 18, 2026 15:04")
  })
})
