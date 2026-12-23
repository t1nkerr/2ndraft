import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'

export interface Choice {
  id: string
  name: string
  note?: string
  icon?: ReactNode
  /** Show the name in this font. */
  font?: string
  disabled?: boolean
}

/**
 * A button that shows the current choice and opens the others right at it, above or below, wherever there is room.
 * Not the browser's own <select>: where that puts its list is out of our hands, and it can end up off the window.
 * Focus stays where it was, so choosing a text style does not lose the selection in the document.
 */
export function Picker({ value, choices, onPick, label, title, className = '', children }: { value: string; choices: Choice[]; onPick: (id: string) => void; label: string; title?: string; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const show = () => {
    setPlace(null)
    setAt(Math.max(0, choices.findIndex((c) => c.id === value)))
    setOpen(!open)
  }
  const pick = (c: Choice | undefined) => {
    if (!c || c.disabled) return
    setOpen(false)
    if (c.id !== value) onPick(c.id)
  }

  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return
    const b = button.current.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = list.current
    const below = b.bottom + 6 + h <= window.innerHeight - 8
    setPlace({ left: Math.max(8, Math.min(b.left, window.innerWidth - w - 8)), top: Math.max(8, below ? b.bottom + 6 : b.top - 6 - h) })
  }, [open, choices.length])

  useEffect(() => {
    if (!open) return
    list.current?.querySelector('.at')?.scrollIntoView({ block: 'nearest' })
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (step) {
        let i = at
        do i = (i + step + choices.length) % choices.length
        while (choices[i].disabled && i !== at)
        setAt(i)
      } else if (e.key === 'Enter' || e.key === ' ') pick(choices[at])
      else if (e.key === 'Escape') setOpen(false)
      else return void (e.key === 'Tab' && setOpen(false))
      e.preventDefault()
      e.stopPropagation()
    }
    const away = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', away)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', away)
    }
  })

  return (
    <>
      <button ref={button} type="button" className={`pill-select ${className}`} title={open ? undefined : title} aria-label={label} aria-haspopup="listbox" aria-expanded={open} onMouseDown={(e) => e.preventDefault()} onClick={show}>
        {children}
        <ChevronDown size={11} className="pill-chev" />
      </button>
      {open &&
        createPortal(
          <div ref={list} className="menu picker" role="listbox" aria-label={label} style={place ?? { left: 0, top: 0, visibility: 'hidden' }} onMouseDown={(e) => e.preventDefault()}>
            {choices.map((c, i) => (
              <button key={c.id} role="option" aria-selected={c.id === value} disabled={c.disabled} className={i === at ? 'at' : ''} onMouseMove={() => setAt(i)} onClick={() => pick(c)}>
                {c.icon}
                <span className="picker-name" style={{ fontFamily: c.font }}>
                  {c.name}
                  {c.note && <small>{c.note}</small>}
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
