import { Plugin } from "@opencode/plugin"
import { defaultDatabasePath, Limits, openDatabase, type Database } from "./limits"
import { Limits as LimitsRpc } from "./rpc"

export default Plugin.define({
  id: "limits",
  async setup(ctx) {
    const path = typeof ctx.options.database === "string" ? ctx.options.database : defaultDatabasePath(ctx.app.channel)

    // Opens OpenCode's database on demand so the credential table can be read for the OpenCode Go token.
    const read = async <T>(fn: (db: Database) => T): Promise<T> => {
      const db = await openDatabase(path)
      try {
        return fn(db)
      } finally {
        db.close()
      }
    }
    const limits = new Limits(read)

    const handle =
      <I>(fn: (input: I, signal: AbortSignal) => Promise<unknown>) =>
      async (input: unknown, context: { signal: AbortSignal; error: (...args: any[]) => any }) => {
        try {
          // RPC outputs must be plain JSON: drop `undefined` fields.
          return JSON.parse(JSON.stringify((await fn(input as I, context.signal)) ?? null))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return context.error("failed", message, { message })
        }
      }

    await ctx.rpc.register(LimitsRpc, {
      limits: handle<{ refresh?: boolean }>((i, signal) => limits.limits(i?.refresh === true, signal)),
      redeemReset: handle<{ provider?: string; creditId?: string }>((i, signal) =>
        limits.redeemReset(String(i?.provider), String(i?.creditId ?? ""), signal),
      ),
    })
  },
})
