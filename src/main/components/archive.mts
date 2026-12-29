// A length-prefixed index followed by individually compressed files. The authenticated bytes
// stay in memory, so serving a lazy import never reads a path from a writable directory.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

export interface Asset {
  size: number
  sha512: string
}

export const MAX_ARCHIVE = 64 * 1024 * 1024
const MAX_OUTPUT = 128 * 1024 * 1024
const MAX_INDEX = 1024 * 1024
const UI_FILE = /^assets(?:\/[\w@~+-][\w.@~+-]*)+$/
const HOST_FILE = /^[\w-]+\.cjs$/
const unzip = promisify(gunzip)

export async function readRegularFile(
  path: string,
  limit: number,
  expected?: Asset,
): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.size <= 0 ||
      stat.size > limit ||
      (expected && stat.size !== expected.size)
    ) {
      throw new Error('Invalid component file size or type')
    }
    const bytes = Buffer.allocUnsafe(stat.size)
    const hash = expected ? createHash('sha512') : null
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        Math.min(256 * 1024, bytes.length - offset),
        offset,
      )
      if (!bytesRead) throw new Error('Incomplete component file')
      hash?.update(bytes.subarray(offset, offset + bytesRead))
      offset += bytesRead
    }
    if (expected && hash?.digest('base64') !== expected.sha512)
      throw new Error('Component checksum mismatch')
    return bytes
  } finally {
    await file.close()
  }
}

export function readVerified(path: string, expected: Asset): Promise<Buffer> {
  return readRegularFile(path, MAX_ARCHIVE, expected)
}

export interface CompressedFile {
  bytes: Buffer
  size: number
}

export interface ComponentArchive {
  files: ReadonlyMap<string, CompressedFile>
  read(name: string): Promise<Buffer | null>
}

export function openArchive(kind: 'ui' | 'agent' | 'remote', bytes: Buffer): ComponentArchive {
  if (bytes.length < 4 || bytes.length > MAX_ARCHIVE) throw new Error('Invalid component size')
  const length = bytes.readUInt32BE()
  if (length > MAX_INDEX || length + 4 > bytes.length) throw new Error('Invalid component index')
  let offset = 4 + length
  const index: unknown = JSON.parse(bytes.toString('utf8', 4, offset))
  if (!Array.isArray(index) || index.length > 8192) throw new Error('Invalid component entries')
  const files = new Map<string, CompressedFile>()
  const entry = kind === 'ui' ? 'index.html' : 'entry.cjs'
  let total = 0
  for (const row of index) {
    if (!Array.isArray(row) || row.length !== 3) throw new Error('Invalid component entry')
    const [name, compressed, size] = row
    if (
      typeof name !== 'string' ||
      name.length > 512 ||
      files.has(name) ||
      (name !== entry && !(kind === 'ui' ? UI_FILE : HOST_FILE).test(name)) ||
      !Number.isSafeInteger(compressed) ||
      compressed <= 0 ||
      compressed > bytes.length - offset ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      (total += size) > MAX_OUTPUT
    ) {
      throw new Error('Invalid component asset')
    }
    files.set(name, { bytes: bytes.subarray(offset, offset + compressed), size })
    offset += compressed
  }
  if (offset !== bytes.length || !files.has(entry)) throw new Error('Incomplete component')
  return {
    files,
    async read(name) {
      const file = files.get(name)
      if (!file) return null
      const data = await unzip(file.bytes, { maxOutputLength: file.size })
      if (data.length !== file.size) throw new Error('Incomplete component asset')
      return data
    },
  }
}
