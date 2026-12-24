import { useEffect, useRef, useSyncExternalStore } from 'react'
import { record } from '../shortcuts'

interface Question {
  text: string
  /** What the button that goes ahead says. */
  yes: string
  answer: (yes: boolean) => void
}

let question: Question | null = null
let listener = () => {}
const show = (next: Question | null) => {
  question = next
  listener()
}

/** Ask before something that cannot be taken back. */
export const confirm = (text: string, yes: string) =>
  new Promise<boolean>((resolve) => {
    question?.answer(false)
    const from = document.activeElement
    show({
      text,
      yes,
      answer: (ok) => {
        show(null)
        if (from instanceof HTMLElement && from.isConnected) from.focus()
        resolve(ok)
      },
    })
  })

/** The window `confirm` asks in. */
export function Confirm() {
  const q = useSyncExternalStore(
    (l) => {
      listener = l
      return () => void (listener = () => {})
    },
    () => question,
  )
  const no = useRef<HTMLButtonElement>(null)
  const yes = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!q) return
    yes.current?.focus()
    // Until it is answered, no key does anything else: not in the window behind it, nor as a shortcut.
    record((e) => {
      if (e.repeat) return
      const onNo = document.activeElement === no.current
      if (e.key === 'Escape') q.answer(false)
      else if (e.key === 'Enter' || e.key === ' ') q.answer(!onNo)
      else if (['Tab', 'ArrowLeft', 'ArrowRight'].includes(e.key)) (onNo ? yes : no).current?.focus()
    })
    return () => record(null)
  }, [q])
  if (!q) return null
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && q.answer(false)}>
      <div className="confirm" role="alertdialog" aria-modal="true" aria-label={q.text}>
        <p>{q.text}</p>
        <div>
          <button className="btn" ref={no} onClick={() => q.answer(false)}>
            Cancel
          </button>
          <button className="btn danger" ref={yes} onClick={() => q.answer(true)}>
            {q.yes}
          </button>
        </div>
      </div>
    </div>
  )
}
