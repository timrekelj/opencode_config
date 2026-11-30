/** A small LRU cache of thumbnail URLs. `dispose` runs when a value is evicted, replaced or cleared (revoke the blob URL). */
export function createLru<V>(limit: number, dispose: (value: V) => void) {
  const map = new Map<string, V>()
  return {
    get(key: string): V | undefined {
      const value = map.get(key)
      if (value === undefined) return undefined
      map.delete(key)
      map.set(key, value)
      return value
    },
    set(key: string, value: V) {
      const old = map.get(key)
      if (old !== undefined && old !== value) dispose(old)
      map.delete(key)
      map.set(key, value)
      while (map.size > limit) {
        const oldest = map.keys().next().value as string
        const evicted = map.get(oldest) as V
        map.delete(oldest)
        dispose(evicted)
      }
    },
    has: (key: string) => map.has(key),
    size: () => map.size,
    clear() {
      for (const value of map.values()) dispose(value)
      map.clear()
    },
  }
}

/** Runs at most `limit` async jobs at once, in order. A job that is aborted before it starts is skipped. */
export function createQueue(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []
  const next = () => {
    while (active < limit && waiting.length) waiting.shift()!()
  }
  return {
    run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const start = () => {
          if (signal?.aborted) {
            reject(signal.reason ?? new Error("aborted"))
            return
          }
          active++
          job().then(resolve, reject).finally(() => {
            active--
            next()
          })
        }
        waiting.push(start)
        next()
      })
    },
    active: () => active,
  }
}

export const thumbKey = (ref: { id: string; version: string }) => `${ref.id}\0${ref.version}`
