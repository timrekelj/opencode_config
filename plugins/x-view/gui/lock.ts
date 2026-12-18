/**
 * Sets the page's lock. While locked, a gray overlay with a lock covers the page and takes the clicks, and capture
 * listeners drop wheel and trackpad scrolling and the keys that scroll or move through the timeline (outside text
 * fields). The overlay hangs off <html>, outside the tree X's app renders into. A full load runs it again; X's in-app
 * navigation keeps the listeners and the overlay.
 */
export const lockScript = (locked: boolean) => `(() => {
  window.__xvLocked = ${locked}
  const existing = document.getElementById("__xv-lock")
  if (!${locked}) existing?.remove()
  else if (!existing) {
    const overlay = document.createElement("div")
    overlay.id = "__xv-lock"
    overlay.style.cssText = [
      "position: fixed", "inset: 0", "z-index: 2147483647",
      "display: flex", "flex-direction: column", "align-items: center", "justify-content: center", "gap: 12px",
      "background: rgba(40, 40, 44, 0.55)", "backdrop-filter: grayscale(1) blur(3px)",
      "color: rgba(255, 255, 255, 0.85)", "font: 500 14px -apple-system, BlinkMacSystemFont, sans-serif",
      "cursor: default", "user-select: none",
    ].join(";")
    // DOM calls rather than innerHTML, which x.com's Trusted Types policy may refuse.
    const svg = (tag, attrs) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag)
      for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
      return node
    }
    const icon = svg("svg", {
      width: "40", height: "40", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
      "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round",
    })
    icon.append(svg("rect", { x: "4", y: "11", width: "16", height: "10", rx: "2" }), svg("path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }))
    const label = document.createElement("div")
    label.textContent = "Unlocks while an agent is working"
    overlay.append(icon, label)
    document.documentElement.appendChild(overlay)
  }
  if (window.__xvLock) return
  window.__xvLock = true
  const keys = new Set([" ", "PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "j", "k", "."])
  const editable = (target) =>
    target instanceof Element &&
    !!target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox']")
  addEventListener("wheel", (event) => { if (window.__xvLocked) event.preventDefault() }, { capture: true, passive: false })
  addEventListener("keydown", (event) => {
    if (!window.__xvLocked || event.metaKey || event.ctrlKey || event.altKey) return
    if (!keys.has(event.key) || editable(event.target)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
})()`
