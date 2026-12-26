// Sends `bots.export` and `bots.import`: a bundle too big for one request goes through a private file on this computer.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES } from '../../shared/remote-runtime/remote-runtime-memory-limits'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots as callBotsInOneRequest } from './bot'

/** Both transports take this much; the rest is left for the request around the bundle. */
const MAX_IMPORT_REQUEST_BYTES = REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES - 16 * 1024

export async function callBots<TResult>(
  client: HandlerContext['client'],
  method: 'bots.export' | 'bots.import',
  params: Record<string, unknown>
) {
  if (Buffer.byteLength(JSON.stringify(params)) <= MAX_IMPORT_REQUEST_BYTES) {
    return callBotsInOneRequest<TResult>(client, method, params)
  }
  if (client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This bundle is too big to send to another computer. Copy the file there and import it there.'
    )
  }
  const { bundle, ...options } = params
  const folder = await mkdtemp(join(tmpdir(), 'orca-bot-import-'))
  try {
    const path = join(folder, 'bundle.json')
    await writeFile(path, JSON.stringify(bundle), { mode: 0o600 })
    return await callBotsInOneRequest<TResult>(client, 'bots.import.file', { path, ...options })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
