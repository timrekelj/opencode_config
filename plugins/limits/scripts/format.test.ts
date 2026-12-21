import { describe, expect, test } from "bun:test"
import { dollars, estimate } from "../gui/format.ts"

describe("dollars", () => {
  test("always two decimals", () => {
    expect(dollars(111.49)).toBe("$111.49")
    expect(dollars(111.494)).toBe("$111.49")
    expect(dollars(111.4951)).toBe("$111.50")
    expect(dollars(0.03)).toBe("$0.03")
    expect(dollars(0.1)).toBe("$0.10")
    expect(dollars(5)).toBe("$5.00")
    expect(dollars(0)).toBe("$0.00")
    expect(dollars(1234567.891)).toBe("$1,234,567.89")
  })

  test("nonzero amounts under a cent", () => {
    expect(dollars(0.0001)).toBe("<$0.01")
    expect(dollars(0.00999)).toBe("<$0.01")
    expect(dollars(0.01)).toBe("$0.01")
  })

  test("unknown values", () => {
    expect(dollars(undefined)).toBe("—")
    expect(dollars(NaN)).toBe("—")
    expect(dollars(Infinity)).toBe("—")
  })
})

describe("estimate", () => {
  test("stays unrounded", () => {
    const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, source: "p/m" }
    const t = { input: 1234, output: 567, reasoning: 11, cache: { read: 89, write: 7 } }
    const value = estimate(t, price)!
    expect(value).toBeCloseTo((1234 * 3 + 578 * 15 + 89 * 0.3 + 7 * 3.75) / 1e6, 12)
    expect(value).not.toBe(Number(value.toFixed(2)))
    expect(estimate(t, null)).toBeUndefined()
  })
})
