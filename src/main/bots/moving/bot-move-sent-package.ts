// The package a move already packed and offered: Pack again offers the same one, so a copy already
// on its way still opens on the new computer. Kept beside the outbox, readable only by its owner.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { botMoveFolder } from './bot-move-folders'

const SentPackageSchema = lazyZodSchema(() =>
  z.object({ path: z.string(), sha256: z.string(), key: z.string(), bytes: z.number() })
)
type SentPackage = z.infer<typeof SentPackageSchema>

function sentPackagePath(moveId: string): string {
  return join(botMoveFolder(moveId), 'sent.json')
}

/** The package this move already packed, while its file is still whole in the outbox. */
export async function readSentPackage(moveId: string): Promise<SentPackage | null> {
  const text = await readFile(sentPackagePath(moveId), 'utf8').catch(() => null)
  const sent = text === null ? null : SentPackageSchema.safeParse(JSON.parse(text)).data
  const size = sent
    ? await stat(sent.path).then(
        (info) => info.size,
        () => null
      )
    : null
  return sent && size === sent.bytes ? sent : null
}

export async function writeSentPackage(moveId: string, sent: SentPackage): Promise<void> {
  const path = sentPackagePath(moveId)
  await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(sent), 0o600)
}
