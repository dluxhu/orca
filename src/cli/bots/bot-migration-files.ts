// What the bot export and import commands share about their files.
import { chmod, stat, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import {
  BotMigrationBundleV1Schema,
  type BotMigrationBundleV1
} from '../../shared/bots/bot-migration-bundle'
import { RuntimeClientError } from '../runtime/connection/types'

/** How an encrypted bundle gets into its file and out again; absent, it is written as it is. */
export type BundleFiles = {
  /** Answers the file that holds the key. */
  write?: (path: string, bundle: BotMigrationBundleV1) => Promise<string>
  decode?: (bytes: Buffer, label: string) => BotMigrationBundleV1
}

function isGzipBytes(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

export const MAX_BUNDLE_BYTES = 32 * 1024 * 1024

export function decodeMigrationBundleBytes(bytes: Buffer, label: string): BotMigrationBundleV1 {
  let text: string
  try {
    if (bytes.length > MAX_BUNDLE_BYTES) {
      throw new Error('too large')
    }
    text = (
      isGzipBytes(bytes) ? gunzipSync(bytes, { maxOutputLength: MAX_BUNDLE_BYTES }) : bytes
    ).toString('utf8')
  } catch {
    throw new RuntimeClientError('invalid_argument', `Could not decompress ${label}.`)
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text)
  } catch {
    throw new RuntimeClientError('invalid_argument', `${label} is not valid JSON.`)
  }
  const validated = BotMigrationBundleV1Schema.safeParse(parsedJson)
  if (!validated.success) {
    const issue = validated.error.issues[0]
    throw new RuntimeClientError(
      'invalid_argument',
      `${label}: ${issue?.path.join('.') || 'bundle'}: ${issue?.message ?? 'invalid migration bundle'}`
    )
  }
  return validated.data
}

/** Readable by its owner alone. Answers the key file of an encrypted one. */
export async function writeBundle(
  files: BundleFiles,
  path: string,
  bundle: BotMigrationBundleV1,
  encode: (bundle: BotMigrationBundleV1, path: string) => Buffer
): Promise<string | undefined> {
  if (files.write) {
    return files.write(path, bundle)
  }
  // A file that is there already keeps its mode, and others could read the bundle in it.
  if ((await stat(path).catch(() => null))?.isFile()) {
    await chmod(path, 0o600)
  }
  await writeFile(path, encode(bundle, path), { mode: 0o600 })
  return undefined
}

export const withKeyLine = (text: string, keyFile: string | undefined): string =>
  keyFile
    ? `${text}\nKey: saved in ${keyFile}. Keep it apart from the export. Without it nobody can open the file, and it cannot be recovered.`
    : text

/** A report repeats names from a file someone may have edited: none of them may drive the terminal. */
export const printableReport = (text: string): string => text.replace(/[^\P{Cc}\n]/gu, ' ')
