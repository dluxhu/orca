import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

/** `orca bot move` and the steps the two bots run during a move. */
export const BOT_MOVE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'move'],
    summary: 'Propose moving a bot to a paired computer; its owner confirms on a card in its chat',
    usage: 'orca bot move [--bot <name>] --to <computer> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'to'],
    notes: [
      'Nothing changes until the owner presses Move on the card. Then the bot is made again on that computer, and this one becomes "<name> (old)", which only answers questions.',
      '--to names a paired computer as --on does. Run from a bot’s chat without --bot it proposes moving that bot.'
    ]
  },
  {
    path: ['bot', 'move', 'status'],
    summary: 'Where your move stands, and where your package goes or comes in',
    usage: 'orca bot move status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ["Run it from the moving bot's chat, old or new."]
  },
  {
    path: ['bot', 'move', 'propose-channel'],
    summary: 'Propose how to carry your package, as a card your owner confirms',
    usage:
      'orca bot move propose-channel --channel <channel> --reason <why> [--ready <channel>]... [--setup <channel>]... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'channel', 'reason', 'ready', 'setup'],
    notes: [
      'The new bot runs it once both bots tested the channel with a small file. --ready lists the other tested channels, --setup the ones a setup step away.'
    ]
  },
  {
    path: ['bot', 'move', 'pack'],
    summary: 'Pack yourself for the move, encrypted, into your outbox',
    usage: 'orca bot move pack [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The old bot runs it once the owner confirmed a channel; it prints the file to carry. The key goes to the new computer over the pairing, never with the file.'
    ]
  },
  {
    path: ['bot', 'move', 'carry'],
    summary: 'Carry your packed package over the Orca connection to the new computer',
    usage: 'orca bot move carry [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The old bot runs it after pack when the owner chose the Orca connection. A carry that stops goes on where it stopped when run again; the new bot then runs orca bot move unpack.'
    ]
  },
  {
    path: ['bot', 'move', 'unpack'],
    summary: 'Check and unpack your carried package, and start working here',
    usage: 'orca bot move unpack [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The new bot runs it once the package is in its inbox (orca bot move status shows where). A package that fails its check is deleted; carry it again.'
    ]
  },
  {
    path: ['bot', 'move', 'pack-history'],
    summary:
      'Pack the chat history of a bot that moved before moves carried it, on the old computer',
    usage: 'orca bot move pack-history --bot <old bot> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot'],
    notes: [
      'Reads only. It prints two files, the encrypted history and its key: carry both to the new computer, then run repair-history there. Delete both after.',
      'Answers the old bot gave after its package went out stay out.'
    ]
  },
  {
    path: ['bot', 'move', 'repair-history'],
    summary: "Show a moved bot's chats as they were on the old computer",
    usage:
      'orca bot move repair-history --bot <bot> (--file <path> --key-file <path> [--apply] | --undo) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'bot', 'file', 'key-file', 'apply', 'undo'],
    booleanFlags: ['apply', 'undo'],
    notes: [
      'Without --apply it only says what would change. With it, each chat’s rebuilt part is saved, then replaced; everything since the move stays. --undo puts the saved part back.',
      'A chat that is working, or whose records don’t match exactly, is left as it is, with the reason. --apply and --undo work from any terminal on this computer, an agent’s too, so tell your agents not to run them.'
    ]
  }
]
