#!/usr/bin/env bash
# Prepare a fresh clone of this OpenCode config. Idempotent; works on macOS and Linux.
# Usage: scripts/setup.sh [--restart]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

restart=0
for arg in "$@"; do
  case "$arg" in
    --restart) restart=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

for cmd in bun opencode; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: $cmd is not installed or not on PATH" >&2
    exit 1
  fi
done

# Dependencies
if [ -f package.json ]; then
  echo "bun install (repo root)"
  bun install
fi
for dir in plugins/*/; do
  dir="${dir%/}"
  if [ -f "$dir/package.json" ]; then
    echo "bun install ($dir)"
    (cd "$dir" && bun install)
  fi
done

# Per-machine files
if [ ! -d machine ]; then
  cp -R machine.example machine
  echo "created machine/ from machine.example/ - edit the files in it for this machine"
fi

# Secrets referenced from opencode.json (copied by hand, never fetched here)
grep -o '{file:[^}]*secrets/[^}]*}' opencode.json 2>/dev/null | sort -u | while read -r ref; do
  path="${ref#\{file:}"
  path="${path%\}}"
  case "$path" in
    "~"/*) path="$HOME/${path#\~/}" ;;
    /*) ;;
    *) path="$root/$path" ;;
  esac
  if [ ! -f "$path" ]; then
    echo "warning: missing secret file $path (copy it from the other machine)" >&2
  fi
done

# Detect plugin dependency changes
hash_file=".setup-hash"
if command -v shasum >/dev/null 2>&1; then
  sum() { shasum -a 256 "$@"; }
else
  sum() { sha256sum "$@"; }
fi
files=()
for f in plugins/*/package.json plugins/*/bun.lock; do
  [ -f "$f" ] && files+=("$f")
done
new_hash=""
if [ "${#files[@]}" -gt 0 ]; then
  new_hash="$(sum "${files[@]}" | sum | cut -d' ' -f1)"
fi
old_hash=""
[ -f "$hash_file" ] && old_hash="$(cat "$hash_file")"

if [ "$new_hash" != "$old_hash" ]; then
  echo "plugin dependencies changed since the last run: an OpenCode service restart is needed"
  if [ "$restart" -eq 1 ]; then
    opencode service restart
  else
    echo "run 'opencode service restart' or re-run with --restart"
  fi
  printf '%s\n' "$new_hash" > "$hash_file"
fi

echo "setup done"
