import { createReadStream } from "node:fs"
import { randomBytes } from "node:crypto"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { WallpaperRef } from "../contract"

export interface Streamable {
  abs: string
  size: number
  mime: string
  html: boolean
}

const HTML_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "sandbox allow-scripts",
].join("; ")

const HTML_PERMISSIONS = "camera=(), microphone=(), geolocation=(), display-capture=(), fullscreen=()"

type Range = { start: number; end: number } | "unsatisfiable" | undefined

/** One `bytes=` range. Anything malformed or multi-range is ignored (served whole). */
export function parseRange(header: string | undefined, size: number): Range {
  if (!header) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === "" && match[2] === "")) return undefined
  if (match[1] === "") {
    const suffix = Number(match[2])
    if (suffix === 0) return "unsatisfiable"
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1)
  if (start >= size || start > end) return "unsatisfiable"
  return { start, end }
}

export interface MediaServer {
  /** Starts listening on first use and returns the URL for the file. */
  url(ref: WallpaperRef): Promise<string>
  close(): void
}

/** Serves catalog files over loopback behind an unguessable token. `resolve` decides what each request may read. */
export function createMediaServer(resolve: (ref: WallpaperRef) => Promise<Streamable | undefined>): MediaServer {
  const token = randomBytes(24).toString("base64url")
  let server: Server | undefined
  let listening: Promise<number> | undefined
  let closed = false

  const notFound = (res: ServerResponse) => {
    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" })
    res.end("Not found")
  }

  const handle = async (method: string | undefined, rawUrl: string | undefined, rangeHeader: string | undefined, res: ServerResponse) => {
    if (method !== "GET" && method !== "HEAD") return notFound(res)
    let url: URL
    try {
      url = new URL(rawUrl ?? "", "http://127.0.0.1")
    } catch {
      return notFound(res)
    }
    if (url.pathname !== `/${token}`) return notFound(res)
    const id = url.searchParams.get("id")
    const version = url.searchParams.get("version")
    if (!id || !version) return notFound(res)
    const file = await resolve({ id, version }).catch(() => undefined)
    if (!file) return notFound(res)

    const headers: Record<string, string | number> = {
      "Content-Type": file.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    }
    if (file.html) {
      headers["Content-Security-Policy"] = HTML_CSP
      headers["Permissions-Policy"] = HTML_PERMISSIONS
      headers["Referrer-Policy"] = "no-referrer"
    }

    const range = parseRange(rangeHeader, file.size)
    if (range === "unsatisfiable") {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${file.size}`, "Content-Length": 0 })
      return res.end()
    }
    const start = range?.start ?? 0
    const end = range?.end ?? file.size - 1
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`
    headers["Content-Length"] = end - start + 1
    res.writeHead(range ? 206 : 200, headers)
    if (method === "HEAD") return res.end()
    const stream = createReadStream(file.abs, { start, end })
    stream.on("error", () => res.destroy())
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }

  const listen = () => {
    listening ??= new Promise<number>((done, fail) => {
      const created = createServer((req, res) => {
        handle(req.method, req.url, req.headers.range, res).catch(() => {
          if (res.headersSent) res.destroy()
          else notFound(res)
        })
      })
      created.on("error", fail)
      created.listen(0, "127.0.0.1", () => {
        if (closed) {
          created.close()
          return fail(new Error("closed"))
        }
        server = created
        done((created.address() as AddressInfo).port)
      })
    })
    return listening
  }

  return {
    async url(ref) {
      const port = await listen()
      return `http://127.0.0.1:${port}/${token}?id=${encodeURIComponent(ref.id)}&version=${encodeURIComponent(ref.version)}`
    },
    close() {
      closed = true
      server?.close()
      server?.closeAllConnections()
      server = undefined
    },
  }
}
