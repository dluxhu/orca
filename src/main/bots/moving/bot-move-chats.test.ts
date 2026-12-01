import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  botMoveChatDestination,
  claudeTranscriptFileFor,
  publishBotMoveChat,
  rehomeClaudeTranscript,
  rehomeGrokSession,
  unpublishBotMoveChat
} from './bot-move-chats'

type Written = { temp: string; destination: string; ino?: number }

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
    for (const agent of ['claude', 'grok'] as const) {
      const from = agent === 'claude' ? source : join(folder, 'session')
      if (agent === 'grok') {
        await mkdir(from, { recursive: true })
        await writeFile(join(from, 'chat_history.jsonl'), 'x\n')
      }
      // An existing destination, even an empty one, is refused and left as it was.
      const taken = join(folder, `${agent}-taken`)
      await (agent === 'claude' ? writeFile(taken, '') : mkdir(taken))
      const refused: Written = { temp: `${taken}.orca-move-m`, destination: taken }
      await expect(
        publishBotMoveChat({
          agent,
          source: from,
          temp: refused.temp,
          destination: taken,
          oldHome: '/a',
          newHome: '/b',
          owned: async (ino) => {
            refused.ino = ino
          }
        })
      ).rejects.toThrow('bot-move-transcript-exists')
      await unpublishBotMoveChat(refused)
      expect((await stat(taken)).isFile() || (await stat(taken)).isDirectory()).toBe(true)
      await expect(stat(refused.temp)).rejects.toThrow()

      // Published, then replaced by someone else: that one stays.
      const free = join(folder, `${agent}-free`)
      const mine: Written = { temp: `${free}.orca-move-m`, destination: free }
      await publishBotMoveChat({
        agent,
        source: from,
        temp: mine.temp,
        destination: free,
        oldHome: '/a',
        newHome: '/b',
        owned: async (ino) => {
          mine.ino = ino
        }
      })
      await rm(free, { recursive: true })
      await (agent === 'claude' ? writeFile(free, 'theirs') : mkdir(free))
      await unpublishBotMoveChat(mine)
      expect((await stat(free)).isFile() || (await stat(free)).isDirectory()).toBe(true)

      // Published and still ours: taken back.
      await rm(free, { recursive: true })
      await publishBotMoveChat({
        agent,
        source: from,
        temp: mine.temp,
        destination: free,
        oldHome: '/a',
        newHome: '/b',
        owned: async (ino) => {
          mine.ino = ino
        }
      })
      await unpublishBotMoveChat(mine)
      await expect(stat(free)).rejects.toThrow()
    }
  })
})
