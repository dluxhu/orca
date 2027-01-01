import { act } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { promptText } from './native-chat-prompt-document'
import { promptTextContent } from '../../../../store/native-chat/drafts/native-chat-prompt-document-text'

export function promptEditor(element: HTMLElement): Editor {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt editor puts its Tiptap editor on this element.
  return (element as HTMLElement & { editor: Editor }).editor
}

export function promptValue(element: HTMLElement): string {
  return promptText(promptEditor(element).state.doc)
}

export function changePrompt(element: HTMLElement, value: string): void {
  act(() => {
    promptEditor(element).commands.setContent(promptTextContent(value))
  })
}
