# limits

Subscription limits for OpenCode Desktop, reported by the providers themselves (not estimated from local history, and not your bill).

## Where it shows

- **Limits** side-panel tab: in the session panel **+** menu, or the *Show limits* command.
- **Settings → Limits**: works without an open session. *Show limits* opens this page when no session is open.

## Providers

- **Claude Code**: reads the OAuth token from `CLAUDE_CODE_OAUTH_TOKEN`, the macOS Keychain (`Claude Code-credentials`,
  hashed variant when `CLAUDE_CONFIG_DIR` is set), or `$CLAUDE_CONFIG_DIR/.credentials.json` (default `~/.claude/.credentials.json`),
  and calls `https://api.anthropic.com/api/oauth/usage`.
  Shows the 5-hour session window, the weekly window, and plan-specific weekly windows (Opus, Sonnet, Claude Design) when present.
- **Codex**: reads `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`), takes the ChatGPT account id from the token JWT, and calls
  `https://chatgpt.com/backend-api/wham/usage`. Shows the primary and secondary windows and banked reset credits.
  When credits are available it also calls `GET .../wham/rate-limit-reset-credits` and lists each reset with its expiry
  (a failure there just falls back to the count). **Use reset** asks for confirmation, then spends one credit through
  `POST .../wham/rate-limit-reset-credits/consume`; it refreshes the 5-hour and weekly windows and cannot be undone.
- **OpenCode Go**: reads a Go API key or the Console login token from OpenCode's own database (`credential` table) and calls
  `https://opencode.ai/inference/go/v1/usage`. Shows the session, weekly and monthly windows when present.

Results are cached for a minute so opening the view never hammers the providers; the refresh button bypasses the cache.

## Alerts

The `alerts` option sets percentage thresholds (default `[80, 95]`; `false` disables). When a window crosses a threshold,
a persistent toast warns once per window, threshold and reset time, with a **Show limits** action. Checks run every few minutes
while the server is live, panel open or not.

## Options

- `alerts`: threshold array, a single number, or `false` to disable (default `[80, 95]`).
- `database`: path to OpenCode's database (default: the standard location for the channel).
