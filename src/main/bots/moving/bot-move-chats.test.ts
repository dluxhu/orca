import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeTranscriptFileFor, rehomeClaudeTranscript } from './bot-move-chats'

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
})
