import { describe, expect, test } from "bun:test"
import { createLru, createQueue, thumbKey } from "../src/gui/ui/cache"

describe("createLru", () => {
  test("evicts the least recently used and disposes it", () => {
    const disposed: string[] = []
    const cache = createLru<string>(2, (value) => disposed.push(value))
    cache.set("a", "A")
    cache.set("b", "B")
    cache.get("a")
    cache.set("c", "C")
    expect(disposed).toEqual(["B"])
    expect(cache.has("a")).toBe(true)
    expect(cache.has("b")).toBe(false)
    expect(cache.size()).toBe(2)
  })
  test("replacing disposes the old value; same value does not", () => {
    const disposed: string[] = []
    const cache = createLru<string>(3, (value) => disposed.push(value))
    cache.set("a", "1")
    cache.set("a", "1")
    cache.set("a", "2")
    expect(disposed).toEqual(["1"])
  })
  test("clear disposes everything", () => {
    const disposed: string[] = []
    const cache = createLru<string>(3, (value) => disposed.push(value))
    cache.set("a", "A")
    cache.set("b", "B")
    cache.clear()
    expect(disposed.sort()).toEqual(["A", "B"])
    expect(cache.size()).toBe(0)
  })
  test("thumbKey changes with the version", () => {
    expect(thumbKey({ id: "x", version: "1" })).not.toBe(thumbKey({ id: "x", version: "2" }))
  })
})

describe("createQueue", () => {
  test("never runs more than the limit at once", async () => {
    const queue = createQueue(2)
    let peak = 0
    const gates: (() => void)[] = []
    const job = () =>
      new Promise<void>((resolve) => {
        peak = Math.max(peak, queue.active())
        gates.push(resolve)
      })
    const all = [queue.run(job), queue.run(job), queue.run(job), queue.run(job)]
    expect(queue.active()).toBe(2)
    while (gates.length) {
      gates.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await Promise.all(all)
    expect(peak).toBe(2)
    expect(queue.active()).toBe(0)
  })
  test("a job aborted before it starts is skipped", async () => {
    const queue = createQueue(1)
    const controller = new AbortController()
    let release!: () => void
    const first = queue.run(() => new Promise<void>((resolve) => (release = resolve)))
    let ran = false
    const second = queue.run(async () => void (ran = true), controller.signal)
    controller.abort()
    release()
    await first
    await expect(second).rejects.toBeDefined()
    expect(ran).toBe(false)
  })
  test("a failing job frees its slot", async () => {
    const queue = createQueue(1)
    await expect(queue.run(() => Promise.reject(new Error("x")))).rejects.toThrow("x")
    expect(await queue.run(async () => 7)).toBe(7)
  })
})
