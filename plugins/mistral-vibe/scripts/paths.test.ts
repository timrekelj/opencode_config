import { expect, test } from "bun:test"
import { resolveBinDir, resolveVibeHome } from "../src/paths"
import { connectionStatus, INSTALL_MESSAGE, SIGN_IN_MESSAGE } from "../src/status"

const has = (...dirs: string[]) => (p: string) => dirs.some((d) => p === `${d}/vibe-acp`)

test("binPath wins, as directory or as binary path", () => {
  const env = { PATH: "/usr/bin", VIBE_BIN_DIR: "/env" }
  const all = has("/custom", "/env", "/usr/bin", "/home/u/.local/bin")
  expect(resolveBinDir({ binPath: "/custom", env, home: "/home/u", isExecutable: all })).toBe("/custom")
  expect(resolveBinDir({ binPath: "/custom/vibe-acp", env, home: "/home/u", isExecutable: all })).toBe("/custom")
})

test("falls through VIBE_BIN_DIR, PATH, then ~/.local/bin", () => {
  const env = { PATH: "/a:/usr/bin", VIBE_BIN_DIR: "/env" }
  expect(resolveBinDir({ env, home: "/home/u", isExecutable: has("/env", "/usr/bin") })).toBe("/env")
  expect(resolveBinDir({ env, home: "/home/u", isExecutable: has("/usr/bin", "/home/u/.local/bin") })).toBe("/usr/bin")
  expect(resolveBinDir({ env, home: "/home/u", isExecutable: has("/home/u/.local/bin") })).toBe("/home/u/.local/bin")
  expect(resolveBinDir({ env, home: "/home/u", isExecutable: () => false })).toBeUndefined()
})

test("vibe home resolution", () => {
  expect(resolveVibeHome({ vibeHome: "/x" }, {}, "/h")).toBe("/x")
  expect(resolveVibeHome({}, { VIBE_HOME: "/v" }, "/h")).toBe("/v")
  expect(resolveVibeHome({}, {}, "/h")).toBe("/h/.vibe")
})

test("connection status", () => {
  const base = { env: { PATH: "" }, home: "/h", vibeHome: "/h/.vibe" }
  expect(connectionStatus({ ...base, isExecutable: () => false })?.message).toBe(INSTALL_MESSAGE)
  const installed = { ...base, isExecutable: has("/h/.local/bin") }
  expect(connectionStatus({ ...installed, exists: () => false })?.message).toBe(SIGN_IN_MESSAGE)
  expect(connectionStatus({ ...installed, exists: (p) => p.endsWith("whoami_cache.json") })).toBeUndefined()
})
