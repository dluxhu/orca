import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

type SequencedMessage = { id: string; journalPosition?: { sequence: number } }

/** Where a slot's message sits in the journal, by its own position or its journal item's. */
export function nativeChatSequenceOfSlot(
  slot: NativeChatTranscriptSlot | undefined,
  subagentRows: ReadonlyMap<string, readonly { message: SequencedMessage }[]>,
  journalItems: readonly { itemId: string; sequence: number }[] | undefined
): number | undefined {
  if (!slot) {
    return undefined
  }
  const message: SequencedMessage | undefined =
    slot.kind === 'subagent' ? subagentRows.get(slot.agentId)?.[0]?.message : slot.message
  if (!message) {
    return undefined
  }
  return (
    message.journalPosition?.sequence ??
    journalItems?.find((item) => item.itemId === message.id)?.sequence
  )
}
