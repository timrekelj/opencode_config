import type { BranchInfo, Graph, GraphScope, RepoStatus } from "../src/types"

/** The RPC id the server part registers (see `src/rpc.ts`). */
const RPC = "github.git"

/** A failed RPC call, shaped like the errors `describeError` classifies. */
export interface GitError {
  type?: string
  message: string
  data?: { message?: string }
}

export interface GitApi {
  repo(dir: string): Promise<RepoStatus>
  branches(dir: string): Promise<BranchInfo[]>
  graph(dir: string, scope: GraphScope, limit: number): Promise<Graph>
  show(dir: string, hash: string): Promise<string>
  checkout(dir: string, ref: string): Promise<string>
  create(dir: string, name: string, start: string): Promise<string>
  rename(dir: string, name: string, from?: string): Promise<string>
  delete(dir: string, name: string, force: boolean): Promise<string>
  merge(dir: string, branch: string): Promise<string>
  fetch(dir: string): Promise<string>
  pull(dir: string): Promise<string>
  push(dir: string): Promise<string>
}

/** Turns a failed `ServerResponse` into a `GitError`, keeping the server's error `type` when it sent one. */
function toError(res: ServerResponse): GitError {
  const body = (res.json ?? undefined) as { type?: unknown; message?: unknown; data?: { message?: unknown } } | undefined
  const type =
    typeof body?.type === "string" ? body.type : res.status === 404 || res.status === 0 ? "rpc.unavailable" : undefined
  const message =
    (typeof body?.data?.message === "string" && body.data.message) ||
    (typeof body?.message === "string" && body.message) ||
    res.error ||
    res.text ||
    `RPC failed (${res.status})`
  return { type, message, data: { message } }
}

/** One RPC caller per window. Every call is scoped to the session's directory. */
export function makeGitApi(Server: ServerService): GitApi {
  const call = async <T>(method: string, directory: string, input: object = {}): Promise<T> => {
    let res: ServerResponse
    try {
      res = await Server.RpcAsync(RPC, method, { directory, ...input }, { directory })
    } catch (error) {
      throw { type: "rpc.unavailable", message: error instanceof Error ? error.message : String(error) } as GitError
    }
    if (!res.ok) throw toError(res)
    const json = res.json as any
    return (json && typeof json === "object" && "output" in json ? json.output : json) as T
  }

  return {
    repo: (dir) => call("repo", dir),
    branches: (dir) => call("branches", dir),
    graph: (dir, scope, limit) => call("graph", dir, { scope, limit }),
    show: (dir, hash) => call("show", dir, { hash }),
    checkout: (dir, ref) => call("checkout", dir, { ref }),
    create: (dir, name, start) => call("create", dir, { name, start }),
    rename: (dir, name, from) => call("rename", dir, { name, from }),
    delete: (dir, name, force) => call("delete", dir, { name, force }),
    merge: (dir, branch) => call("merge", dir, { branch }),
    fetch: (dir) => call("fetch", dir),
    pull: (dir) => call("pull", dir),
    push: (dir) => call("push", dir),
  }
}
