import { Plugin } from "@opencode/plugin"

// The wallpaper lives in the desktop GUI (src/gui.tsx and src/main.ts). The server part only exists so the package has
// a "." entry.
export default Plugin.define({
  id: "wallpaper",
  setup() {},
})
