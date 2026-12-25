import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import {
  isPromptPill as isPill,
  isPromptRightToLeft as isRightToLeft,
  NativeChatPromptPillKeys as PillKeys
} from '../../../../../../shared/native-chat/input/composer/dom/prompt-pill-keys'

export { nativeChatPromptPillKey } from '../../../../../../shared/native-chat/input/composer/dom/prompt-pill-keys'

const hasPill = (block: ProseMirrorNode | null): boolean =>
  block?.children.some((node) => isPill(node)) === true

type LineMove = 'up' | 'down' | 'start' | 'end'

/** The caret place at the start or end of the caret's line, by layout. */
function lineEdge(view: EditorView, $head: ResolvedPos, end: boolean): number | null {
  const caret = view.coordsAtPos($head.pos)
  const box = view.dom.getBoundingClientRect()
  const top = (caret.top + caret.bottom) / 2
  const place = view.posAtCoords({ left: end ? box.right - 1 : box.left + 1, top })
  // The editor's padding is outside each line: the place there is between two lines.
  return place && Math.min(Math.max(place.pos, $head.start()), $head.end())
}

/** The caret place on the line above or below, by layout; null on the first or last line. */
function nextLine(view: EditorView, head: number, step: -1 | 1): number | null {
  const caret = view.coordsAtPos(head)
  const box = view.dom.getBoundingClientRect()
  // A line with a pill is taller than its caret: step on until the place is on another line.
  for (
    let top = step < 0 ? caret.top - 1 : caret.bottom + 1;
    top > box.top && top < box.bottom;
    top += step * 2
  ) {
    const place = view.posAtCoords({ left: caret.left, top })
    const line = place && view.coordsAtPos(place.pos)
    if (line && (step < 0 ? line.bottom <= caret.top + 1 : line.top >= caret.bottom - 1)) {
      // The middle of that line, not its edge, where a pill may not reach.
      const middle = (line.top + line.bottom) / 2
      return view.posAtCoords({ left: caret.left, top: middle })?.pos ?? place.pos
    }
  }
  return null
}

/**
 * Up, Down and the line start and end keys move by layout from the place before a pill, and Up and
 * Down onto a line with a pill. The browser finds no caret place before a pill: its own move stops
 * there, or lands after the pill. Up on the first line goes to its start, Down on the last to its end.
 */
export function nativeChatPromptLineKey(
  view: EditorView,
  move: LineMove,
  extend: boolean
): boolean {
  const { state } = view
  // An open picker (a mention or a command list) takes Up and Down for its rows.
  if (view.composing || isRightToLeft(view) || view.dom.getAttribute('aria-expanded') === 'true') {
    return false
  }
  const { $head, anchor } = state.selection
  const vertical = move === 'up' || move === 'down'
  const step = move === 'up' ? -1 : 1
  const ontoPill =
    vertical && hasPill(state.doc.maybeChild($head.index(0) + step)) && view.endOfTextblock(move)
  if (!isPill($head.nodeAfter) && !ontoPill) {
    return false
  }
  const target =
    (vertical ? nextLine(view, $head.pos, step) : null) ??
    lineEdge(view, $head, move === 'end' || move === 'down')
  if (target === null) {
    return false
  }
  view.dispatch(
    state.tr
      .setSelection(TextSelection.create(state.doc, extend ? anchor : target, target))
      .scrollIntoView()
  )
  return true
}

// macOS moves to a line edge with Cmd and an arrow; Home and End there scroll.
const LINE_KEYS: Record<string, LineMove> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ...(isMacUserAgent()
    ? { 'Mod-ArrowLeft': 'start', 'Mod-ArrowRight': 'end' }
    : { Home: 'start', End: 'end' })
}

export const NativeChatPromptPillKeys = PillKeys.extend({
  addKeyboardShortcuts() {
    const lineKeys = Object.entries(LINE_KEYS).flatMap(([key, move]) => [
      [key, () => nativeChatPromptLineKey(this.editor.view, move, false)],
      [`Shift-${key}`, () => nativeChatPromptLineKey(this.editor.view, move, true)]
    ])
    return { ...this.parent?.(), ...Object.fromEntries(lineKeys) }
  }
})
