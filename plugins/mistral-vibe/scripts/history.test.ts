import { describe, expect, test } from "bun:test"
import type { LanguageModelV3Prompt } from "@ai-sdk/provider"
import { classify, forkPoint, groupPrompt, hashJson, rebuildHistory, type SessionRecord } from "../src/history.ts"

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] })
const asst = (text: string) => ({ role: "assistant" as const, content: [{ type: "text" as const, text }] })
const call = (id: string) => ({
  role: "assistant" as const,
  content: [{ type: "tool-call" as const, toolCallId: id, toolName: "bash", input: { cmd: "ls" } }],
})
const result = (id: string) => ({
  role: "tool" as const,
  content: [{ type: "tool-result" as const, toolCallId: id, toolName: "bash", output: { type: "text" as const, value: "ok" } }],
})
const record = (prompt: LanguageModelV3Prompt, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  vibeSessionId: "00000000-0000-0000-0000-000000000000",
  history: rebuildHistory(prompt),
  ...extra,
})

describe("hashJson", () => {
  test("is key-order independent and ignores undefined", () => {
    expect(hashJson({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(hashJson({ b: [1, { d: 3, c: 2 }], a: 1, z: undefined }))
    expect(hashJson({ a: 1 })).not.toBe(hashJson({ a: 2 }))
  })
})

describe("groupPrompt", () => {
  test("skips system, merges consecutive user messages", () => {
    const entries = groupPrompt([{ role: "system", content: "s" }, user("a"), user("b"), asst("c")])
    expect(entries.map((e) => [e.role, e.start, e.end])).toEqual([
      ["user", 1, 3],
      ["assistant", 3, 4],
    ])
  })
  test("ignores reasoning and merges adjacent text parts", () => {
    const a = groupPrompt([
      { role: "assistant", content: [{ type: "reasoning", text: "hm" }, { type: "text", text: "x" }, { type: "text", text: "y" }] },
    ])
    const b = groupPrompt([asst("xy")])
    expect(a[0].hash).toBe(b[0].hash)
  })
  test("tool message absorbs attached media user message", () => {
    const entries = groupPrompt([
      user("go"),
      call("1"),
      result("1"),
      {
        role: "user",
        content: [
          { type: "text", text: "Attached media from tool result:" },
          { type: "file", mediaType: "image/png", data: "AAAA" },
        ],
      },
      user("next"),
    ])
    expect(entries.map((e) => [e.role, e.start, e.end])).toEqual([
      ["user", 0, 1],
      ["assistant", 1, 2],
      ["tool", 2, 4],
      ["user", 4, 5],
    ])
  })
  test("empty-after-normalization messages are skipped", () => {
    expect(groupPrompt([{ role: "assistant", content: [{ type: "reasoning", text: "x" }] }])).toEqual([])
  })
})

describe("classify", () => {
  const base: LanguageModelV3Prompt = [user("hi"), asst("hello")]
  test("fresh with no record", () => {
    expect(classify(undefined, base)).toEqual({ kind: "fresh", from: 0 })
  })
  test("fresh when first entry differs", () => {
    expect(classify(record(base), [user("other"), asst("hello")])).toEqual({ kind: "fresh", from: 0 })
  })
  test("continue with new user message", () => {
    expect(classify(record(base), [...base, user("more")])).toEqual({ kind: "continue", from: 2 })
  })
  test("catch-up when unseen assistant/tool entries exist", () => {
    expect(classify(record([user("hi")]), [user("hi"), asst("hello"), user("more")])).toEqual({ kind: "catch-up", from: 1 })
  })
  test("changed when history diverges after a match", () => {
    expect(classify(record(base), [user("hi"), asst("different"), user("x")])).toEqual({ kind: "changed", from: 0 })
  })
  test("changed when prompt is shorter than history", () => {
    expect(classify(record(base), [user("hi")])).toEqual({ kind: "changed", from: 0 })
  })
  test("interrupted: skips text-only assistant partial", () => {
    const rec = record([user("hi")], { interrupted: true })
    expect(classify(rec, [user("hi"), asst("partial"), user("again")])).toEqual({ kind: "continue", from: 2 })
  })
  test("interrupted: does not skip assistant with tool calls", () => {
    const rec = record([user("hi")], { interrupted: true })
    const out = classify(rec, [user("hi"), call("1"), result("1"), user("again")])
    expect(out.kind).toBe("catch-up")
    expect(out.from).toBe(1)
  })
  test("interrupted tail: nothing new after partial -> changed", () => {
    const rec = record([user("hi")], { interrupted: true })
    expect(classify(rec, [user("hi"), asst("partial")])).toEqual({ kind: "changed", from: 0 })
    expect(classify(rec, [user("hi")])).toEqual({ kind: "changed", from: 0 })
  })
  test("interrupted: new user message after recorded user entry stays separate", () => {
    const rec = record([user("hi")], { interrupted: true })
    const out = classify(rec, [user("hi"), user("also")])
    expect(out).toEqual({ kind: "continue", from: 1 })
  })
})

describe("forkPoint", () => {
  test("picks last entry with id and no open tool calls", () => {
    const prompt: LanguageModelV3Prompt = [user("a"), call("1"), result("1"), asst("done"), user("b")]
    const history = rebuildHistory(prompt).map((h, i) => ({ ...h, vibeMessageId: `m${i}` }))
    const rec: SessionRecord = { vibeSessionId: "s", history }
    const fork = forkPoint(rec, prompt)
    expect(fork?.vibeMessageId).toBe("m3")
    expect(fork?.start).toBe(4)
    expect(fork?.history.length).toBe(4)
  })
  test("open tool call blocks fork; missing ids skipped", () => {
    const prompt: LanguageModelV3Prompt = [user("a"), call("1"), result("1"), user("b")]
    const history = rebuildHistory(prompt)
    history[0].vibeMessageId = "m0"
    history[1].vibeMessageId = "m1" // assistant with open call
    expect(forkPoint({ vibeSessionId: "s", history }, prompt)?.vibeMessageId).toBe("m0")
  })
  test("undefined without matching history", () => {
    expect(forkPoint(undefined, [user("a"), asst("b")])).toBeUndefined()
  })
})

describe("rebuildHistory", () => {
  test("carries ids, tool ids, user id and appends reply", () => {
    const prompt: LanguageModelV3Prompt = [user("a"), call("1"), result("1"), user("b")]
    const previous: SessionRecord = {
      vibeSessionId: "s",
      history: rebuildHistory(prompt.slice(0, 1)).map((h) => ({ ...h, vibeMessageId: "u0" })),
    }
    const out = rebuildHistory(prompt, {
      previous,
      toolMessages: new Map([["1", "t1"]]),
      userId: "u3",
      reply: [{ type: "text", text: "answer" }],
      messageId: "a4",
    })
    expect(out.map((h) => h.vibeMessageId)).toEqual(["u0", undefined, "t1", "u3", "a4"])
    expect(out[4].hash).toBe(groupPrompt([asst("answer")])[0].hash)
  })
  test("no reply -> no extra entry", () => {
    expect(rebuildHistory([user("a")], { reply: [] }).length).toBe(1)
  })
})
