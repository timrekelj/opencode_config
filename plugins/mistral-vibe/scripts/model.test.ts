import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LanguageModelV3Prompt, LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { closeAllProcesses, VibeLanguageModel, type VibeDeps } from "../src/model"

const fixture = join(import.meta.dir, "fixtures/fake-vibe-acp.mjs")
const work = mkdtempSync(join(tmpdir(), "model-test-"))
const bin = join(work, "fake-bin")
await Bun.$`mkdir -p ${bin}`
writeFileSync(join(bin, "vibe-acp"), `#!/bin/sh\nexec node ${fixture} "$@"\n`)
chmodSync(join(bin, "vibe-acp"), 0o755)

afterEach(() => closeAllProcesses())

function setup(extra: Partial<VibeDeps> = {}) {
  const log = join(work, `log-${Math.random().toString(36).slice(2)}.jsonl`)
  const store = new Map<string, any>()
  const asserts: any[] = []
  const deps: VibeDeps = {
    permission: { assert: async (i) => void asserts.push(i) },
    storage: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) },
    directory: work,
    ...extra,
  }
  const model = new VibeLanguageModel("m-flash", { binDir: bin, env: { FAKE_LOG: log } }, deps)
  const records = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }
  return { model, store, asserts, records, deps }
}

const user = (text: string): LanguageModelV3Prompt[number] => ({ role: "user", content: [{ type: "text", text }] })
const assistant = (text: string): LanguageModelV3Prompt[number] => ({ role: "assistant", content: [{ type: "text", text }] })

async function run(
  model: VibeLanguageModel,
  prompt: LanguageModelV3Prompt,
  o: { kind?: string; session?: string | null; po?: Record<string, unknown>; signal?: AbortSignal; onPart?: (p: LanguageModelV3StreamPart) => void } = {},
) {
  const headers: Record<string, string> = { "x-opencode-mistral-vibe-kind": o.kind ?? "primary" }
  if (o.session !== null) headers["x-opencode-session-id"] = o.session ?? "ses_1"
  const { stream } = await model.doStream({
    prompt,
    headers,
    providerOptions: o.po ? { "mistral-vibe": o.po as any } : undefined,
    abortSignal: o.signal,
  })
  const parts: LanguageModelV3StreamPart[] = []
  const reader = stream.getReader()
  for (;;) {
    const r = await reader.read()
    if (r.done) break
    parts.push(r.value)
    o.onPart?.(r.value)
  }
  return parts
}
const types = (parts: LanguageModelV3StreamPart[]) => parts.map((p) => p.type)
const sent = (records: any[], method: string) => records.filter((r) => r.method === method)
const promptTexts = (records: any[]) => sent(records, "session/prompt").map((r) => r.params.prompt[0].text)

test("streams reasoning then text keyed by message id, finish with usage", async () => {
  const { model } = setup()
  const parts = await run(model, [user("hello")])
  expect(types(parts)).toEqual([
    "stream-start", "response-metadata",
    "reasoning-start", "reasoning-delta", "reasoning-delta", "reasoning-end",
    "text-start", "text-delta", "text-delta", "text-end",
    "finish",
  ])
  expect((parts[2] as any).id).toBe("reasoning:r-1")
  expect((parts[6] as any).id).toBe("text:a-1")
  expect(parts.filter((p) => p.type === "text-delta").map((p: any) => p.delta).join("")).toBe("Hello")
  const fin = parts.at(-1) as any
  expect(fin.finishReason.unified).toBe("stop")
  expect(fin.usage).toEqual({
    inputTokens: { total: 100, noCache: 97, cacheRead: 3, cacheWrite: undefined },
    outputTokens: { total: 7, text: 7, reasoning: undefined },
  })
})

test("maps Vibe tools to OpenCode renderer names; one result per call; unfinished calls fail", async () => {
  const { model } = setup()
  const parts = await run(model, [user("multi")])
  const calls = parts.filter((p) => p.type === "tool-call") as any[]
  expect(calls.map((c) => [c.toolCallId, c.toolName, JSON.parse(c.input), c.providerExecuted])).toEqual([
    ["t-bash", "bash", { command: "ls", description: "List" }, true],
    ["t-read", "read", { filePath: "/w/a", offset: 1, limit: 5 }, true],
    ["t-edit", "edit", { filePath: "/w/a", oldString: "x", newString: "y", replaceAll: false }, true],
    ["t-grep", "grep", { pattern: "foo", path: "." }, true],
    ["t-todo", "todowrite", { todos: [{ content: "do it", status: "in_progress", priority: "high" }] }, true],
    ["t-other", "web_fetch", { url: "http://x" }, true],
    ["t-never", "never_done", {}, true],
  ])
  const results = parts.filter((p) => p.type === "tool-result") as any[]
  expect(results.map((r) => r.toolCallId)).toEqual(["t-bash", "t-read", "t-edit", "t-grep", "t-todo", "t-other", "t-never"])
  expect(results.map((r) => r.toolName)).toEqual(calls.map((c) => c.toolName))
  expect(results.every((r) => r.providerExecuted === true)).toBe(true)
  expect(results[0].result).toEqual({ type: "text", value: "a\n" })
  expect(results[1].result).toEqual({ type: "text", value: "file text" })
  expect(results[2].result.type).toBe("text")
  expect(results[2].result.value).toContain("-x")
  expect(results[2].result.value).toContain("+y")
  expect(results[2].result.value).toContain("Edited")
  expect(results[3].result).toEqual({ type: "text", value: "a:1:foo" })
  expect(results[6].isError).toBe(true)
  expect(results[6].result).toEqual({ type: "error", value: "Tool did not complete." })
  expect(results[0].isError).toBeUndefined()
  // every call precedes its result
  for (const c of calls) expect(parts.findIndex((p: any) => p.type === "tool-call" && p.toolCallId === c.toolCallId)).toBeLessThan(parts.findIndex((p: any) => p.type === "tool-result" && p.toolCallId === c.toolCallId))
  expect((parts.at(-1) as any).finishReason.unified).toBe("stop")
})

test("permission request -> permission.assert (edit action, absolute resource) -> allow_once", async () => {
  const { model, asserts, records } = setup()
  const parts = await run(model, [user("tool run")], { po: { opencodeAgent: "build" } })
  expect(asserts).toHaveLength(1)
  expect(asserts[0]).toMatchObject({ sessionID: "ses_1", agent: "build", action: "edit", resources: ["/w/hello.txt"] })
  expect(types(parts)).toContain("tool-result")
  expect(parts.filter((p) => p.type === "text-delta").map((p: any) => p.delta).join("")).toBe("DONE")
  expect(records().find((r) => r.result?.outcome)?.result.outcome).toEqual({ outcome: "selected", optionId: "allow_once" })
})

test("shell tool maps to action shell with the command as resource; read to read", async () => {
  const { permissionFor } = await import("../src/tools")
  expect(permissionFor({ toolName: "bash", input: { command: "git push origin" } }, "/w")).toEqual({ action: "shell", resources: ["git push origin"] })
  expect(permissionFor({ toolName: "read_file", input: { filePath: "a.txt" } }, "/w")).toEqual({ action: "read", resources: ["/w/a.txt"] })
  expect(permissionFor({ toolName: "edit", input: { filePath: "/x/y" } }, "/w")).toEqual({ action: "edit", resources: ["/x/y"] })
  expect(permissionFor({ toolName: "skill", input: {} }, "/w")).toEqual({ action: "mistral-vibe", resources: ["skill"] })
})

test("plain rejection -> reject_once and the turn is cancelled and marked interrupted", async () => {
  const { model, store, records } = setup({ permission: { assert: async () => { throw new Error("rejected") } } })
  const parts = await run(model, [user("tool run")])
  const reply = records().find((r) => r.result?.outcome)
  expect(reply.result.outcome).toEqual({ outcome: "selected", optionId: "reject_once" })
  expect(parts.find((p) => p.type === "text-delta")).toBeUndefined()
  expect(types(parts).at(-1)).toBe("finish")
  expect(store.get("sessions/ses_1").interrupted).toBe(true)
})

test("rejection with feedback (Tool.Error) -> reject_once, turn continues", async () => {
  const { model, store } = setup({
    permission: { assert: async () => { throw Object.assign(new Error("no"), { _tag: "Tool.Error" }) } },
  })
  const parts = await run(model, [user("tool run")])
  const res = parts.find((p) => p.type === "tool-result") as any
  expect(res.isError).toBe(true)
  expect(store.get("sessions/ses_1").interrupted).toBeUndefined()
  expect((parts.at(-1) as any).finishReason.unified).toBe("stop")
})

test("second turn continues the same Vibe session and sends only the new user message", async () => {
  const { model, store, records } = setup()
  await run(model, [user("hello")])
  expect(store.get("sessions/ses_1").vibeSessionId).toBe("sess-1")
  await run(model, [user("hello"), assistant("Hello"), user("and then?")])
  const r = records()
  expect(sent(r, "session/new")).toHaveLength(1)
  expect(sent(r, "session/resume")).toHaveLength(0)
  expect(promptTexts(r)).toEqual(["hello", "and then?"])
  expect(store.get("sessions/ses_1").history).toHaveLength(3)
  // plugin process restarted: session is resumed, not recreated
  await closeAllProcesses()
  await run(model, [user("hello"), assistant("Hello"), user("and then?"), assistant(""), user("third")])
  const r2 = records()
  expect(sent(r2, "session/resume")).toHaveLength(1)
  expect(sent(r2, "session/new")).toHaveLength(1)
  expect(promptTexts(r2).at(-1)).toContain("third")
})

test("changed history starts a new Vibe session with the whole conversation", async () => {
  const { model, store, records } = setup()
  await run(model, [user("hello")])
  await run(model, [user("hello world"), assistant("x"), user("hello again")], { po: { vibeInstructions: "Be brief" } })
  const r = records()
  expect(sent(r, "session/new")).toHaveLength(2)
  expect(store.get("sessions/ses_1").vibeSessionId).toBe("sess-2")
  const text = promptTexts(r).at(-1)
  expect(text).toContain("Be brief")
  expect(text).toContain("<conversation-checkpoint>")
  expect(text).toContain("hello world")
  expect(text).toContain("hello again")
})

test("model, thinking and mode (ask) are applied only when changed", async () => {
  const { model, records } = setup()
  const po = { thinking: "low" }
  await run(model, [user("hello")], { po })
  await run(model, [user("hello"), assistant("Hello"), user("hello")], { po })
  const cfg = sent(records(), "session/set_config_option").map((r) => [r.params.configId, r.params.value])
  expect(cfg).toEqual([["thinking", "low"], ["mode", "ask"]])
  const large = new VibeLanguageModel("m-large", (model as any).options, (model as any).deps)
  await run(large, [user("hello"), assistant("Hello"), user("hello"), assistant("Hello"), user("hello")], { po })
  expect(sent(records(), "session/set_config_option").map((r) => r.params.configId)).toEqual(["thinking", "mode", "model"])
})

test("abort cancels the Vibe turn and marks the record interrupted", async () => {
  const { model, store, records } = setup()
  const ac = new AbortController()
  const parts = await run(model, [user("slow")], { signal: ac.signal, onPart: (p) => p.type === "text-delta" && ac.abort() })
  expect(sent(records(), "session/cancel")).toHaveLength(1)
  expect(store.get("sessions/ses_1").interrupted).toBe(true)
  expect(types(parts).at(-1)).toBe("finish")
})

test("title/generate/compaction use an ephemeral Vibe session: no storage, tools suppressed, deleted afterwards", async () => {
  const { model, store, asserts, records } = setup()
  const sys: LanguageModelV3Prompt[number] = { role: "system", content: "Make a title" }
  const parts = await run(model, [sys, user("hello there")], { kind: "title" })
  expect(parts.filter((p) => p.type === "text-delta").map((p: any) => p.delta).join("")).toBe("Hello")
  expect(store.size).toBe(0)
  const r = records()
  expect(sent(r, "session/new")).toHaveLength(1)
  expect(sent(r, "session/delete")).toHaveLength(1)
  expect(promptTexts(r)[0]).toContain("Make a title")
  expect(promptTexts(r)[0]).toContain("hello there")
  expect(sent(r, "session/set_config_option").map((x) => x.params.value)).toContain("ask")
  // tool use in an ephemeral session: permission auto-rejected, no tool parts, assert never called
  const t = await run(model, [user("tool run")], { kind: "generate" })
  expect(t.some((p) => p.type === "tool-call")).toBe(false)
  expect(asserts).toHaveLength(0)
  expect(records().find((x) => x.result?.outcome)?.result.outcome.optionId).toBe("reject_once")
})

test("process crash surfaces an error part and finish error, marks interrupted", async () => {
  const { model, store } = setup()
  const parts = await run(model, [user("crash")])
  expect(types(parts)).toContain("error")
  expect((parts.at(-1) as any).finishReason.unified).toBe("error")
  expect(store.get("sessions/ses_1").interrupted).toBe(true)
})
