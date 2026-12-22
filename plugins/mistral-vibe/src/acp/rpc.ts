import type { ChildProcessWithoutNullStreams } from "node:child_process"

export interface RpcMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: any
  result?: any
  error?: { code?: string | number; message?: string; data?: unknown }
}

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: string | number | undefined,
    message: string,
  ) {
    super(`${method}: ${message}${code !== undefined ? ` (${code})` : ""}`)
  }
}

/** Newline-delimited JSON-RPC 2.0 client over a child's stdio. */
export class StdioRpc {
  private nextId = 0
  private pending = new Map<number, { method: string; resolve: (v: any) => void; reject: (e: Error) => void }>()
  private buf = ""
  private dead?: Error

  constructor(
    private child: ChildProcessWithoutNullStreams,
    private onNotification: (m: RpcMessage) => void,
    private onServerRequest: (m: RpcMessage) => void,
    private log: (s: string) => void,
  ) {
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (c: string) => this.feed(c))
    child.stdin.on("error", () => {})
  }

  private feed(chunk: string) {
    this.buf += chunk
    let i: number
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      let m: RpcMessage
      try {
        m = JSON.parse(line)
      } catch {
        this.log(`non-json stdout: ${line.slice(0, 200)}`)
        continue
      }
      if (m.method && m.id !== undefined) this.onServerRequest(m)
      else if (m.method) this.onNotification(m)
      else if (typeof m.id === "number") {
        const p = this.pending.get(m.id)
        if (!p) continue
        this.pending.delete(m.id)
        if (m.error) p.reject(new RpcError(p.method, m.error.code, m.error.message ?? "error"))
        else p.resolve(m.result)
      }
    }
  }

  private write(o: unknown) {
    if (this.dead) return
    try {
      this.child.stdin.write(JSON.stringify(o) + "\n")
    } catch {}
  }

  request<T = any>(method: string, params?: unknown): Promise<T> {
    if (this.dead) return Promise.reject(this.dead)
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject })
      this.write({ jsonrpc: "2.0", id, method, params })
    })
  }

  notify(method: string, params?: unknown) {
    this.write({ jsonrpc: "2.0", method, params })
  }

  reply(id: number | string, body: { result?: unknown; error?: unknown }) {
    this.write({ jsonrpc: "2.0", id, ...body })
  }

  /** Reject everything in flight; later requests fail immediately. */
  fail(err: Error) {
    this.dead = err
    for (const p of this.pending.values()) p.reject(err)
    this.pending.clear()
  }
}
