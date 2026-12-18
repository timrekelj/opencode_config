# Per-machine files

Files here are templates. `scripts/setup.sh` copies this directory to `machine/`
(gitignored) when `machine/` is missing. Edit the copies for this machine.

- `1password-mcp-path`: absolute path of the `1password-mcp` binary, no trailing
  newline. `opencode.json` reads it with `{file:./machine/1password-mcp-path}`.
  - macOS: `/Applications/1Password.app/Contents/MacOS/1password-mcp`
  - Linux: wherever the 1Password package installs it (check `which 1password-mcp`
    or `ls /opt/1Password`).
