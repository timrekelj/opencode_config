#!/usr/bin/env node
// Fake vibe-acp: replays the wire shapes seen in a real trace. Behaviour is selected by prompt text.
import { appendFileSync } from "node:fs"
import { createInterface } from "node:readline"

const LOG = process.env.FAKE_LOG
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
const upd = (sessionId, update) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } })
const ok = (id, result) => out({ jsonrpc: "2.0", id, result })
let n = 0
let nextReq = 100
const pendingReq = new Map()
const cancels = new Set()
const waiters = new Map()

const configOptions = [
  { id: "mode", currentValue: "accept-edits", options: [{ value: "ask", name: "Ask" }, { value: "accept-edits", name: "Accept Edits" }] },
  {
    id: "model",
    currentValue: "m-flash",
    options: [
      { value: "m-flash", name: "Flash", _meta: { thinking_levels: ["low", "high"] } },
      { value: "m-large", name: "Large", _meta: { thinking_levels: ["low"] } },
    ],
  },
  { id: "thinking", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
]
const modes = { currentModeId: "accept-edits", availableModes: [{ id: "ask", name: "Ask" }, { id: "accept-edits", name: "Accept Edits" }] }
const sessionResult = (sessionId) => ({ sessionId, modes, configOptions })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function prompt(id, p) {
  const sid = p.sessionId
  const text = p.prompt.map((x) => (x.type === "text" ? x.text : `[image ${x.mimeType}]`)).join(" ")
  upd(sid, { sessionUpdate: "available_commands_update", availableCommands: [] })
  upd(sid, { sessionUpdate: "session_info_update", title: "Fake title" })
  if (text.includes("hello")) {
    upd(sid, { sessionUpdate: "agent_thought_chunk", messageId: "r-1", content: { type: "text", text: "Think" } })
    upd(sid, { sessionUpdate: "agent_thought_chunk", messageId: "r-1", content: { type: "text", text: "ing" } })
    upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-1", content: { type: "text", text: "Hel" } })
    upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-1", content: { type: "text", text: "lo" } })
    upd(sid, { sessionUpdate: "plan", entries: [{ content: "step", status: "pending", priority: "high" }] })
    upd(sid, { sessionUpdate: "usage_update", used: 107, size: 400000, _meta: { promptTokens: 100, completionTokens: 7, cachedTokens: 3 } })
    return ok(id, { stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 7, totalTokens: 107, cachedReadTokens: 3 } })
  }
  if ((text.startsWith("tool") || text.includes("tool run"))) {
    const tc = "effect-1"
    upd(sid, {
      sessionUpdate: "tool_call", toolCallId: tc, title: "Writing hello.txt", kind: "edit", status: "in_progress",
      content: [{ type: "diff", path: "/w/hello.txt", newText: "hi" }], locations: [{ path: "/w/hello.txt" }],
      rawInput: { filePath: "/w/hello.txt", content: "hi" }, _meta: { tool_name: "write_file" },
    })
    const rid = nextReq++
    const outcome = await new Promise((resolve) => {
      pendingReq.set(rid, resolve)
      out({
        jsonrpc: "2.0", id: rid, method: "session/request_permission",
        params: {
          sessionId: sid, toolCall: { toolCallId: tc },
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject_once", name: "Deny", kind: "reject_once" },
          ],
        },
      })
    })
    if (outcome?.outcome === "selected" && outcome.optionId === "allow_once") {
      upd(sid, {
        sessionUpdate: "tool_call_update", toolCallId: tc, status: "completed",
        content: [{ type: "diff", path: "/w/hello.txt", newText: "hi" }, { type: "content", content: { type: "text", text: "Created hello.txt" } }],
        rawOutput: { fileExisted: false },
      })
      upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-2", content: { type: "text", text: "DONE" } })
    } else {
      upd(sid, { sessionUpdate: "tool_call_update", toolCallId: tc, status: "failed", rawOutput: "denied: " + JSON.stringify(outcome) })
    }
    return ok(id, { stopReason: "end_turn" })
  }
  if (text.startsWith("multi")) {
    const call = (toolCallId, tool, kind, title, rawInput, rawOutput, content) => {
      const base = { toolCallId, kind, rawInput, _meta: { tool_name: tool } }
      upd(sid, { sessionUpdate: "tool_call", title, status: "in_progress", ...base })
      upd(sid, { sessionUpdate: "tool_call", title, status: "in_progress", ...base }) // duplicate announcement
      upd(sid, { sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput, content: content ?? [] })
    }
    call("t-bash", "bash", "execute", "ls", { command: "ls", description: "List" }, { stdout: "a\n", stderr: "", output: "a\n" })
    call("t-read", "read_file", "read", "Reading", { filePath: "/w/a", offset: 1, limit: 5 }, { filePath: "/w/a", content: "file text" })
    call("t-edit", "edit", "edit", "Editing", { filePath: "/w/a", oldString: "x", newString: "y", replaceAll: false }, { file: "/w/a" }, [
      { type: "diff", path: "/w/a", oldText: "x", newText: "y" },
      { type: "content", content: { type: "text", text: "Edited" } },
    ])
    call("t-grep", "grep", "search", "Grep", { pattern: "foo", path: "." }, { matches: "a:1:foo", match_count: 1 }, [{ type: "content", content: { type: "text", text: "a:1:foo" } }])
    call("t-todo", "todo", "other", "Todo", { action: "write", todos: [{ id: "1", content: "do it", status: "in_progress", priority: "high" }] }, { todos: [] })
    call("t-other", "web_fetch", "fetch", "Fetch", { url: "http://x" }, { content: "page" })
    upd(sid, { sessionUpdate: "tool_call", toolCallId: "t-never", title: "x", kind: "other", rawInput: {}, _meta: { tool_name: "never_done" } })
    upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-5", content: { type: "text", text: "all done" } })
    return ok(id, { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } })
  }
  if (text.startsWith("slow")) {
    upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-3", content: { type: "text", text: "working" } })
    if (!cancels.has(sid)) await new Promise((r) => waiters.set(sid, r))
    cancels.delete(sid)
    return ok(id, { stopReason: "cancelled" })
  }
  if (text.startsWith("crash")) {
    upd(sid, { sessionUpdate: "agent_message_chunk", messageId: "a-4", content: { type: "text", text: "about to die" } })
    await sleep(20)
    process.stderr.write("boom\n")
    process.exit(3)
  }
  ok(id, { stopReason: "end_turn" })
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return
  if (LOG) appendFileSync(LOG, line + "\n")
  const m = JSON.parse(line)
  if (m.method === undefined) {
    const r = pendingReq.get(m.id)
    if (r) {
      pendingReq.delete(m.id)
      r(m.result?.outcome)
    }
    return
  }
  const { id, params: p } = m
  switch (m.method) {
    case "initialize":
      return ok(id, { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "fake", version: "0" } })
    case "session/new":
      return ok(id, sessionResult(`sess-${++n}`))
    case "session/resume":
      return ok(id, sessionResult(p.sessionId))
    case "session/load":
      upd(p.sessionId, { sessionUpdate: "user_message_chunk", messageId: "u-1", content: { type: "text", text: "old prompt" } })
      upd(p.sessionId, { sessionUpdate: "agent_message_chunk", messageId: "a-0", content: { type: "text", text: "old reply" } })
      return ok(id, sessionResult(p.sessionId))
    case "session/fork":
      return ok(id, sessionResult(`fork-${n++}-of-${p.sessionId}`))
    case "session/set_config_option":
    case "session/set_mode":
    case "session/close":
    case "session/delete":
      return ok(id, {})
    case "session/cancel":
      cancels.add(p.sessionId)
      waiters.get(p.sessionId)?.()
      return
    case "session/prompt":
      return void prompt(id, p)
    default:
      out({ jsonrpc: "2.0", id, error: { code: -32601, message: "nope" } })
  }
})
