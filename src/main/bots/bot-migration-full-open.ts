// Opens a full export's sealed file for an import, and removes the opened copy again.
import { randomUUID } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  botFullExportRowSchemas,
  readBotFullExportRecords,
  type BotFullExportRecords
} from './bot-migration-full-record'
import {
  BotMovePackageError,
  sha256OfFile,
  type BotMovePackageManifest
} from './moving/bot-move-package'
import { readBotMovePackage } from './moving/bot-move-package-read'

const FAILURES: Partial<Record<BotMovePackageError['code'], string>> = {
  'bot-move-package-missing': 'The file could not be found.',
  'bot-move-package-schema-mismatch':
    'The file was made by an Orca that keeps items in another format. Update both Orcas to the same version, then export again.',
  'bot-move-package-size-limit': 'The file is over the 2 GiB limit.'
}

const importFailure = (error: BotMovePackageError): Error =>
  new Error(
    FAILURES[error.code] ??
      'The file did not open: the key is wrong, or the file is damaged or was changed. Nothing was imported.'
  )

const openStagings = new Set<string>()

/** Opens the file into a folder of its own for `work`, and always removes it: it is the bot in the
 *  clear. One a stopped Orca left behind goes too. */
export async function withOpenedFullExport<T>(
  stagingRoot: string,
  input: { path: string; key: string },
  work: (
    staging: string,
    manifest: BotMovePackageManifest,
    records: BotFullExportRecords
  ) => Promise<T>
): Promise<T> {
  const info = await stat(input.path).catch(() => null)
  if (!info?.isFile()) {
    throw new Error(info ? 'That is not a file.' : FAILURES['bot-move-package-missing'])
  }
  for (const name of await readdir(stagingRoot).catch(() => [])) {
    const left = join(stagingRoot, name)
    if (!openStagings.has(left)) {
      await rm(left, { recursive: true, force: true })
    }
  }
  const staging = join(stagingRoot, randomUUID())
  openStagings.add(staging)
  try {
    const manifest = await readBotMovePackage({
      packagePath: input.path,
      // The seal itself proves the file: its key travels apart from it, a digest here would not.
      sha256: await sha256OfFile(input.path),
      key: input.key,
      destinationDirectory: staging,
      rowSchemas: botFullExportRowSchemas()
    })
    return await work(staging, manifest, await readBotFullExportRecords(staging))
  } catch (error) {
    throw error instanceof BotMovePackageError ? importFailure(error) : error
  } finally {
    await rm(staging, { recursive: true, force: true })
    openStagings.delete(staging)
  }
}
