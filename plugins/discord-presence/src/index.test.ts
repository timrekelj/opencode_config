import { expect, test } from "bun:test"
import plugin from "./index"

test("empty clientId is a no-op warning", async () => {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (m: string) => void warnings.push(m)
  try {
    const cleanup = await plugin.setup({ options: { clientId: "" } } as any)
    expect(cleanup).toBeUndefined()
  } finally {
    console.warn = original
  }
  expect(warnings).toHaveLength(1)
  expect(warnings[0]).toContain("clientId")
})
