# wallpaper

A wallpaper plugin for OpenCode: paints an image, video or HTML page from a folder (or from images you upload) behind
the home, new-session and session panels.

- **Catalog**: the main process scans the wallpaper folder recursively, watches it for changes, and keeps the list
  of wallpapers. Uploaded images are listed first (newest first), then the folder's files.
- **Wallpaper**: painted behind the app with a theme-colored tint (0-100, default 80), brightness (25-150, default
  100) and image fit (fill background or show the whole image). Headers are frosted and sticky so text stays readable.
- **Slideshow**: optionally cycles through all wallpapers in gallery order, 5 to 86400 seconds each (default 60).
  Needs at least two wallpapers.
- **Fade**: images crossfade by default; video and HTML switch instantly. Fade is skipped when the system asks for
  reduced motion.

## Install

Add the plugin to `plugins` in `opencode.json`:

```json
"/Users/you/.config/opencode/plugins/wallpaper"
```

To set the folder from config, use the object form:

```json
{ "package": "/Users/you/.config/opencode/plugins/wallpaper", "options": { "folder": "/absolute/path/to/wallpapers" } }
```

`folder` must be an absolute path. A folder chosen in Settings takes precedence over the option.

## Usage

- **Settings › Wallpapers**: turn the wallpaper on, choose the folder, pick a wallpaper from the gallery (filter All,
  Static or Live), add or remove uploaded images, and set tint, brightness, fit, slideshow, transition and display
  time.
- **/wallpaper**: opens a picker to choose a wallpaper or turn wallpapers on or off, with a shortcut to the settings.
- **"Wallpapers" command**: opens the Wallpapers settings page from the command palette.

## Formats and limits

- Images: PNG, JPEG, WebP, SVG, GIF, APNG, up to 8 MiB. Animated GIF, APNG and WebP are detected.
- Video: MP4, WebM, up to 256 MiB.
- HTML: self-contained `.html`/`.htm`, up to 8 MiB.
- Subfolders are scanned. Hidden files and folders, empty files and oversize files are skipped.
- Posters: `<name>.poster.png|jpg|webp` beside a video or HTML file is used as its still image.
- Uploads: PNG, JPEG, WebP, GIF and APNG only, up to 8 MiB. They are stored by the main process under the app's
  userData folder, `plugins/wallpaper/uploads`. Video and HTML wallpapers are added through the folder.

## HTML and video safety

Video and HTML are served by a loopback media server on `127.0.0.1`, protected by a random token. HTML wallpapers are
sandboxed by a Content-Security-Policy: no network access, no scripts reaching outside the page. Use trusted files
only, and keep them self-contained (inline CSS, JS and assets).

## Development

```sh
bun install
bun run typecheck
bun test
bun run build
```

`dist/gui-experimental.cjs` is committed. Rebuild it with `bun run build` after changing the source.
