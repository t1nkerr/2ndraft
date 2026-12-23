import type { Editor } from '@tiptap/core'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import { TextSelection, type Transaction } from '@tiptap/pm/state'
import { TRACK_META, makeIdGenerator, type TrackMeta } from './extensions'

/** A cell: which table it is in, and where in that. The first row is the header, which Markdown tables always have. */
export interface Place {
  pos: number
  table: PMNode
  row: number
  col: number
}
export type Align = 'left' | 'center' | 'right'

function placeAt($p: ResolvedPos): Place | null {
  for (let d = $p.depth; d > 0; d--) {
    const table = $p.node(d)
    if (table.type.name !== 'table') continue
    if ($p.depth < d + 1) return null
    return { pos: $p.before(d), table, row: $p.index(d), col: $p.index(d + 1) }
  }
  return null
}

export const placeOfCursor = (editor: Editor) => placeAt(editor.state.selection.$from)

export function placeOfCell(editor: Editor, cell: HTMLElement): Place | null {
  if (!cell.isConnected) return null
  try {
    return placeAt(editor.state.doc.resolve(editor.view.posAtDOM(cell, 0)))
  } catch {
    return null
  }
}

/** Where a cell starts. */
export function cellPos(p: Pick<Place, 'pos' | 'table'>, row: number, col: number): number {
  let at = p.pos + 1
  for (let r = 0; r < row; r++) at += p.table.child(r).nodeSize
  at += 1
  for (let c = 0; c < col; c++) at += p.table.child(row).child(c).nodeSize
  return at
}

export function cellDom(editor: Editor, p: Place, row = p.row, col = p.col): HTMLElement | null {
  const dom = editor.view.nodeDOM(cellPos(p, row, col))
  return dom instanceof HTMLElement ? dom : null
}

export const hasMark = (node: PMNode, mark: string) => node.marks.some((m) => m.type.name === mark)

/** Says that a cell's alignment is a suggestion, and what it was. */
export const alignMark = (cell: PMNode) => cell.marks.find((m) => m.type.name === 'modification' && m.attrs.attrName === 'align')

/** Suggest that a cell goes. A cell cannot have two suggestions, so one to align it another way is dropped. */
export function strikeCell(tr: Transaction, pos: number, cell: PMNode, id: string) {
  const was = alignMark(cell)
  if (was) tr.setNodeMarkup(pos, null, { ...cell.attrs, align: was.attrs.previousValue }, was.removeFromSet(cell.marks))
  tr.addNodeMark(pos, cell.type.schema.marks.deletion.create({ id }))
}

/** Whether every row has the same plain cells. One that came as HTML can have merged ones, which these commands leave alone. */
export function isPlain(table: PMNode): boolean {
  const cols = table.child(0).childCount
  let plain = true
  table.forEach((row) => {
    if (row.childCount !== cols) plain = false
    row.forEach((c) => void ((c.attrs.colspan ?? 1) !== 1 || (c.attrs.rowspan ?? 1) !== 1 ? (plain = false) : 0))
  })
  return plain
}

/**
 * A change to a table. While suggesting, whole rows and cells are marked here, as one suggestion: worked out from the
 * steps, as for text, a row could lose a cell another suggestion had put in it, and the table would be mended around that.
 */
class Change {
  tr: Transaction
  private id: string | null
  constructor(private editor: Editor) {
    this.tr = editor.state.tr
    this.id = (editor.storage as any).tracking.mode === 'suggest' ? makeIdGenerator('user')() : null
  }

  insert(pos: number, node: PMNode) {
    const { insertion } = this.editor.schema.marks
    // What is new has no other alignment to go back to.
    const was = alignMark(node)
    if (was) node = node.mark(was.removeFromSet(node.marks))
    this.tr.insert(pos, this.id && !hasMark(node, 'insertion') ? node.mark(insertion.create({ id: this.id }).addToSet(node.marks)) : node)
  }

  remove(pos: number, node: PMNode) {
    // What was only suggested is taken back.
    if (!this.id || hasMark(node, 'insertion')) this.tr.delete(pos, pos + node.nodeSize)
    else if (!hasMark(node, 'deletion')) strikeCell(this.tr, pos, node, this.id)
  }

  /** Have what is at `from` stand at `to` instead. */
  move(node: PMNode, from: number, to: number) {
    // The later place first, so that the earlier one has not moved.
    if (to > from) this.insert(to, node)
    this.remove(from, node)
    if (to < from) this.insert(to, node)
  }

  align(pos: number, node: PMNode, align: string | null) {
    const was = alignMark(node)
    const before = was ? was.attrs.previousValue : node.attrs.align
    if (node.attrs.align === align) return
    let marks = was ? was.removeFromSet(node.marks) : node.marks
    if (this.id && before !== align && !hasMark(node, 'insertion') && !hasMark(node, 'deletion'))
      marks = this.editor.schema.marks.modification.create({ id: this.id, type: 'attr', attrName: 'align', previousValue: before, newValue: align }).addToSet(marks)
    this.tr.setNodeMarkup(pos, null, { ...node.attrs, align }, marks)
  }

  done(cursor?: number) {
    if (cursor !== undefined) this.tr.setSelection(TextSelection.near(this.tr.doc.resolve(cursor)))
    this.tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta)
    this.editor.view.dispatch(this.tr)
    this.editor.view.focus()
  }
}

/** The marks every cell of a column has: that it is only suggested, or suggested to go, or to be aligned another way. */
export const columnMarks = (cell: PMNode) => cell.marks.filter((m) => m.type.name === 'insertion' || m.type.name === 'deletion' || m === alignMark(cell))

/** A new table at the cursor, with the cursor in its first cell. */
export function insertTable(editor: Editor, rows: number, cols: number) {
  const near = editor.state.selection.$from.before(1)
  editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run()
  // While suggesting, the cursor is left where the table went in.
  let at = -1
  editor.state.doc.descendants((n, pos) => {
    if (at < 0 && pos >= near && n.type.name === 'table') at = pos
    return at < 0
  })
  if (at >= 0) editor.commands.setTextSelection(at + 4)
}

export function removeTable(editor: Editor, p: Place) {
  const change = new Change(editor)
  change.remove(p.pos, p.table)
  // Something has to be left to type in.
  if (!change.tr.doc.childCount) change.tr.insert(0, editor.schema.nodes.paragraph.create())
  change.done(change.tr.doc.content.size < p.pos + 1 ? change.tr.doc.content.size : p.pos)
}

/** A new row so that it is number `at`. */
export function addRow(editor: Editor, p: Place, at: number) {
  const { nodes } = editor.schema
  const cells: PMNode[] = []
  p.table.child(Math.min(at, p.table.childCount - 1)).forEach((c) => cells.push(nodes.tableCell.createAndFill({ align: c.attrs.align, colwidth: c.attrs.colwidth }, null, columnMarks(c))!))
  let pos = p.pos + 1
  for (let r = 0; r < at; r++) pos += p.table.child(r).nodeSize
  const change = new Change(editor)
  change.insert(pos, nodes.tableRow.create(null, cells))
  change.done(pos + 1 + cells.slice(0, p.col).reduce((n, c) => n + c.nodeSize, 0) + 2)
}

/** A new column so that it is number `at`. */
export function addColumn(editor: Editor, p: Place, at: number) {
  const change = new Change(editor)
  let above = 0
  // From the last row up, so that what is still to be done has not moved.
  for (let r = p.table.childCount - 1; r >= 0; r--) {
    const like = p.table.child(r).child(Math.min(at, p.table.child(r).childCount - 1))
    const cell = like.type.createAndFill({ colwidth: like.attrs.colwidth })!
    change.insert(cellPos(p, r, at), cell)
    if (r < p.row) above += cell.nodeSize
  }
  change.done(cellPos(p, p.row, at) + above + 2)
}

export function removeRow(editor: Editor, p: Place, row: number) {
  if (p.table.childCount <= 1) return removeTable(editor, p)
  const change = new Change(editor)
  change.remove(cellPos(p, row, 0) - 1, p.table.child(row))
  change.done()
}

export function removeColumn(editor: Editor, p: Place, col: number) {
  if (p.table.child(0).childCount <= 1) return removeTable(editor, p)
  const change = new Change(editor)
  for (let r = p.table.childCount - 1; r >= 0; r--) change.remove(cellPos(p, r, col), p.table.child(r).child(col))
  change.done()
}

/** Move a row to stand before what is now number `before`. */
export function moveRow(editor: Editor, p: Place, from: number, before: number) {
  if (!from || !before || before === from || before === from + 1) return
  const starts = [p.pos + 1]
  p.table.forEach((row) => starts.push(starts.at(-1)! + row.nodeSize))
  const change = new Change(editor)
  change.move(p.table.child(from), starts[from], starts[before])
  change.done()
}

export function moveColumn(editor: Editor, p: Place, from: number, before: number) {
  if (before === from || before === from + 1) return
  const change = new Change(editor)
  for (let r = p.table.childCount - 1; r >= 0; r--) change.move(p.table.child(r).child(from), cellPos(p, r, from), cellPos(p, r, before))
  change.done()
}

export const alignOf = (p: Place, col: number): Align => p.table.child(0).child(col)?.attrs.align ?? 'left'

export function alignColumn(editor: Editor, p: Place, col: number, align: Align) {
  const change = new Change(editor)
  for (let r = 0; r < p.table.childCount; r++) change.align(cellPos(p, r, col), p.table.child(r).child(col), align === 'left' ? null : align)
  change.done()
}

/** How wide the columns are drawn. Markdown cannot say, so it is never a suggestion: it is kept with the document's comments. */
export function setWidths(editor: Editor, p: Place, widths: number[]) {
  const change = new Change(editor)
  for (let r = 0; r < p.table.childCount; r++) for (let c = 0; c < widths.length; c++) change.tr.setNodeAttribute(cellPos(p, r, c), 'colwidth', [Math.round(widths[c])])
  change.done()
}
