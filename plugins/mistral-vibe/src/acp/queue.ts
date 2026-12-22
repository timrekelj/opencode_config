/** Minimal push-based async queue: producers push, one consumer iterates. */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private waiter?: (r: IteratorResult<T>) => void
  private closed = false

  push(item: T): void {
    if (this.closed) return
    if (this.waiter) {
      const w = this.waiter
      this.waiter = undefined
      w({ value: item, done: false })
    } else this.items.push(item)
  }

  /** Ends iteration after already queued items are drained. */
  end(): void {
    this.closed = true
    if (this.waiter && this.items.length === 0) {
      const w = this.waiter
      this.waiter = undefined
      w({ value: undefined as never, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift() as T, done: false })
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((resolve) => {
          this.waiter = resolve
        })
      },
      return: () => {
        this.closed = true
        this.items = []
        return Promise.resolve({ value: undefined as never, done: true })
      },
    }
  }
}
