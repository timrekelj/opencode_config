import ui from "@opencode/ui"
import type { LimitProvider, LimitReset, LimitsResult } from "../src/types.ts"
import { loadLimits, redeemReset } from "./api.ts"
import { bar, box, empty, ensure, failure, loader, message, MUTED, none, reload, section, STRONG, type Env, type Target } from "./common.ts"
import { ago, percent, until } from "./format.ts"
import { dateLong, dateTime } from "./fmt.ts"

const MANAGE_LABELS: Record<LimitProvider["id"], string> = {
  claude: "Manage on claude.ai",
  codex: "Manage on ChatGPT",
  opencode: "Open Console",
}

/** The Limits tab. One instance per host surface (panel, settings page) so each keeps its own load. */
export function createLimitsView(env: Env) {
  const limits = loader<LimitsResult>()
  /** Set by the refresh button and taken by the next load, so only that load bypasses the cache. */
  let force = false
  /** The result a redeem returned; it shows until the next load. */
  let redeemed: LimitsResult | undefined
  let busy = false

  const retry = () => {
    reload(limits)
    env.changed.Fire()
  }
  const refresh = () => {
    force = true
    redeemed = undefined
    retry()
  }

  async function redeem(target: Target, provider: LimitProvider, reset: LimitReset) {
    if (busy) return
    const ok = await env.dialog.ConfirmAsync({
      title: `Use this ${provider.label} reset now?`,
      body: "It refreshes your 5-hour and weekly Codex limits and can't be undone.",
      confirmLabel: "Use reset",
      destructive: true,
    })
    if (!ok) return
    busy = true
    env.changed.Fire()
    try {
      redeemed = await redeemReset(env.api, { provider: "codex", creditId: reset.id, directory: target.directory })
      env.toast.Show({ title: "Codex reset used", description: "Your 5-hour and weekly limits were refreshed.", variant: "success" })
    } catch (error) {
      env.toast.Show({ title: "Could not use the reset", description: message(error), variant: "error" })
    } finally {
      busy = false
      env.changed.Fire()
    }
  }

  function providerCard(target: Target, provider: LimitProvider): UiNode {
    const resets = provider.resets ?? []
    const head: UiNode[] = [ui.text(provider.label, { ...STRONG, noWrap: true })]
    if (provider.account) head.push(ui.badge({ text: provider.account }))
    if (resets.length === 0 && provider.resetCredits) {
      head.push(
        ui.badge({
          text: `${provider.resetCredits} reset ${provider.resetCredits === 1 ? "credit" : "credits"}`,
          help: "Banked rate-limit reset credits reported by Codex",
        }),
      )
    }
    head.push(ui.spacer({}))
    if (provider.manageUrl) {
      const url = provider.manageUrl
      head.push(
        ui.button({
          text: MANAGE_LABELS[provider.id],
          size: "small",
          variant: "ghost",
          onPress: () => env.system.OpenExternal(url),
        }),
      )
    }

    const body: UiNode[] = []
    if (provider.error || provider.windows.length === 0) {
      body.push(none(provider.error ?? "No limit windows reported. API-key and proxy accounts usually have none."))
    } else {
      for (const window of provider.windows) {
        const used = window.usedPercent
        const ink = used >= 90 ? "status-danger" : used >= 70 ? "status-warning" : "text-base"
        const left = percent(1 - used / 100)
        body.push(
          ui.col({ w: "full", gap: 4 }, [
            ui.row({ w: "full", gap: 8 }, [
              ui.text(window.label, { size: 13, truncate: true, grow: 1, shrink: true, minW: 0 }),
              ui.text(`${Math.round(used)}% used`, { size: 13, color: ink, noWrap: true }),
            ]),
            bar(Math.min(100, used), used >= 90 ? "status-danger" : used >= 70 ? "status-warning" : "accent"),
            ui.text(
              window.resetsAt
                ? `${left} left · resets ${until(window.resetsAt)} (${dateTime(new Date(window.resetsAt))})`
                : `${left} left`,
              { ...MUTED, w: "full", wrap: true },
            ),
          ]),
        )
      }
    }

    if (resets.length > 0) {
      body.push(ui.divider({}))
      body.push(ui.text("Banked resets", MUTED))
      for (const reset of resets) {
        const canUse = reset.status === "available" && provider.id === "codex"
        body.push(
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
              ui.text(reset.title ?? "Limit reset", { size: 13, truncate: true }),
              ui.text(
                `${reset.status !== "available" ? `${reset.status} · ` : ""}${
                  reset.expiresAt
                    ? `expires ${until(reset.expiresAt)} (${dateLong(new Date(reset.expiresAt))})`
                    : "no expiry reported"
                }`,
                { ...MUTED, w: "full", wrap: true },
              ),
            ]),
            ...(canUse
              ? [
                  ui.button({
                    text: "Use reset",
                    size: "small",
                    variant: "neutral",
                    disabled: busy,
                    onPress: () => {
                      task.spawn(() => redeem(target, provider, reset))
                    },
                  }),
                ]
              : []),
          ]),
        )
      }
    }
    return box([ui.row({ w: "full", gap: 8, align: "center", wrap: true }, head), ...body], { key: `provider-${provider.id}` })
  }

  return {
    render(view: View, target: Target): UiNode {
      ensure(limits, JSON.stringify({ d: target.directory }), env, () => {
        const refreshing = force
        force = false
        return loadLimits(env.api, { directory: target.directory, refresh: refreshing })
      })
      const data = redeemed ?? limits.data
      if (limits.error && !data) return failure(view, limits.error, retry)
      if (!data) return empty([ui.loader({})])
      return ui.col({ w: "full", gap: 12 }, [
        ...(limits.error ? [failure(view, limits.error, retry)] : []),
        section(
          "Subscription limits",
          `checked ${ago(data.checkedAt)}`,
          ui.iconButton({
            icon: "refresh",
            label: "Refresh limits",
            help: "Re-check providers",
            size: "small",
            variant: "ghost",
            disabled: limits.loading,
            onPress: view.Handler(refresh),
          }),
          [
            ...data.providers.map((provider) => providerCard(target, provider)),
            ui.text(
              "Limits are reported by the providers themselves (Claude Code, Codex and OpenCode Go), not estimated from local sessions. API-key accounts have no subscription limits.",
              { size: 11, color: "text-weaker", w: "full", wrap: true },
            ),
          ],
        ),
      ])
    },
  }
}
