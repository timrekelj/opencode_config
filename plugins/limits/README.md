# usage-view

Token usage and an **estimated API-equivalent cost** for OpenCode Desktop. This is useful when you use a subscription,
because `cost` is then 0 everywhere and the model catalog's prices are zeroed.

## Where it shows

- **Usage** side-panel tab: in the session panel **+** menu, or the *Show usage* command.
- **Settings → Usage**: works without an open session. *Show usage* opens this page when no session is open.

## Machines

When the app lists more than one server (for example the Mac's own and a remote box), the Usage view's toolbar has a
**Machine** switch: **All machines** (the default) or one server. All machines loads every server in parallel and sums
sessions, tokens, cost, tools, models, activity and deleted-session usage; the cost and tokens cards show each machine's
share. Active days and the streak are recomputed from the merged activity, and a tool's p50 is the call-weighted mean of
the servers' medians.

- A server that is offline, unhealthy or fails is skipped, and a notice lists it with the reason.
- A server without this plugin's server part still counts through OpenCode's stats; a notice says its deleted-session
  data is missing. Session scope needs the server part, so such a server is skipped there.
- **Session** scope applies to the server that owns the session, and the switch shows only that server. **Project** scope
  matches by project id on every server (a server without the project contributes nothing).
- The Limits view and the limit alerts stay on the window's current server: limits belong to the provider account.
- The merge is a pure function in `gui/merge.ts`, tested in `scripts/merge.test.ts`.

All money in the GUI shows exactly two decimals (`$111.49`, `<$0.01` for a nonzero amount under a cent) through
`dollars` in `gui/format.ts`.

## Limits view

The toolbar's **Usage / Limits** toggle switches to subscription limits, reported by the providers themselves (not estimated
from local history, and not your bill):

- **Claude Code**: reads the OAuth token from `CLAUDE_CODE_OAUTH_TOKEN`, the macOS Keychain (`Claude Code-credentials`,
  hashed variant when `CLAUDE_CONFIG_DIR` is set), or `$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`),
  refreshing it on 401/403, and calls `https://api.anthropic.com/api/oauth/usage`.
  Shows the 5-hour session window, the weekly window, and plan-specific weekly windows (Opus, Sonnet, Claude Design) when present.
- **Codex**: reads `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`), takes the ChatGPT account id from the token JWT, and calls
  `https://chatgpt.com/backend-api/wham/usage`. Shows the primary and secondary windows and banked reset credits.
  When credits are available it also calls `GET .../wham/rate-limit-reset-credits` and lists each reset with its expiry
  (a failure there just falls back to the count). **Use reset** asks for confirmation, then
  `POST .../wham/rate-limit-reset-credits/consume`; this refreshes the 5-hour and weekly windows and can't be undone.
- **OpenCode Go**: reads the token from OpenCode's own database (`credential` table): an active `opencode-go` API key
  first, otherwise the Console login (`opencode`). Calls `https://opencode.ai/inference/go/v1/usage` and shows the
  5-hour session, weekly and monthly windows. The Console token is never refreshed here; if it expired, sign in again
  with `/connect`. Without a Go subscription the endpoint's error is shown.

Each card has a link to the provider's page for managing limits (claude.ai, ChatGPT Codex usage, OpenCode Console). Claude
and OpenCode Go resets can't be redeemed through an API, so Claude's "Reset for free" and Extra Usage live on those pages.

**Limit alerts**: while the app is open, the limits are checked every 5 minutes (the first check 20 seconds after
start), panel open or not. When a window crosses 80% or 95%, a toast says how much is left and when it resets, with a
*Show limits* button. Each crossing warns once per window reset. Set the `alerts` option to other thresholds
(`"alerts": [70, 90]`) or turn them off (`"alerts": false`).

Results are cached for 60 seconds; **Refresh limits** forces a new check. The Anthropic usage endpoint is rate limited per
access token, so don't poll it aggressively. API-key and proxy accounts report no subscription limits.

## Features

- **Range**: Today (hourly), 7 days and 30 days (daily), All time (daily, or about 12 weekly buckets).
- **Scope**: this session (the current session plus all its subagent sessions, recursively), this project (the current
  session's project) or all projects. Session and Project need an open session; without one, a saved choice falls back
  to all projects. In session scope the server part's `session` RPC answers everything, because `session.stats` cannot
  filter by session: sessions and subagents count the sessions of the tree with a message in the range, and deleted
  sessions are not included (they are gone from the database). The heatmap follows the same tree.
- **Summary**: estimated API cost, actual billed cost, total tokens (input / output+reasoning / cache read / cache
  write), sessions / prompts / steps / subagents, active days and streak.
- **Over time** line chart, by cost or tokens, with a tooltip on each point.
- **Past year** heatmap, GitHub-style: one square per day, shaded by the chart's metric (cost or tokens) in
  quartiles of the active days. It ignores the range but follows the scope and its header gives the year's estimated
  cost, active days and current streak. Hover a square for the day's cost, tokens and steps. Deleted sessions count.
  Squares are 10px and show as many weeks as fit (at least 8). Once all 53 weeks fit, the squares grow up to 16px, and
  the grid is centered with its legend lined up under its edges.
- **By model**: steps, tokens, cache read, cache hit rate (cache read / (input + cache read + cache write); the tooltip
  has the exact cache read and write counts and the savings; models that reported no cache tokens show "–"), estimated
  cost and share.
- **Tools**: calls, failure rate and median (p50) duration.

## How cost is estimated

Prices come from [models.dev](https://models.dev/api.json), in USD per million tokens. The server part fetches them
and caches them for 6 hours.

```
est = (input·in + (output + reasoning)·out + cache.read·cache_read + cache.write·cache_write) / 1e6
```

The four terms are also shown on their own as the cost by type. Cache savings is what cache reads would have cost at
the full input price, minus what they cost at the cache read price:

```
savings = cache.read · (in − cache_read) / 1e6
```

Matching order:

1. The exact `provider/model` pair.
2. The same model id with any `provider/` prefix, `[1m]`-style variant, `:tag` or `-YYYYMMDD` suffix removed. Bare
   family names (`opus`, `sonnet`, `haiku`, `fable`) are never priced. The model's own provider is
   searched first, then anthropic, openai, google and the rest. Only paid entries count here.

The `aliases` option maps a model, as `provider/id` or bare `id`, to the model id to price it as. Use it for bare family
names such as Claude Agent's `opus`, which are otherwise unpriced:

```jsonc
{ "aliases": { "claude-agent/opus": "claude-opus-5-5" } }
```

A model with no match shows `—`. A total that mixes priced and unpriced models is shown as `≥ $x`.

## Deleted sessions

Usage is kept after a session is deleted. The server part keeps its own copy of every session's usage in plugin
storage: tokens, cost and steps per model, in 15-minute slots. When a session disappears from OpenCode, the copy is
marked deleted and its usage is added to OpenCode's own stats for the same range.

- It reads OpenCode's database (`~/.local/share/opencode/opencode.db`, or under `$XDG_DATA_HOME`) and only runs
  `SELECT`s. Set the `database` option to use another file.
- It syncs at startup, about 2 seconds after each finished step, compaction or deletion, and every 5 minutes. Each
  sync only re-reads sessions with messages written since the last one.
- Kept: tokens, cost, steps, and session and subagent counts. Not kept: prompts, tool calls, active days.
- Usage from before the plugin was first loaded is only kept for sessions that still existed then.
- Kept usage expires after 92 days, like t3code's: slots older than that are dropped, and a deleted session's copy is
  removed once none are left. Set the `retentionDays` option to change it.

## Layout

- `src/index.ts`: server part. Registers the `usage-view` RPC (`prices`, `retained`, `session`, `daily`, `limits`) and
  starts the ledger.
- `src/ledger.ts`: the copy of each session's usage, so deleted sessions still count. Also answers `daily`: usage per
  local day for the heatmap, read from the database in hour slots (live sessions) plus the ledger (deleted ones).
- `src/session.ts`: the `session` RPC. `session.stats`-shaped usage (totals, models, tools with p50 duration, active
  days, streak, per-day activity) of one session and its subagents, per time range, from a recursive query on
  `session_v2.parent_id`, plus the earliest message so the All time buckets can be laid out. `daily` takes the same
  tree through its optional `session`.
- `src/limits.ts`: the `limits` RPC: Claude Code, Codex and OpenCode Go subscription limits, cached for 60 seconds.
- `src/pricing.ts`: models.dev fetch, cache and model matching.
- `src/rpc.ts`: RPC definition, in portable JSON Schema.
- `gui/plugin.toml`: the GUI manifest (contract 1.22, `server-write` capability). The GUI is plain TypeScript the app
  loads directly: there is no build step.
- `gui/init.ts`: window half. Registers the panel, menu item, command, settings page and the limit alerts.
- `gui/api.ts`: loads the data with `GET /api/experimental/session/stats` (one call per chart bucket, in parallel), and
  the `prices` and `retained` RPCs, and adds the deleted sessions' usage to the stats. In session scope it makes one
  `session` RPC call with every range instead (two for All time, the first to find the earliest message). The heatmap loads separately
  through the `daily` RPC, so changing the range does not refetch the year.
- `gui/usage.ts`, `gui/limits.ts`: the Usage and Limits views, built from `ui.*` nodes. `gui/format.ts` holds the number
  formatting, `gui/alerts.ts` the alert thresholds, `gui/common.ts` shared helpers.

## Development

```sh
bun install
bun run typecheck  # server part and gui/
bun test scripts
```

Test the RPC with a private server:

```sh
OPENCODE_CONFIG_CONTENT='{"plugins":["/Users/timrekelj/.config/opencode/plugins/usage-view"]}' \
  opencode api post /api/rpc/usage-view/prices --standalone \
  --data '{"input":{"models":[{"providerID":"anthropic","id":"claude-opus-5-5"}]}}'
```

Register the plugin in `opencode.json`. The `url` option is optional and overrides the models.dev URL:

```jsonc
{ "plugins": ["/Users/timrekelj/.config/opencode/plugins/usage-view"] }
```
