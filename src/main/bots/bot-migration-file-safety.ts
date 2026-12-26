import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { BOT_AVATAR_FILE } from '../../shared/bot-avatar'
import {
  BOT_MIGRATION_HANDOFF_PATH,
  BOT_MIGRATION_ORCA_OWNED_FILES,
  BOT_MIGRATION_TRANSCRIPT_PATH
} from '../../shared/bots/bot-migration-bundle'

export const REFUSED_SECRET_FILE =
  /^(\.env.*|auth\.json|(openclaw|clawdbot|moltbot)\.json|auth-profiles.*|.*\.(pem|key|p12|keychain|keychain-db|sqlite|db|db-wal|db-shm)|.*(secret|token|credential|password).*)$/i

export const REFUSED_BINARY_OR_LOG_FILE =
  /^.*\.(log|log\.\d+|mp4|mov|avi|mkv|webm|zip|tar|tar\.gz|tgz|7z|dmg|iso|exe|dll|dylib|so|wasm|bin)$/i

export const REFUSED_FOLDER =
  /^(credentials|devices|identity|sessions|vault|mcp-tokens|logs|log|sandboxes|codex-home|\.git|node_modules|cache|\.cache|tmp|temp|dist|build|artifacts|recordings|videos|media|attachments)$/i

export const TEXT_FILE_EXTENSION =
  /\.(?:md|markdown|txt|json|jsonl|ya?ml|toml|ini|cfg|conf|sh|bash|zsh|fish|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|c|cpp|h|hpp|css|scss|html|xml|csv|tsv|sql|env)$/i

export function isWithinHome(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export function targetRelPosix(homeReal: string, resolved: string): string {
  return relative(homeReal, resolved).replace(/\\/g, '/')
}

export async function isTargetContained(homeReal: string, targetPath: string): Promise<boolean> {
  let probe = targetPath
  while (probe !== homeReal && probe !== dirname(probe)) {
    const resolved = await realpath(probe).catch(() => null)
    if (resolved !== null) {
      return resolved === homeReal || isWithinHome(homeReal, resolved)
    }
    // A link that leads nowhere yet: a write would create its target, wherever that is.
    if (await lstat(probe).catch(() => null)) {
      return false
    }
    probe = dirname(probe)
  }
  return true
}

export async function isHomeFileContained(home: string, relPath: string): Promise<boolean> {
  const homeReal = await realpath(home).catch(() => home)
  return isTargetContained(homeReal, join(home, ...relPath.split('/')))
}

async function assertHomeFilesContained(home: string, relPaths: Iterable<string>): Promise<void> {
  for (const relPath of relPaths) {
    if (!(await isHomeFileContained(home, relPath))) {
      throw new Error(
        `${relPath} leads outside the bot's home through a link, so it wasn't written.`
      )
    }
  }
}

/** Every file Orca itself writes on a re-import, checked before the first write so a refused one
 *  leaves the bot as it was. */
export function assertReimportStaysInHome(home: string): Promise<void> {
  return assertHomeFilesContained(home, [
    ...BOT_MIGRATION_ORCA_OWNED_FILES,
    BOT_AVATAR_FILE,
    'MEMORY.md',
    BOT_MIGRATION_HANDOFF_PATH,
    BOT_MIGRATION_TRANSCRIPT_PATH
  ])
}

/** Writes a file Orca itself adds to the home, refusing one a link leads out of it. */
export async function writeContainedHomeFile(
  home: string,
  relPath: string,
  content: string
): Promise<void> {
  await assertHomeFilesContained(home, [relPath])
  const path = join(home, ...relPath.split('/'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

/** Like `writeContainedHomeFile`, but what is already there stays: the owner may have edited it. */
export async function addContainedHomeFile(
  home: string,
  relPath: string,
  content: string
): Promise<void> {
  await assertHomeFilesContained(home, [relPath])
  if (!(await heldHomeFile(join(home, ...relPath.split('/')), Buffer.from(content)))) {
    await writeContainedHomeFile(home, relPath, content)
  }
}

/** What a second import finds where a file goes: the same file, one the owner changed, or a file where
 *  its folder was; null when the place is free. */
export async function heldHomeFile(
  targetPath: string,
  bytes: Buffer
): Promise<'same' | 'changed' | 'blocked' | null> {
  const held = await lstat(targetPath).catch(() => null)
  if (held) {
    const here = held.isFile() ? await readFile(targetPath).catch(() => null) : null
    return here?.equals(bytes) ? 'same' : 'changed'
  }
  let folder = dirname(targetPath)
  while (!(await lstat(folder).catch(() => null)) && folder !== dirname(folder)) {
    folder = dirname(folder)
  }
  return (await stat(folder).catch(() => null))?.isDirectory() ? null : 'blocked'
}

export function decodeTextFile(bytes: Buffer): string | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    try {
      return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2))
    } catch {
      return null
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2))
    } catch {
      return null
    }
  }
  if (bytes.includes(0)) {
    return null
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
