import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { NATIVE_CHAT_NOTICE_COPY } from '../../../../shared/native-chat/transcript/notices/native-chat-notice'
import { claudeRecord } from './claude-structured-item-translation'

/** The divider row for Claude's compact boundary. Stream frames use `compact_metadata`; transcript records use `compactMetadata`. */
export function claudeCompactionRow(frame: Record<string, unknown>): AgentJournalStatusItem | null {
  if (frame.type !== 'system' || frame.subtype !== 'compact_boundary') {
    return null
  }
  const metadata = claudeRecord(frame.compact_metadata) ?? claudeRecord(frame.compactMetadata)
  return {
    kind: 'status',
    text:
      metadata?.trigger === 'auto'
        ? NATIVE_CHAT_NOTICE_COPY.compactionAutomatic
        : NATIVE_CHAT_NOTICE_COPY.compaction,
    presentation: 'compaction'
  }
}
