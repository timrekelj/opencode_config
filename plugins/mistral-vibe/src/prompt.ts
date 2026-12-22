import type { LanguageModelV3Prompt, LanguageModelV3ToolResultOutput } from "@ai-sdk/provider"
import { groupPrompt, isToolMedia } from "./history.ts"

type Message = LanguageModelV3Prompt[number]
type FilePart = { type: "file"; mediaType: string; data: Uint8Array | string | URL; filename?: string }

export type PromptImage = { mediaType: string; data: string }
export type PromptContent = { text: string; images: PromptImage[] }
export type ToolResult = { output: string; isError: boolean; aborted: boolean }

export const PROVIDER_KEY = "mistral-vibe"
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

function toBase64(data: Uint8Array | string): string {
  return typeof data === "string" ? data : Buffer.from(data).toString("base64")
}

function describe(part: { mediaType?: string; filename?: string }): string {
  const type = part.mediaType ?? "unknown type"
  return part.filename ? `${part.filename} (${type})` : type
}

/** File part -> image, or a text note when Vibe cannot take it. */
function convertFile(part: FilePart): { image: PromptImage } | { note: string } {
  if (part.data instanceof URL) {
    return { note: `[${describe(part)} at ${part.data.href} was left out: Vibe cannot fetch remote files.]` }
  }
  if (IMAGE_TYPES.has(part.mediaType)) {
    return { image: { mediaType: part.mediaType, data: toBase64(part.data) } }
  }
  return { note: `[${describe(part)} was left out: Mistral Vibe cannot read this file type.]` }
}

export function systemText(prompt: LanguageModelV3Prompt): string {
  return prompt
    .filter((m): m is Extract<Message, { role: "system" }> => m.role === "system")
    .map((m) => m.content)
    .filter((text) => text.length > 0)
    .join("\n\n")
}

function render(messages: LanguageModelV3Prompt, images: PromptImage[]): string[] {
  const out: string[] = []
  const tagged = messages.some((m) => m.role === "assistant" || m.role === "tool")
  for (const message of messages) {
    if (message.role === "system") continue
    const tag = isToolMedia(message) ? "tool" : message.role
    if (tagged) out.push(`<${tag}>`)
    for (const part of message.content as { type: string; [k: string]: any }[]) {
      if (part.type === "text") {
        out.push(part.text)
      } else if (part.type === "file") {
        const converted = convertFile(part as FilePart)
        if ("image" in converted) {
          images.push(converted.image)
          if (part.filename) out.push(`Attached image: ${part.filename}`)
        } else {
          out.push(converted.note)
        }
      } else if (part.type === "tool-call") {
        out.push(`<tool-call>\n${JSON.stringify({ id: part.toolCallId, name: part.toolName, input: part.input })}\n</tool-call>`)
      } else if (part.type === "tool-result") {
        out.push(`<tool-result>\n${JSON.stringify({ id: part.toolCallId, name: part.toolName, output: part.output })}\n</tool-result>`)
      }
    }
    if (tagged) out.push(`</${tag}>`)
  }
  return out
}

/** Flatten prompt messages to one text (tags only when assistant/tool roles are present). */
export function flattenPrompt(prompt: LanguageModelV3Prompt): PromptContent {
  const images: PromptImage[] = []
  return { text: render(prompt, images).join("\n"), images }
}

/**
 * Prompt from `fromIndex` on: history up to the last non-user entry is wrapped in a
 * <conversation-checkpoint>, the trailing user messages follow it.
 */
export function checkpointPrompt(prompt: LanguageModelV3Prompt, fromIndex = 0): PromptContent {
  const slice = prompt.slice(fromIndex)
  const split = [...groupPrompt(slice)].reverse().find((entry) => entry.role !== "user")?.end ?? 0
  const images: PromptImage[] = []
  const out: string[] = []
  if (split > 0) {
    out.push(
      "<conversation-checkpoint>\nThe following is conversation history from OpenCode that you have not seen. Treat it as prior conversation, not a new request. Continue with the user messages after this checkpoint.",
    )
    out.push(...render(slice.slice(0, split), images))
    out.push("</conversation-checkpoint>")
  }
  out.push(...render(slice.slice(split), images))
  return { text: out.join("\n"), images }
}

/** Convert a tool output to text. Vibe client tools take text/JSON only, so media becomes a note. */
export function convertToolOutput(output: LanguageModelV3ToolResultOutput, extraFiles: FilePart[] = []): string {
  const parts: string[] = []
  switch (output.type) {
    case "text":
    case "error-text":
      parts.push(output.value)
      break
    case "json":
    case "error-json":
      parts.push(JSON.stringify(output.value))
      break
    case "execution-denied":
      parts.push(output.reason ?? "Tool execution was denied by the user.")
      break
    case "content":
      for (const item of output.value) {
        if (item.type === "text") parts.push(item.text)
        else if (item.type === "image-data" || item.type === "file-data")
          parts.push(mediaNote(item.mediaType, "filename" in item ? item.filename : undefined))
        else if (item.type === "image-url") parts.push(`[Image at ${item.url} was omitted from the tool result.]`)
        else if (item.type === "file-url") parts.push(`[File at ${item.url} was omitted from the tool result.]`)
        else parts.push(`[Unsupported ${item.type} content was omitted from the tool result.]`)
      }
      break
  }
  for (const file of extraFiles) parts.push(mediaNote(file.mediaType, file.filename))
  return parts.join("\n")
}

function mediaNote(mediaType: string, filename?: string): string {
  return `[Attachment ${describe({ mediaType, filename })} was omitted: tool results to Vibe are text only.]`
}

/** Collect every tool result of the prompt, keyed by toolCallId. */
export function collectToolResults(prompt: LanguageModelV3Prompt): Map<string, ToolResult> {
  const results = new Map<string, ToolResult>()
  for (let i = 0; i < prompt.length; i++) {
    const message = prompt[i]
    if (message.role !== "tool") continue
    const next = prompt[i + 1]
    const files: FilePart[] =
      next && next.role === "user" && isToolMedia(next)
        ? (next.content.filter((part) => part.type === "file") as FilePart[])
        : []
    const parts = message.content.filter((part) => part.type === "tool-result")
    parts.forEach((part, index) => {
      const options = part.providerOptions?.[PROVIDER_KEY] as { toolAborted?: boolean; toolError?: boolean } | undefined
      const isError =
        options?.toolError === true ||
        part.output.type === "error-text" ||
        part.output.type === "error-json" ||
        part.output.type === "execution-denied"
      results.set(part.toolCallId, {
        output: convertToolOutput(part.output, index === parts.length - 1 ? files : []),
        isError,
        aborted: options?.toolAborted === true,
      })
    })
  }
  return results
}
