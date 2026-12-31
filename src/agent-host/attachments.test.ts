import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Attachments, sendAttachment, toArrayBuffer } from './attachments'

describe('Uploaded image bytes', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeStore() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'kettu-attachments-'))
    dirs.push(root)
    const store = new Attachments({
      userDataPath: path.join(root, 'user-data'),
      log: () => {},
    })
    await store.load()
    return { root, store }
  }

  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  it.each([
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
    ['image/webp', Buffer.from('RIFF....WEBP')],
    ['image/gif', Buffer.from('GIF89a')],
  ] as const)('sends uploaded %s bytes with their actual type', async (mimeType, data) => {
    const { store } = await makeStore()
    const source = { name: 'photo.png', mimeType: 'image/png', bytes: toArrayBuffer(data) }
    const added = await store.add(source, null)
    expect(added.mimeType).toBe(mimeType)
    const sent = await sendAttachment(store, store.get(added.id), {
      image: true,
      audio: false,
      embeddedContext: true,
    })
    expect(sent.block).toMatchObject({ type: 'image', mimeType, data: data.toString('base64') })
    expect(sent.blob?.mime).toBe(mimeType)
    await store.flush()
  })

  it('keeps unrecognized uploads out of image blocks and rejects invalid scaled bytes', async () => {
    const { store } = await makeStore()
    const fake = { name: 'a.png', mimeType: 'image/png', bytes: toArrayBuffer(Buffer.from('text')) }
    expect((await store.add(fake, null)).type).toBe('file')
    const image = await store.add({ ...fake, bytes: toArrayBuffer(PNG_BYTES) }, null)
    await expect(store.update(image.id, null, fake)).rejects.toThrow()
    const scaled = { ...fake, bytes: toArrayBuffer(Buffer.from('RIFF....WEBP')) }
    expect((await store.update(image.id, null, scaled)).mimeType).toBe('image/webp')
    await store.flush()
  })
})
