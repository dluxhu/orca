// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { createElement as h } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  clearDraftMemoryForTests,
  installNativeChatDraftRecord
} from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { DraftPencil, DraftRow } from './SidebarDraftPencil'
import type { DraftPlace } from './sidebar-draft-places'

afterEach(() => {
  cleanup()
  clearDraftMemoryForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const paneOf = (chat: number) => `tab-${chat}:11111111-1111-4111-8111-111111111111`

it('typing in a chat re-checks none of 500 sidebar rows until the draft starts or ends', async () => {
  useAppStore.setState({ settings: { ...getDefaultSettings('/home'), showSidebarDrafts: true } })
  const holds = vi.fn((chat: number, place: DraftPlace) => place.pane === paneOf(chat))
  render(
    h(
      TooltipProvider,
      null,
      Array.from({ length: 500 }, (_, chat) =>
        h(DraftRow, { key: chat, holds: (place) => holds(chat, place), children: h(DraftPencil) })
      )
    )
  )
  const type = (text: string) =>
    act(async () =>
      installNativeChatDraftRecord(paneOf(7), text ? { text, images: [], savedAt: 1 } : undefined)
    )
  await type('h')
  expect(document.querySelectorAll('[data-sidebar-draft]')).toHaveLength(1)
  holds.mockClear()
  for (let length = 2; length <= 200; length++) {
    await type('h'.repeat(length))
  }
  expect(holds).toHaveBeenCalledTimes(0)
  await type('')
  expect(document.querySelectorAll('[data-sidebar-draft]')).toHaveLength(0)
})
