// What kind of bot export a file is, told by its first bytes, and the basics bundle under a key. A
// file with none of these heads is the basics bundle as it is: JSON, or gzipped JSON.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export type BotExportFileKind = { full: boolean; encrypted: boolean }

const SEALED_BASICS_MAGIC = Buffer.from('ORCABB1\0', 'latin1')
export const BOT_EXPORT_FILE_HEAD_BYTES = SEALED_BASICS_MAGIC.length
const KINDS: readonly { magic: Buffer; kind: BotExportFileKind }[] = [
  // `BOT_MOVE_PACKAGE_MAGIC` and `BOT_MOVE_OPEN_PACKAGE_MAGIC`.
  { magic: Buffer.from('ORCAMV1\0', 'latin1'), kind: { full: true, encrypted: true } },
  { magic: Buffer.from('ORCAMO1\0', 'latin1'), kind: { full: true, encrypted: false } },
  { magic: SEALED_BASICS_MAGIC, kind: { full: false, encrypted: true } }
]

export const BOT_EXPORT_FILE_UNOPENED =
  'The file did not open: the key is wrong, or the file is damaged or was changed. Nothing was imported.'
export const BOT_EXPORT_FILE_DAMAGED = 'The file is damaged or was changed. Nothing was imported.'
export const BOT_EXPORT_FILE_NEEDS_KEY = 'This file is encrypted, so it needs its key.'
export const BOT_EXPORT_FILE_TAKES_NO_KEY = 'This file is not encrypted, so it opens without a key.'

export function botExportFileKind(head: Buffer): BotExportFileKind | null {
  const start = head.subarray(0, BOT_EXPORT_FILE_HEAD_BYTES)
  return KINDS.find(({ magic }) => magic.equals(start))?.kind ?? null
}

const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

/** The basics bundle's bytes under a fresh key: head, IV, tag, then AES-256-GCM. */
export function sealBotBundle(bundle: Buffer): { bytes: Buffer; key: string } {
  const key = randomBytes(KEY_BYTES)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(SEALED_BASICS_MAGIC)
  const sealed = Buffer.concat([cipher.update(bundle), cipher.final()])
  return {
    bytes: Buffer.concat([SEALED_BASICS_MAGIC, iv, cipher.getAuthTag(), sealed]),
    key: key.toString('base64url')
  }
}

export function openSealedBotBundle(bytes: Buffer, key: string): Buffer {
  try {
    const at = BOT_EXPORT_FILE_HEAD_BYTES + IV_BYTES
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(key, 'base64url'),
      bytes.subarray(BOT_EXPORT_FILE_HEAD_BYTES, at),
      { authTagLength: TAG_BYTES }
    )
    decipher.setAAD(bytes.subarray(0, BOT_EXPORT_FILE_HEAD_BYTES))
    decipher.setAuthTag(bytes.subarray(at, at + TAG_BYTES))
    return Buffer.concat([decipher.update(bytes.subarray(at + TAG_BYTES)), decipher.final()])
  } catch {
    throw new Error(BOT_EXPORT_FILE_UNOPENED)
  }
}
