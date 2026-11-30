export interface ToastLike {
  show(options: {
    title: string
    description?: string
    variant?: "error"
    persistent?: boolean
  }): { dismiss(): void }
}

/**
 * Shows a toast once per distinct set of messages under a key, and closes it when the messages for that key become
 * empty.
 */
export function createErrorReporter(toast: ToastLike) {
  const shown = new Map<string, { signature: string; dismiss(): void }>()

  const close = (key: string) => {
    shown.get(key)?.dismiss()
    shown.delete(key)
  }

  return {
    report(key: string, title: string, messages: readonly string[]) {
      const list = messages.map((message) => message.trim()).filter(Boolean)
      if (list.length === 0) return close(key)
      const signature = JSON.stringify([title, [...new Set(list)].sort()])
      if (shown.get(key)?.signature === signature) return
      close(key)
      const handle = toast.show({
        title,
        description: list.join("\n"),
        variant: "error",
        persistent: true,
      })
      shown.set(key, { signature, dismiss: () => handle.dismiss() })
    },
    /** Closes the toasts of every key not in `keys`. */
    retain(keys: Iterable<string>) {
      const keep = new Set(keys)
      for (const key of [...shown.keys()]) if (!keep.has(key)) close(key)
    },
    /** Closes every toast. */
    clear() {
      for (const key of [...shown.keys()]) close(key)
    },
  }
}
