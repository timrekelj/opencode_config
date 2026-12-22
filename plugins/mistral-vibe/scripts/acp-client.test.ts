import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AcpProcess, type AcpEvent, type PermissionHandler, type PermissionRequest } from "../src/acp/client"

const fixture = join(import.meta.dir, "fixtures/fake-vibe-acp.mjs")
const work = mkdtempSync(join(tmpdir(), "acp-client-test-"))
const bin = join(work, "fake-bin")
await Bun.$`mkdir -p ${bin}`
writeFileSync(join(bin, "vibe-acp"), `#!/bin/sh\nexec node ${fixture} "$@"\n`)
chmodSync(join(bin, "vibe-acp"), 0o755)

const procs: AcpProcess[] = []
async function start(onPermission: PermissionHandler = async () => "cancelled") {
  const log = join(work, `log-${Math.random().toString(36).slice(2)}.jsonl`)
  const p = await AcpProcess.start({ binDir: bin, env: { FAKE_LOG: log }, onPermission })
  procs.push(p)
  return { p, log }
}
const records = (log: string) => readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l))
async function collect(it: AsyncIterable<AcpEvent>, on?: (e: AcpEvent) => void) {
  const out: AcpEvent[] = []
  for await (const e of it) {
    out.push(e)
    on?.(e)
  }
  return out
}
afterEach(async () => {
  while (procs.length) await procs.pop()!.close()
})

test("session/new parses modes, models, thinking levels; advertises no client capabilities", async () => {
  const { p, log } = await start()
  const s = await p.newSession({ cwd: work })
  expect(s.sessionId).toBe("sess-1")
  expect(s.modes).toEqual({ currentModeId: "accept-edits", available: [{ id: "ask", name: "Ask" }, { id: "accept-edits", name: "Accept Edits" }] })
  expect(s.currentModel).toBe("m-flash")
  expect(s.models).toEqual([
    { id: "m-flash", name: "Flash", thinkingLevels: ["low", "high"] },
    { id: "m-large", name: "Large", thinkingLevels: ["low"] },
  ])
  expect(s.configOptions).toHaveLength(3)
  await p.setConfig(s.sessionId, "model", "m-large")
  const r = records(log)
  expect(r[0].params.clientCapabilities).toEqual({ fs: { readTextFile: false, writeTextFile: false }, terminal: false })
  expect(r.find((x) => x.method === "session/new").params).toEqual({ cwd: work, mcpServers: [] })
  expect(r.find((x) => x.method === "session/set_config_option").params).toEqual({ sessionId: "sess-1", configId: "model", value: "m-large" })
})

test("streams text, reasoning, plan, usage, title and turn-end; sends images", async () => {
  const { p, log } = await start()
  const s = await p.newSession({ cwd: work })
  const ev = await collect(p.prompt(s.sessionId, { text: "hello", images: [{ mediaType: "image/png", data: "AAAA" }] }))
  expect(ev.filter((e) => e.type === "text-delta").map((e: any) => e.delta).join("")).toBe("Hello")
  expect(ev.filter((e) => e.type === "reasoning-delta").map((e: any) => e.delta).join("")).toBe("Thinking")
  expect(ev.find((e) => e.type === "title")).toEqual({ type: "title", title: "Fake title" })
  expect(ev.find((e) => e.type === "plan")).toEqual({ type: "plan", entries: [{ content: "step", status: "pending", priority: "high" }] })
  expect(ev.find((e) => e.type === "usage")).toEqual({ type: "usage", used: 107, size: 400000, inputTokens: 100, outputTokens: 7, cachedReadTokens: 3 })
  expect(ev.at(-1)).toEqual({ type: "turn-end", stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 7, cachedReadTokens: 3 } })
  expect(ev.filter((e) => e.type === "turn-end")).toHaveLength(1)
  const pr = records(log).find((x) => x.method === "session/prompt").params
  expect(pr.prompt).toEqual([{ type: "text", text: "hello" }, { type: "image", mimeType: "image/png", data: "AAAA" }])
})

test("tool call + update, permission allow round-trip with title/input lookup", async () => {
  const reqs: PermissionRequest[] = []
  const { p, log } = await start(async (req) => {
    reqs.push(req)
    return { optionId: "allow_once" }
  })
  const s = await p.newSession({ cwd: work })
  const ev = await collect(p.prompt(s.sessionId, { text: "tool please" }))
  expect(reqs).toHaveLength(1)
  expect(reqs[0]).toMatchObject({ sessionId: s.sessionId, toolCallId: "effect-1", title: "Writing hello.txt", input: { filePath: "/w/hello.txt", content: "hi" } })
  expect(reqs[0]!.options.map((o) => o.optionId)).toEqual(["allow_once", "reject_once"])
  const call = ev.find((e) => e.type === "tool-call")
  expect(call).toEqual({
    type: "tool-call", toolCallId: "effect-1", title: "Writing hello.txt", kind: "edit", toolName: "write_file",
    input: { filePath: "/w/hello.txt", content: "hi" }, locations: [{ path: "/w/hello.txt" }],
  })
  const upd = ev.find((e) => e.type === "tool-update") as Extract<AcpEvent, { type: "tool-update" }>
  expect(upd.status).toBe("completed")
  expect(upd.diff).toEqual([{ path: "/w/hello.txt", newText: "hi" }])
  expect(upd.output).toContain("+++ /w/hello.txt")
  expect(upd.output).toContain("+hi")
  expect(upd.output).toContain("Created hello.txt")
  expect(upd.rawOutput).toEqual({ fileExisted: false })
  expect(ev.filter((e) => e.type === "text-delta").map((e: any) => e.delta).join("")).toBe("DONE")
  expect(ev.at(-1)).toMatchObject({ type: "turn-end", stopReason: "end_turn" })
  const resp = records(log).find((x) => x.id === 100)
  expect(resp.result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } })
})

test("permission reject and cancelled outcomes", async () => {
  const { p, log } = await start(async () => ({ optionId: "reject_once" }))
  const s = await p.newSession({ cwd: work })
  const ev = await collect(p.prompt(s.sessionId, { text: "tool" }))
  expect((ev.find((e) => e.type === "tool-update") as any).status).toBe("failed")
  expect(records(log).find((x) => x.id === 100).result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } })

  const b = await start(async () => "cancelled")
  const s2 = await b.p.newSession({ cwd: work })
  await collect(b.p.prompt(s2.sessionId, { text: "tool" }))
  expect(records(b.log).find((x) => x.id === 100).result).toEqual({ outcome: { outcome: "cancelled" } })

  const c = await start(async () => {
    throw new Error("handler broke")
  })
  const s3 = await c.p.newSession({ cwd: work })
  await collect(c.p.prompt(s3.sessionId, { text: "tool" }))
  expect(records(c.log).find((x) => x.id === 100).result).toEqual({ outcome: { outcome: "cancelled" } })
})

test("abort sends session/cancel and turn ends cancelled; abort signals pending permission", async () => {
  const { p, log } = await start()
  const s = await p.newSession({ cwd: work })
  const ac = new AbortController()
  const ev = await collect(p.prompt(s.sessionId, { text: "slow" }, ac.signal), (e) => {
    if (e.type === "text-delta") ac.abort()
  })
  expect(ev.at(-1)).toMatchObject({ type: "turn-end", stopReason: "cancelled" })
  expect(records(log).some((x) => x.method === "session/cancel" && x.params.sessionId === s.sessionId)).toBe(true)

  // pre-aborted: no request is sent
  const pre = new AbortController()
  pre.abort()
  expect(await collect(p.prompt(s.sessionId, { text: "hello" }, pre.signal))).toEqual([{ type: "turn-end", stopReason: "cancelled" }])

  // abort while the permission handler is pending
  let seen: AbortSignal | undefined
  const b = await start((_req, signal) => {
    seen = signal
    return new Promise(() => {})
  })
  const s2 = await b.p.newSession({ cwd: work })
  const ac2 = new AbortController()
  const evs = await collect(b.p.prompt(s2.sessionId, { text: "tool" }, ac2.signal), (e) => {
    if (e.type === "tool-call") setTimeout(() => ac2.abort(), 100)
  })
  expect(seen?.aborted).toBe(true)
  expect(evs.at(-1)).toMatchObject({ type: "turn-end" })
})

test("child crash mid-turn yields turn-end error; later prompts fail cleanly", async () => {
  const { p } = await start()
  const s = await p.newSession({ cwd: work })
  const ev = await collect(p.prompt(s.sessionId, { text: "crash" }))
  expect(ev.some((e) => e.type === "text-delta")).toBe(true)
  const end = ev.at(-1) as Extract<AcpEvent, { type: "turn-end" }>
  expect(end.stopReason).toBe("error")
  expect(end.message).toContain("exited")
  expect(end.message).toContain("boom")
  expect(p.exited).toBe(true)
  const again = await collect(p.prompt(s.sessionId, { text: "hello" }))
  expect(again).toHaveLength(1)
  expect(again[0]).toMatchObject({ type: "turn-end", stopReason: "error" })
  await expect(p.newSession({ cwd: work })).rejects.toThrow()
})

test("resume, load (replay ignored), fork, close/delete", async () => {
  const { p, log } = await start()
  const r = await p.resumeSession({ sessionId: "old-1", cwd: work })
  expect(r.sessionId).toBe("old-1")
  const l = await p.loadSession({ sessionId: "old-2", cwd: work })
  expect(l.sessionId).toBe("old-2")
  // replayed chunks must not leak into the next turn
  const ev = await collect(p.prompt("old-2", { text: "hello" }))
  expect(ev.filter((e) => e.type === "text-delta").map((e: any) => e.delta).join("")).toBe("Hello")
  const f = await p.forkSession({ sessionId: "old-1", cwd: work, messageId: "msg-9" })
  expect(f.sessionId).toContain("of-old-1")
  await p.closeSession("old-1")
  await p.deleteSession("old-1")
  const rec = records(log)
  expect(rec.find((x) => x.method === "session/fork").params).toEqual({ sessionId: "old-1", cwd: work, mcpServers: [], messageId: "msg-9" })
  expect(rec.find((x) => x.method === "session/resume").params.sessionId).toBe("old-1")
  expect(rec.find((x) => x.method === "session/close").params).toEqual({ sessionId: "old-1" })
  expect(rec.find((x) => x.method === "session/delete").params).toEqual({ sessionId: "old-1" })
})
