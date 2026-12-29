import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const BOT_MIGRATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'export'],
    summary:
      "Package a bot's soul, memory, custom skills, MCP tools config, automations, open items, Look Around, avatar, and Home Chat handoff into a secret-free migration bundle",
    usage:
      'orca bot export <bot> --out <file> [--key-file <file>] [--max-file-size <size>] [--json]\n       orca bot export <bot> --full --out <file> [--key-file <file>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'out', 'max-file-size', 'full', 'key-file'],
    positionalArgs: ['bot'],
    booleanFlags: ['full'],
    notes: [
      'Excludes Orca-written files (CLAUDE.md, AGENTS.md, bot.json), host-bound IDs, large binaries/logs, and plaintext secrets.',
      'Rewrites local absolute paths and redacts secrets/pairing codes in the cleaned Home Chat transcript and Migration Handoff summary.',
      'Use --max-file-size (for example 512kb or 2mb) to override the per-file size limit; skipped paths are listed as warnings.',
      'Use a .gz filename (for example bot.orca-bot.json.gz) to write a gzip-compressed bundle.',
      '--full writes everything the bot has into one file: its whole home folder, its own chats, open and closed items with their history, work records, settings and scheduled automations. The bot itself does not change.',
      '--key-file encrypts the export, with or without --full: the key goes to the new file it names, and is never printed. Keep it apart from the export: without it nobody can open the file, and it cannot be recovered.',
      'Without --key-file the export is not encrypted, and anyone who has the file can read it. With --full that is all chats and files, which can hold secrets.'
    ]
  },
  {
    path: ['bot', 'import'],
    summary:
      'Recreate a bot on this Orca from an exported migration bundle file or directly from a paired Orca server',
    usage:
      'orca bot import <file> [--key-file <file|->] [--name <name>] [--agent <agent>] [--enable-automations] [--no-handoff] [--dry-run] [--json]\n       orca bot import <full export file> [--key-file <file|->] [--name <name>] [--dry-run] [--json]\n       orca bot import --from-orca <server> --bot <bot> [--max-file-size <size>] [--name <name>] [--agent <agent>] [--enable-automations] [--no-handoff] [--dry-run] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'file',
      'from-orca',
      'bot',
      'max-file-size',
      'name',
      'agent',
      'enable-automations',
      'no-handoff',
      'dry-run',
      'key-file'
    ],
    positionalArgs: ['file'],
    booleanFlags: ['enable-automations', 'no-handoff', 'dry-run'],
    notes: [
      'Assigns fresh host IDs and regenerates CLAUDE.md, AGENTS.md, and bot.json on the target Orca.',
      'Writes the archived Home Chat transcript to memory/archive/migrated-home-chat.md, the summary to memory/migration-handoff.md, appends a dated pointer to MEMORY.md, and posts the handoff to Home Chat unless --no-handoff is passed.',
      'Portable automations and Look Around are imported paused by default so nothing runs twice; pass --enable-automations to preserve automation enabled state.',
      'Re-importing the same bundle is idempotent: it does not duplicate the MEMORY.md pointer line or post the handoff twice. It puts back missing files and keeps everything that is there, so what you changed since stays.',
      'The file itself says whether it is encrypted. An encrypted one needs its key: --key-file names the file that holds it, or - reads it from stdin.',
      'For a file made with `orca bot export --full`, the automations and Look Around always arrive paused, and an import that fails takes back everything it made.',
      'Only import a file you made yourself: it can hold tools, scripts and settings that the new bot then uses.'
    ]
  }
]
