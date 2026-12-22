import { isAbsolute, resolve } from "node:path"

export interface MappedTool {
  /** Name shown by OpenCode (a renderer name where the shape fits, else the Vibe name). */
  name: string
  input: Record<string, unknown>
  vibeName: string
}

export interface PermissionMapping {
  action: string
  resources: string[]
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined)
/** First string found under any of the keys (Vibe uses camelCase on the ACP wire, snake_case elsewhere). */
const pick = (o: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) if (typeof o[k] === "string") return o[k] as string
}

const TODO_STATUS = new Set(["pending", "in_progress", "completed", "cancelled"])

/** Maps a Vibe tool call to OpenCode renderer names/inputs (bash/read/write/edit/grep/todowrite); others keep their name. */
export function mapTool(vibeName: string, rawInput: unknown, title?: string): MappedTool {
  const i = obj(rawInput)
  const keep = (): MappedTool => ({ name: vibeName, input: i, vibeName })
  switch (vibeName) {
    case "bash": {
      const command = pick(i, "command")
      if (command === undefined) return keep()
      return { name: "bash", input: { command, description: pick(i, "description") ?? title ?? command }, vibeName }
    }
    case "read_file": {
      const filePath = pick(i, "filePath", "file_path", "path")
      if (filePath === undefined) return keep()
      const input: Record<string, unknown> = { filePath }
      if (num(i.offset) !== undefined) input.offset = i.offset
      if (num(i.limit) !== undefined) input.limit = i.limit
      return { name: "read", input, vibeName }
    }
    case "write_file": {
      const filePath = pick(i, "filePath", "file_path", "path")
      const content = pick(i, "content")
      if (filePath === undefined || content === undefined) return keep()
      return { name: "write", input: { filePath, content }, vibeName }
    }
    case "edit":
    case "search_replace": {
      const filePath = pick(i, "filePath", "file_path", "path")
      const oldString = pick(i, "oldString", "old_string")
      const newString = pick(i, "newString", "new_string")
      if (filePath === undefined || oldString === undefined || newString === undefined) return keep()
      const input: Record<string, unknown> = { filePath, oldString, newString }
      if (typeof (i.replaceAll ?? i.replace_all) === "boolean") input.replaceAll = i.replaceAll ?? i.replace_all
      return { name: "edit", input, vibeName }
    }
    case "grep": {
      const pattern = pick(i, "pattern")
      if (pattern === undefined) return keep()
      const input: Record<string, unknown> = { pattern }
      const path = pick(i, "path")
      if (path !== undefined) input.path = path
      const include = pick(i, "include")
      if (include !== undefined) input.include = include
      return { name: "grep", input, vibeName }
    }
    case "todo": {
      const todos = i.todos
      if (!Array.isArray(todos)) return keep()
      const list = todos.map((t) => {
        const o = obj(t)
        const status = str(o.status)
        return {
          content: str(o.content) ?? "",
          status: status && TODO_STATUS.has(status) ? status : "pending",
          priority: str(o.priority) ?? "medium",
        }
      })
      return { name: "todowrite", input: { todos: list }, vibeName }
    }
    default:
      return keep()
  }
}

/** Text of a finished tool call. Diffs (edit/write) come from the ACP content; shell/read prefer the structured output. */
export function resultText(update: { output?: string; rawOutput?: unknown; diff?: unknown }): string {
  const parse = (v: unknown): unknown => {
    if (typeof v !== "string" || !v.trimStart().startsWith("{")) return v
    try {
      return JSON.parse(v)
    } catch {
      return v
    }
  }
  const text = (v: unknown): string | undefined => {
    const o = obj(parse(v))
    const structured = str(o.output) || str(o.content)
    if (structured) return structured
    const joined = [str(o.stdout), str(o.stderr)].filter((s) => s).join("\n")
    return joined || undefined
  }
  if (!update.diff) {
    const t = text(update.rawOutput) ?? text(update.output)
    if (t !== undefined) return t
    // Shell result with empty stdout/stderr: show nothing rather than a JSON blob.
    const o = obj(parse(update.rawOutput ?? update.output))
    if ("stdout" in o || "stderr" in o) return ""
  }
  return update.output ?? ""
}

const abs = (cwd: string, p: string) => (isAbsolute(p) ? p : resolve(cwd, p))

/** OpenCode permission action + resources for a Vibe tool (shell/edit/read share the user's existing rules). */
export function permissionFor(opts: { toolName?: string; kind?: string; input?: unknown; title?: string }, cwd: string): PermissionMapping {
  const i = obj(opts.input)
  const name = opts.toolName ?? ""
  const path = pick(i, "filePath", "file_path", "path")
  if (name === "bash" || (!name && opts.kind === "execute")) {
    return { action: "shell", resources: [pick(i, "command") ?? opts.title ?? "*"] }
  }
  if (["write_file", "edit", "search_replace"].includes(name) || (!name && opts.kind === "edit")) {
    return { action: "edit", resources: [path ? abs(cwd, path) : "*"] }
  }
  if (["read_file", "grep"].includes(name) || (!name && (opts.kind === "read" || opts.kind === "search"))) {
    return { action: "read", resources: [abs(cwd, path ?? ".")] }
  }
  if (name === "web_fetch") return { action: "webfetch", resources: [pick(i, "url") ?? "*"] }
  return { action: "mistral-vibe", resources: [name || opts.title || "*"] }
}
