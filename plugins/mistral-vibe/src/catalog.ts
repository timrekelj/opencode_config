import { readFileSync } from "node:fs"
import { join } from "node:path"

export const PROVIDER_ID = "mistral-vibe"
export const PROVIDER_NAME = "Mistral Vibe"
export const PACKAGE = "@opencode/mistral-vibe"
export const PACKAGE_REF = "aisdk:" + PACKAGE
export const DEFAULT_CONTEXT = 400_000

export interface CatalogModel {
  id: string
  name: string
  /** Thinking levels, e.g. ["low","high","max"]. Each becomes a model variant. */
  thinking: string[]
  contextWindow: number
  vision: boolean
}

export interface Catalog {
  models: CatalogModel[]
}

/** Used when ~/.vibe/model_catalog_cache.json is missing or unreadable. */
export const FALLBACK_CATALOG: Catalog = {
  models: [
    { id: "mistral-large-4-0", name: "Mistral Large 4", thinking: ["low", "medium", "high"], contextWindow: DEFAULT_CONTEXT, vision: true },
    { id: "mistral-5-0-flash", name: "Mistral 5 Flash (Preview)", thinking: ["low", "high", "max"], contextWindow: DEFAULT_CONTEXT, vision: true },
    { id: "mistral-5-0-nano", name: "Mistral 5 Nano (Preview)", thinking: ["low", "high", "max"], contextWindow: DEFAULT_CONTEXT, vision: true },
    { id: "mistral-medium-latest", name: "Mistral Medium", thinking: ["none", "high"], contextWindow: 262_144, vision: true },
    { id: "zai-glm-5-3", name: "GLM 5.3", thinking: ["low", "high", "max"], contextWindow: DEFAULT_CONTEXT, vision: false },
    { id: "zai-glm-5-3-flash", name: "GLM 5.3 Flash", thinking: ["low", "high", "max"], contextWindow: DEFAULT_CONTEXT, vision: true },
    { id: "deepseek-v4-1-flash-1017", name: "DeepSeek V4.1 Flash", thinking: ["none", "low", "high", "max"], contextWindow: DEFAULT_CONTEXT, vision: true },
  ],
}

const isRecord = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v)

/**
 * Parses the contents of model_catalog_cache.json. The file maps a cache key to `{ payload: { models } }`; the newest
 * entry with models wins. Models that cannot chat or call tools are skipped.
 */
export function parseCatalog(raw: unknown): Catalog {
  if (!isRecord(raw)) return { models: [] }
  const entries = Object.values(raw)
    .filter(isRecord)
    .filter((e) => isRecord(e.payload) && Array.isArray(e.payload.models))
    .sort((a, b) => (Number(b.stored_at_timestamp) || 0) - (Number(a.stored_at_timestamp) || 0))
  const models: CatalogModel[] = []
  const seen = new Set<string>()
  for (const m of entries[0]?.payload.models ?? []) {
    if (!isRecord(m) || typeof m.id !== "string" || seen.has(m.id)) continue
    const caps = isRecord(m.capabilities) ? m.capabilities : {}
    if (caps.completion_chat === false || caps.function_calling === false) continue
    const params = isRecord(m.parameters) ? m.parameters : {}
    const compact = typeof params.auto_compact_threshold === "number" && params.auto_compact_threshold > 0 ? params.auto_compact_threshold : undefined
    const max = typeof m.max_context_length === "number" && m.max_context_length > 0 ? m.max_context_length : undefined
    seen.add(m.id)
    models.push({
      id: m.id,
      name: typeof m.label === "string" && m.label !== "" ? m.label : m.id,
      thinking: Array.isArray(params.reasoning) ? params.reasoning.filter((l: unknown): l is string => typeof l === "string") : [],
      // Vibe compacts at auto_compact_threshold, so that is the usable window.
      contextWindow: compact ?? max ?? DEFAULT_CONTEXT,
      vision: caps.vision === true,
    })
  }
  return { models }
}

export function loadCatalog(vibeHome: string): Catalog {
  try {
    const parsed = parseCatalog(JSON.parse(readFileSync(join(vibeHome, "model_catalog_cache.json"), "utf8")))
    if (parsed.models.length > 0) return parsed
  } catch {}
  return FALLBACK_CATALOG
}

/** Thinking levels become variants whose settings reach the language model as `thinking`. */
export function variantsFor(model: CatalogModel) {
  return model.thinking.map((level) => ({ id: level, settings: { thinking: level } }))
}

/** Builds the OpenCode `Model.Info` for a catalog model. */
export function toModelInfo(base: any, model: CatalogModel) {
  return {
    ...base,
    name: model.name,
    limit: { context: model.contextWindow, output: 0 },
    capabilities: { tools: true, input: model.vision ? ["text", "image"] : ["text"], output: ["text"] },
    variants: variantsFor(model),
    cost: [],
  }
}
