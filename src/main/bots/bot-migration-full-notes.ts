// What a full export tells the owner beside the file: sign-ins to make again and settings that stay.
import { readFile } from 'node:fs/promises'
import * as z from 'zod'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_MIGRATION_MAX_LINE_CHARS,
  BOT_MIGRATION_MAX_LINES
} from '../../shared/bots/bot-migration-full'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { recordConnectorRequirements } from './bot-migration-export-automations'
import { botToolsPath } from './tools/bot-tools-path'

const ToolSignInsSchema = lazyZodSchema(() =>
  z.object({ servers: z.array(z.object({ name: z.string(), credential: z.string().optional() })) })
)

/** Tools whose sign-in or saved headers stay sealed on this computer. */
export async function toolsToSignIn(home: string): Promise<string[]> {
  try {
    const { servers } = ToolSignInsSchema.parse(
      JSON.parse(await readFile(botToolsPath(home), 'utf8'))
    )
    return servers.flatMap(({ name, credential }) => (credential ? [`Tool ${name}`] : []))
  } catch {
    // No tools, or a file that doesn't parse: it goes along as it is, without a list here.
    return []
  }
}

export function appsToSignIn(bot: Bot): string[] {
  const connectors: Parameters<typeof recordConnectorRequirements>[1] = []
  recordConnectorRequirements(bot, connectors)
  const names: Record<string, string> = {
    slack: 'Slack',
    linear: 'Linear',
    github: 'GitHub',
    discord: 'Discord',
    google: 'Google'
  }
  return [
    ...connectors.map((entry) => names[entry.target] ?? entry.target),
    ...(bot.telegramBots?.length ? ['Telegram'] : []),
    ...(bot.larkApps?.length ? ['Feishu/Lark'] : [])
  ]
}

/** Settings that only mean something on this computer or for its people. */
export function settingsLeftOut(bot: Bot): string[] {
  return [
    ...(bot.skillProjects?.length ? [`Linked skill projects (${bot.skillProjects.length})`] : []),
    ...(bot.projectId ? ['The project it is bound to, and the secrets of it that it may use'] : []),
    ...(bot.shares ? ['The people it is shared with'] : []),
    ...(bot.hostMcpServers ? ["This computer's own tool servers"] : []),
    ...(bot.slackMirror === false ? ['Its setting for posting your messages to Slack'] : []),
    ...(bot.paused ? ['Its pause: the new bot answers, only its automations are paused'] : [])
  ]
}

/** Lines the import reads: at most so many, each at most so long. */
export function cappedLines(lines: readonly string[]): string[] {
  const kept = lines.length > BOT_MIGRATION_MAX_LINES ? BOT_MIGRATION_MAX_LINES - 1 : lines.length
  return [
    ...lines.slice(0, kept).map((line) => line.slice(0, BOT_MIGRATION_MAX_LINE_CHARS)),
    ...(kept < lines.length ? [`and ${lines.length - kept} more`] : [])
  ]
}
