import * as z from 'zod'
import { BotMigrationImportParams } from './bots-migration-params'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** An absolute path on the computer Orca runs on, as its own command or window resolved it. */
const HostFilePath = () =>
  z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path), 'Expected an absolute path')

export const BotFullExportParams = lazyZodSchema(() =>
  z.strictObject({
    bot: z.string().trim().min(1).max(200),
    path: HostFilePath(),
    encrypt: z.boolean()
  })
)

export const BotFullImportParams = lazyZodSchema(() =>
  z.strictObject({
    path: HostFilePath(),
    /** For an encrypted file only. */
    key: z.string().trim().min(1).max(200).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    dryRun: z.boolean().optional()
  })
)

/** `bots.import` for a bundle over one request's size: the command puts it in a file here. */
export const BotImportFileParams = lazyZodSchema(() =>
  BotMigrationImportParams.omit({ bundle: true }).extend({
    path: HostFilePath(),
    /** For an encrypted file only. */
    key: z.string().trim().min(1).max(200).optional()
  })
)

/** The basics bundle, written where the owner's window says. */
export const BotExportFileParams = lazyZodSchema(() =>
  z.strictObject({
    bot: z.string().trim().min(1).max(200),
    path: HostFilePath(),
    encrypt: z.boolean()
  })
)

export const BotImportLookParams = lazyZodSchema(() => z.strictObject({ path: HostFilePath() }))
