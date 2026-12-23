import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'

export interface Tab {
  key: string
  /** What the tab shows before its name. */
  mark?: ReactNode
  label: string
  /** Tells apart tabs of the same name. */
  hint?: string
  /** What the tab shows after its name. */
  badge?: ReactNode
  /** Shows a dot where the close button is until the pointer is there. */
  dot?: boolean
  tip: string
  /** What renaming starts from, when that is not the label. */
  name?: string
}

interface Props {
  tabs: Tab[]
  active: string | null
  label: string
  onSelect: (key: string) => void
  onClose: (keys: string[]) => void
  onMove: (from: number, to: number) => void
  /** Lets a tab be renamed, from its right-click menu or by double-clicking it. */
  onRename?: (key: string, name: string) => void
  /** More for a tab's right-click menu. */
  actions?: (key: string) => { label: string; run: () => void }[]
}

/** The name of a tab, being typed. Enter or a click elsewhere keeps it, Esc does not. */
function TabName({ from, onDone }: { from: string; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(from)
  const input = useRef<HTMLInputElement>(null)
  const over = useRef(false)
  const done = (value: string | null) => {
    if (over.current) return
    over.current = true
    onDone(value?.trim() && value.trim() !== from ? value.trim() : null)
  }
  // After the menu it was chosen from has gone, which would take the focus along.
  useEffect(() => {
    const timer = window.setTimeout(() => input.current?.select(), 0)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <input
      ref={input}
      className="name-input tab-input"
      aria-label="Name"
      value={name}
      maxLength={120}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => done(name)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(name)
        if (e.key === 'Escape') done(null)
      }}
    />
  )
}

/** A row of tabs: click to show, drag to reorder, middle-click or × to close, right-click for more. */
export function Tabs({ tabs, active, label, onSelect, onClose, onMove, onRename, actions }: Props) {
  const strip = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null)

  const [naming, setNaming] = useState<string | null>(null)

  useLayoutEffect(() => {
    strip.current?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])

  useEffect(() => {
    if (!menu) return
    const off = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as HTMLElement).closest?.('.tab-menu')) setMenu(null)
    }
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', off)
    return () => {
      document.removeEventListener('mousedown', off)
      document.removeEventListener('keydown', off)
    }
  }, [menu])

  const choose = (run: () => void) => () => {
    setMenu(null)
    run()
  }

  return (
    <div
      className="tabs"
      role="tablist"
      aria-label={label}
      ref={strip}
      // An ordinary mouse wheel moves the row sideways.
      onWheel={(e) => {
        if (strip.current && !e.deltaX) strip.current.scrollLeft += e.deltaY
      }}
    >
      {tabs.map((t, i) => (
        <div
          key={t.key}
          className={`tab ${t.key === active ? 'on' : ''} ${drag === i ? 'dragging' : ''} ${over === i && drag !== null && drag !== i ? (drag < i ? 'drop-after' : 'drop-before') : ''}`}
          title={t.tip}
          draggable={naming !== t.key}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move'
            setDrag(i)
          }}
          onDragOver={(e) => {
            if (drag === null) return
            e.preventDefault()
            setOver(i)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (drag !== null && drag !== i) onMove(drag, i)
          }}
          onDragEnd={() => {
            setDrag(null)
            setOver(null)
          }}
          onAuxClick={(e) => e.button === 1 && onClose([t.key])}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ key: t.key, x: Math.min(e.clientX, window.innerWidth - 220), y: e.clientY })
          }}
        >
          {naming === t.key ? (
            <div className="tab-name">
              {t.mark}
              <TabName
                from={t.name ?? t.label}
                onDone={(name) => {
                  setNaming(null)
                  if (name) onRename?.(t.key, name)
                }}
              />
            </div>
          ) : (
            <button
              className="tab-name"
              role="tab"
              aria-selected={t.key === active}
              onClick={() => onSelect(t.key)}
              onDoubleClick={() => onRename && setNaming(t.key)}
            >
              {t.mark}
              <span className="tab-label">{t.label}</span>
              {t.hint && <span className="tab-hint">{t.hint}</span>}
              {t.badge}
            </button>
          )}
          <button className={`tab-close ${t.dot ? 'dot' : ''}`} aria-label={`Close ${t.label}`} title="Close" onClick={() => onClose([t.key])}>
            <X size={13} />
          </button>
        </div>
      ))}
      {menu && (
        <div className="menu tab-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
          {onRename && (
            <>
              <button onClick={choose(() => setNaming(menu.key))}>Rename</button>
              <hr />
            </>
          )}
          <button onClick={choose(() => onClose([menu.key]))}>Close</button>
          <button disabled={tabs.length < 2} onClick={choose(() => onClose(tabs.map((t) => t.key).filter((k) => k !== menu.key)))}>
            Close others
          </button>
          <button onClick={choose(() => onClose(tabs.map((t) => t.key)))}>Close all</button>
          {actions && <hr />}
          {actions?.(menu.key).map((a) => (
            <button key={a.label} onClick={choose(a.run)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
