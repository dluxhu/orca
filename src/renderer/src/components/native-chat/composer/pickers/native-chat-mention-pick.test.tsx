// @vitest-environment happy-dom
import { render, renderHook, act } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgentReferencePillContent,
  insertAgentReferences,
  NativeChatAgentReference
} from '../editor/native-chat-agent-reference'
import type { NativeChatComposerInput } from '../editor/native-chat-composer-input'
import { promptText, promptTextOffset } from '../editor/native-chat-prompt-document'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { splitAgentReferenceNotes } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import {
  restoreNativeChatAgentReferences,
  serializeNativeChatAgentReferences
} from './native-chat-agent-reference-send'
import {
  completeNativeChatMention,
  nativeChatMentionSessionValue,
  type NativeChatMentionSession
} from './native-chat-mentions'
import { NativeChatMentionLabel } from './NativeChatMentionLabel'
import { NativeChatMentionMenu } from './NativeChatAutocompleteMenus'
import { useNativeChatMentionRowKeeper } from './use-native-chat-mention-row-keeper'

const session = {
  kind: 'chat' as const,
  label: 'Release notes',
  address: 'orca_session_id:chat_aaaaaaaa',
  hostKey: 'local',
  detail: 'repo/main'
}

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()))

// The same text glue NativeChatPromptEditor gives the composer.
type PickInput = Pick<NativeChatComposerInput, 'value' | 'selectionStart' | 'insertAgentReferences'>

function composer(text: string): { editor: Editor; input: PickInput } {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [StarterKit, NativeChatAgentReference],
    content: promptTextContent(text)
  })
  editors.push(editor)
  editor.commands.focus('end')
  const input: PickInput = {
    get value() {
      return promptText(editor.state.doc)
    },
    get selectionStart() {
      return promptTextOffset(editor.state.doc, editor.state.selection.from)
    },
    insertAgentReferences: (references, replace) =>
      insertAgentReferences(editor, references, replace)
  }
  return { editor, input }
}

function pick(input: PickInput, item: NativeChatMentionSession) {
  const commit = vi.fn()
  completeNativeChatMention(input, item, [input.value, input.selectionStart ?? 0], commit)
  return commit
}

const chips = (editor: Editor) =>
  (editor.getJSON().content?.[0]?.content ?? []).filter(
    (node) => node.type === 'nativeChatAgentReference'
  )

describe('picking a session from the @ menu', () => {
  it('puts a chat chip where the token was, and the send note mails the chat', () => {
    const { editor, input } = composer('ask @rel')
    const commit = pick(input, session)
    expect(input.value).not.toContain('@rel')
    expect(commit).toHaveBeenCalledWith({ draft: input.value, caret: input.selectionStart })
    expect(chips(editor)).toEqual([
      expect.objectContaining({ attrs: expect.objectContaining({ kind: 'chat' }) })
    ])
    expect(serializeNativeChatAgentReferences(input.value, editor.getJSON())).toContain(
      'orca orchestration send --to orca_session_id:chat_aaaaaaaa --subject'
    )
  })

  it('names the host on a chip from another host, and the send note mails it there', () => {
    const { editor, input } = composer('ask @rel')
    pick(input, { ...session, hostKey: 'local:laptop', environment: 'laptop' })
    expect(chips(editor)).toEqual([
      expect.objectContaining({
        attrs: expect.objectContaining({ label: 'Release notes (laptop)', environment: 'laptop' })
      })
    ])
    expect(serializeNativeChatAgentReferences(input.value, editor.getJSON())).toContain(
      'orca orchestration send --on laptop --to orca_session_id:chat_aaaaaaaa --subject'
    )
  })

  it('keeps the typed token when the session is already a chip', () => {
    const { editor, input } = composer('ask @rel')
    pick(input, session)
    editor.commands.insertContent('@rel')
    const before = input.value
    const commit = pick(input, session)
    expect(commit).not.toHaveBeenCalled()
    expect(input.value).toBe(before)
    expect(input.value.endsWith('@rel')).toBe(true)
    expect(chips(editor)).toHaveLength(1)
  })

  it('sends the same words again once a sent answer is a draft again', () => {
    const { editor, input } = composer('ask @rel')
    pick(input, { ...session, label: 'Plan' })
    editor.commands.insertContent('or @x')
    pick(input, {
      ...session,
      label: 'Plan [v2]',
      address: 'orca_session_id:chat_bbbbbbbb',
      hostKey: 'local:laptop',
      environment: 'laptop'
    })
    editor.commands.insertContent('not @Planner')
    const sent = serializeNativeChatAgentReferences(input.value, editor.getJSON())
    const { body, mentions } = splitAgentReferenceNotes(sent)!
    expect(mentions).toHaveLength(2)
    const draft = restoreNativeChatAgentReferences(promptTextContent(body), mentions, 'local')
    expect(draft.text).toBe(input.value)
    expect(serializeNativeChatAgentReferences(draft.text, draft.document)).toBe(sent)
  })
})

function useRows(items: string[], editKey: string) {
  const [active, setActive] = useState(0)
  useNativeChatMentionRowKeeper(items, editKey, setActive)
  return { active, setActive }
}

describe('mention rows that arrive with no edit', () => {
  it('keep the highlighted row until the next edit', () => {
    const row = nativeChatMentionSessionValue(session)
    const initialProps: { items: string[]; editKey: string } = {
      items: ['a.ts', 'b.ts'],
      editKey: '1'
    }
    const view = renderHook(({ items, editKey }) => useRows(items, editKey), { initialProps })
    act(() => view.result.current.setActive(1))
    view.rerender({ items: [row, 'a.ts', 'b.ts'], editKey: '1' })
    expect(view.result.current.active).toBe(2)
    act(() => view.result.current.setActive(0))
    view.rerender({ items: ['b.ts', row], editKey: '2' })
    expect(view.result.current.active).toBe(0)
  })
})

describe('the same session id on two hosts', () => {
  const laptop = { ...session, hostKey: 'local:laptop', environment: 'laptop' }

  it('keeps the highlighted row on its own host when a late list arrives', () => {
    const initialProps: { items: string[]; editKey: string } = {
      items: [nativeChatMentionSessionValue(laptop)],
      editKey: '1'
    }
    const view = renderHook(({ items, editKey }) => useRows(items, editKey), { initialProps })
    view.rerender({
      items: [nativeChatMentionSessionValue(session), nativeChatMentionSessionValue(laptop)],
      editKey: '1'
    })
    expect(view.result.current.active).toBe(1)
  })

  it('renders one menu row for each host, with no duplicate key', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const menu = render(
      <NativeChatMentionMenu
        mention={{
          files: [session, laptop].map(nativeChatMentionSessionValue),
          loading: false,
          failed: false,
          sessions: [session, laptop]
        }}
        activeIndex={0}
        listboxId="mentions"
        onChoose={() => {}}
      />
    )
    expect(menu.getAllByRole('option').map((row) => row.textContent)).toEqual([
      'Release notes Chat · This host · repo/main',
      'Release notes Chat · laptop · repo/main'
    ])
    expect(errors.mock.calls.flat().join(' ')).not.toContain('same key')
    errors.mockRestore()
  })
})

describe('what a screen reader hears', () => {
  it('names a session row by name, kind, host and workspace', () => {
    const row = render(
      <button type="button">
        <NativeChatMentionLabel item={session} />
      </button>
    )
    expect(row.getByRole('button').textContent).toBe('Release notes Chat · This host · repo/main')
    expect(row.getByRole('button', { name: 'Release notes Chat This host repo/main' })).toBeTruthy()
    const remote = render(
      <button type="button">
        <NativeChatMentionLabel item={{ ...session, environment: 'laptop' }} />
      </button>
    )
    expect(remote.getByRole('button', { name: 'Release notes Chat laptop repo/main' })).toBeTruthy()
  })

  it('says the kind of a chat or terminal chip', () => {
    const spoken = (view: ReturnType<typeof render>) =>
      view.container.querySelector('.sr-only')?.textContent
    const chat = render(
      <AgentReferencePillContent label="Release notes" kind="chat" selected={false} />
    )
    expect(spoken(chat)).toBe('Chat: Release notes')
    const terminal = render(
      <AgentReferencePillContent label="Runner" kind="terminal" selected={false} />
    )
    expect(spoken(terminal)).toBe('Terminal: Runner')
    const crew = render(<AgentReferencePillContent label="Worker" kind={null} selected={false} />)
    expect(spoken(crew)).toBe('Agent: Worker')
  })
})
