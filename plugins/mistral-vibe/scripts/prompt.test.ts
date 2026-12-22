import { describe, expect, test } from "bun:test"
import type { LanguageModelV3Prompt } from "@ai-sdk/provider"
import { checkpointPrompt, collectToolResults, flattenPrompt, systemText } from "../src/prompt.ts"

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }] })
const asst = (text: string) => ({ role: "assistant" as const, content: [{ type: "text" as const, text }] })
const toolMsg = (id: string, output: any, providerOptions?: any) => ({
  role: "tool" as const,
  content: [{ type: "tool-result" as const, toolCallId: id, toolName: "t", output, providerOptions }],
})

describe("systemText", () => {
  test("joins system messages", () => {
    expect(systemText([{ role: "system", content: "a" }, user("x"), { role: "system", content: "b" }])).toBe("a\n\nb")
  })
})

describe("flattenPrompt", () => {
  test("user-only prompt has no tags", () => {
    expect(flattenPrompt([{ role: "system", content: "s" }, user("a"), user("b")])).toEqual({ text: "a\nb", images: [] })
  })
  test("multi-role prompt is tagged with tool call/result JSON", () => {
    const prompt: LanguageModelV3Prompt = [
      user("hi"),
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "bash", input: { a: 1 } }] },
      toolMsg("1", { type: "text", value: "ok" }),
    ]
    const { text } = flattenPrompt(prompt)
    expect(text).toBe(
      [
        "<user>",
        "hi",
        "</user>",
        "<assistant>",
        '<tool-call>\n{"id":"1","name":"bash","input":{"a":1}}\n</tool-call>',
        "</assistant>",
        "<tool>",
        '<tool-result>\n{"id":"1","name":"t","output":{"type":"text","value":"ok"}}\n</tool-result>',
        "</tool>",
      ].join("\n"),
    )
  })
  test("images are extracted, unsupported files become notes, URLs left out", () => {
    const out = flattenPrompt([
      {
        role: "user",
        content: [
          { type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]), filename: "a.png" },
          { type: "file", mediaType: "application/zip", data: "AA", filename: "z.zip" },
          { type: "file", mediaType: "image/png", data: new URL("https://x.test/i.png") },
        ],
      },
    ])
    expect(out.images).toEqual([{ mediaType: "image/png", data: "AQID" }])
    expect(out.text).toContain("Attached image: a.png")
    expect(out.text).toContain("z.zip (application/zip) was left out")
    expect(out.text).toContain("https://x.test/i.png")
  })
  test("tool media user message is tagged as tool", () => {
    const { text } = flattenPrompt([
      asst("x"),
      { role: "user", content: [{ type: "text", text: "Attached media from tool result:" }, { type: "file", mediaType: "image/png", data: "AA" }] },
    ])
    expect(text).toContain("<tool>\nAttached media from tool result:\n</tool>")
  })
})

describe("checkpointPrompt", () => {
  const prompt: LanguageModelV3Prompt = [user("old"), asst("reply"), user("new1"), user("new2")]
  test("wraps unseen history and keeps trailing user messages", () => {
    const { text } = checkpointPrompt(prompt, 0)
    expect(text.startsWith("<conversation-checkpoint>\nThe following is conversation history from OpenCode")).toBe(true)
    expect(text).toContain("<user>\nold\n</user>\n<assistant>\nreply\n</assistant>\n</conversation-checkpoint>\nnew1\nnew2")
  })
  test("only user messages -> no checkpoint", () => {
    expect(checkpointPrompt([user("a"), user("b")], 0).text).toBe("a\nb")
  })
  test("respects fromIndex", () => {
    expect(checkpointPrompt(prompt, 2).text).toBe("new1\nnew2")
  })
  test("collects images from both parts", () => {
    const withImg: LanguageModelV3Prompt = [
      { role: "user", content: [{ type: "file", mediaType: "image/jpeg", data: "AA" }] },
      asst("r"),
      { role: "user", content: [{ type: "file", mediaType: "image/gif", data: "BB" }] },
    ]
    expect(checkpointPrompt(withImg, 0).images.map((i) => i.data)).toEqual(["AA", "BB"])
  })
})

describe("collectToolResults", () => {
  const get = (output: any, po?: any) => collectToolResults([toolMsg("c", output, po)]).get("c")!
  test("text", () => expect(get({ type: "text", value: "hi" })).toEqual({ output: "hi", isError: false, aborted: false }))
  test("json", () => expect(get({ type: "json", value: { a: 1 } }).output).toBe('{"a":1}'))
  test("error-text", () => expect(get({ type: "error-text", value: "bad" })).toEqual({ output: "bad", isError: true, aborted: false }))
  test("error-json", () => {
    const r = get({ type: "error-json", value: { e: 1 } })
    expect(r).toEqual({ output: '{"e":1}', isError: true, aborted: false })
  })
  test("execution-denied", () => {
    expect(get({ type: "execution-denied" })).toEqual({ output: "Tool execution was denied by the user.", isError: true, aborted: false })
    expect(get({ type: "execution-denied", reason: "no" }).output).toBe("no")
  })
  test("content: text and media placeholders", () => {
    const r = get({
      type: "content",
      value: [
        { type: "text", text: "see" },
        { type: "image-data", data: "AA", mediaType: "image/png" },
        { type: "image-url", url: "https://x.test/a.png" },
        { type: "file-data", data: "AA", mediaType: "application/pdf", filename: "a.pdf" },
      ],
    })
    expect(r.isError).toBe(false)
    const lines = r.output.split("\n")
    expect(lines[0]).toBe("see")
    expect(lines[1]).toContain("image/png")
    expect(lines[2]).toContain("https://x.test/a.png")
    expect(lines[3]).toContain("a.pdf (application/pdf)")
  })
  test("providerOptions flags", () => {
    const r = get({ type: "text", value: "x" }, { "mistral-vibe": { toolAborted: true, toolError: true } })
    expect(r).toEqual({ output: "x", isError: true, aborted: true })
  })
  test("attached media message adds note to last result", () => {
    const prompt: LanguageModelV3Prompt = [
      {
        role: "tool",
        content: [
          { type: "tool-result", toolCallId: "a", toolName: "t", output: { type: "text", value: "A" } },
          { type: "tool-result", toolCallId: "b", toolName: "t", output: { type: "text", value: "B" } },
        ],
      },
      { role: "user", content: [{ type: "text", text: "Attached media from tool result:" }, { type: "file", mediaType: "image/png", data: "AA" }] },
    ]
    const map = collectToolResults(prompt)
    expect(map.get("a")!.output).toBe("A")
    expect(map.get("b")!.output).toContain("B\n[Attachment image/png was omitted")
  })
})
