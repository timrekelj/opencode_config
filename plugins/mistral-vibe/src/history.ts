import { createHash } from "node:crypto"
import type { LanguageModelV3Prompt } from "@ai-sdk/provider"

type Message = LanguageModelV3Prompt[number]

export type HistoryItem = { hash: string; vibeMessageId?: string }

export type SessionRecord = {
  vibeSessionId: string
  history: HistoryItem[]
  interrupted?: boolean
}

export type Entry = {
  hash: string
  role: Message["role"]
  /** index of the first prompt message in the group */
  start: number
  /** index after the last prompt message in the group */
  end: number
}

export type Classification = {
  kind: "fresh" | "continue" | "catch-up" | "changed"
  /** index into the prompt of the first message the backend has not seen */
  from: number
}

export type ForkPoint = { vibeMessageId: string; start: number; history: HistoryItem[] }

const MEDIA_NOTE = "Attached media from tool result:"

/** Canonical JSON: sorted keys, undefined dropped. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>
    const parts: string[] = []
    for (const key of Object.keys(obj).sort()) {
      if (obj[key] !== undefined) parts.push(`${JSON.stringify(key)}:${canonical(obj[key])}`)
    }
    return `{${parts.join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

export function hashJson(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex")
}

function normalize(message: Message): unknown[] {
  const out: unknown[] = []
  if (message.role === "system") return out
  let text = ""
  for (const part of message.content as { type: string; [k: string]: any }[]) {
    if (part.type === "reasoning") continue
    if (part.type === "text") {
      text += part.text
      continue
    }
    if (text) out.push({ type: "text", text })
    text = ""
    if (part.type === "file") {
      const data =
        part.data instanceof URL
          ? part.data.href
          : typeof part.data === "string"
            ? part.data
            : Buffer.from(part.data).toString("base64")
      out.push({ type: "file", mediaType: part.mediaType, data })
      continue
    }
    if (part.type === "tool-call") {
      out.push({ type: "tool-call", id: part.toolCallId, name: part.toolName, input: part.input })
      continue
    }
    if (part.type === "tool-result") {
      const output = { ...part.output }
      delete output.providerOptions
      if (output.type === "content") {
        output.value = output.value.map((item: object) => {
          const copy: Record<string, unknown> = { ...item }
          delete copy.providerOptions
          return copy
        })
      }
      out.push({ type: "tool-result", id: part.toolCallId, name: part.toolName, output })
    }
  }
  if (text) out.push({ type: "text", text })
  return out
}

/** True for the synthetic user message OpenCode adds after a tool result that carried media. */
export function isToolMedia(message: Message): boolean {
  return (
    message.role === "user" &&
    message.content.length > 1 &&
    message.content[0]?.type === "text" &&
    message.content[0].text === MEDIA_NOTE &&
    message.content.slice(1).every((part) => part.type === "file")
  )
}

/**
 * Group prompt messages into entries. Consecutive user messages form one entry; a tool message
 * absorbs a following tool-media user message. `previous` (history of an interrupted turn) stops
 * user grouping where the earlier grouping ended.
 */
export function groupPrompt(prompt: LanguageModelV3Prompt, previous: HistoryItem[] = []): Entry[] {
  const entries: Entry[] = []
  let i = 0
  while (i < prompt.length) {
    const message = prompt[i]
    const start = i
    i++
    if (message.role === "system") continue
    const normalized = normalize(message)
    if (normalized.length === 0) continue
    const members = [hashJson(normalized)]
    if (message.role === "user") {
      while (i < prompt.length) {
        const prev = previous[entries.length]
        if (prev && hashJson({ role: message.role, members: [...members].sort() }) === prev.hash) break
        const next = prompt[i]
        if (next.role !== "user") break
        members.push(hashJson(normalize(next)))
        i++
      }
      members.sort()
    }
    if (message.role === "tool") {
      const next = prompt[i]
      if (next && next.role === "user" && isToolMedia(next)) {
        members.push(hashJson(normalize(next)))
        i++
      }
    }
    entries.push({ hash: hashJson({ role: message.role, members }), role: message.role, start, end: i })
  }
  return entries
}

export function classify(record: SessionRecord | undefined, prompt: LanguageModelV3Prompt): Classification {
  const history = record?.history ?? []
  const entries = groupPrompt(prompt, record?.interrupted ? history : undefined)
  if (history.length === 0) return { kind: "fresh", from: 0 }
  let matched = 0
  while (matched < history.length && matched < entries.length) {
    if (history[matched].hash !== entries[matched].hash) break
    matched++
  }
  if (matched === 0) return { kind: "fresh", from: 0 }
  if (matched < history.length) return { kind: "changed", from: 0 }
  // After an interrupted turn the partial assistant reply is not in history: skip text-only ones.
  while (record?.interrupted && entries[matched]?.role === "assistant") {
    const first = prompt[entries[matched].start]
    if (first.role !== "assistant" || first.content.some((part) => part.type === "tool-call")) break
    matched++
  }
  const from = entries[matched]?.start ?? prompt.length
  if (record?.interrupted && from === prompt.length) return { kind: "changed", from: 0 }
  return { kind: entries.slice(matched).some((entry) => entry.role !== "user") ? "catch-up" : "continue", from }
}

/** Last prompt position that has a backend message id and no open tool calls. */
export function forkPoint(record: SessionRecord | undefined, prompt: LanguageModelV3Prompt): ForkPoint | undefined {
  const entries = groupPrompt(prompt)
  const history = record?.history ?? []
  const open = new Set<string>()
  let found: ForkPoint | undefined
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (index === entries.length - 1 && entry.role === "user") break
    const item = history[index]
    if (!item || item.hash !== entry.hash) break
    for (const message of prompt.slice(entry.start, entry.end)) {
      if (message.role === "system") continue
      for (const part of message.content as { type: string; toolCallId?: string }[]) {
        if (part.type === "tool-call" && part.toolCallId) open.add(part.toolCallId)
        if (part.type === "tool-result" && part.toolCallId) open.delete(part.toolCallId)
      }
    }
    if (item.vibeMessageId && open.size === 0) {
      found = { vibeMessageId: item.vibeMessageId, start: entry.end, history: history.slice(0, index + 1) }
    }
  }
  return found
}

type AssistantContent = Extract<Message, { role: "assistant" }>["content"]

/** New history record after a turn. */
export function rebuildHistory(
  prompt: LanguageModelV3Prompt,
  opts: {
    previous?: SessionRecord
    /** backend message id per toolCallId */
    toolMessages?: Map<string, string>
    /** backend id of the last user message */
    userId?: string
    /** assistant reply of this turn */
    reply?: AssistantContent
    /** backend id of the assistant reply */
    messageId?: string
  } = {},
): HistoryItem[] {
  const entries = groupPrompt(prompt, opts.previous?.interrupted ? opts.previous.history : undefined)
  const out: HistoryItem[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    const prev = opts.previous?.history[index]
    let id = prev && prev.hash === entry.hash ? prev.vibeMessageId : undefined
    if (entry.role === "tool") {
      for (const message of prompt.slice(entry.start, entry.end)) {
        if (message.role !== "tool") continue
        for (const part of message.content) {
          if (part.type !== "tool-result") continue
          const found = opts.toolMessages?.get(part.toolCallId)
          if (found !== undefined) id = found
        }
      }
    }
    if (index === entries.length - 1 && opts.userId) id = opts.userId
    out.push({ hash: entry.hash, vibeMessageId: id })
  }
  if (opts.reply && opts.reply.length > 0) {
    const reply = groupPrompt([{ role: "assistant", content: opts.reply }])[0]
    if (reply) out.push({ hash: reply.hash, vibeMessageId: opts.messageId })
  }
  return out
}
