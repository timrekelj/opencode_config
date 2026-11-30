import type { WallpaperEntry } from "../../contract"
import type { WallpaperController } from "../controller"
import { createLru, createQueue, thumbKey } from "./cache"

export const THUMB_WIDTH = 360
const CACHE_LIMIT = 96
const CONCURRENCY = 3

type Source = Pick<WallpaperController, "read" | "source">

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = "async"
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error("image failed to decode"))
    image.src = url
  })
}

function toBlobUrl(source: CanvasImageSource, width: number, height: number): Promise<string> {
  const scale = Math.min(1, THUMB_WIDTH / Math.max(1, width))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("thumbnail failed"))),
      "image/webp",
      0.8,
    )
  })
}

async function fromDataUrl(data: string): Promise<string> {
  const image = await loadImage(data)
  return toBlobUrl(image, image.naturalWidth, image.naturalHeight)
}

function frameFromVideo(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video")
    video.muted = true
    video.preload = "auto"
    video.playsInline = true
    const done = (fn: () => void) => {
      video.removeAttribute("src")
      video.load()
      fn()
    }
    const timer = setTimeout(() => done(() => reject(new Error("video frame timed out"))), 15000)
    video.onerror = () => {
      clearTimeout(timer)
      done(() => reject(new Error("video failed to load")))
    }
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(1, (video.duration || 2) / 2)
    }
    video.onseeked = () => {
      clearTimeout(timer)
      toBlobUrl(video, video.videoWidth, video.videoHeight).then(
        (blob) => done(() => resolve(blob)),
        (error) => done(() => reject(error)),
      )
    }
    video.src = url
  })
}

/**
 * Makes still thumbnails for the gallery: downscaled in a canvas, cached by id and version in an LRU whose blob URLs are
 * revoked on eviction and on `dispose`, with at most a few reads in flight. Resolves undefined when an entry has no still
 * (HTML without a poster) or it could not be made.
 */
export function createThumbnails(source: Source) {
  const cache = createLru<string>(CACHE_LIMIT, (url) => URL.revokeObjectURL(url))
  const pending = new Map<string, Promise<string | undefined>>()
  const queue = createQueue(CONCURRENCY)
  let disposed = false

  async function make(entry: WallpaperEntry): Promise<string | undefined> {
    if (entry.poster) return fromDataUrl(await source.read(entry.poster))
    if (entry.kind === "image") return fromDataUrl(await source.read(entry))
    if (entry.kind === "video") return frameFromVideo(await source.source(entry))
    return undefined
  }

  return {
    cached: (entry: WallpaperEntry) => cache.get(thumbKey(entry)),
    load(entry: WallpaperEntry): Promise<string | undefined> {
      const key = thumbKey(entry)
      const hit = cache.get(key)
      if (hit) return Promise.resolve(hit)
      const running = pending.get(key)
      if (running) return running
      const job = queue
        .run(() => make(entry))
        .then(
          (url) => {
            if (!url) return undefined
            if (disposed) {
              URL.revokeObjectURL(url)
              return undefined
            }
            cache.set(key, url)
            return url
          },
          () => undefined,
        )
        .finally(() => pending.delete(key))
      pending.set(key, job)
      return job
    },
    dispose() {
      disposed = true
      cache.clear()
    },
  }
}

export type Thumbnails = ReturnType<typeof createThumbnails>
