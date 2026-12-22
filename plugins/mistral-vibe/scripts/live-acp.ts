// Live check against the real vibe-acp (NOT run by `bun test`: no .test. suffix).
// Run: BUN_BE_BUN=1 /usr/lib/opencode/opencode run scripts/live-acp.ts
import { mkdirSync, mkdtempSync, existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { AcpProcess } from "../src/acp/client"

mkdirSync("/tmp/opencode", { recursive: true })
const cwd = mkdtempSync("/tmp/opencode/acp-live-")
const p = await AcpProcess.start({
  binDir: join(homedir(), ".local/bin"),
  log: (m) => console.log("[log]", m.slice(0, 200)),
  onPermission: async (req) => {
    console.log("PERMISSION", JSON.stringify({ title: req.title, input: req.input, options: req.options.map((o) => o.optionId) }))
    return { optionId: req.options.find((o) => o.kind === "allow_once")?.optionId ?? req.options[0]!.optionId }
  },
})
try {
  const s = await p.newSession({ cwd })
  console.log("session", s.sessionId, "model", s.currentModel)
  await p.setConfig(s.sessionId, "model", "mistral-5-0-flash")
  await p.setConfig(s.sessionId, "thinking", "low")
  await p.setConfig(s.sessionId, "mode", "ask") // force a permission request
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 120_000)
  for await (const e of p.prompt(s.sessionId, { text: "Create a file hello.txt containing 'hi' in the current directory, then reply DONE." }, ac.signal)) {
    if (e.type === "text-delta" || e.type === "reasoning-delta") console.log(e.type, JSON.stringify(e.delta))
    else console.log(e.type, JSON.stringify(e))
  }
  clearTimeout(t)
  const f = join(cwd, "hello.txt")
  console.log("file exists:", existsSync(f), existsSync(f) ? JSON.stringify(readFileSync(f, "utf8")) : "")
} finally {
  await p.close()
}
