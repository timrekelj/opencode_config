import { Plugin } from "@opencode/plugin"

// The view lives in the desktop GUI (gui/plugin.toml, gui/init.ts), which reads the plugin's options (`url`,
// `idleLock`) as ctx.options. The server part only exists so the package has a "." entry.
export default Plugin.define({
  id: "x-view",
  setup() {},
})
