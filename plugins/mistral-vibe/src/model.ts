import { createHash } from "node:crypto"
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3FinishReason,
  LanguageModelV3Prompt,
  LanguageModelV3StreamPart,
  LanguageModelV3Usage,
} from "@ai-sdk/provider"
import { AcpProcess, type AcpEvent, type PermissionRequest, type SessionInfo } from "./acp/client"
import { classify, groupPrompt, rebuildHistory, type SessionRecord } from "./history"
import { checkpointPrompt, flattenPrompt, PROVIDER_KEY, systemText, type PromptContent } from "./prompt"
import { mapTool, permissionFor, resultText } from "./tools"

export const KIND_HEADER = "x-opencode-mistral-vibe-kind"
export const SESSION_HEADER = "x-opencode-session-id"
export const IDLE_MS = 5 * 60_000

export interface VibeDeps {
  permission?: { assert(input: any): Promise<void> }
  storage?: {
    get(key: string): Promise<any>
    set(key: string, value: any): Promise<void>
    remove?(key: string): Promise<void>
  }
  /** Fallback working directory (the plugin's location). */
  directory?: string
  /** Directory of an OpenCode session (e.g. via `ctx.session.get`). */
  sessionDirectory?: (sessionID: string) => Promise<string | undefined>
}

export interface VibeModelOptions {
  binDir: string
  vibeHome?: string
  /** Test hooks. */
  idleMs?: number
  binName?: string
  env?: Record<string, string>
  [k: string]: unknown
}

type Record_ = SessionRecord & { replyHash?: string }

// ---------------------------------------------------------------------------------------------
// Process manager: one AcpProcess per binDir+env, lazy start, restart on exit, idle shutdown.

interface Handler {
  (req: PermissionRequest, signal: AbortSignal): Promise<{ optionId: string } | "cancelled">
}
interface Entry {
  key: string
  proc?: Promise<AcpProcess>
  live: Set<string>
  applied: Map<string, { model?: string; thinking?: string; mode?: string }>
  handlers: Map<string, Handler>
  active: number
  timer?: ReturnType<typeof setTimeout>
}
const entries = new Map<string, Entry>()
const locks = new Map<string, Promise<unknown>>()

function entryFor(o: VibeModelOptions): Entry {
  const env: Record<string, string> = { ...(o.env ?? {}) }
  if (o.vibeHome) env.VIBE_HOME = o.vibeHome
  const key = JSON.stringify([o.binDir, o.binName ?? "", env])
  let e = entries.get(key)
  if (!e) entries.set(key, (e = { key, live: new Set(), applied: new Map(), handlers: new Map(), active: 0 }))
  return e
}

async function getProc(e: Entry, o: VibeModelOptions): Promise<AcpProcess> {
  if (e.proc) {
    const p = await e.proc.catch(() => undefined)
    if (p && !p.exited) return p
    e.proc = undefined
    e.live.clear()
    e.applied.clear()
  }
  const env: Record<string, string> = { ...(o.env ?? {}) }
  if (o.vibeHome) env.VIBE_HOME = o.vibeHome
  const started = AcpProcess.start({
    binDir: o.binDir,
    binName: o.binName,
    env,
    onPermission: (req, signal) => {
      const h = e.handlers.get(req.sessionId)
      return h ? h(req, signal) : Promise.resolve("cancelled" as const)
    },
  })
  e.proc = started
  started.catch(() => {
    if (e.proc === started) e.proc = undefined
  })
  return started
}

async function release(e: Entry, idleMs: number) {
  e.active--
  if (e.active > 0) return
  clearTimeout(e.timer)
  e.timer = setTimeout(async () => {
    if (e.active > 0 || !e.proc) return
    const p = await e.proc.catch(() => undefined)
    e.proc = undefined
    e.live.clear()
    e.applied.clear()
    await p?.close()
  }, idleMs)
  e.timer.unref?.()
}

/** Closes every shared process (tests / shutdown). */
export async function closeAllProcesses() {
  for (const e of entries.values()) {
    clearTimeout(e.timer)
    const p = await e.proc?.catch(() => undefined)
    e.proc = undefined
    e.live.clear()
    e.applied.clear()
    await p?.close()
  }
  entries.clear()
}

async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  locks.set(key, run)
  try {
    return await run
  } finally {
    if (locks.get(key) === run) locks.delete(key)
  }
}

// ---------------------------------------------------------------------------------------------

const memory = new Map<string, any>()
const memoryStorage = {
  get: async (k: string) => memory.get(k),
  set: async (k: string, v: any) => void memory.set(k, v),
  remove: async (k: string) => void memory.delete(k),
}

const normText = (s: string) => createHash("sha256").update(s.replace(/\s+/g, "")).digest("hex")

function assistantText(prompt: LanguageModelV3Prompt, start: number, end: number): string {
  let out = ""
  for (const m of prompt.slice(start, end)) {
    if (m.role !== "assistant") continue
    for (const p of m.content) if (p.type === "text") out += p.text
  }
  return out
}

/** Adopts the assistant reply of the previous turn into the record's history, when the prompt carries it unchanged. */
function adoptReply(record: Record_ | undefined, prompt: LanguageModelV3Prompt): Record_ | undefined {
  if (!record || record.replyHash === undefined || record.interrupted) return record
  const entries = groupPrompt(prompt)
  const entry = entries[record.history.length]
  if (!entry || entry.role !== "assistant" || record.history.length === 0) return record
  const matches = entries.slice(0, record.history.length).every((x, i) => x.hash === record.history[i]?.hash)
  if (!matches || normText(assistantText(prompt, entry.start, entry.end)) !== record.replyHash) return record
  return { ...record, history: [...record.history, { hash: entry.hash }], replyHash: undefined }
}

const usageOf = (u?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number }): LanguageModelV3Usage => {
  const input = u?.inputTokens
  const cached = u?.cachedReadTokens ?? 0
  const output = u?.outputTokens
  return {
    inputTokens: { total: input, noCache: input === undefined ? undefined : Math.max(0, input - cached), cacheRead: u ? cached : undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  }
}

function pickOption(req: PermissionRequest, kind: "allow_once" | "reject_once"): { optionId: string } | "cancelled" {
  const o =
    req.options.find((x) => x.kind === kind) ??
    req.options.find((x) => (kind === "allow_once" ? x.kind.startsWith("allow") : x.kind.startsWith("reject")))
  return o ? { optionId: o.optionId } : "cancelled"
}

/** A rejection that ends the step (plain rejection) vs. a deny rule / feedback (Tool.Error). */
const isToolError = (e: any) => e?._tag === "Tool.Error" || e?.name === "Tool.Error" || e?.constructor?.name === "ToolError"

const FRESH_NOTE =
  "The following instructions come from the OpenCode session this conversation is hosted in. Follow the project guidance; ignore references to OpenCode-specific tools, which you do not have."

function preamble(po: Record<string, unknown>, sys: string): string {
  const parts: string[] = []
  for (const t of [po.vibeAgent, po.vibeInstructions, sys]) if (typeof t === "string" && t.trim()) parts.push(t.trim())
  return parts.length ? `<opencode-instructions>\n${FRESH_NOTE}\n\n${parts.join("\n\n")}\n</opencode-instructions>\n\n` : ""
}

export class VibeLanguageModel implements LanguageModelV3 {
  readonly specificationVersion = "v3"
  readonly provider = PROVIDER_KEY
  readonly supportedUrls = {}
  constructor(
    readonly modelId: string,
    readonly options: VibeModelOptions,
    readonly deps: VibeDeps = {},
  ) {}

  async doGenerate(): Promise<never> {
    throw new Error("Mistral Vibe models only support streaming")
  }

  async doStream(call: LanguageModelV3CallOptions): Promise<{ stream: ReadableStream<LanguageModelV3StreamPart> }> {
    const own = new AbortController()
    const signal = call.abortSignal ? AbortSignal.any([own.signal, call.abortSignal]) : own.signal
    let closed = false
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        const emit = (p: LanguageModelV3StreamPart) => {
          if (!closed) controller.enqueue(p)
        }
        const finish = () => {
          if (closed) return
          closed = true
          controller.close()
        }
        this.run(call, signal, own, emit).then(finish, (e) => {
          emit({ type: "error", error: e })
          emit({ type: "finish", finishReason: { unified: "error", raw: undefined }, usage: usageOf() })
          finish()
        })
      },
      cancel: () => {
        closed = true
        own.abort()
      },
    })
    return { stream }
  }

  private async run(
    call: LanguageModelV3CallOptions,
    signal: AbortSignal,
    own: AbortController,
    emit: (p: LanguageModelV3StreamPart) => void,
  ) {
    const headers = call.headers ?? {}
    const kind = headers[KIND_HEADER] ?? "primary"
    const sessionID = headers[SESSION_HEADER]
    const po = ((call.providerOptions?.[PROVIDER_KEY] ?? {}) as Record<string, unknown>) ?? {}
    const ephemeral = kind !== "primary" || !sessionID
    const lockKey = sessionID && !ephemeral ? sessionID : `eph:${Math.random()}`
    emit({ type: "stream-start", warnings: [] })
    await withLock(lockKey, () => this.turn({ call, signal, own, emit, po, sessionID, ephemeral }))
  }

  private async cwd(sessionID: string | undefined, po: Record<string, unknown>): Promise<string> {
    if (typeof po.directory === "string" && po.directory) return po.directory
    if (sessionID && this.deps.sessionDirectory) {
      try {
        const d = await this.deps.sessionDirectory(sessionID)
        if (d) return d
      } catch {}
    }
    return this.deps.directory ?? process.cwd()
  }

  private async turn(t: {
    call: LanguageModelV3CallOptions
    signal: AbortSignal
    own: AbortController
    emit: (p: LanguageModelV3StreamPart) => void
    po: Record<string, unknown>
    sessionID?: string
    ephemeral: boolean
  }) {
    const { call, signal, own, emit, po, sessionID, ephemeral } = t
    const entry = entryFor(this.options)
    clearTimeout(entry.timer)
    entry.active++
    const idleMs = this.options.idleMs ?? IDLE_MS
    const cwd = await this.cwd(sessionID, po)
    const storageKey = sessionID ? `sessions/${sessionID}` : undefined
    const storage = this.deps.storage ?? memoryStorage
    let vibeSessionId: string | undefined
    let record: Record_ | undefined
    try {
      const proc = await getProc(entry, this.options)
      let info: SessionInfo | undefined
      let content: PromptContent
      let adopted: Record_ | undefined
      let startFresh = true

      if (ephemeral) {
        const sys = systemText(call.prompt)
        const flat = flattenPrompt(call.prompt)
        content = { text: `${sys ? `${sys}\n\n` : ""}Answer with text only; do not use tools.\n\n${flat.text}`, images: flat.images }
      } else {
        record = (await storage.get(storageKey!)) as Record_ | undefined
        adopted = adoptReply(record, call.prompt)
        const cls = classify(adopted, call.prompt)
        content = checkpointPrompt(call.prompt, 0)
        if ((cls.kind === "continue" || cls.kind === "catch-up") && adopted) {
          const id = adopted.vibeSessionId
          try {
            info = entry.live.has(id) ? undefined : await proc.resumeSession({ sessionId: id, cwd })
            vibeSessionId = id
            if (info) {
              entry.live.add(id)
              this.seedApplied(entry, id, info)
            }
            content = checkpointPrompt(call.prompt, cls.from)
            startFresh = false
          } catch {
            vibeSessionId = undefined
          }
        }
        if (startFresh && adopted) {
          const old = adopted.vibeSessionId
          if (entry.live.delete(old)) proc.closeSession(old).catch(() => {})
        }
        if (startFresh) content = { ...content, text: preamble(po, systemText(call.prompt)) + content.text }
      }
      if (startFresh) {
        info = await proc.newSession({ cwd })
        vibeSessionId = info.sessionId
        entry.live.add(vibeSessionId)
        this.seedApplied(entry, vibeSessionId, info)
      }
      const sid = vibeSessionId!
      await this.configure(proc, entry, sid, po, ephemeral)

      // permissions
      const known = new Map<string, { toolName?: string; input?: unknown; title?: string; kind?: string }>()
      let stepEnded = false
      entry.handlers.set(sid, async (req) => {
        if (ephemeral || !this.deps.permission || !sessionID) return pickOption(req, "reject_once")
        const meta = known.get(req.toolCallId)
        const pm = permissionFor(
          { toolName: req.toolName ?? meta?.toolName, kind: req.kind ?? meta?.kind, input: req.input ?? meta?.input, title: req.title ?? meta?.title },
          cwd,
        )
        try {
          await this.deps.permission.assert({
            sessionID,
            ...(typeof po.opencodeAgent === "string" && po.opencodeAgent ? { agent: po.opencodeAgent } : {}),
            action: pm.action,
            resources: pm.resources,
            metadata: { tool: req.toolName ?? meta?.toolName, title: req.title, input: req.input },
          })
          return pickOption(req, "allow_once")
        } catch (e) {
          if (!isToolError(e)) {
            stepEnded = true
            setTimeout(() => own.abort(), 20) // let the reject reply go out first
          }
          return pickOption(req, "reject_once")
        }
      })

      const result = await this.consume({ proc, sid, content, signal, emit, cwd, ephemeral, known })
      const aborted = signal.aborted || stepEnded
      if (!ephemeral && storageKey) {
        const base = adopted ?? record
        const history = rebuildHistory(call.prompt, { previous: base })
        const next: Record_ = { vibeSessionId: sid, history }
        if (aborted || result.stopReason === "error") next.interrupted = true
        else next.replyHash = normText(result.text)
        await storage.set(storageKey, next)
      }
      if (result.stopReason === "error") emit({ type: "error", error: new Error(result.errorMessage ?? "Mistral Vibe failed") })
      emit({ type: "finish", finishReason: result.finish, usage: usageOf(result.usage) })
    } finally {
      if (vibeSessionId) entry.handlers.delete(vibeSessionId)
      if (ephemeral && vibeSessionId) {
        entry.live.delete(vibeSessionId)
        entry.applied.delete(vibeSessionId)
        const p = await entry.proc?.catch(() => undefined)
        await p?.deleteSession(vibeSessionId).catch(() => {})
      }
      await release(entry, idleMs)
    }
  }

  private seedApplied(entry: Entry, id: string, info: SessionInfo) {
    const thinking = (info.configOptions as any[]).find((o) => o?.id === "thinking")?.currentValue
    entry.applied.set(id, { model: info.currentModel, thinking, mode: info.modes?.currentModeId })
  }

  /** Model, thinking level and mode (always "ask": every tool goes through OpenCode's permissions). */
  private async configure(proc: AcpProcess, entry: Entry, sid: string, po: Record<string, unknown>, _ephemeral: boolean) {
    const cur = entry.applied.get(sid) ?? {}
    if (cur.model !== this.modelId) {
      await proc.setConfig(sid, "model", this.modelId)
      cur.model = this.modelId
    }
    const thinking = typeof po.thinking === "string" ? po.thinking : undefined
    if (thinking && cur.thinking !== thinking) {
      try {
        await proc.setConfig(sid, "thinking", thinking)
        cur.thinking = thinking
      } catch {
        // model without that thinking level: keep whatever Vibe uses
      }
    }
    if (cur.mode !== "ask") {
      await proc.setConfig(sid, "mode", "ask")
      cur.mode = "ask"
    }
    entry.applied.set(sid, cur)
  }

  private async consume(c: {
    proc: AcpProcess
    sid: string
    content: PromptContent
    signal: AbortSignal
    emit: (p: LanguageModelV3StreamPart) => void
    cwd: string
    ephemeral: boolean
    known: Map<string, { toolName?: string; input?: unknown; title?: string; kind?: string }>
  }) {
    const { emit } = c
    // @ai-sdk/provider 3.0.19's tool-result type lacks providerExecuted, which OpenCode reads.
    const emitResult = (p: Record<string, unknown>) => emit(p as unknown as LanguageModelV3StreamPart)
    emit({ type: "response-metadata", id: c.sid, modelId: this.modelId })
    let open: { type: "text" | "reasoning"; id: string } | undefined
    const closeOpen = () => {
      if (open) emit({ type: `${open.type}-end`, id: open.id })
      open = undefined
    }
    const calls = new Map<string, { name: string; settled: boolean }>()
    let text = ""
    let usage: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number } | undefined
    let stopReason = "end_turn"
    let errorMessage: string | undefined
    let seq = 0

    const block = (type: "text" | "reasoning", messageId: string, delta: string) => {
      const id = `${type}:${messageId || `m${seq}`}`
      if (open && open.id !== id) {
        closeOpen()
        seq++
      }
      if (!open) {
        open = { type, id }
        emit({ type: `${type}-start`, id })
      }
      emit({ type: `${type}-delta`, id, delta })
    }

    for await (const e of c.proc.prompt(c.sid, c.content, c.signal) as AsyncIterable<AcpEvent>) {
      switch (e.type) {
        case "text-delta":
          text += e.delta
          block("text", e.messageId, e.delta)
          break
        case "reasoning-delta":
          block("reasoning", e.messageId, e.delta)
          break
        case "tool-call": {
          if (c.ephemeral || calls.has(e.toolCallId)) break
          closeOpen()
          seq++
          const vibeName = e.toolName ?? e.kind ?? "tool"
          const m = mapTool(vibeName, e.input, e.title)
          c.known.set(e.toolCallId, { toolName: vibeName, input: e.input, title: e.title, kind: e.kind })
          calls.set(e.toolCallId, { name: m.name, settled: false })
          emit({ type: "tool-call", toolCallId: e.toolCallId, toolName: m.name, input: JSON.stringify(m.input), providerExecuted: true })
          break
        }
        case "tool-update": {
          const call = calls.get(e.toolCallId)
          if (!call || call.settled || (e.status !== "completed" && e.status !== "failed")) break
          call.settled = true
          emitResult({
            type: "tool-result",
            toolCallId: e.toolCallId,
            toolName: call.name,
            // Pre-tagged so OpenCode shows plain text (an untagged string gets JSON-stringified).
            result: { type: e.status === "failed" ? "error" : "text", value: resultText(e) },
            ...(e.status === "failed" ? { isError: true } : {}),
            providerExecuted: true,
          })
          break
        }
        case "turn-end":
          stopReason = e.stopReason
          usage = e.usage
          errorMessage = e.message
          break
        default:
          break
      }
    }
    closeOpen()
    for (const [id, call] of calls) {
      if (call.settled) continue
      emitResult({ type: "tool-result", toolCallId: id, toolName: call.name, result: { type: "error", value: "Tool did not complete." }, isError: true, providerExecuted: true })
    }
    // Never "length": that would make OpenCode continue the turn.
    const finish: LanguageModelV3FinishReason =
      stopReason === "error" ? { unified: "error", raw: stopReason } : { unified: "stop", raw: stopReason }
    return { finish, usage, text, stopReason, errorMessage }
  }
}
