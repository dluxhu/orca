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
  importBotMoveRowsOnce,
  markNewBotMoving,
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
    started: async () => {
      log.push('started')
    },
    now: () => 1
  }
  const sourceDeps: BotMoveSourceDeps = {
    bot: (id) => source.get(id),
    update: async (id, edit) => {
      check('source-update')
      const next = apply(source.get(id)!, edit(source.get(id)!))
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
        const made = bot(`new-${++ids}`, create.name)
        target.set(made.id, made)
        await markNewBotMoving(targetDeps, made, {
          ...create.fromMove!,
          sourceDevice: 'device-a',
          peer: 'host-a'
        })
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
    expect(w.log).toEqual(['held', 'released'])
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

  it('an unpack that stopped partway through its rows is never repeated', async () => {
    const w = world()
    await startBotMove(w.sourceDeps, { botId: 'old-id', server: 'host-b', sourceName: 'host-a' })
    await confirmBotMoveChannel(w.targetDeps, { botId: newBotId(w), channel: 'SSH' })
    await packBotMove(w.sourceDeps, { botId: 'old-id' })
    const state = w.states.get('move-1')!
    w.states.set('move-1', { ...state, importing: true })
    await expect(unpackBotMove(w.targetDeps, { botId: newBotId(w) })).rejects.toThrow(
      /partway|stopped/
    )
    expect(w.log).not.toContain('unpacked')
    await expect(cancelBotMove(w.sourceDeps, { botId: 'old-id' })).rejects.toThrow(/already runs/)
    expect(w.working()).toEqual([])
  })
})

describe('the target’s row import', () => {
  const state: BotMoveTargetState = {
    moveId: 'm',
    botId: 'b',
    sourceDevice: 'd',
    oldBotId: 'o',
    oldBotName: 'o (old)',
    sourceName: 'host-a'
  }
  const run = async (failure: { at: 'work' | 'items'; rolledBack: boolean }) => {
    let saved: BotMoveTargetState = state
    let dropped = false
    const lost = new Error('no answer')
    await importBotMoveRowsOnce({
      state,
      writeState: async (next) => {
        saved = next
      },
      importWork: async () => {
        if (failure.at === 'work') {
          throw lost
        }
      },
      importItems: async () => {
        if (failure.at === 'items') {
          throw lost
        }
      },
      dropWork: async () => {
        dropped = true
      },
      rolledBack: () => failure.rolledBack
    }).catch(() => undefined)
    return { importing: saved.importing === true, dropped }
  }

  it('keeps its mark when a store’s answer was lost, since the write may have landed', async () => {
    expect(await run({ at: 'items', rolledBack: false })).toEqual({
      importing: true,
      dropped: false
    })
    expect(await run({ at: 'work', rolledBack: false })).toEqual({
      importing: true,
      dropped: false
    })
  })

  it('takes the mark back when the store refused and rolled back', async () => {
    expect(await run({ at: 'items', rolledBack: true })).toEqual({
      importing: false,
      dropped: true
    })
    expect(await run({ at: 'work', rolledBack: true })).toEqual({
      importing: false,
      dropped: false
    })
  })
})
