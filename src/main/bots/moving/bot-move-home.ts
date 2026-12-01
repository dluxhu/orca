// A moving bot's home as its package carries it: every file the owner or the bot put there, but
// Orca's own (AGENTS.md, CLAUDE.md, bot.json, rewritten on the new computer), links (re-made there)
// and workspaces handed to it (handed again there). A text file that looks like it holds a secret
// stops the move, naming the file and line, as sharing does.
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scanBotText } from '../../../shared/bots/bot-text-scan'
import type { BotMovePackageEntry } from './bot-move-package'

/** Orca writes these from the bot record; see generatedBotHomeFiles. */
export const BOT_MOVE_GENERATED_HOME_FILES: ReadonlySet<string> = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'bot.json'
])

const SCANNED_TEXT_MAX_BYTES = 1024 * 1024

export type BotMoveHome = {
  entries: BotMovePackageEntry[]
  /** `home/<path>:<line>` for each line that looks like a secret. */
  secrets: string[]
  /** Folders left behind because they are workspaces (they hold a .git). */
  workspaces: string[]
}

function looksLikeText(bytes: Buffer): boolean {
  return !bytes.includes(0)
}

export async function readBotMoveHome(home: string): Promise<BotMoveHome> {
  const out: BotMoveHome = { entries: [], secrets: [], workspaces: [] }
  const walk = async (folder: string, relative: string): Promise<void> => {
    const names = (await readdir(folder)).sort()
    if (relative !== '' && names.includes('.git')) {
      out.workspaces.push(relative)
      return
    }
    for (const name of names) {
      const path = join(folder, name)
      const inPackage = relative === '' ? name : `${relative}/${name}`
      if (relative === '' && BOT_MOVE_GENERATED_HOME_FILES.has(name)) {
        continue
      }
      // lstat: a link is never followed out of the home.
      const info = await lstat(path)
      if (info.isDirectory()) {
        await walk(path, inPackage)
        continue
      }
      if (!info.isFile()) {
        continue
      }
      if (info.size <= SCANNED_TEXT_MAX_BYTES) {
        const bytes = await readFile(path)
        if (looksLikeText(bytes)) {
          for (const flag of scanBotText(bytes.toString('utf8'))) {
            if (flag.kind === 'secret') {
              out.secrets.push(`home/${inPackage}:${flag.line}`)
            }
          }
          // The bytes that passed the scan are the ones packed: an edit after it can't slip in.
          out.entries.push({ path: `home/${inPackage}`, bytes })
          continue
        }
      }
      out.entries.push({ path: `home/${inPackage}`, sourcePath: path })
    }
  }
  await walk(home, '')
  return out
}
