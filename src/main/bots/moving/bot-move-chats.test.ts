import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  botMoveChatDestination,
  claudeTranscriptFileFor,
  publishBotMoveChat,
  type BotMoveWrittenChat,
  rehomeClaudeTranscript,
  rehomeGrokSession,
  unpublishBotMoveChat
} from './bot-move-chats'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-chats-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('re-homing a Claude transcript', () => {
  it('rewrites only the recorded working folder, and files it where Claude looks for the new home', async () => {
    const oldHome = '/Users/a/.orca/bots/reviewer'
    const newHome = '/home/b/.orca/bots/reviewer'
    const source = join(folder, 'source.jsonl')
    const lines = [
      {
        type: 'user',
        cwd: oldHome,
        sessionId: 's1',
        message: { content: `look in ${oldHome}/memory` }
      },
      { type: 'assistant', cwd: '/elsewhere' },
      'not json',
      { type: 'summary' }
    ]
    await writeFile(
      source,
      lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')
    )
    const destination = claudeTranscriptFileFor(join(folder, 'projects'), newHome, 's1')!
    expect(destination).toBe(join(folder, 'projects', '-home-b--orca-bots-reviewer', 's1.jsonl'))
    await rehomeClaudeTranscript({
      sourcePath: source,
      destinationPath: destination,
      oldHome,
      newHome
    })
    const out = (await readFile(destination, 'utf8')).trimEnd().split('\n')
    expect(out).toHaveLength(4)
    const first = JSON.parse(out[0]!)
    expect(first.cwd).toBe(newHome)
    // History naming the old home in its text stays as it was.
    expect(first.message.content).toBe(`look in ${oldHome}/memory`)
    expect(JSON.parse(out[1]!).cwd).toBe('/elsewhere')
    expect(out[2]).toBe('not json')

    await expect(
      rehomeClaudeTranscript({ sourcePath: source, destinationPath: destination, oldHome, newHome })
    ).rejects.toThrow('bot-move-transcript-exists')
  })

  it('keeps a character split across two reads whole', async () => {
    const source = join(folder, 'wide.jsonl')
    // The default read size is 64 KiB: the two bytes of "é" land on both sides of it.
    const text = `${'a'.repeat(64 * 1024 - 1)}é\n`
    await writeFile(source, text)
    const destination = join(folder, 'out', 'wide.jsonl')
    await rehomeClaudeTranscript({
      sourcePath: source,
      destinationPath: destination,
      oldHome: '/x',
      newHome: '/y'
    })
    expect(await readFile(destination, 'utf8')).toBe(text)
  })

  it('files a Grok session under the new home, its summary pointing there, the rest as it was', async () => {
    const oldHome = '/Users/a/.orca/bots/reviewer'
    const newHome = '/home/b/.orca/bots/reviewer'
    const source = join(folder, 'session')
    await mkdir(join(source, 'notes'), { recursive: true })
    const history = `${JSON.stringify({ role: 'user', text: `look in ${oldHome}` })}\n`
    await writeFile(join(source, 'chat_history.jsonl'), history)
    await writeFile(
      join(source, 'summary.json'),
      JSON.stringify({ info: { id: 's1', cwd: oldHome } })
    )
    await writeFile(join(source, 'notes', 'todo.md'), '- pack\n')
    const destination = botMoveChatDestination(
      { agent: 'grok', providerSessionId: 's1' },
      newHome,
      {
        claudeProjects: join(folder, 'claude'),
        grokSessions: join(folder, 'grok')
      }
    )!
    expect(destination).toBe(join(folder, 'grok', encodeURIComponent(newHome), 's1'))
    await rehomeGrokSession({ sourceFolder: source, destination, oldHome, newHome })
    expect(JSON.parse(await readFile(join(destination, 'summary.json'), 'utf8')).info).toEqual({
      id: 's1',
      cwd: newHome
    })
    expect(await readFile(join(destination, 'chat_history.jsonl'), 'utf8')).toBe(history)
    expect(await readFile(join(destination, 'notes', 'todo.md'), 'utf8')).toBe('- pack\n')
    await expect(
      rehomeGrokSession({ sourceFolder: source, destination, oldHome, newHome })
    ).rejects.toThrow('bot-move-transcript-exists')
  })

  it('publishes only where nothing is, and takes back only what it published', async () => {
    const source = join(folder, 'source.jsonl')
    await writeFile(source, `${JSON.stringify({ cwd: '/a' })}\n`)
    const session = join(folder, 'session')
    await mkdir(session, { recursive: true })
    await writeFile(join(session, 'chat_history.jsonl'), 'x\n')
    const publish = (agent: 'claude' | 'grok', written: BotMoveWrittenChat) =>
      publishBotMoveChat({
        agent,
        source: agent === 'claude' ? source : session,
        written,
        oldHome: '/a',
        newHome: '/b',
        owned: async () => {}
      })
    for (const agent of ['claude', 'grok'] as const) {
      // An existing destination, even an empty one, is refused and left as it was.
      const taken = join(folder, `${agent}-taken`)
      await (agent === 'claude' ? writeFile(taken, '') : mkdir(taken))
      const refused: BotMoveWrittenChat = { temp: `${taken}.orca-move-m`, destination: taken }
      await expect(publish(agent, refused)).rejects.toThrow('bot-move-transcript-exists')
      await unpublishBotMoveChat(refused)
      expect(await stat(taken)).toBeTruthy()
      await expect(stat(refused.temp)).rejects.toThrow()

      // Published and still the move's own: taken back whole.
      const free = join(folder, `${agent}-free`)
      const mine: BotMoveWrittenChat = { temp: `${free}.orca-move-m`, destination: free }
      await publish(agent, mine)
      await unpublishBotMoveChat(mine)
      await expect(stat(free)).rejects.toThrow()
    }

    // A transcript replaced after publishing is someone else's: it stays.
    const replaced = join(folder, 'claude-replaced')
    const claudeChat: BotMoveWrittenChat = {
      temp: `${replaced}.orca-move-m`,
      destination: replaced
    }
    await publish('claude', claudeChat)
    await rm(replaced)
    await writeFile(replaced, 'theirs')
    await unpublishBotMoveChat(claudeChat)
    expect(await readFile(replaced, 'utf8')).toBe('theirs')

    // A file another adds to the published session folder stays, and so does the folder.
    const shared = join(folder, 'grok-shared')
    const grokChat: BotMoveWrittenChat = { temp: `${shared}.orca-move-m`, destination: shared }
    await publish('grok', grokChat)
    await writeFile(join(shared, 'theirs.txt'), 'theirs')
    await unpublishBotMoveChat(grokChat)
    expect(await readFile(join(shared, 'theirs.txt'), 'utf8')).toBe('theirs')
    await expect(stat(join(shared, 'chat_history.jsonl'))).rejects.toThrow()
  })
})
