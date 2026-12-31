// The package a move already packed and offered: Pack again offers the same one, so a copy already
// on its way still opens on the new computer. Kept beside the outbox, readable only by its owner.
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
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

const GrantedAllowanceSchema = lazyZodSchema(() =>
  z.object({
    serverKey: z.string(),
    allowedBefore: z.boolean(),
    stateBefore: z.enum(['allowed', 'dismissed']).nullable().optional(),
    environmentId: z.string().optional()
  })
)
type GrantedAllowance = z.infer<typeof GrantedAllowanceSchema>

function grantedPath(moveId: string): string {
  return join(botMoveFolder(moveId), 'allowance.json')
}

/** The paired server the move let ask the old bot, and whether its owner already had. */
export async function readGrantedAllowance(moveId: string): Promise<GrantedAllowance | null> {
  const text = await readFile(grantedPath(moveId), 'utf8').catch(() => null)
  return text === null ? null : (GrantedAllowanceSchema.safeParse(JSON.parse(text)).data ?? null)
}

export async function writeGrantedAllowance(
  moveId: string,
  granted: GrantedAllowance
): Promise<void> {
  const path = grantedPath(moveId)
  await mkdir(botMoveFolder(moveId), { recursive: true, mode: 0o700 })
  await writeFileDurable(durableWriteTempPath(path), path, JSON.stringify(granted), 0o600)
}

/** The package, its key, the scanned-home snapshot and the held-mail copy off the old computer,
 *  once the move ended either way. Whole folders: nothing here needs reading first. */
export async function forgetSentPackage(moveId: string): Promise<void> {
  const folder = botMoveFolder(moveId)
  for (const name of ['outbox', 'snapshot', 'snapshot-records', 'history']) {
    await rm(join(folder, name), { recursive: true, force: true })
  }
  for (const name of ['sent.json', 'held-mail.json']) {
    await rm(join(folder, name), { force: true })
  }
}
