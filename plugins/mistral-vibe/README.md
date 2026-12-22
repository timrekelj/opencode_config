# mistral-vibe

OpenCode plugin that adds a `mistral-vibe` provider ("Mistral Vibe"). Every model call goes through Mistral's official CLI (`vibe-acp`, the Agent Client Protocol server of Mistral Vibe); the Mistral API is never called directly.

## How it works

**Vibe is the harness.** OpenCode sends the conversation to Vibe; Vibe runs its own agent loop and its own tools (bash, read/write/edit files, grep, todo, ...). OpenCode only displays what Vibe does. No OpenCode tools are passed to Vibe.

- `src/acp/` — typed ACP client: one shared `vibe-acp` process per binary dir + env (started lazily, restarted if it exits, shut down after 5 idle minutes).
- `src/model.ts` — the AI SDK `LanguageModelV3`. Streams Vibe's text and reasoning, and its tool calls as provider-executed `tool-call`/`tool-result` parts, so OpenCode shows them but never runs them. Vibe tools are named after OpenCode's renderers where the shape fits (`bash`, `read`, `write`, `edit`, `grep`, `todowrite`); other tools keep their Vibe name.
- `src/tools.ts` — tool name/input mapping and the permission mapping.
- `src/history.ts`, `src/prompt.ts` — conversation sync. Each OpenCode session maps to a Vibe session (stored under `sessions/<id>`). A continuing conversation sends only the new messages; if the history changed, a new Vibe session is started with the whole conversation as a checkpoint.
- Permissions: Vibe runs in its `ask` mode, so every tool that needs approval raises a permission request. It is forwarded to OpenCode's `permission.assert` with the usual actions (`shell` with the command, `edit`/`read` with the absolute path, otherwise `mistral-vibe` with the tool name), so your existing OpenCode permission rules apply. Allowed requests are answered `allow_once`; a rejection answers `reject_once` and, when it ends the step, cancels the Vibe turn.
- Title, generate and compaction requests use a throwaway Vibe session (tools are rejected, the session is deleted afterwards).
- Models come from `~/.vibe/model_catalog_cache.json` (hardcoded fallback). Thinking levels are variants (`settings: { thinking }`) and are applied per turn.
- The working directory of a Vibe session is the OpenCode session's directory (`ctx.session.get`), falling back to the plugin location.

## Install

```sh
uv tool install mistral-vibe
vibe            # run once and sign in
```

Register the plugin in `opencode.json` (adjust the path):

```json
{ "plugin": ["file:///home/you/.config/opencode/plugins/mistral-vibe"] }
```

Options (plugin or provider options):

- `binPath` — directory containing `vibe`/`vibe-acp`, or a path to one of them. Lookup order: `binPath`, `$VIBE_BIN_DIR`, `PATH`, `~/.local/bin`.
- `vibeHome` — Vibe config directory (default `$VIBE_HOME` or `~/.vibe`); passed to Vibe as `VIBE_HOME`.

The connection shows `needs_auth` when the binaries are missing or `~/.vibe` has no sign-in.

## Limitations

- OpenCode's UI cannot show edit diffs for Vibe's edits (no tool metadata); the diff is included as text in the tool result.
- OpenCode tools, MCP servers, skills and subagents are not available inside Mistral sessions; Vibe uses its own.
- OpenCode's agent prompt and instructions are sent only when a Vibe session starts, as a text preamble.
- There is no read-only mode for OpenCode's `plan` agent: its permission rules apply to Vibe's requests, but Vibe is not told to stay read-only.
- Usage counts as Mistral Vibe usage, through the official CLI/ACP.

## Development

```sh
BUN_BE_BUN=1 /usr/lib/opencode/opencode run typecheck
BUN_BE_BUN=1 /usr/lib/opencode/opencode test scripts
BUN_BE_BUN=1 /usr/lib/opencode/opencode run scripts/live-model.ts   # real vibe-acp, signed-in account
```
