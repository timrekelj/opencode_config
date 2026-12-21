import type { LimitsResult } from "../src/types.ts"

/** What the loaders need from the host; built once from the window's services. */
export interface Api {
  /** GET a server path and return its JSON; throws with the server's message on failure. `server` is a `ServerInfo.key`; without one, the window's active server answers. */
  get(path: string, query?: Record<string, string | number | undefined>, server?: string): Promise<any>
  /** Calls a method of this plugin's server part, routed to `directory`'s location when given. Throws an error with `unavailable` set when the server has no such plugin. */
  rpc(method: string, input: object, directory?: string, server?: string): Promise<any>
  /** The directory of any recent session of the server: the RPC is answered per location. */
  anyDirectory(server?: string): Promise<string | undefined>
}

const RPC_ID = "limits"

/** A server that is up but does not run this plugin's server part (RpcError type `rpc.unavailable`). */
export const isUnavailable = (error: unknown) => (error as { unavailable?: boolean } | undefined)?.unavailable === true

/** Whether a failed RPC response says the plugin is not there; the error type may sit in the body or only in its text. */
function rpcUnavailable(res: ServerResponse): boolean {
  const body = res.json as { type?: unknown; data?: { type?: unknown }; error?: { type?: unknown } } | undefined
  const type = body?.type ?? body?.data?.type ?? body?.error?.type
  return type === "rpc.unavailable" || (typeof res.text === "string" && res.text.includes("rpc.unavailable"))
}

export function createApi(server: ServerService, sessions: SessionsService): Api {
  const fail = (res: ServerResponse, unavailable = false): never => {
    const body = res.json as { message?: unknown; data?: { message?: unknown } } | undefined
    const message =
      typeof body?.data?.message === "string"
        ? body.data.message
        : typeof body?.message === "string"
          ? body.message
          : res.error || res.text || `Request failed (${res.status})`
    throw Object.assign(new Error(message), unavailable ? { unavailable: true } : {})
  }
  const options = (directory?: string, key?: string): ServerRequestOptions | undefined =>
    directory || key ? { ...(directory ? { directory } : {}), ...(key ? { server: key } : {}) } : undefined
  return {
    async get(path, query, key) {
      const params = Object.entries(query ?? {})
        .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
        .map(([name, value]) => `${name}=${server.EncodeUri(String(value))}`)
      const res = await server.RequestAsync("GET", params.length ? `${path}?${params.join("&")}` : path, undefined, options(undefined, key))
      return res.ok ? res.json : fail(res)
    },
    async rpc(method, input, directory, key) {
      const res = await server.RpcAsync(RPC_ID, method, input, options(directory, key))
      if (!res.ok) return fail(res, rpcUnavailable(res))
      const json = res.json as any
      return json && typeof json === "object" && "output" in json ? json.output : json
    },
    async anyDirectory(key) {
      const known = (key ? sessions.List({ server: key }) : sessions.List())[0]?.directory
      if (known) return known
      try {
        const recent = await this.get("/api/session", { limit: 1, order: "desc" }, key)
        return recent?.data?.[0]?.location?.directory as string | undefined
      } catch {
        return undefined
      }
    },
  }
}

/** Subscription limits from the providers (Claude Code, Codex, OpenCode Go), not from local history. */
export async function loadLimits(api: Api, input: { refresh?: boolean; directory?: string }): Promise<LimitsResult> {
  const directory = input.directory ?? (await api.anyDirectory())
  return api.rpc("limits", { refresh: input.refresh === true }, directory)
}

/** Spends a banked Codex reset and returns the refreshed limits. It refreshes the Codex windows and cannot be undone. */
export async function redeemReset(
  api: Api,
  input: { provider: "codex"; creditId: string; directory?: string },
): Promise<LimitsResult> {
  const directory = input.directory ?? (await api.anyDirectory())
  return api.rpc("redeemReset", { provider: input.provider, creditId: input.creditId }, directory)
}
