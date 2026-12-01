// What the bot's Move section in Settings reads from its host: the computers it can move to, what a
// move would carry and what it can't yet, and where a move under way stands.

/** A paired computer, as `--on` names it (`to`) and as its owner named it. */
export type BotMoveServer = { to: string; name: string }

export type BotMovePreview = {
  /** The owner's card text: size, what goes, what to update after. */
  text: string
  /** Why it can't start now, one sentence each; empty when it can. */
  blockers: string[]
}

export type BotMoveStatus =
  | { moving: false }
  | {
      moving: true
      role: 'old' | 'moving'
      /** The other computer and the bot there. */
      peer: string
      peerBot: string
      /** The new bot's side: discussing a channel, carrying, or holding a package. */
      step: 'channel' | 'carry' | 'package' | null
      /** The old bot's side: the new side's step as last read, or null when it couldn't be. */
      peerStep: string | null
      channel: string | null
      packed: boolean
      /** The old bot's owner chose to keep it: no more reminders. */
      kept: boolean
      /** Where the package is written (old side) or must be put (new side). */
      folder: string
    }

/** The step a move is at, in order, for a progress line. */
export function botMoveProgress(status: Extract<BotMoveStatus, { moving: true }>): {
  done: number
  of: number
} {
  const step = status.role === 'moving' ? status.step : status.peerStep
  const at = step === 'carry' ? 2 : step === 'package' || status.packed ? 3 : 1
  return { done: at, of: 4 }
}
