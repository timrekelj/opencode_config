import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { AsyncQueue } from "./queue"
import { StdioRpc, type RpcMessage } from "./rpc"

export type AcpEvent =
  | { type: "text-delta"; messageId: string; delta: string }
  | { type: "reasoning-delta"; messageId: string; delta: string }
  | {
      type: "tool-call"
      toolCallId: string
      title: string
      kind?: string
      toolName?: string
      input: unknown
      locations?: { path: string; line?: number }[]
    }
  | {
      type: "tool-update"
      toolCallId: string
      status?: "pending" | "in_progress" | "completed" | "failed"
      title?: string
      /** Text extracted from content / rawOutput; diffs are rendered as unified-ish text. */
      output?: string
      rawOutput?: unknown
      diff?: { path: string; oldText?: string | null; newText: string }[]
    }
  | { type: "plan"; entries: { content: string; status: string; priority?: string }[] }
  | {
      type: "usage"
      used?: number
      size?: number
      inputTokens?: number
      outputTokens?: number
      cachedReadTokens?: number
    }
  | { type: "title"; title: string }
  | {
      type: "turn-end"
      stopReason: string
      usage?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number }
      /** Set when stopReason is "error" (child crash / request failure). */
      message?: string
    }

export interface PermissionRequest {
  sessionId: string
  toolCallId: string
  title?: string
  input?: unknown
  /** Vibe tool name (`_meta.tool_name` of the originating tool_call), when known. */
  toolName?: string
  kind?: string
  options: { optionId: string; name: string; kind: string }[]
}
export type PermissionHandler = (req: PermissionRequest, signal: AbortSignal) => Promise<{ optionId: string } | "cancelled">

export interface AcpProcessOptions {
  binDir: string
  env?: Record<string, string>
  onPermission: PermissionHandler
  log?: (m: string) => void
  /** Binary name inside binDir. Default `vibe-acp`. */
  binName?: string
  /** Working directory of the child process. Default: current cwd. */
  cwd?: string
}

export interface SessionInfo {
  sessionId: string
  modes?: { currentModeId: string; available: { id: string; name: string }[] }
  models?: { id: string; name?: string; thinkingLevels?: string[] }[]
  currentModel?: string
  configOptions: unknown[]
}

interface ToolMeta {
  title?: string
  input?: unknown
  toolName?: string
  kind?: string
}
interface Turn {
  queue: AsyncQueue<AcpEvent>
  ac: AbortController
}

const asStatus = (s: unknown): "pending" | "in_progress" | "completed" | "failed" | undefined =>
  s === "pending" || s === "in_progress" || s === "completed" || s === "failed" ? s : undefined

function renderDiff(d: { path: string; oldText?: string | null; newText: string }): string {
  const lines: string[] = [`--- ${d.oldText == null ? "/dev/null" : d.path}`, `+++ ${d.path}`]
  if (d.oldText) for (const l of d.oldText.split("\n")) lines.push(`-${l}`)
  for (const l of d.newText.split("\n")) lines.push(`+${l}`)
  return lines.join("\n")
}

function extractContent(content: unknown): { text?: string; diff?: { path: string; oldText?: string | null; newText: string }[] } {
  if (!Array.isArray(content)) return {}
  const parts: string[] = []
  const diff: { path: string; oldText?: string | null; newText: string }[] = []
  for (const c of content) {
    if (!c || typeof c !== "object") continue
    if (c.type === "diff" && typeof c.path === "string") {
      const d = { path: c.path as string, oldText: c.oldText as string | null | undefined, newText: String(c.newText ?? "") }
      diff.push(d)
      parts.push(renderDiff(d))
    } else if (c.type === "content" && c.content?.type === "text" && typeof c.content.text === "string") {
      parts.push(c.content.text)
    }
  }
  return { text: parts.length ? parts.join("\n") : undefined, diff: diff.length ? diff : undefined }
}

function stringifyRaw(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === "string") return raw
  try {
    return JSON.stringify(raw)
  } catch {
    return undefined
  }
}

function parseSession(r: any, fallbackId?: string): SessionInfo {
  const configOptions: any[] = Array.isArray(r?.configOptions) ? r.configOptions : []
  const info: SessionInfo = { sessionId: r?.sessionId ?? fallbackId ?? "", configOptions }
  if (r?.modes?.currentModeId) {
    info.modes = {
      currentModeId: r.modes.currentModeId,
      available: (r.modes.availableModes ?? []).map((m: any) => ({ id: m.id, name: m.name })),
    }
  }
  const model = configOptions.find((o) => o?.id === "model")
  if (model) {
    info.currentModel = model.currentValue
    info.models = (model.options ?? []).map((o: any) => ({
      id: o.value,
      name: o.name,
      thinkingLevels: o._meta?.thinking_levels,
    }))
  }
  return info
}

/**
 * Typed client for `vibe-acp` (Agent Client Protocol, newline-delimited JSON-RPC over stdio).
 * Vibe stays the harness: it runs its own tools. We only stream events, forward permission
 * requests to a callback and manage sessions. No client fs/terminal capabilities, no MCP.
 *
 * `session/update` notifications for a session with no active {@link prompt} (e.g. the history
 * replay produced by `session/load`) are ignored.
 */
export class AcpProcess {
  initializeResult: unknown
  exited = false

  private rpc!: StdioRpc
  private child!: ChildProcessWithoutNullStreams
  private turns = new Map<string, Turn>()
  private tools = new Map<string, ToolMeta>()
  private closing = false
  private exitPromise!: Promise<void>
  private stderrTail = ""

  private constructor(private opts: AcpProcessOptions) {}

  private log(m: string) {
    this.opts.log?.(m)
  }

  static async start(o: AcpProcessOptions): Promise<AcpProcess> {
    const p = new AcpProcess(o)
    await p.boot()
    return p
  }

  private async boot() {
    const bin = `${this.opts.binDir.replace(/\/+$/, "")}/${this.opts.binName ?? "vibe-acp"}`
    this.child = spawn(bin, [], {
      cwd: this.opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.opts.env },
    })
    this.child.stderr.setEncoding("utf8")
    this.child.stderr.on("data", (c: string) => {
      this.stderrTail = (this.stderrTail + c).slice(-4000)
      this.log(`stderr: ${c.trimEnd()}`)
    })
    this.exitPromise = new Promise<void>((resolve) => {
      let done = false
      const fin = (why: string) => {
        if (done) return
        done = true
        this.exited = true
        const msg = this.closing
          ? "vibe-acp closed"
          : `vibe-acp ${why}${this.stderrTail ? `: ${this.stderrTail.trim().slice(-500)}` : ""}`
        this.rpc.fail(new Error(msg))
        for (const [sid, t] of this.turns) this.endTurn(sid, t, { type: "turn-end", stopReason: "error", message: msg })
        resolve()
      }
      this.child.on("error", (e) => fin(`failed to start: ${e.message}`))
      this.child.on("exit", (code, sig) => fin(`exited (${sig ?? code})`))
    })
    this.rpc = new StdioRpc(
      this.child,
      (m) => this.onNotification(m),
      (m) => void this.onServerRequest(m),
      (s) => this.log(s),
    )
    try {
      this.initializeResult = await this.rpc.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "opencode-mistral-vibe", version: "0.1.0" },
      })
    } catch (e) {
      await this.close()
      throw e
    }
  }

  // ---- sessions ----

  async newSession(p: { cwd: string }): Promise<SessionInfo> {
    return parseSession(await this.rpc.request("session/new", { cwd: p.cwd, mcpServers: [] }))
  }
  async resumeSession(p: { sessionId: string; cwd: string }): Promise<SessionInfo> {
    return parseSession(await this.rpc.request("session/resume", { sessionId: p.sessionId, cwd: p.cwd, mcpServers: [] }), p.sessionId)
  }
  /** Loads a session; the history replay notifications are dropped (no active prompt). */
  async loadSession(p: { sessionId: string; cwd: string }): Promise<SessionInfo> {
    return parseSession(await this.rpc.request("session/load", { sessionId: p.sessionId, cwd: p.cwd, mcpServers: [] }), p.sessionId)
  }
  async forkSession(p: { sessionId: string; cwd: string; messageId?: string }): Promise<SessionInfo> {
    const params: Record<string, unknown> = { sessionId: p.sessionId, cwd: p.cwd, mcpServers: [] }
    if (p.messageId) params.messageId = p.messageId
    return parseSession(await this.rpc.request("session/fork", params))
  }
  async setConfig(sessionId: string, configId: "model" | "thinking" | "mode" | "agent" | (string & {}), value: string): Promise<void> {
    await this.rpc.request("session/set_config_option", { sessionId, configId, value })
  }
  async closeSession(sessionId: string): Promise<void> {
    await this.rpc.request("session/close", { sessionId })
  }
  async deleteSession(sessionId: string): Promise<void> {
    await this.rpc.request("session/delete", { sessionId })
  }

  // ---- prompt ----

  /** Streams one turn. Ends after `turn-end`. Aborting `signal` sends `session/cancel`. */
  async *prompt(
    sessionId: string,
    content: { text: string; images?: { mediaType: string; data: string }[] },
    signal?: AbortSignal,
  ): AsyncIterable<AcpEvent> {
    if (this.turns.has(sessionId)) throw new Error(`session ${sessionId} already has an active prompt`)
    if (this.exited) {
      yield { type: "turn-end", stopReason: "error", message: "vibe-acp is not running" }
      return
    }
    if (signal?.aborted) {
      yield { type: "turn-end", stopReason: "cancelled" }
      return
    }
    const turn: Turn = { queue: new AsyncQueue<AcpEvent>(), ac: new AbortController() }
    this.turns.set(sessionId, turn)
    const onAbort = () => {
      this.rpc.notify("session/cancel", { sessionId })
      turn.ac.abort()
    }
    signal?.addEventListener("abort", onAbort, { once: true })

    const prompt: unknown[] = [{ type: "text", text: content.text }]
    for (const i of content.images ?? []) prompt.push({ type: "image", mimeType: i.mediaType, data: i.data })
    this.rpc
      .request("session/prompt", { sessionId, prompt })
      .then((r: any) => {
        const u = r?.usage
        this.endTurn(sessionId, turn, {
          type: "turn-end",
          stopReason: String(r?.stopReason ?? "end_turn"),
          usage: u
            ? { inputTokens: u.inputTokens, outputTokens: u.outputTokens, cachedReadTokens: u.cachedReadTokens }
            : undefined,
        })
      })
      .catch((e: Error) => this.endTurn(sessionId, turn, { type: "turn-end", stopReason: "error", message: e.message }))

    try {
      yield* turn.queue
    } finally {
      signal?.removeEventListener("abort", onAbort)
      if (this.turns.get(sessionId) === turn) {
        // consumer stopped early: cancel the turn on the agent side too
        this.turns.delete(sessionId)
        this.rpc.notify("session/cancel", { sessionId })
        turn.ac.abort()
      }
    }
  }

  private endTurn(sessionId: string, turn: Turn, ev: AcpEvent) {
    if (this.turns.get(sessionId) !== turn) return
    this.turns.delete(sessionId)
    turn.ac.abort()
    turn.queue.push(ev)
    turn.queue.end()
  }

  // ---- incoming ----

  private onNotification(m: RpcMessage) {
    if (m.method !== "session/update") return
    const sid: string | undefined = m.params?.sessionId
    const u = m.params?.update
    if (!sid || !u) return
    const turn = this.turns.get(sid)
    if (u.sessionUpdate === "tool_call") {
      this.tools.set(u.toolCallId, { title: u.title, input: u.rawInput, toolName: u._meta?.tool_name, kind: u.kind })
    }
    if (!turn) return // replay / out-of-turn update
    for (const e of this.mapUpdate(u)) turn.queue.push(e)
  }

  private mapUpdate(u: any): AcpEvent[] {
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const delta = u.content?.type === "text" ? u.content.text : undefined
        if (typeof delta !== "string" || !delta) return []
        const type = u.sessionUpdate === "agent_message_chunk" ? "text-delta" : "reasoning-delta"
        return [{ type, messageId: String(u.messageId ?? ""), delta }]
      }
      case "tool_call":
        return [
          {
            type: "tool-call",
            toolCallId: u.toolCallId,
            title: u.title ?? "",
            kind: u.kind,
            toolName: u._meta?.tool_name,
            input: u.rawInput,
            locations: Array.isArray(u.locations) ? u.locations : undefined,
          },
        ]
      case "tool_call_update": {
        const { text, diff } = extractContent(u.content)
        const ev: AcpEvent = {
          type: "tool-update",
          toolCallId: u.toolCallId,
          status: asStatus(u.status),
          title: u.title ?? undefined,
          output: text ?? stringifyRaw(u.rawOutput),
          rawOutput: u.rawOutput,
          diff,
        }
        return [ev]
      }
      case "plan":
        return [{ type: "plan", entries: Array.isArray(u.entries) ? u.entries : [] }]
      case "usage_update": {
        const meta = u._meta ?? {}
        return [
          {
            type: "usage",
            used: u.used,
            size: u.size,
            inputTokens: meta.promptTokens,
            outputTokens: meta.completionTokens,
            cachedReadTokens: meta.cachedTokens,
          },
        ]
      }
      case "session_info_update":
        return typeof u.title === "string" ? [{ type: "title", title: u.title }] : []
      default:
        return [] // available_commands_update, config_option_update, user_message_chunk, ...
    }
  }

  private async onServerRequest(m: RpcMessage) {
    const id = m.id as number | string
    if (m.method !== "session/request_permission") {
      this.rpc.reply(id, { error: { code: -32601, message: `method not supported: ${m.method}` } })
      return
    }
    const sessionId: string = m.params?.sessionId
    const toolCallId: string = m.params?.toolCall?.toolCallId
    const known = this.tools.get(toolCallId)
    const req: PermissionRequest = {
      sessionId,
      toolCallId,
      title: m.params?.toolCall?.title ?? known?.title,
      input: m.params?.toolCall?.rawInput ?? known?.input,
      toolName: known?.toolName,
      kind: m.params?.toolCall?.kind ?? known?.kind,
      options: m.params?.options ?? [],
    }
    const signal = this.turns.get(sessionId)?.ac.signal ?? new AbortController().signal
    let outcome: { outcome: string; optionId?: string } = { outcome: "cancelled" }
    try {
      const aborted = new Promise<"cancelled">((res) => signal.addEventListener("abort", () => res("cancelled"), { once: true }))
      const r = signal.aborted ? "cancelled" : await Promise.race([this.opts.onPermission(req, signal), aborted])
      if (r !== "cancelled" && !signal.aborted) outcome = { outcome: "selected", optionId: r.optionId }
    } catch (e) {
      this.log(`permission handler failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    this.rpc.reply(id, { result: { outcome } })
  }

  // ---- lifecycle ----

  async close(): Promise<void> {
    this.closing = true
    if (!this.exited) {
      try {
        this.child.stdin.end()
      } catch {}
      this.child.kill("SIGTERM")
      const t = setTimeout(() => this.child.kill("SIGKILL"), 3000)
      await this.exitPromise
      clearTimeout(t)
    }
  }
}
