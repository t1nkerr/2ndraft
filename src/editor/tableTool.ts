import type { Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model'
import type { Author, EditMode, TableEdit } from '../../shared/types'
import { applyDoc, parseMarkdown, proposed, serializeDoc } from './doc'
import { isPlain } from './table'
import type { TablePlan } from './tableDiff'

interface Row {
  was: number | null
  set: Map<Col, string>
}
interface Col {
  was: number | null
  align: string | null
}

/** As it is compared: how it is formatted, and capitals, do not matter. */
const plain = (s: string) => s.replace(/[*_`~\\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
const list = (names: string[]) => names.slice(0, 40).map((n, i) => `${i + 1} “${n}”`).join(', ') + (names.length > 40 ? ', …' : '')

/** Change a table as an agent asked. Every edit is checked before anything is changed. */
export function editTable(editor: Editor, which: string | number | undefined, edits: TableEdit[], by: { author: Author; mode: EditMode }) {
  const { doc } = proposed(editor.state)
  const tables: { pos: number; node: PMNode }[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'table') tables.push({ pos, node })
    return !node.isTextblock
  })
  if (!tables.length) throw new Error('There is no table in the document. Write a new one with edit_document.')
  const heading = (t: PMNode) => {
    const names: string[] = []
    t.child(0).forEach((c) => names.push(c.textContent.trim()))
    return names.join(' | ')
  }
  const all = tables.map((t, i) => `${i + 1}: ${heading(t.node)}`).join('\n')
  if (which === undefined && tables.length > 1) throw new Error(`There are ${tables.length} tables. Say which with \`table\`:\n${all}`)
  const at = tables[Number(which ?? 1) - 1]
  if (!at) throw new Error(`There is no table ${which}. The tables are:\n${all}`)
  const old = at.node
  if (!isPlain(old)) throw new Error('This table has merged cells. Change it with edit_document.')

  const firstCols: Col[] = Array.from({ length: old.child(0).childCount }, (_, c) => ({ was: c, align: old.child(0).child(c).attrs.align }))
  const firstRows: Row[] = Array.from({ length: old.childCount }, (_, r) => ({ was: r, set: new Map() }))
  let cols = [...firstCols]
  let rows = [...firstRows]
  const read = (row: Row, col: Col) => row.set.get(col) ?? (row.was === null || col.was === null ? '' : old.child(row.was).child(col.was).textContent.trim())

  /** The one meant: by its number when the call began, or by what it says now. */
  function find<T>(what: 'row' | 'column', ref: unknown, first: T[], now: T[], says: (x: T) => string): T {
    const names = () => `The ${what}s are: ${list((what === 'row' ? now.slice(1) : now).map(says))}.`
    if (ref === undefined || ref === null || ref === '') throw new Error(`Say which ${what}. ${names()}`)
    if (typeof ref === 'string') {
      const like = now.filter((x) => plain(says(x)) === plain(ref))
      if (like.length > 1) throw new Error(`${like.length} ${what}s are called “${ref}”. Give its number. ${names()}`)
      if (like.length) return like[0]
    }
    const n = Number(ref)
    const hit = Number.isInteger(n) ? first[what === 'row' ? n : n - 1] : undefined
    if (!hit) throw new Error(`There is no ${what} ${typeof ref === 'string' ? `“${ref}”` : ref}. ${names()}`)
    if (!now.includes(hit)) throw new Error(`The ${what} ${ref} was deleted by an earlier edit in this call.`)
    return hit
  }
  const row = (ref: unknown) => find('row', ref, firstRows, rows, (r) => read(r, cols[0]))
  const col = (ref: unknown) => find('column', ref, firstCols, cols, (c) => read(rows[0], c))
  const header = (r: Row) => {
    if (r === rows[0]) throw new Error('The header row has to stay where it is. Its text can be set, with row 0.')
    return r
  }
  const put = <T,>(into: T[], item: T, after: T | null | undefined, least: number) => into.splice(after === undefined ? into.length : after === null ? least : into.indexOf(after) + 1, 0, item)
  const isFirst = (after: unknown) => after === 0 || after === '0'

  /** Cells given as a list in order, or by the name of the row or column each is in. */
  function fill<T>(cells: TableEdit['cells'], order: T[], pick: (ref: string) => T, set: (at: T, text: string) => void) {
    if (Array.isArray(cells)) {
      if (cells.length > order.length) throw new Error(`${cells.length} cells were given, but there is room for ${order.length}.`)
      cells.forEach((text, i) => set(order[i], String(text)))
    } else for (const [ref, text] of Object.entries(cells ?? {})) set(pick(ref), String(text))
  }

  for (const [i, e] of edits.entries()) {
    try {
      switch (e.action) {
        case 'set_cell':
          if (e.text === undefined) throw new Error('Give the text of the cell.')
          row(e.row).set.set(col(e.column), e.text)
          break
        case 'add_row': {
          const after = e.after === undefined ? undefined : isFirst(e.after) ? null : row(e.after)
          const made: Row = { was: null, set: new Map() }
          fill(e.cells, cols, col, (c, text) => made.set.set(c, text))
          put(rows, made, after, 1)
          break
        }
        case 'delete_row': {
          const gone = header(row(e.row))
          rows = rows.filter((r) => r !== gone)
          break
        }
        case 'move_row': {
          const moved = header(row(e.row))
          const after = isFirst(e.after) ? null : row(e.after)
          if (after === moved) throw new Error('A row cannot stand after itself.')
          rows = rows.filter((r) => r !== moved)
          put(rows, moved, after, 1)
          break
        }
        case 'add_column': {
          const after = e.after === undefined ? undefined : isFirst(e.after) ? null : col(e.after)
          const made: Col = { was: null, align: e.align && e.align !== 'left' ? e.align : null }
          fill(e.cells, rows.slice(1), row, (r, text) => r.set.set(made, text))
          rows[0].set.set(made, e.text ?? '')
          put(cols, made, after, 0)
          break
        }
        case 'delete_column': {
          const gone = col(e.column)
          if (cols.length === 1) throw new Error('That is its only column. To delete the table, use edit_document.')
          cols = cols.filter((c) => c !== gone)
          break
        }
        case 'move_column': {
          const moved = col(e.column)
          const after = isFirst(e.after) ? null : col(e.after)
          if (after === moved) throw new Error('A column cannot stand after itself.')
          cols = cols.filter((c) => c !== moved)
          put(cols, moved, after, 0)
          break
        }
        case 'align_column':
          if (!e.align) throw new Error('Give align: left, center or right.')
          col(e.column).align = e.align === 'left' ? null : e.align
          break
      }
    } catch (err: any) {
      throw new Error(`Nothing was changed. Edit ${i + 1}: ${err.message}`)
    }
  }

  const { tableRow, tableCell, tableHeader } = editor.schema.nodes
  /** What a cell says, read as Markdown inside a table is: a line, with bold and links but no lists or headings. */
  const parse = (text: string): Fragment => {
    const line = text.trim().replace(/\s*\r?\n\s*/g, '<br>').replace(/\\?\|/g, '\\|')
    let found: Fragment | null = null
    parseMarkdown(editor, `| ${line} | |\n| --- | --- |`).descendants((n) => {
      if (n.type === tableHeader) found ??= n.content
      return !found
    })
    return found ?? tableCell.createAndFill()!.content
  }
  const target = old.type.create(
    old.attrs,
    rows.map((r, j) =>
      tableRow.create(
        null,
        cols.map((c) => {
          const text = r.set.get(c)
          const was = r.was === null || c.was === null ? null : old.child(r.was).child(c.was)
          return (j ? tableCell : tableHeader).create({ ...was?.attrs, align: c.align }, text !== undefined ? parse(text) : (was?.content ?? tableCell.createAndFill()!.content))
        }),
      ),
    ),
  )
  const plan: TablePlan = { target, rows: rows.map((r) => r.was), cols: cols.map((c) => c.was) }
  const written = (t: PMNode) => serializeDoc(editor, doc.type.create(null, t))
  const next = doc.replace(at.pos, at.pos + old.nodeSize, new Slice(Fragment.from(target), 0, 0))
  const { changes } = applyDoc(editor, next, by, { pos: at.pos, plan })
  return { changes, before: written(old), after: written(target) }
}
