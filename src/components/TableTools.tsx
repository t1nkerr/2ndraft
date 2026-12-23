import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, GripHorizontal, GripVertical, Table as TableIcon, Trash2 } from 'lucide-react'
import { addColumn, addRow, alignColumn, alignOf, cellDom, insertTable, isPlain, moveColumn, moveRow, placeOfCell, placeOfCursor, removeColumn, removeRow, removeTable, setWidths, type Place } from '../editor/table'

/** A box at a point of the window, moved in where it would stick out. */
function Pop({ x, y, label, onClose, children }: { x: number; y: number; label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const { offsetWidth: w, offsetHeight: h } = box.current!
    setAt({ left: Math.max(8, Math.min(x, window.innerWidth - w - 8)), top: Math.max(8, Math.min(y, window.innerHeight - h - 8)) })
  }, [x, y])
  useEffect(() => {
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])
  return createPortal(
    <div ref={box} className="menu picker table-menu" role="menu" aria-label={label} style={at ?? { left: 0, top: 0, visibility: 'hidden' }} onMouseDown={(e) => e.preventDefault()}>
      {children}
    </div>,
    document.body,
  )
}

type Part = 'row' | 'column' | 'cell'

/** What can be done with a row, a column, or both at a cell. */
function TableMenu({ editor, cell, part, x, y, onClose }: { editor: Editor; cell: HTMLElement; part: Part; x: number; y: number; onClose: () => void }) {
  const p = placeOfCell(editor, cell)
  if (!p) return null
  const item = (icon: ReactNode, name: string, act: (p: Place) => void, disabled = false) => (
    <button
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        const now = placeOfCell(editor, cell)
        onClose()
        if (now) act(now)
      }}
    >
      {icon}
      {name}
    </button>
  )
  const plain = isPlain(p.table)
  const align = alignOf(p, p.col)
  return (
    <Pop x={x} y={y} label="Table" onClose={onClose}>
      {plain && part !== 'column' && (
        <>
          {item(<ArrowUpToLine size={14} />, 'Insert row above', (p) => addRow(editor, p, p.row), !p.row)}
          {item(<ArrowDownToLine size={14} />, 'Insert row below', (p) => addRow(editor, p, p.row + 1))}
        </>
      )}
      {plain && part !== 'row' && (
        <>
          {item(<ArrowLeftToLine size={14} />, 'Insert column left', (p) => addColumn(editor, p, p.col))}
          {item(<ArrowRightToLine size={14} />, 'Insert column right', (p) => addColumn(editor, p, p.col + 1))}
          <hr />
          <div className="table-align" role="group" aria-label="Align column">
            {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]] as const).map(([to, Icon]) => (
              <button
                key={to}
                role="menuitemradio"
                aria-checked={align === to}
                className={align === to ? 'on' : ''}
                title={`Align ${to}`}
                aria-label={`Align ${to}`}
                onClick={() => {
                  const now = placeOfCell(editor, cell)
                  onClose()
                  if (now) alignColumn(editor, now, now.col, to)
                }}
              >
                <Icon size={15} />
              </button>
            ))}
          </div>
        </>
      )}
      {plain && <hr />}
      {plain && part !== 'column' && item(<Trash2 size={14} />, 'Delete row', (p) => removeRow(editor, p, p.row), !p.row)}
      {plain && part !== 'row' && item(<Trash2 size={14} />, 'Delete column', (p) => removeColumn(editor, p, p.col))}
      {part === 'cell' && item(<Trash2 size={14} />, 'Delete table', (p) => removeTable(editor, p))}
    </Pop>
  )
}

const ROWS = 8
const COLS = 10

/** In the toolbar: a new table of the size picked, or, with the cursor in a table, what can be done with it. */
export function TableButton({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<{ x: number; y: number; cell: HTMLElement | null } | null>(null)
  const [size, setSize] = useState([0, 0])
  const place = placeOfCursor(editor)
  const close = () => setOpen(null)
  return (
    <>
      <button
        ref={button}
        className={`tool ${place ? 'on' : ''}`}
        title="Table"
        aria-label="Table"
        aria-haspopup="menu"
        aria-expanded={!!open}
        onMouseDown={(e) => {
          e.preventDefault()
          // Or the open box would close on this and open again with the click.
          if (open) e.nativeEvent.stopImmediatePropagation()
        }}
        onClick={() => {
          if (open) return close()
          const b = button.current!.getBoundingClientRect()
          setSize([0, 0])
          setOpen({ x: b.left, y: b.bottom + 6, cell: place && cellDom(editor, place) })
        }}
      >
        <TableIcon size={16} />
      </button>
      {open?.cell && <TableMenu editor={editor} cell={open.cell} part="cell" x={open.x} y={open.y} onClose={close} />}
      {open && !open.cell && (
        <Pop x={open.x} y={open.y} label="Insert a table" onClose={close}>
          <div className="table-size" style={{ gridTemplateColumns: `repeat(${COLS}, 18px)` }}>
            {Array.from({ length: ROWS * COLS }, (_, i) => {
              const [r, c] = [Math.floor(i / COLS) + 1, (i % COLS) + 1]
              return (
                <button
                  key={i}
                  role="menuitem"
                  className={r <= size[0] && c <= size[1] ? 'on' : ''}
                  aria-label={`${c} × ${r}`}
                  onMouseEnter={() => setSize([r, c])}
                  onFocus={() => setSize([r, c])}
                  onClick={() => {
                    close()
                    insertTable(editor, r, c)
                    onDone()
                  }}
                />
              )
            })}
          </div>
          <p>{size[0] ? `${size[1]} × ${size[0]}` : 'Insert a table'}</p>
        </Pop>
      )}
    </>
  )
}

const NARROWEST = 48

type Drag = { kind: 'row' | 'column' | 'border'; from: number; to: number; at: number; moved: boolean }

/** Over the table under the pointer: handles for its row and column, and borders that can be dragged. */
export function TableHandles({ editor, canvas }: { editor: Editor; canvas: RefObject<HTMLDivElement | null> }) {
  const [cell, setCell] = useState<HTMLElement | null>(null)
  const [menu, setMenu] = useState<{ cell: HTMLElement; part: Part; x: number; y: number } | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const busy = useRef(false)
  busy.current = !!drag || !!menu
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const cellOf = (t: EventTarget | null) => (t as Element | null)?.closest?.<HTMLElement>('.prose td, .prose th') ?? null
    const onMove = (e: MouseEvent) => {
      // A button held down is a selection being made, unless it is ours.
      if (busy.current || e.buttons || (e.target as Element).closest('.table-tools')) return
      setCell(cellOf(e.target))
    }
    const onLeave = () => !busy.current && setCell(null)
    const onMenu = (e: MouseEvent) => {
      const c = cellOf(e.target)
      // With Shift it is the browser's own, for its spelling suggestions.
      if (!c || e.shiftKey) return
      e.preventDefault()
      setMenu({ cell: c, part: 'cell', x: e.clientX, y: e.clientY })
    }
    el.addEventListener('mousemove', onMove)
    el.addEventListener('mouseleave', onLeave)
    el.addEventListener('contextmenu', onMenu)
    return () => {
      el.removeEventListener('mousemove', onMove)
      el.removeEventListener('mouseleave', onLeave)
      el.removeEventListener('contextmenu', onMenu)
    }
  }, [canvas])

  const closeMenu = useRef(() => {
    setMenu(null)
    setCell(null)
  }).current
  const popped = menu && <TableMenu editor={editor} {...menu} onClose={closeMenu} />

  const p = cell && placeOfCell(editor, cell)
  if (!p || !canvas.current || !isPlain(p.table)) return popped
  const o = canvas.current.getBoundingClientRect()
  const { rows, cols } = { rows: p.table.childCount, cols: p.table.child(0).childCount }
  const box = (r: number, c: number) => cellDom(editor, p, r, c)?.getBoundingClientRect()
  const xs: number[] = []
  const ys: number[] = []
  for (let c = 0; c < cols; c++) xs.push((box(0, c)?.left ?? 0) - o.left)
  for (let r = 0; r < rows; r++) ys.push((box(r, 0)?.top ?? 0) - o.top)
  const end = box(rows - 1, cols - 1)
  if (!end) return popped
  xs.push(end.right - o.left)
  ys.push(end.bottom - o.top)
  const [left, right, top, bottom] = [xs[0], xs[cols], ys[0], ys[rows]]

  const nearest = (list: number[], v: number, least = 0) => list.reduce((best, n, i) => (i >= least && Math.abs(n - v) < Math.abs(list[best] - v) ? i : best), least)
  const held = (kind: Drag['kind'], from: number) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      setDrag({ kind, from, to: from, at: kind === 'row' ? e.clientY : e.clientX, moved: false })
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!drag) return
      const v = kind === 'row' ? e.clientY : e.clientX
      if (!drag.moved && Math.abs(v - drag.at) < 4) return
      // The header stays first, and is not moved itself.
      if (kind === 'row' && !from) return
      const to = kind === 'row' ? nearest(ys, e.clientY - o.top, 1) : kind === 'column' ? nearest(xs, e.clientX - o.left) : Math.max(xs[from - 1] + NARROWEST, Math.min(xs[from + 1] - NARROWEST, e.clientX - o.left))
      setDrag({ ...drag, to, moved: true })
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (!drag) return
      setDrag(null)
      if (drag.moved) {
        if (kind === 'row') moveRow(editor, p, from, drag.to)
        else if (kind === 'column') moveColumn(editor, p, from, drag.to)
        else {
          const at = xs.with(from, drag.to)
          setWidths(editor, p, at.slice(1).map((x, i) => x - at[i]))
        }
        setCell(null)
      } else if (kind !== 'border') {
        const b = e.currentTarget.getBoundingClientRect()
        setMenu({ cell: cell!, part: kind, x: b.left, y: b.bottom + 4 })
      }
    },
    onPointerCancel: () => setDrag(null),
  })
  const active = drag?.kind ?? (menu && menu.part !== 'cell' ? menu.part : null)
  return (
    <div className="table-tools">
      {active === 'column' && <div className="table-lit" style={{ left: xs[p.col], width: xs[p.col + 1] - xs[p.col], top, height: bottom - top }} />}
      {active === 'row' && <div className="table-lit" style={{ left, width: right - left, top: ys[p.row], height: ys[p.row + 1] - ys[p.row] }} />}
      {[p.col, p.col + 1].map(
        (n) =>
          n > 0 &&
          n < cols && (
            <div key={n} className="table-border" style={{ left: xs[n] - 3, top, height: bottom - top }} {...held('border', n)} />
          ),
      )}
      <button className="table-grip" aria-label="Column" style={{ left: (xs[p.col] + xs[p.col + 1]) / 2 - 13, top: top - 8, width: 26, height: 15 }} {...held('column', p.col)}>
        <GripHorizontal size={13} />
      </button>
      <button className="table-grip" aria-label="Row" style={{ left: left - 8, top: (ys[p.row] + ys[p.row + 1]) / 2 - 13, width: 15, height: 26 }} {...held('row', p.row)}>
        <GripVertical size={13} />
      </button>
      {drag?.moved && (drag.kind === 'row' ? <div className="table-drop" style={{ left, width: right - left, top: ys[drag.to] - 1, height: 3 }} /> : <div className="table-drop" style={{ left: (drag.kind === 'column' ? xs[drag.to] : drag.to) - 1, width: 3, top, height: bottom - top }} />)}
      {popped}
    </div>
  )
}
