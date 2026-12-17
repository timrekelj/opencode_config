# Git worktrees

- Create git worktrees with OpenCode's worktree tool when possible.
- When creating one with `git worktree add` directly (e.g. for a sibling repository), always place it at `<that repo's root>/.opencode/worktrees/<name>`, never in `../` or next to the repo.
