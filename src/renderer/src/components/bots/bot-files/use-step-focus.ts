import { useEffect, useRef } from 'react'

/** Between steps the control in use goes away or turns off, so the field to fill in takes the focus,
 *  or else the title, which is then read out. */
export function useStepFocus(
  step: string,
  field?: React.RefObject<HTMLElement | null> | null
): React.RefObject<HTMLHeadingElement | null> {
  const title = useRef<HTMLHeadingElement>(null)
  const shown = useRef(step)
  useEffect(() => {
    if (shown.current !== step) {
      shown.current = step
      const target = field?.current ?? title.current
      target?.focus()
    }
  }, [step, field])
  return title
}
