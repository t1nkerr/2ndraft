import { createDocument, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { applySuggestion, applySuggestions, revertSuggestion, revertSuggestions } from '../vendor/suggest-changes/index.js'
import type { Author, EditMode, SuggestionInfo } from '../../shared/types'
import { diffDocs } from './diff'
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
  const { body } = splitFrontmatter(markdown)
  let target = parseMarkdown(editor, body)
  const state = editor.state
  const current = proposed(state)
  // The editor keeps an empty paragraph at the end to type into; it is not a difference.
  const isBlank = (n: PMNode | null) => !!n && n.type.name === 'paragraph' && n.content.size === 0
  if (isBlank(current.doc.lastChild) && !isBlank(target.lastChild) && target.childCount)
    target = target.copy(target.content.addToEnd(current.doc.lastChild!))
  const hunks = diffDocs(current.doc, target)
  if (!hunks.length) return { changes: 0 }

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
  return { changes: hunks.length }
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

export function collectSuggestions(doc: PMNode): Suggestion[] {
  const byId = new Map<string, Suggestion & { fmt: string[] }>()
  doc.descendants((node, pos) => {
    let blockLevel = false
    for (const mark of node.marks) {
      const name = mark.type.name
      if (name !== 'insertion' && name !== 'deletion' && name !== 'modification') continue
      const id = String(mark.attrs.id)
      let s = byId.get(id)
      if (!s) {
        s = { id, author: authorOf(id), ts: timeOf(id), kind: 'insert', deleted: '', inserted: '', from: pos, to: pos, fmt: [] }
        byId.set(id, s)
      }
      s.from = Math.min(s.from, pos)
      s.to = Math.max(s.to, pos + node.nodeSize)
      if (name === 'modification') {
        const { type, attrName, newValue, previousValue } = mark.attrs
        if (type === 'nodeType') s.fmt.push(`${previousValue} → ${newValue}`)
        else if (type === 'attr') s.fmt.push(`${attrName}: ${previousValue ?? 'none'} → ${newValue ?? 'none'}`)
        else s.fmt.push(FORMAT_NAMES[newValue?.type] || newValue?.type || 'formatting')
        continue
      }
      let text = node.isText ? node.text!.replace(ZWSP, '') : node.isInline ? `[${node.type.name}]` : node.textContent || `[${BLOCK_NAMES[node.type.name] ?? node.type.name}]`
      if (!node.isInline) {
        blockLevel = true
        text = (name === 'insertion' ? s.inserted : s.deleted) ? '\n' + text : text
      }
      if (name === 'insertion') s.inserted += text
      else s.deleted += text
    }
    return !blockLevel
  })
  const out = [...byId.values()].map(({ fmt, ...s }) => {
    if (fmt.length && !s.deleted && !s.inserted) return { ...s, kind: 'format' as const, inserted: [...new Set(fmt)].join(', ') }
    // Same words out and in means only the formatting or the block type changed.
    if (s.deleted && s.deleted.trim() === s.inserted.trim()) return { ...s, kind: 'format' as const, deleted: '', inserted: `“${s.inserted.trim()}”` }
    return { ...s, kind: s.deleted && s.inserted ? ('replace' as const) : s.deleted ? ('delete' as const) : ('insert' as const) }
  })
  return out.sort((a, b) => a.from - b.from)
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
