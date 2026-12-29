import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { openArchive, readVerified } from './archive.mts'

function archive(names: string[], data = Buffer.from('asset')) {
  const bytes = gzipSync(data)
  const index = Buffer.from(JSON.stringify(names.map((name) => [name, bytes.length, data.length])))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(index.length)
  return Buffer.concat([length, index, ...names.map(() => bytes)])
}

describe('Signed component contents', () => {
  it('limits each component to its own entries and rejects aliases or incomplete bytes', async () => {
    const good = archive(['index.html', 'assets/test.js'])
    const entries = openArchive('ui', good)
    expect((await entries.read('index.html'))?.toString()).toBe('asset')
    expect(await entries.read('missing')).toBeNull()
    expect(() => openArchive('agent', good)).toThrow()
    expect(() => openArchive('ui', good.subarray(0, -1))).toThrow()
    expect(() => openArchive('ui', Buffer.concat([good, Buffer.of(0)]))).toThrow()
    for (const name of [
      'index.html',
      'tray.html',
      'storage.html',
      'assets/../boot.js',
      'assets/a%2fb.js',
      'assets/.env',
      '/assets/a.js',
      'assets/a\\b.js',
    ]) {
      expect(() => openArchive('ui', archive(['index.html', name]))).toThrow()
    }
    expect(() => openArchive('remote', archive(['entry.cjs', '../evil.cjs']))).toThrow()
    expect(() => openArchive('agent', archive(['entry.cjs', 'thing.node']))).toThrow()
  })

  it('reads the verified bytes, rejects symlinks, and does not reopen mutable files to serve code', async () => {
    const root = await mkdtemp(join(tmpdir(), 'kettu-pack-'))
    try {
      const file = join(root, 'pack')
      const bytes = archive(['index.html'])
      const expected = {
        size: bytes.length,
        sha512: createHash('sha512').update(bytes).digest('base64'),
      }
      await writeFile(file, bytes)
      const entries = openArchive('ui', await readVerified(file, expected))
      if (process.platform !== 'win32') {
        const link = join(root, 'link')
        await symlink(file, link)
        await expect(readVerified(link, expected)).rejects.toThrow()
      }
      await writeFile(file, Buffer.alloc(bytes.length))
      await expect(readVerified(file, expected)).rejects.toThrow()
      expect((await entries.read('index.html'))?.toString()).toBe('asset')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
