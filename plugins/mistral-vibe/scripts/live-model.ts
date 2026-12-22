// Live check of VibeLanguageModel against the real vibe-acp (NOT run by `bun test`: no .test. suffix).
// Run: BUN_BE_BUN=1 /usr/lib/opencode/opencode run scripts/live-model.ts
import { mkdirSync, mkdtempSync, existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { LanguageModelV3Prompt, LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { closeAllProcesses, VibeLanguageModel } from "../src/model"

mkdirSync("/tmp/opencode", { recursive: true })
const cwd = mkdtempSync("/tmp/opencode/model-live-")
const store = new Map<string, any>()
const model = new VibeLanguageModel(
  "mistral-5-0-flash",
  { binDir: join(homedir(), ".local/bin") },
  {
    directory: cwd,
    storage: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) },
    permission: {
      assert: async (i) => {
        console.log("ASSERT", JSON.stringify(i))
      },
    },
  },
)

async function turn(prompt: LanguageModelV3Prompt) {
  const { stream } = await model.doStream({
    prompt,
    headers: { "x-opencode-mistral-vibe-kind": "primary", "x-opencode-session-id": "ses_live" },
    providerOptions: { "mistral-vibe": { thinking: "low", opencodeAgent: "build" } },
    abortSignal: AbortSignal.timeout(180_000),
  })
  const parts: LanguageModelV3StreamPart[] = []
  const r = stream.getReader()
  for (;;) {
    const x = await r.read()
    if (x.done) break
    parts.push(x.value)
    const p: any = x.value
    if (p.type === "text-delta" || p.type === "reasoning-delta") console.log(p.type, p.id, JSON.stringify(p.delta))
    else console.log(p.type, JSON.stringify(p).slice(0, 300))
  }
  return parts
}

function assistantMessage(parts: LanguageModelV3StreamPart[]): LanguageModelV3Prompt[number] {
  const content: any[] = []
  let text = ""
  for (const p of parts as any[]) {
    if (p.type === "text-delta") text += p.delta
    if (p.type === "tool-call") content.push({ type: "tool-call", toolCallId: p.toolCallId, toolName: p.toolName, input: JSON.parse(p.input), providerExecuted: true })
    if (p.type === "tool-result") content.push({ type: "tool-result", toolCallId: p.toolCallId, toolName: p.toolName, output: { type: "text", value: String(p.result) } })
  }
  if (text) content.push({ type: "text", text })
  return { role: "assistant", content }
}

try {
  const u1: LanguageModelV3Prompt[number] = { role: "user", content: [{ type: "text", text: "Create hello.txt containing 'hi' in the current directory, then reply DONE." }] }
  console.log("=== turn 1")
  const p1 = await turn([u1])
  const f = join(cwd, "hello.txt")
  console.log("file exists:", existsSync(f), existsSync(f) ? JSON.stringify(readFileSync(f, "utf8")) : "")
  console.log("record 1:", JSON.stringify(store.get("sessions/ses_live")))
  console.log("=== turn 2")
  const u2: LanguageModelV3Prompt[number] = { role: "user", content: [{ type: "text", text: "What file did you create? Answer in one sentence." }] }
  const p2 = await turn([u1, assistantMessage(p1), u2])
  console.log("record 2:", JSON.stringify(store.get("sessions/ses_live")))
  const s1 = store.get("sessions/ses_live")?.vibeSessionId
  console.log("same vibe session across turns:", s1 !== undefined, "turn2 mentions hello.txt:", p2.some((p: any) => p.type === "text-delta" && /hello\.txt/.test(p.delta)))
} finally {
  await closeAllProcesses()
}
