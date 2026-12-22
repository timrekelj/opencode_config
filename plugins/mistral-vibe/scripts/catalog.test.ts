import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { FALLBACK_CATALOG, loadCatalog, parseCatalog, toModelInfo, variantsFor } from "../src/catalog"

const fixtureDir = join(import.meta.dir, "fixtures")
const raw = JSON.parse(readFileSync(join(fixtureDir, "model_catalog_cache.json"), "utf8"))

test("parses models from the cache fixture", () => {
  const { models } = parseCatalog(raw)
  expect(models.map((m) => m.id)).toEqual(["mistral-5-0-flash", "mistral-medium-latest", "zai-glm-5-3"])
  const flash = models[0]!
  expect(flash.name).toBe("Mistral 5 Flash (Preview)")
  expect(flash.thinking).toEqual(["low", "high", "max"])
  expect(flash.contextWindow).toBe(400_000)
  expect(models[1]!.contextWindow).toBe(262_144) // no compact threshold: falls back to max_context_length
  expect(models[2]!.vision).toBe(false)
})

test("maps thinking levels to variants", () => {
  const flash = parseCatalog(raw).models[0]!
  expect(variantsFor(flash)).toEqual([
    { id: "low", settings: { thinking: "low" } },
    { id: "high", settings: { thinking: "high" } },
    { id: "max", settings: { thinking: "max" } },
  ])
  const info = toModelInfo({ id: "x" }, flash)
  expect(info.limit).toEqual({ context: 400_000, output: 0 })
  expect(info.capabilities).toEqual({ tools: true, input: ["text", "image"], output: ["text"] })
  expect(info.cost).toEqual([])
})

test("garbage input yields no models; loadCatalog falls back", () => {
  expect(parseCatalog(null).models).toEqual([])
  expect(parseCatalog({ a: { payload: {} } }).models).toEqual([])
  expect(loadCatalog("/nonexistent/vibe-home")).toBe(FALLBACK_CATALOG)
  expect(loadCatalog(fixtureDir.replace(/fixtures$/, "fixtures")).models).toHaveLength(3)
})
