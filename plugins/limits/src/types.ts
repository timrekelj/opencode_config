export interface LimitWindow {
  id: string
  label: string
  kind: "session" | "weekly" | "monthly" | "other"
  /** Percentage of the window used, 0-100, as reported by the provider. */
  usedPercent: number
  /** Epoch ms when the window resets, if the provider reports it. */
  resetsAt?: number
  windowDurationMins?: number
}

export interface LimitProvider {
  id: "claude" | "codex" | "opencode"
  label: string
  /** Plan or account label, if known. Never includes tokens or emails. */
  account?: string
  windows: LimitWindow[]
  /** Set when the provider could not be reached or is not signed in. */
  error?: string
  /** Banked rate-limit reset credits (Codex), if reported. */
  resetCredits?: number
  /** Banked limit resets in detail (Codex), when the provider lists them. */
  resets?: LimitReset[]
  /** Provider page where limits and resets can be managed. */
  manageUrl?: string
}

export interface LimitReset {
  id: string
  title?: string
  /** "available" or whatever the provider reports. */
  status: string
  /** Epoch ms. */
  grantedAt?: number
  /** Epoch ms. */
  expiresAt?: number
}

export interface LimitsResult {
  checkedAt: number
  providers: LimitProvider[]
}
