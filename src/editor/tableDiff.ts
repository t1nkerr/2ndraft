import type { Editor } from '@tiptap/core'
import type { Mark, Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import type { Author, EditMode } from '../../shared/types'
import { nodeKey } from './diff'
import { TRACK_META, makeIdGenerator, type TrackMeta } from './extensions'
import { alignMark, cellPos, columnMarks, hasMark, isPlain, strikeCell } from './table'

/** What a table is to become, and which of its rows and columns each of the new ones was, if any. */
export interface TablePlan {
  target: PMNode
  rows: (number | null)[]
  cols: (number | null)[]
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** How much two lists have in common, from 0 to 1. */
function shared(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 1
  const left = new Map<string, number>()
  for (const x of a) left.set(x, (left.get(x) ?? 0) + 1)
  let common = 0
  for (const x of b) {
    const n = left.get(x) ?? 0
    if (n) common++, left.set(x, n - 1)
  }
  return (2 * common) / (a.length + b.length)
}

/** For each of the new ones the old one it was, in their order, so that the most is alike. */
function pairUp(old: number, now: number, alike: (i: number, j: number) => number, least: number): (number | null)[] {
  const score = Array.from({ length: old }, (_, i) => Array.from({ length: now }, (_, j) => alike(i, j)))
  const best = Array.from({ length: old + 1 }, () => new Float64Array(now + 1))
  for (let i = old - 1; i >= 0; i--)
    for (let j = now - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] >= least ? best[i + 1][j + 1] + score[i][j] : 0)
  const out: (number | null)[] = Array(now).fill(null)
  let i = 0
  let j = 0
  while (i < old && j < now) {
    if (score[i][j] >= least && best[i][j] === best[i + 1][j + 1] + score[i][j]) out[j++] = i++
    else if (best[i][j] === best[i + 1][j]) i++
    else j++
  }
  return out
}

/** Give what is new in one place and gone from another, but the same, back what it was: it was moved. */
function findMoved(from: (number | null)[], old: string[], now: string[]) {
  const gone = new Set(old.keys())
  for (const i of from) if (i !== null) gone.delete(i)
  from.forEach((was, j) => {
    if (was !== null || !now[j].trim()) return
    const i = [...gone].find((i) => old[i] === now[j])
    if (i === undefined) return
    from[j] = i
    gone.delete(i)
  })
}

interface Found {
  pos: number
  node: PMNode
  in: string
}
const tablesIn = (doc: PMNode) => {
  const out: Found[] = []
  doc.descendants((node, pos, parent) => {
    if (node.type.name === 'table') out.push({ pos, node, in: parent!.type.name })
    return !node.isTextblock && node.type.name !== 'table'
  })
  return out
}

/** The tables of a document that are still there in another version of it, with what became of their rows and columns. */
export function sameTables(old: PMNode, target: PMNode): { pos: number; to: PMNode; plan: TablePlan | null }[] {
  const [a, b] = [tablesIn(old), tablesIn(target)]
  const headings = (t: PMNode) => grid(t)[0].map(said).filter(Boolean)
  const all = (t: PMNode) => grid(t).flat().flatMap((c) => words(said(c)))
  const alike = (x: Found, y: Found) => (x.in !== y.in ? 0 : nodeKey(x.node) === nodeKey(y.node) ? 2 : Math.max(shared(headings(x.node), headings(y.node)), shared(all(x.node), all(y.node))))
  return pairUp(a.length, b.length, (i, j) => alike(a[i], b[j]), 0.4).flatMap((i, j) =>
    i === null || nodeKey(a[i].node) === nodeKey(b[j].node) ? [] : [{ pos: a[i].pos, to: b[j].node, plan: compareTables(a[i].node, b[j].node) }],
  )
}

const grid = (table: PMNode) => Array.from({ length: table.childCount }, (_, r) => Array.from({ length: table.child(r).childCount }, (_, c) => table.child(r).child(c)))
const said = (cell: PMNode) => cell.textContent.trim()

/** Work out which rows and columns of a table are still there in another version of it. Null when that cannot be told. */
export function compareTables(old: PMNode, target: PMNode): TablePlan | null {
  if (!isPlain(old) || !isPlain(target)) return null
  const [a, b] = [grid(old), grid(target)]
  const column = (g: PMNode[][], c: number) => g.slice(1).map((row) => said(row[c])).filter(Boolean)
  const cols = pairUp(
    a[0].length,
    b[0].length,
    (i, j) => {
      const [h, k] = [said(a[0][i]), said(b[0][j])]
      const [x, y] = [column(a, i), column(b, j)]
      const same = x.length || y.length ? shared(x, y) : h || k ? 0 : 1
      return h && h === k ? 1 + same : same
    },
    0.5,
  )
  findMoved(cols, a[0].map((_, c) => a.map((r) => said(r[c])).join('\n')), b[0].map((_, c) => b.map((r) => said(r[c])).join('\n')))
  const kept = cols.flatMap((i, j) => (i === null ? [] : [[i, j]]))
  const rows = pairUp(
    a.length,
    b.length,
    (i, j) => {
      // The header is the header, whatever it says.
      if (!i || !j) return i === j ? 1000 : 0
      let sum = 0
      let of = 0
      for (const [n, [x, y]] of kept.entries()) {
        const [s, t] = [said(a[i][x]), said(b[j][y])]
        if (!s && !t) continue
        // What a row is about mostly stands first in it.
        const weight = n ? 1 : 2
        of += weight
        sum += weight * (s === t ? 1 : shared(words(s), words(t)) * 0.9)
      }
      return of ? sum / of : 0.5
    },
    0.4,
  )
  findMoved(rows, a.map((r) => kept.map(([i]) => said(r[i])).join('\n')), b.map((r) => kept.map(([, j]) => said(r[j])).join('\n')))
  return { target, rows, cols }
}

/** The longest run of them that is still in its old order: those stay where they are, the others are moved. */
function staying(from: (number | null)[]): Set<number> {
  const best: number[][] = []
  from.forEach((was, j) => {
    if (was === null) return void (best[j] = [])
    let before: number[] = []
    for (let i = 0; i < j; i++) if (from[i] !== null && from[i]! < was && best[i].length > before.length) before = best[i]
    best[j] = [...before, j]
  })
  return new Set(best.reduce((a, b) => (b.length > a.length ? b : a), []))
}

/** One of a table's rows or columns as it stands in the editor, or a new one between them. */
type Lane = { live: number; now: number | null; gone: string | null } | { live: null; now: number; id: string; was: number | null }

/**
 * Lay out what is there and what is new side by side. `seen` are the ones in the editor that are not already
 * suggested to go, which are the ones the plan speaks of. What is new or gone in one place is one suggestion,
 * and so is something moved, at both its ends.
 */
function lanes(count: number, seen: number[], from: (number | null)[], newId: () => string): Lane[] {
  const stay = staying(from)
  const ids = new Map<string, string>()
  const idFor = (key: string) => ids.get(key) ?? (ids.set(key, newId()), ids.get(key)!)
  const moved = new Set(from.filter((was, j) => was !== null && !stay.has(j)))
  const nowOf = new Map([...stay].map((j) => [seen[from[j]!], j]))
  const out: Lane[] = []
  let j = 0
  let place = 0
  const add = (until: number) => {
    for (; j < until; j++) out.push({ live: null, now: j, was: from[j], id: idFor(from[j] === null ? `at${place}` : `move${from[j]}`) })
  }
  for (let live = 0; live < count; live++) {
    const now = nowOf.get(live)
    if (now !== undefined) {
      add(now)
      j = now + 1
      place++
      out.push({ live, now, gone: null })
    } else {
      const was = seen.indexOf(live)
      out.push({ live, now: null, gone: was < 0 ? null : idFor(moved.has(was) ? `move${was}` : `at${place}`) })
    }
  }
  add(from.length)
  return out
}

/**
 * Make a table in the editor have the rows and columns of the plan, and their alignment. The text of the cells that
 * stay is left as it is. `old` is the table as it would read with every suggestion accepted.
 * Returns how many changes that took, or null when there were none, or it cannot be done in place.
 */
export function reshape(editor: Editor, pos: number, old: PMNode, plan: TablePlan, by: { author: Author; mode: EditMode }, after?: Transaction): { changes: number; tr: Transaction } | null {
  const table = editor.state.doc.nodeAt(pos)
  if (table?.type.name !== 'table' || !isPlain(table) || plan.rows[0] !== 0) return null
  const { insertion, deletion, modification } = editor.schema.marks
  const { tableRow, tableCell, tableHeader } = editor.schema.nodes
  // In a table that is itself only suggested, there is nothing to go back to.
  const suggest = by.mode === 'suggest' && !hasMark(table, 'insertion')
  const head = table.child(0)
  const seen = (n: PMNode) => Array.from({ length: n.childCount }, (_, i) => i).filter((i) => !hasMark(n.child(i), 'deletion'))
  const [seenRows, seenCols] = [seen(table), seen(head)]
  if (seenRows.length !== old.childCount || seenCols.length !== old.child(0).childCount) return null

  const newId = makeIdGenerator(by.author)
  const rows = lanes(table.childCount, seenRows, plan.rows, newId)
  const cols = lanes(head.childCount, seenCols, plan.cols, newId)
  const used = new Set<string>()
  const mark = (id: string, type: typeof insertion, on: readonly Mark[] = []) => (used.add(id), suggest ? type.create({ id }).addToSet(on) : on)
  /** Whether it really goes, not only as a suggestion: also when it was one itself. */
  const goes = (n: PMNode) => !suggest || hasMark(n, 'insertion')
  const width = (c: number) => head.child(Math.min(c, head.childCount - 1)).attrs.colwidth
  const alignOf = (now: number) => plan.target.child(0).child(now).attrs.align
  const place = { pos, table }
  const { tr } = editor.state

  /** What says of a column that stays that its alignment is a suggestion. The same for all its cells. */
  const aligned = new Map<number, readonly Mark[]>()
  for (const col of cols) {
    if (col.live === null || col.now === null) continue
    const h = head.child(col.live)
    const was = alignMark(h)
    const before = was ? was.attrs.previousValue : h.attrs.align
    const align = alignOf(col.now)
    if (h.attrs.align === align) aligned.set(col.live, was ? [was] : [])
    else {
      const id = newId()
      used.add(id)
      const tell = suggest && before !== align && !hasMark(h, 'insertion')
      aligned.set(col.live, tell ? [modification.create({ id, type: 'attr', attrName: 'align', previousValue: before, newValue: align })] : [])
    }
  }
  const lasting = (cell: PMNode) => cell.marks.filter((m) => m !== alignMark(cell))

  /** The content of a cell of the plan: as it was, with the comments in it, where it says the same. */
  const content = (now: number, col: number) => {
    const next = plan.target.child(now).child(col)
    const [r, c] = [plan.rows[now], plan.cols[col]]
    const was = r === null || c === null ? null : old.child(r).child(c)
    return was && nodeKey(was) === nodeKey(next.type === was.type ? next : was.type.create(next.attrs, next.content)) ? was.content : next.content
  }

  const rowStarts = [pos + 1]
  table.forEach((row) => rowStarts.push(rowStarts.at(-1)! + row.nodeSize))
  // From the end back, so that what is still to be done has not moved.
  let next = table.childCount
  for (const lane of rows.toReversed()) {
    if (lane.live === null) {
      const cells: PMNode[] = []
      for (const [n, col] of cols.entries()) {
        const attrs = { colwidth: width(col.live ?? n) }
        if (col.now !== null) {
          const marks = col.live === null ? mark(col.id, insertion) : [...aligned.get(col.live)!, ...lasting(head.child(col.live))]
          cells.push(tableCell.create({ ...attrs, align: alignOf(col.now) }, content(lane.now, col.now), marks))
        } else if (col.live !== null) {
          const h = head.child(col.live)
          if (col.gone && goes(h)) continue
          // The column is there until its own suggestion is settled; a row that is only moved still has its text in it.
          const was = lane.was === null ? null : table.child(seenRows[lane.was]).child(col.live)
          cells.push(tableCell.create({ ...attrs, align: col.gone ? (alignMark(h) ? alignMark(h)!.attrs.previousValue : h.attrs.align) : h.attrs.align }, was?.content ?? tableCell.createAndFill()!.content, col.gone ? mark(col.gone, deletion) : columnMarks(h)))
        }
      }
      tr.insert(rowStarts[next], tableRow.create(null, cells, mark(lane.id, insertion)))
      continue
    }
    next = lane.live
    const row = table.child(lane.live)
    const start = rowStarts[lane.live]
    if (lane.gone && goes(row)) {
      used.add(lane.gone)
      tr.delete(start, start + row.nodeSize)
      continue
    }
    const type = lane.live ? tableCell : tableHeader
    let at = row.childCount
    for (const col of cols.toReversed()) {
      if (col.live === null) {
        const inner = lane.now !== null ? content(lane.now, col.now) : col.was !== null ? row.child(seenCols[col.was]).content : type.createAndFill()!.content
        tr.insert(cellPos(place, lane.live, at), type.create({ align: alignOf(col.now), colwidth: width(at) }, inner, mark(col.id, insertion)))
        continue
      }
      at = col.live
      const cell = row.child(at)
      const cellAt = cellPos(place, lane.live, at)
      if (col.gone) {
        used.add(col.gone)
        if (goes(head.child(at))) tr.delete(cellAt, cellAt + cell.nodeSize)
        else strikeCell(tr, cellAt, cell, col.gone)
      } else if (col.now !== null && head.child(at).attrs.align !== alignOf(col.now))
        tr.setNodeMarkup(cellAt, null, { ...cell.attrs, align: alignOf(col.now) }, aligned.get(at)!.reduce((on, m) => m.addToSet(on), lasting(cell) as readonly Mark[]))
    }
    if (lane.gone) tr.addNodeMark(start, mark(lane.gone, deletion)[0])
  }
  if (!tr.docChanged) return null
  tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta)
  // One step to undo, with what came before it.
  if (after) tr.setMeta('appendedTransaction', after)
  editor.view.dispatch(tr)
  return { changes: used.size, tr }
}
