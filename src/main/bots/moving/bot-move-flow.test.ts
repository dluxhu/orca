import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { botTakesWork } from '../../../shared/bots/bot-move'
import { BotMovePeer } from '../../../shared/bots/bot-move-params'
import { BotCreate } from '../../../shared/rpc-contract/bots-lifecycle-params'
import {
  cancelBotMove,
  packBotMove,
  startBotMove,
  type BotMoveBotEdit,
  type BotMoveSourceDeps
} from './bot-move-flow'
import {
  answerBotMovePeer,
  confirmBotMoveChannel,
  EMPTY_BOT_MOVE_UNPACKING,
  registerMovingBot,
  unpackBotMove,
  type BotMoveTargetDeps,
  type BotMoveTargetState
} from './bot-move-target'

function bot(id: string, name: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the flow reads only these fields of a bot.
  return {
    id,
    name,
    paused: false,
    agent: 'claude',
    avatar: null,
    members: [],
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
  } as unknown as Bot
}

function apply(current: Bot, edit: BotMoveBotEdit): Bot {
  const { move, ...rest } = edit
  const next: Bot = { ...current, ...rest }
  if (move === null) {
    delete next.move
  } else if (move !== undefined) {
    next.move = move
  }
  return next
}

/** Two computers in memory, with switches to make any step fail. */
function world() {
  const source = new Map<string, Bot>([['old-id', bot('old-id', 'reviewer')]])
  const target = new Map<string, Bot>()
  const states = new Map<string, BotMoveTargetState>()
  const fail = new Set<string>()
  const log: string[] = []
  let reachable = true
  let gate: Promise<void> = Promise.resolve()
  let ids = 0
  const check = (step: string) => {
    if (fail.has(step)) {
      throw new Error(`failed: ${step}`)
    }
  }
  const targetDeps: BotMoveTargetDeps = {
    bots: () => [...target.values()],
    update: async (id, edit) => {
      const change = edit(target.get(id)!)
      if (change.paused === false) {
        check('activate')
      }
      const next = apply(target.get(id)!, change)
      target.set(id, next)
      return next
    },
    delete: async (id) => {
      check('target-delete')
      target.delete(id)
    },
    readState: async (moveId) => states.get(moveId) ?? null,
    writeState: async (state) => {
      states.set(state.moveId, state)
    },
    unpack: async () => {
      check('unpack')
      log.push('unpacked')
    },
    forgetFiles: async () => {},
    inboxReceived: async () => 0,
    receiveChunk: async () => 0,
    undoUnpack: async () => {
      log.push('undone')
    },
    started: async () => {
      log.push('started')
    },
    now: () => 1
  }
  const sourceDeps: BotMoveSourceDeps = {
    bot: (id) => source.get(id),
    update: async (id, edit) => {
      check('source-update')
      const change = edit(source.get(id)!)
      if (change.name === 'reviewer' && fail.has('name-taken')) {
        throw new Error('bot_name_taken')
      }
      const next = apply(source.get(id)!, change)
      source.set(id, next)
      return next
    },
    callPeer: async (_server, method, params) => {
      if (!reachable) {
        throw new Error('unreachable')
      }
      if (method === 'bots.create') {
        check('create')
        // The real call's parameters: what bots.create would accept.
        const create = BotCreate.parse(params)
        const made = await registerMovingBot(
          targetDeps,
          { ...create.fromMove!, sourceDevice: 'device-a', peer: 'host-a' },
          async (move) => {
            // Born paused and moving, as bots.create makes it.
            const born = { ...bot(`new-${++ids}`, create.name), paused: true, move }
            target.set(born.id, born)
            return born
          }
        )
        check('create-answer')
        return { bot: made }
      }
      const peer = BotMovePeer.parse(params)
      const answer = await answerBotMovePeer(targetDeps, peer, 'device-a')
      if (peer.action === 'package') {
        // The target took the package, but its answer may never come back.
        check('package-answer')
      }
      return answer
    },
    notReady: async () => [],
    holdMail: async () => {
      check('hold-mail')
      log.push('held')
    },
    releaseMail: async () => {
      log.push('released')
    },
    allowPeerAsks: async () => {},
    forgetPackage: async () => {},
    disallowPeerAsks: async () => {
      log.push('disallowed')
    },
    pack: async () => {
      await gate
      check('pack')
      return { path: '/outbox/p', sha256: 'a'.repeat(64), key: 'k'.repeat(43), bytes: 10 }
    },
    newId: () => 'move-1',
    now: () => 1
  }
  const working = () =>
    [...source.values(), ...target.values()].filter((entry) => botTakesWork(entry))
  return {
    source,
    target,
    fail,
    log,
    sourceDeps,
    targetDeps,
    working,
    setReachable: (value: boolean) => {
      reachable = value
    },
    setGate: (value: Promise<void>) => {
      gate = value
    },
    states
  }
}

const newBotId = (w: ReturnType<typeof world>) => [...w.target.keys()][0]!

describe('bot move flow', () => {
  it('runs a whole move with exactly one bot working at every step', async () => {
    const w = world()
    expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    expect(w.working()).toEqual([])
    expect(w.source.get('old-id')).toMatchObject({ name: 'reviewer (old)', paused: true })
    expect(w.target.get(newBotId(w))).toMatchObject({ name: 'reviewer', paused: true })

    await expect(packBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(
      /confirmed a channel/
    )
    await expect(unpackBotMove(w.targetDeps, { botId: newBotId(w) })).rejects.toThrow(/package/)
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(w.working()).toEqual([])

    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
    expect(w.target.get(newBotId(w))?.move).toBeUndefined()
    expect(w.source.get('old-id')?.move).toMatchObject({ role: 'old', packedAt: 1 })
    expect(w.log).toEqual(['held', 'unpacked', 'started'])

    // Once the new bot runs, Cancel is refused: the old bot stays question-only.
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(/already runs/)
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('rolls back by deleting the new bot first, then resuming the old one', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })

    w.setReachable(false)
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(/Can’t reach/)
    expect(w.working()).toEqual([])

    w.setReachable(true)
    w.fail.add('target-delete')
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow()
    expect(w.working()).toEqual([])

    w.fail.delete('target-delete')
    const restored = await cancelBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(restored).toMatchObject({ name: 'reviewer', paused: false })
    expect(restored.move).toBeUndefined()
    expect(w.target.size).toBe(0)
    expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
    expect(w.log).toEqual(['held', 'released', 'disallowed'])
  })

  it('a failed unpack leaves the new bot moving, to be carried again', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    w.fail.add('unpack')
    await expect(unpackBotMove(w.targetDeps, { botId: newBotId(w) })).rejects.toThrow()
    expect(w.working()).toEqual([])
    w.fail.delete('unpack')
    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('a start that fails on either side leaves only the old bot, working as before', async () => {
    for (const step of ['create', 'source-update', 'hold-mail']) {
      const w = world()
      w.fail.add(step)
      await expect(
        startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
      ).rejects.toThrow()
      w.fail.delete(step)
      expect(w.target.size).toBe(0)
      expect(w.source.get('old-id')).toMatchObject({ name: 'reviewer', paused: false })
      expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
    }
  })

  it('a forced cancel can never let the leftover new bot start', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    w.setReachable(false)
    await cancelBotMove(w.sourceDeps, { botId: 'old-id', force: true })
    w.setReachable(true)
    await expect(packBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(/isn’t moving/)
    await expect(unpackBotMove(w.targetDeps, { botId: newBotId(w) })).rejects.toThrow()
    expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
  })

  it('only the computer that started the move may send its package or abandon it', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await expect(
      answerBotMovePeer(w.targetDeps, { action: 'abandon', moveId: 'move-1' }, 'device-x')
    ).rejects.toThrow(/Only the computer/)
    expect(w.target.size).toBe(1)
  })

  it('a second create for a move this computer knows is refused, never replacing its record', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    const known = w.states.get('move-1')
    await expect(
      registerMovingBot(
        w.targetDeps,
        {
          moveId: 'move-1',
          sourceName: 'x',
          oldBotName: 'x (old)',
          oldBotId: 'x',
          sourceDevice: 'device-x',
          peer: 'x'
        },
        async () => {
          throw new Error('never made')
        }
      )
    ).rejects.toThrow(/already known/)
    expect(w.states.get('move-1')).toEqual(known)
  })

  it('a lost answer to the create still leaves no new bot behind', async () => {
    const w = world()
    w.fail.add('create-answer')
    await expect(
      startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    ).rejects.toThrow()
    expect(w.target.size).toBe(0)
    expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
  })

  it('refuses a forced cancel once the package went out', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    w.fail.add('package-answer')
    await expect(packBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow()
    w.fail.delete('package-answer')
    w.setReachable(false)
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id', force: true })).rejects.toThrow(
      /package already went/
    )
    w.setReachable(true)
    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('a start that fails after the import retries without importing again, and blocks cancel', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    w.fail.add('activate')
    await expect(unpackBotMove(w.targetDeps, { botId: newBotId(w) })).rejects.toThrow()
    expect(w.working()).toEqual([])
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(/already runs/)
    w.fail.delete('activate')
    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.log.filter((entry) => entry === 'unpacked')).toHaveLength(1)
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('a forced cancel pressed while Pack runs waits for it, then is refused', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    let open = () => {}
    w.setGate(new Promise((resolve) => (open = resolve)))
    const packing = packBotMove(w.sourceDeps, { botId: 'old-id' })
    const cancelling = cancelBotMove(w.sourceDeps, { botId: 'old-id', force: true })
    open()
    await packing
    await expect(cancelling).rejects.toThrow(/package already went/)
    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('an unpack that stopped partway is taken back, then runs clean', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    // As a crash leaves it: the undo record of an unpack that never finished.
    const state = w.states.get('move-1')!
    w.states.set('move-1', {
      ...state,
      unpacking: { ...EMPTY_BOT_MOVE_UNPACKING, itemUids: ['x'] }
    })
    await unpackBotMove(w.targetDeps, { botId: newBotId(w) })
    expect(w.log.slice(-3)).toEqual(['undone', 'unpacked', 'started'])
    expect(w.states.get('move-1')?.unpacking).toBeUndefined()
    expect(w.working().map((entry) => entry.id)).toEqual([newBotId(w)])
  })

  it('cancel takes back a stopped unpack before deleting the new bot', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    const state = w.states.get('move-1')!
    w.states.set('move-1', { ...state, unpacking: EMPTY_BOT_MOVE_UNPACKING })
    await cancelBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(w.log).toContain('undone')
    expect(w.target.size).toBe(0)
    expect(w.working().map((entry) => entry.id)).toEqual(['old-id'])
  })

  it('cancel puts the old bot back to work even when another bot took its name', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    w.fail.add('name-taken')
    const restored = await cancelBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(restored).toMatchObject({ name: 'reviewer (old)', paused: false })
    expect(restored.move).toBeUndefined()
  })

  it('an abandoned move keeps no key and is never registered again', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(w.states.get('move-1')?.package).toBeDefined()
    await cancelBotMove(w.sourceDeps, { botId: 'old-id' })
    expect(w.states.get('move-1')).toMatchObject({ abandoned: true })
    expect(w.states.get('move-1')?.package).toBeUndefined()
    await expect(
      answerBotMovePeer(
        w.targetDeps,
        {
          action: 'package',
          moveId: 'move-1',
          sha256: 'a'.repeat(64),
          key: 'k'.repeat(43),
          bytes: 1
        },
        'device-a'
      )
    ).rejects.toThrow(/gone/)
  })
})
