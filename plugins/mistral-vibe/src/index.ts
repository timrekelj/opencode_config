import { Model, Plugin, Provider } from "@opencode/plugin"
import { loadCatalog, PACKAGE, PACKAGE_REF, PROVIDER_ID, PROVIDER_NAME, toModelInfo, type Catalog } from "./catalog"
import { registerSessionHooks } from "./hooks"
import { VibeLanguageModel, type VibeDeps } from "./model"
import { resolveBinDir, resolveVibeHome } from "./paths"
import { connectionStatus } from "./status"

const STORAGE_KEY = "models"
const METHOD_ID = "vibe-login"

export default Plugin.define({
  id: "mistral-vibe",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Record<string, unknown>
    const vibeHome = resolveVibeHome(options)
    const resolveInput = { binPath: options.binPath }
    const catalog: Catalog = loadCatalog(vibeHome)

    // Provider and models.
    await ctx.provider.transform((editor) => {
      editor.add({
        info: { id: Provider.ID.make(PROVIDER_ID), name: PROVIDER_NAME, activation: "auto", package: PACKAGE_REF },
        models: catalog.models.map((m) =>
          toModelInfo(Model.Info.default(Provider.ID.make(PROVIDER_ID), Model.ID.make(m.id)), m),
        ) as any,
      })
    })
    // Reload only when the catalog actually changed since the last run.
    const serialized = JSON.parse(JSON.stringify(catalog))
    const previous = await ctx.storage.get(STORAGE_KEY)
    if (JSON.stringify(previous) !== JSON.stringify(serialized)) {
      await ctx.storage.set(STORAGE_KEY, serialized)
      if (previous !== undefined) await ctx.provider.reload()
    }

    // The language model. Vibe runs its own tools; permission requests are routed to OpenCode.
    const deps: VibeDeps = {
      permission: ctx.permission,
      storage: ctx.storage,
      directory: ctx.location?.directory,
      sessionDirectory: async (sessionID) => {
        const r: any = await ctx.session.get({ sessionID })
        return (r?.data ?? r)?.directory
      },
    }
    await ctx.aisdk.hook(
      "sdk",
      (input) => {
        if (input.package !== PACKAGE && input.package !== PACKAGE_REF && !input.package.endsWith(PACKAGE)) return
        const binDir = resolveBinDir({ binPath: input.options.binPath ?? options.binPath })
        const opts = { ...input.options, binDir: binDir ?? "", vibeHome: resolveVibeHome(input.options) }
        input.sdk = { languageModel: (id: string) => new VibeLanguageModel(id, opts, deps) }
      },
      { providerID: PROVIDER_ID },
    )

    // Integration and connection status.
    await ctx.integration.transform((editor) => {
      editor.update(PROVIDER_ID, (i) => {
        i.name = PROVIDER_NAME
      })
      editor.method.update({ integrationID: PROVIDER_ID, method: { id: METHOD_ID, type: "external", label: PROVIDER_NAME } })
    })
    const refreshStatus = async () => {
      const connection = await ctx.integration.connection.active(PROVIDER_ID)
      if (!connection) return
      await ctx.integration.connection.status({
        integrationID: PROVIDER_ID,
        connection,
        status: connectionStatus({ ...resolveInput, vibeHome }),
      })
    }
    await refreshStatus()

    await registerSessionHooks(ctx)
  },
})
