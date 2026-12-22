import { expect, test } from "bun:test"
import plugin from "../src/index"
import { instructionsText } from "../src/instructions"
import { registerSessionHooks } from "../src/hooks"

test("default export exists", () => {
  expect(plugin.id).toBe("mistral-vibe")
})

test("instructions skip date/environment and the agent prompt", () => {
  const text = instructionsText([
    { text: "agent" },
    { text: "x", metadata: { experimental: { instructions: [{ key: "core/date", text: "d" }, { key: "agents", text: "keep" }] } } },
    { text: "plain" },
  ])
  expect(text).toBe("keep\n\nplain")
})

test("session hooks set options, header and retry", async () => {
  const hooks: Record<string, any[]> = {}
  const ctx = {
    agent: { get: async () => ({ data: { system: "SYS" } }) },
    session: { hook: async (n: string, cb: any, o: any) => ((hooks[n] ??= []).push(cb), expect(o).toEqual({ providerID: "mistral-vibe" })) },
  }
  await registerSessionHooks(ctx)
  const input: any = { agent: "build", system: [{ text: "a" }, { text: "b" }], options: { maxTokens: 5 } }
  for (const cb of hooks.context!) await cb(input)
  expect(input.options["mistral-vibe"]).toEqual({ vibeAgent: "SYS", opencodeAgent: "build", vibeInstructions: "b" })
  expect(input.options.maxTokens).toBeUndefined()
  const req: any = { kind: "title", headers: {} }
  hooks["model.request"]![0](req)
  expect(req.headers["x-opencode-mistral-vibe-kind"]).toBe("title")
  const retry: any = {}
  hooks.retry![0](retry)
  expect(retry.decision).toEqual({ retry: false })
})
