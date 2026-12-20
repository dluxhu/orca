// The "Send with Cmd/Ctrl+Enter" row's search entry; its own file keeps chat-behavior-search.ts short.
import { translate } from '@/i18n/i18n'
import {
  getScreenSubmitAltShortcutLabel,
  getScreenSubmitShortcutLabel
} from '@/lib/keyboard/screen-submit-shortcut'

export function sendWithModEnterSearchEntry() {
  return {
    targetSectionId: 'chat-send-with-mod-enter',
    title: translate(
      'components.settings.nativeChat.sendWithModEnterTitle',
      'Send with {{shortcut}}',
      { shortcut: getScreenSubmitShortcutLabel() }
    ),
    description: translate(
      'components.settings.nativeChat.sendWithModEnterCopy',
      'Enter adds a new line instead of sending. The other way of sending, to queue or to steer, moves to {{shortcut}}.',
      { shortcut: getScreenSubmitAltShortcutLabel() }
    ),
    keywords: [
      translate('components.settings.nativeChat.sendWithModEnterSearchNewLine', 'new line'),
      translate(
        'components.settings.nativeChat.sendWithModEnterSearchShortcut',
        'keyboard shortcut'
      )
    ]
  }
}
