/** Converts a base64 data: URL into a Blob. Throws when it is not one. */
export function dataUrlToBlob(url: string): Blob {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(url)
  if (!match) throw new Error("The wallpaper data is not a data: URL.")
  const [, type, base64, body] = match
  if (!base64) return new Blob([decodeURIComponent(body)], { type: type || "application/octet-stream" })
  const binary = atob(body)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes], { type: type || "application/octet-stream" })
}

/** A blob: URL for a data: URL image, decoded and ready to paint. Revokes the URL when it fails or is aborted. */
export async function decodeImage(data: string, signal: AbortSignal): Promise<string> {
  const url = URL.createObjectURL(dataUrlToBlob(data))
  try {
    const image = new Image()
    image.decoding = "async"
    image.src = url
    await image.decode()
    signal.throwIfAborted()
    return url
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/** A blob: URL for a poster image; resolves undefined when it cannot be read or decoded. */
export async function posterUrl(read: () => Promise<string>, signal: AbortSignal): Promise<string | undefined> {
  try {
    return await decodeImage(await read(), signal)
  } catch {
    return undefined
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}
