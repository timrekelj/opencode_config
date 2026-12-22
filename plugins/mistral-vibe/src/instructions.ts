const SKIP = new Set(["core/date", "core/environment"])

/** Joins the instruction texts of a request's system parts (the first part is the agent prompt, handled separately). */
export function instructionsText(system: ReadonlyArray<{ text: string; metadata?: unknown }>): string {
  const out: string[] = []
  for (const part of system.slice(1)) {
    const list = (part.metadata as any)?.experimental?.instructions
    if (!Array.isArray(list)) {
      out.push(part.text)
      continue
    }
    for (const item of list) if (typeof item?.text === "string" && !SKIP.has(item.key)) out.push(item.text)
  }
  return out.join("\n\n")
}
