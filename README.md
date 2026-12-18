# OpenCode config

## Sync between machines

1. Clone this repo to `~/.config/opencode`.
2. Run `scripts/setup.sh`. It checks for `bun` and `opencode`, runs `bun install` in each plugin, and creates `machine/` from `machine.example/`.
3. Edit the files in `machine/` (gitignored). For example, `machine/1password-mcp-path` holds the path to the `1password-mcp` binary on this machine. See `machine.example/README.md`.
4. Copy `secrets/` from another machine by hand. It is gitignored and the script never fetches it. The script warns about any missing file that `opencode.json` references.
5. Sign in to the OAuth MCPs (for example figma) on each machine. Tokens are not synced.
6. To update later, run `git pull && scripts/setup.sh`. If plugin dependencies changed, the script says a service restart is needed. Pass `--restart` to run `opencode service restart`.
