# x-view

x.com as a tab in the OpenCode Desktop session side panel, next to the Pull requests, Usage and Devices tabs. Log
in once and it stays logged in across restarts.

x.com sends `X-Frame-Options: SAMEORIGIN`, so an iframe can't show it. The plugin's GUI (`gui/plugin.toml`, the
Rune plugin API, capability `embeds`) creates an isolated embedded web surface with the `Embeds` service and shows it
in the panel tab. The surface is separate from the agent's browser pane, so the agent's browser tools never see it.

- Navigation stays on x.com / twitter.com (and Google / Apple sign-in hosts). Other pages are undone with Back and
  open in the default browser.
- One embed per window, created the first time the tab shows. Closing the tab closes the embed.
- Not verified: whether the embed keeps its cookies across restarts (the host documents embeds as isolated private
  contexts). If it doesn't, you log in again after a restart.
- Not ported: the Electron-only popup window for "Sign in with Google / Apple", the Chrome user agent override and
  the DevTools button. Use the email login, or a redirect flow that stays inside the tab.

## Where it shows

- **X** entry in the session panel **+** menu / New tab view.
- **Open X** command (bind a key in Settings > Shortcuts via the `x-view.open` keybind).

The toolbar has back, forward, reload, the current address (click it to go back to the start page), open in the
default browser.

## Options (in `opencode.json`)

```jsonc
{
  "plugins": [
    {
      "package": "/Users/timrekelj/.config/opencode/plugins/x-view",
      "options": { "url": "https://x.com/notifications" }
    }
  ]
}
```

`url` is the start page. It defaults to `https://x.com/home` and must be an `https` URL on x.com or twitter.com;
anything else falls back to the default.

`idleLock` (default `true`) locks the page while no agent is working: a gray overlay with a lock covers it and takes
the clicks, and it blocks wheel and trackpad scrolling, and the keys that
scroll or move through the timeline (space, arrows, Page Up/Down, Home/End, `j`, `k`, `.`), outside text fields. Any
running session on any server the app lists unlocks it. A lock icon in the toolbar shows when it's on. Set it to
`false` to scroll freely.

## Layout

- `src/index.ts`: server part, a no-op. The plugin only needs the package entry and its options.
- `gui/plugin.toml`: GUI manifest (contract 1.22, capability `embeds`). `package.json` exports it as
  `./gui-experimental`.
- `gui/init.ts`: window half: the panel tab (toolbar and embed), the Open X command, navigation guard and idle lock.
- `gui/lock.ts`: the script injected into the page for the idle lock.

## Development

There is no build step: the desktop loads `gui/*.ts` directly.

```sh
bun install
bun run typecheck   # server part and gui/
```
