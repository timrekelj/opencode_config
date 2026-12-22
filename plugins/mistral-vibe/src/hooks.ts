import { instructionsText } from "./instructions"
import { PROVIDER_ID } from "./catalog"

export const KIND_HEADER = "x-opencode-mistral-vibe-kind"
export const AGENT_KEY = "vibeAgent"
export const INSTRUCTIONS_KEY = "vibeInstructions"
export const OPENCODE_AGENT_KEY = "opencodeAgent"

/** Registers the session hooks scoped to the Mistral Vibe provider. */
export async function registerSessionHooks(ctx: any) {
  const scope = { providerID: PROVIDER_ID }
  for (const name of ["context", "generate", "compaction"] as const) {
    await ctx.session.hook(
      name,
      async (input: any) => {
        const agent = await ctx.agent.get({ agentID: input.agent })
        const options = (input.options[PROVIDER_ID] ??= {})
        options[AGENT_KEY] = agent?.data?.system ?? agent?.system ?? ""
        options[OPENCODE_AGENT_KEY] = String(input.agent ?? "")
        options[INSTRUCTIONS_KEY] = instructionsText(input.system)
      },
      scope,
    )
  }
  await ctx.session.hook("model.request", (input: any) => {
    input.headers[KIND_HEADER] = input.kind
  }, scope)
  // Claude deletes maxTokens when the model has no output limit; ours is always 0, so never send it.
  for (const name of ["context", "compaction"] as const) {
    await ctx.session.hook(name, (input: any) => void delete input.options.maxTokens, scope)
  }
  await ctx.session.hook("retry", (input: any) => {
    input.decision = { retry: false }
  }, scope)
}
