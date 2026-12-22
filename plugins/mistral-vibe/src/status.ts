import { existsSync } from "node:fs"
import { join } from "node:path"
import { resolveBinDir, type ResolveInput } from "./paths"

export interface NeedsAuth {
  status: "needs_auth"
  message: string
  url?: string
}

export const INSTALL_MESSAGE = "Mistral Vibe is not installed. Install with: uv tool install mistral-vibe"
export const SIGN_IN_MESSAGE = "Mistral Vibe is not signed in. Run `vibe` once and sign in, then reconnect."

export function signedIn(vibeHome: string, exists: (p: string) => boolean = existsSync) {
  return ["auth_mechanism.json", "whoami_cache.json"].some((f) => exists(join(vibeHome, f)))
}

/** Connection status without calling any model: needs_auth when the binaries are missing or nobody is signed in. */
export function connectionStatus(input: ResolveInput & { vibeHome: string; exists?: (p: string) => boolean }): NeedsAuth | undefined {
  if (!resolveBinDir(input)) return { status: "needs_auth", message: INSTALL_MESSAGE, url: "https://github.com/mistralai/mistral-vibe" }
  if (!signedIn(input.vibeHome, input.exists)) return { status: "needs_auth", message: SIGN_IN_MESSAGE }
  return undefined
}
