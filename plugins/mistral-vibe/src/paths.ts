import { accessSync, constants } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join } from "node:path"

export const VIBE_BINARIES = ["vibe", "vibe-acp"] as const
export const ACP_BINARY = "vibe-acp"

export interface ResolveInput {
  /** `options.binPath`: a directory containing the binaries, or a path to one of them. */
  binPath?: unknown
  env?: Record<string, string | undefined>
  home?: string
  /** Test hook: decides whether a path is an executable file. */
  isExecutable?: (path: string) => boolean
}

function defaultIsExecutable(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Directories searched for the Vibe binaries, in priority order: binPath, VIBE_BIN_DIR, PATH, ~/.local/bin. */
export function candidateDirs(input: ResolveInput = {}): string[] {
  const env = input.env ?? process.env
  const home = input.home ?? homedir()
  const dirs: string[] = []
  if (typeof input.binPath === "string" && input.binPath !== "") {
    const p = input.binPath.startsWith("~/") ? join(home, input.binPath.slice(2)) : input.binPath
    dirs.push(p, dirname(p))
  }
  if (env.VIBE_BIN_DIR) dirs.push(env.VIBE_BIN_DIR)
  for (const d of (env.PATH ?? "").split(delimiter)) if (d) dirs.push(d)
  dirs.push(join(home, ".local", "bin"))
  return [...new Set(dirs)]
}

/** The first directory that holds `vibe-acp`, or undefined when Vibe is not installed. */
export function resolveBinDir(input: ResolveInput = {}): string | undefined {
  const isExecutable = input.isExecutable ?? defaultIsExecutable
  return candidateDirs(input).find((dir) => isExecutable(join(dir, ACP_BINARY)))
}

export function resolveVibeHome(options: { vibeHome?: unknown } = {}, env: Record<string, string | undefined> = process.env, home = homedir()) {
  if (typeof options.vibeHome === "string" && options.vibeHome !== "") return options.vibeHome
  return env.VIBE_HOME || join(home, ".vibe")
}
