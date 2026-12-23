import { createDocument, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorState, type Transaction } from '@tiptap/pm/state'
import { applySuggestion, applySuggestions, revertSuggestion, revertSuggestions } from '../vendor/suggest-changes/index.js'
import type { Author, EditMode, SuggestionInfo } from '../../shared/types'
import { diffDocs } from './diff'
import { sameTables, reshape, type TablePlan } from './tableDiff'
import { TRACK_META, authorOf, focusKey, timeOf, type TrackMeta } from './extensions'

const ZWSP = /​/g

// ---------- Markdown ----------

/** YAML front matter is kept verbatim and never shown in the editor. */
export function splitFrontmatter(md: string): { frontmatter: string; body: string } {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)(?:[ \t]*\r?\n)*/.exec(md)
  if (!m) return { frontmatter: '', body: md }
  return { frontmatter: m[0], body: md.slice(m[0].length) }
}

export function parseMarkdown(editor: Editor, body: string): PMNode {
  const html = (editor.storage as any).markdown.parser.parse(body)
  return createDocument(html, editor.schema)
}

export function serializeDoc(editor: Editor, doc: PMNode): string {
  const md: string = (editor.storage as any).markdown.serializer.serialize(doc)
  // A trailing empty paragraph is a place to type, not content.
  return md.replace(ZWSP, '').replace(/\s+$/, '')
}

/**
 * The document as it would read with every pending suggestion accepted,
 * together with the transaction that gets there from the live document.
 */
export function proposed(state: EditorState): { doc: PMNode; tr: Transaction } {
  let tr!: Transaction
  applySuggestions(state, (t) => (tr = t))
  return { doc: tr.doc, tr }
}

/** The Markdown that belongs on disk: front matter + proposed text. */
export function getMarkdown(editor: Editor, frontmatter: string): string {
  const body = serializeDoc(editor, proposed(editor.state).doc)
  return frontmatter + (body ? body + '\n' : '')
}

/** What the app's own serializer makes of a piece of Markdown. */
export function normalizeMarkdown(editor: Editor, md: string): string {
  const { frontmatter, body } = splitFrontmatter(md)
  const out = serializeDoc(editor, parseMarkdown(editor, body))
  return frontmatter + (out ? out + '\n' : '')
}

/** Replace the editor content without tracking and without an undo step. */
export function loadDoc(editor: Editor, doc: PMNode) {
  const { state, view } = editor
  const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content)
  tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta)
  tr.setMeta('addToHistory', false)
  view.dispatch(tr)
}

/**
 * Bring the document to `markdown` (full file text) by applying only what
 * differs, as tracked changes or directly. Existing suggestions and comments
 * elsewhere in the document are left alone.
 */
export function applyMarkdown(
  editor: Editor,
  markdown: string,
  opts: { author: Author; mode: EditMode },
): { changes: number } {
  return applyDoc(editor, parseMarkdown(editor, splitFrontmatter(markdown).body), opts)
}

const tablesOf = (doc: PMNode, until = Infinity) => {
  const out: PMNode[] = []
  doc.descendants((n, pos) => {
    if (n.type.name === 'table' && pos < until) out.push(n)
    return !n.isTextblock
  })
  return out
}
const tablesBefore = (doc: PMNode, pos: number) => tablesOf(doc, pos).length

/** The same, for a document. What became of the rows and columns of a table can be told; else it is worked out. */
export function applyDoc(editor: Editor, target: PMNode, opts: { author: Author; mode: EditMode }, told?: { pos: number; plan: TablePlan }): { changes: number } {
  let current = proposed(editor.state)
  // First the rows and columns of tables, from the last table up, so that the others have not moved.
  let changes = 0
  let last: Transaction | undefined
  const live = current.tr.mapping.invert()
  const tables = told ? [{ ...told, to: told.plan.target }] : sameTables(current.doc, target)
  for (const { pos, plan } of tables.toReversed()) {
    const done = plan && reshape(editor, live.map(pos, 1), current.doc.nodeAt(pos)!, plan, opts, last)
    if (!done) continue
    changes += done.changes
    last ??= done.tr
  }
  const state = editor.state
  const count = tables.map(({ pos }) => tablesBefore(current.doc, pos))
  if (last) current = proposed(state)
  const now = tablesOf(current.doc)
  // The editor keeps an empty paragraph at the end to type into; it is not a difference.
  const isBlank = (n: PMNode | null) => !!n && n.type.name === 'paragraph' && n.content.size === 0
  if (isBlank(current.doc.lastChild) && !isBlank(target.lastChild) && target.childCount)
    target = target.copy(target.content.addToEnd(current.doc.lastChild!))
  const hunks = diffDocs(current.doc, target, new Map(tables.map(({ to }, i) => [now[count[i]], to])))
  if (!hunks.length) return { changes }

  // Hunks are in proposed-document coordinates; map them back onto the live
  // document, which still contains text that pending suggestions delete.
  const back = current.tr.mapping.invert()
  const tr = state.tr
  for (let i = hunks.length - 1; i >= 0; i--) {
    const h = hunks[i]
    let from = back.map(h.from, 1)
    let to = back.map(h.to, -1)
    if (h.from === h.to) to = from
    else if (to < from) from = to
    tr.replace(from, to, h.slice)
  }
  tr.setMeta(TRACK_META, { mode: opts.mode, author: opts.author } satisfies TrackMeta)
  if (last) tr.setMeta('appendedTransaction', last)
  editor.view.dispatch(tr)

  // The result must read exactly like the target. If tracking an unusual
  // structure went wrong, fall back to making the text right.
  const want = serializeDoc(editor, target)
  if (serializeDoc(editor, proposed(editor.state).doc) !== want) {
    console.warn('Tracked apply drifted from the target; reapplying directly.')
    const now = proposed(editor.state)
    const fix = editor.state.tr
    const backNow = now.tr.mapping.invert()
    const rest = diffDocs(now.doc, target)
    for (let i = rest.length - 1; i >= 0; i--) {
      const h = rest[i]
      let from = backNow.map(h.from, 1)
      let to = backNow.map(h.to, -1)
      if (h.from === h.to) to = from
      else if (to < from) from = to
      fix.replace(from, to, h.slice)
    }
    fix.setMeta(TRACK_META, { skip: true } satisfies TrackMeta)
    editor.view.dispatch(fix)
    if (serializeDoc(editor, proposed(editor.state).doc) !== want) loadDoc(editor, target)
  }
  return { changes: changes + hunks.length }
}

// ---------- suggestions ----------

export interface Suggestion extends SuggestionInfo {
  from: number
  to: number
  ts: number
}

const BLOCK_NAMES: Record<string, string> = { tableRow: 'row', tableCell: 'cell', tableHeader: 'cell', horizontalRule: 'line' }

const FORMAT_NAMES: Record<string, string> = {
  bold: 'bold',
  italic: 'italic',
  strike: 'strikethrough',
  code: 'code',
  underline: 'underline',
  link: 'link',
}

/** What a block says, with the cells of a row told apart. */
function wordsOf(node: PMNode): string {
  if (node.type.name !== 'tableRow') return node.textContent
  const cells: string[] = []
  node.forEach((c) => cells.push(c.textContent.trim()))
  return cells.filter(Boolean).join(' · ')
}

export function collectSuggestions(doc: PMNode): Suggestion[] {
  const byId = new Map<string, Suggestion & { fmt: string[]; cells: boolean }>()
  doc.descendants((node, pos) => {
    let blockLevel = false
    for (const mark of node.marks) {
      const name = mark.type.name
      if (name !== 'insertion' && name !== 'deletion' && name !== 'modification') continue
      const id = String(mark.attrs.id)
      let s = byId.get(id)
      if (!s) {
        s = { id, author: authorOf(id), ts: timeOf(id), kind: 'insert', deleted: '', inserted: '', from: pos, to: pos, fmt: [], cells: false }
        byId.set(id, s)
      }
      s.from = Math.min(s.from, pos)
      s.to = Math.max(s.to, pos + node.nodeSize)
      if (name === 'modification') {
        const { type, attrName, newValue, previousValue } = mark.attrs
        if (type === 'nodeType') s.fmt.push(`${previousValue} → ${newValue}`)
        else if (attrName === 'align') s.fmt.push(`align ${newValue ?? 'left'}`)
        else if (type === 'attr') s.fmt.push(`${attrName}: ${previousValue ?? 'none'} → ${newValue ?? 'none'}`)
        else s.fmt.push(FORMAT_NAMES[newValue?.type] || newValue?.type || 'formatting')
        continue
      }
      let text = node.isText ? node.text!.replace(ZWSP, '') : node.isInline ? `[${node.type.name}]` : wordsOf(node) || `[${BLOCK_NAMES[node.type.name] ?? node.type.name}]`
      // An empty cell of a column that says something elsewhere goes without saying.
      if (text === '[cell]' && (name === 'insertion' ? s.inserted : s.deleted)) return false
      if (!node.isInline) {
        blockLevel = true
        if (/^(row|cell|header_cell)$/.test(node.type.spec.tableRole)) s.cells = true
        text = (name === 'insertion' ? s.inserted : s.deleted) ? '\n' + text : text
      }
      if (name === 'insertion') s.inserted += text
      else s.deleted += text
    }
    return !blockLevel
  })
  const out = [...byId.values()].map(({ fmt, cells, ...s }) => {
    if (fmt.length && !s.deleted && !s.inserted) return { ...s, kind: 'format' as const, inserted: [...new Set(fmt)].join(', ') }
    if (cells && s.deleted && s.deleted === s.inserted) return { ...s, kind: 'move' as const, deleted: '', inserted: s.inserted.trim() }
    // Same words out and in means only the formatting or the block type changed.
    if (s.deleted && s.deleted.trim() === s.inserted.trim()) return { ...s, kind: 'format' as const, deleted: '', inserted: `“${s.inserted.trim()}”` }
    return { ...s, kind: s.deleted && s.inserted ? ('replace' as const) : s.deleted ? ('delete' as const) : ('insert' as const) }
  })
  return out.sort((a, b) => a.from - b.from)
}

const ROOM = 80
/** The end or the start of a text, cut between words where there are spaces near. */
const tail = (t: string) => (t.length > ROOM ? '…' + t.slice(-ROOM).replace(/^\S{0,20}\s+/, '') : t)
const start = (t: string) => (t.length > ROOM ? t.slice(0, ROOM).replace(/\s+\S{0,20}$/, '') + '…' : t)
/** Words, spaces and signs one by one, Markdown's own together; Chinese and Japanese a character at a time. */
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+|\s+|#+|[*_~`]+|./gu

/** How much two lists have in common at the start, and then at the end. */
function shared<T>(a: T[], b: T[]): [number, number] {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let end = 0
  while (end < a.length - head && end < b.length - head && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return [head, end]
}

/** One piece of Markdown turned into another: what goes and what comes in tags, with a little of what is around it. Null when they are the same. */
export function showChange(before: string, after: string): string | null {
  if (before === after) return null
  const a = before.split('\n')
  const b = after.split('\n')
  const [head, end] = shared(a, b)
  const out = a.slice(head, a.length - end)
  const into = b.slice(head, b.length - end)
  if (out.length === 1 && into.length === 1 && out[0] && into[0]) {
    const x = out[0].match(WORDS)!
    const y = into[0].match(WORDS)!
    const [h, e] = shared(x, y)
    const gone = x.slice(h, x.length - e).join('')
    const come = y.slice(h, y.length - e).join('')
    return tail(x.slice(0, h).join('')) + (gone && `<deleted>${gone}</deleted>`) + (come && `<inserted>${come}</inserted>`) + start(x.slice(x.length - e).join(''))
  }
  // Whole lines: the line before says where, or at the top the one after.
  const near = a.slice(0, head).findLast((l) => l.trim())
  const next = near === undefined ? a.slice(a.length - end).find((l) => l.trim()) : undefined
  const lines = (tag: string, l: string[]) => {
    const text = l.join('\n').replace(/^\n+|\n+$/g, '')
    return text && `<${tag}>\n${text}\n</${tag}>`
  }
  return [near && tail(near), lines('deleted', out), lines('inserted', into), next && start(next)].filter(Boolean).join('\n')
}

/** A suggestion as an agent is shown it: in the Markdown, everything else taken as accepted. */
export function showSuggestion(editor: Editor, doc: PMNode, s: Suggestion): string {
  // Only the blocks it is in, and the one before.
  const first = Math.max(0, doc.resolve(s.from).index(0) - 1)
  const last = doc.resolve(s.to).indexAfter(0)
  const state = EditorState.create({ doc: doc.type.create(null, Array.from({ length: Math.max(1, last - first) }, (_, i) => doc.child(first + i))) })
  let without = state
  revertSuggestion(s.id)(state, (tr: Transaction) => (without = state.apply(tr)))
  const shown = showChange(serializeDoc(editor, proposed(without).doc), serializeDoc(editor, proposed(state).doc))
  // A blank line, say, which Markdown has no way to write.
  return shown ?? (s.kind === 'format' || s.kind === 'move' ? 'A change the Markdown does not show.' : [s.deleted && '<deleted>(blank)</deleted>', s.inserted && '<inserted>(blank)</inserted>'].filter(Boolean).join(''))
}

/** The text a comment is on, as an agent is shown it: in its paragraph, as that reads now. */
export function showCommented(doc: PMNode, quote: string, at?: { from: number; to: number }): string {
  const marked = `<selected_text>${quote}</selected_text>`
  const lost = `${marked}\nThis text is no longer in the document.`
  if (!at || at.to <= at.from) return lost
  const $from = doc.resolve(at.from)
  const goes = (n: PMNode) => n.marks.some((m) => m.type.name === 'deletion')
  for (let d = $from.depth; d > 0; d--) if (goes($from.node(d))) return `${marked}\nA tracked change deletes this text.`
  if (!$from.parent.isTextblock || !$from.sameParent(doc.resolve(at.to))) return marked
  const text = ['', '', '']
  $from.parent.forEach((node, offset) => {
    if (goes(node)) return
    const pos = $from.start() + offset
    const said = node.isText ? node.text! : node.type.name === 'hardBreak' ? ' ' : `[${node.type.name}]`
    if (!node.isText) return void (text[pos < at.from ? 0 : pos < at.to ? 1 : 2] += said)
    const cut = (a: number, b: number) => said.slice(Math.max(0, a - pos), Math.max(0, b - pos)).replace(ZWSP, '')
    text[0] += cut(pos, at.from)
    text[1] += cut(Math.max(pos, at.from), at.to)
    text[2] += cut(Math.max(pos, at.to), pos + node.nodeSize)
  })
  if (!text[1].trim()) return `${marked}\nA tracked change deletes this text.`
  const same = (t: string) => t.replace(/\s+/g, ' ').trim()
  return `${tail(text[0])}<selected_text>${text[1]}</selected_text>${start(text[2])}` + (same(text[1]) === same(quote) ? '' : `\nWhen the comment was made, the selected text was: ${quote}`)
}

export function resolveSuggestion(editor: Editor, id: string, action: 'accept' | 'reject'): boolean {
  const cmd = action === 'accept' ? applySuggestion(id) : revertSuggestion(id)
  return cmd(editor.state, editor.view.dispatch)
}

export function resolveAllSuggestions(editor: Editor, action: 'accept' | 'reject', only?: (author: Author) => boolean): number {
  const all = collectSuggestions(editor.state.doc).filter((s) => !only || only(s.author))
  if (!only) {
    ;(action === 'accept' ? applySuggestions : revertSuggestions)(editor.state, editor.view.dispatch)
    return all.length
  }
  for (const s of all) resolveSuggestion(editor, s.id, action)
  return all.length
}

export function setFocus(editor: Editor, focus: { kind: 'suggestion' | 'comment'; id: string } | null) {
  const cur = focusKey.getState(editor.state)
  if (cur?.id === focus?.id && cur?.kind === focus?.kind) return
  editor.view.dispatch(editor.state.tr.setMeta(focusKey, focus))
}
