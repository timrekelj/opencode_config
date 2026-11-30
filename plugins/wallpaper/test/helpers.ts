import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { realpathSync } from "node:fs"

export async function tempDir() {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "wallpaper-test-")))
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

export async function put(root: string, rel: string, data: Uint8Array | string = "x") {
  const path = join(root, rel)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, data)
  return path
}

const u32 = (n: number, little = false) => {
  const b = Buffer.alloc(4)
  little ? b.writeUInt32LE(n) : b.writeUInt32BE(n)
  return b
}

/** A GIF with `frames` 1x1 image descriptors. */
export function gif(frames: number) {
  const parts = [Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([0, 0, 0, 255, 255, 255])]
  for (let i = 0; i < frames; i++) {
    parts.push(Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0]), Buffer.from([2, 2, 0x44, 0x01, 0]))
  }
  parts.push(Buffer.from([0x3b]))
  return Buffer.concat(parts)
}

const pngChunk = (type: string, data = Buffer.alloc(0)) =>
  Buffer.concat([u32(data.length), Buffer.from(type), data, Buffer.alloc(4)])

export function png(animated: boolean) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", Buffer.alloc(13)),
    ...(animated ? [pngChunk("acTL", Buffer.alloc(8))] : []),
    pngChunk("IDAT", Buffer.from([1, 2, 3])),
    pngChunk("IEND"),
  ])
}

const riff = (type: string, data: Buffer) => Buffer.concat([Buffer.from(type), u32(data.length, true), data])

export function webp(animated: boolean) {
  const body = Buffer.concat([
    Buffer.from("WEBP"),
    riff("VP8X", Buffer.alloc(10)),
    ...(animated ? [riff("ANIM", Buffer.alloc(6))] : []),
    riff("VP8 ", Buffer.alloc(10)),
  ])
  return Buffer.concat([Buffer.from("RIFF"), u32(body.length, true), body])
}
