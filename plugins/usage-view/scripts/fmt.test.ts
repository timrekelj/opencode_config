import { describe, expect, test } from "bun:test"
import { dateLong, dateShort, dateTime, int, money, monthShort, time, weekdayShort } from "../gui/fmt.ts"

describe("fmt", () => {
  test("money", () => {
    expect(money(17.3572187)).toBe("$17.36")
    expect(money(4.8039974999999995)).toBe("$4.80")
    expect(money(175.11099265899992)).toBe("$175.11")
    expect(money(1234567.891)).toBe("$1,234,567.89")
    expect(money(0)).toBe("$0.00")
    expect(money(0.004)).toBe("<$0.01")
    expect(money(-0.004)).toBe("-<$0.01")
    expect(money(-1234.5)).toBe("-$1,234.50")
    expect(money(undefined)).toBe("—")
    expect(money(NaN)).toBe("—")
  })

  test("int", () => {
    expect(int(0)).toBe("0")
    expect(int(999)).toBe("999")
    expect(int(1000)).toBe("1,000")
    expect(int(1234567.6)).toBe("1,234,568")
    expect(int(-12345)).toBe("-12,345")
  })

  test("dates", () => {
    const d = new Date(2026, 11, 18, 15, 4)
    expect(monthShort(d)).toBe("Dec")
    expect(weekdayShort(d)).toBe("Fri")
    expect(weekdayShort(new Date(2024, 0, 7))).toBe("Sun")
    expect(dateShort(d)).toBe("Dec 18")
    expect(dateLong(d)).toBe("Dec 18, 2026")
    expect(time(d)).toBe("15:04")
    expect(time(new Date(2026, 0, 1, 5, 7))).toBe("05:07")
    expect(dateTime(d)).toBe("Dec 18, 2026 15:04")
  })
})
