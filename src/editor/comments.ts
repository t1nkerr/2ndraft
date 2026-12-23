import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import type { Author, CommentThread } from '../../shared/types'
import { TRACK_META, type TrackMeta } from './extensions'

/**
 * Comments in the document. The thread is kept beside it; a mark on the text
 * says what it is about. Text gets rewritten all the time here, so the mark
 * moves on to what took the text's place. When nothing did, the comment
 * stays, at the spot where its text was, until someone resolves it.
 */

type Range = { from: number; to: number }
type AnchorMeta = { place?: [string, number][]; drop?: string }

/** Where the comments are whose text is gone. */
const anchorKey = new PluginKey<Map<string, number>>('2ndraft-anchors')
const TRACKED = ['insertion', 'deletion', 'modification']

export function commentRanges(doc: PMNode): Map<string, Range> {
  const out = new Map<string, Range>()
  doc.descendants((node, pos) => {
    for (const m of node.marks) {
      if (m.type.name !== 'comment') continue
      const id = String(m.attrs.id)
      const r = out.get(id)
      if (r) r.to = Math.max(r.to, pos + node.nodeSize)
      else out.set(id, { from: pos, to: pos + node.nodeSize })
    }
    return true
  })
  return out
}

/** Every comment's place, with or without text to be on. */
export function commentPlaces(state: EditorState): Map<string, Range> {
  const out = commentRanges(state.doc)
  for (const [id, at] of anchorKey.getState(state) ?? []) if (!out.has(id)) out.set(id, { from: at, to: at })
  return out
}

const isBlank = (doc: PMNode, r: Range) => !doc.textBetween(r.from, r.to, ' ').replace(/\u200b/g, '').trim()

/** The other half of the suggestions a comment's text is part of: what replaces it, or what it replaces. */
function counterpart(doc: PMNode, id: string): Range | null {
  const changes = new Set<string>()
  const mine = (n: PMNode) => n.marks.some((m) => m.type.name === 'comment' && m.attrs.id === id)
  const note = (n: PMNode) => n.marks.forEach((m) => TRACKED.includes(m.type.name) && changes.add(String(m.attrs.id)))
  doc.descendants((node, pos) => {
    if (!node.isInline || !mine(node)) return
    note(node)
    const $pos = doc.resolve(pos)
    for (let d = $pos.depth; d > 0; d--) note($pos.node(d))
  })
  let out: Range | null = null
  doc.descendants((node, pos) => {
    if (mine(node) || !node.marks.some((m) => TRACKED.includes(m.type.name) && changes.has(String(m.attrs.id)))) return true
    out = { from: Math.min(out?.from ?? pos, pos), to: Math.max(out?.to ?? 0, pos + node.nodeSize) }
    return true
  })
  return out
}

export const Anchors = Extension.create({
  name: 'anchors',
  addProseMirrorPlugins() {
    return [
      new Plugin<Map<string, number>>({
        key: anchorKey,
        state: {
          init: () => new Map(),
          apply(tr, value) {
            const meta = tr.getMeta(anchorKey) as AnchorMeta | undefined
            if (!meta && (!tr.docChanged || !value.size)) return value
            const next = new Map([...value].map(([id, at]) => [id, tr.mapping.map(at)] as [string, number]))
            for (const [id, at] of meta?.place ?? []) next.set(id, at)
            if (meta?.drop) next.delete(meta.drop)
            return next
          },
        },
        appendTransaction(trs, before, after) {
          if (!trs.some((t) => t.docChanged)) return null
          const had = commentRanges(before.doc)
          if (!had.size) return null
          const have = commentRanges(after.doc)
          const dropped = new Set(trs.map((t) => (t.getMeta(anchorKey) as AnchorMeta | undefined)?.drop))
          const map = (r: Range): Range => {
            for (const t of trs) r = { from: t.mapping.map(r.from, -1), to: t.mapping.map(r.to, 1) }
            return r
          }
          const tr = after.tr
          const place: [string, number][] = []
          for (const [id, was] of had) {
            if (dropped.has(id)) continue
            const left = have.get(id)
            if (left) {
              // Part of its text was replaced, at one end or both: it covers what came instead.
              const lost = { from: false, to: false }
              let { from, to } = was
              for (const t of trs) {
                const [a, b] = [t.mapping.mapResult(from, -1), t.mapping.mapResult(to, 1)]
                lost.from ||= a.deletedAfter
                lost.to ||= b.deletedBefore
                from = a.pos
                to = b.pos
              }
              if (!lost.from && !lost.to) continue
              const other = counterpart(before.doc, id)
              const near = other && map(other)
              if (near && near.from <= to + 1 && near.to >= from - 1) [from, to] = [Math.min(from, near.from), Math.max(to, near.to)]
              from = lost.from ? Math.min(from, left.from) : left.from
              to = lost.to ? Math.max(to, left.to) : left.to
              if (from < left.from || to > left.to) tr.addMark(from, to, after.schema.marks.comment.create({ id }))
              continue
            }
            const quote = before.doc.textBetween(was.from, was.to, ' ')
            const other = counterpart(before.doc, id)
            const now = map(was)
            // A paragraph that moved takes its comment along; a rewrite of everything says nothing about where this was.
            const options = [quote.length >= 12 ? onlyPlace(after.doc, quote) : null, now.to - now.from <= (was.to - was.from) * 3 + 400 ? now : null, other && map(other), onlyPlace(after.doc, quote)]
            const to = options.find((r) => r && r.to > r.from && !isBlank(after.doc, r))
            if (to) tr.addMark(to.from, to.to, after.schema.marks.comment.create({ id }))
            else place.push([id, now.from])
          }
          if (!tr.docChanged && !place.length) return null
          if (place.length) tr.setMeta(anchorKey, { place } satisfies AnchorMeta)
          return tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta).setMeta('addToHistory', false)
        },
      }),
    ]
  },
})

/** Put a comment on a stretch of text; on none, it stays at that spot. */
export function placeComment(editor: Editor, id: string, from: number, to: number) {
  const size = editor.state.doc.content.size
  from = Math.max(0, Math.min(from, size))
  to = Math.max(from, Math.min(to, size))
  const tr = editor.state.tr
  if (to > from) tr.addMark(from, to, editor.schema.marks.comment.create({ id })).setMeta(anchorKey, { drop: id } satisfies AnchorMeta)
  else tr.setMeta(anchorKey, { place: [[id, from]] } satisfies AnchorMeta)
  editor.view.dispatch(tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta).setMeta('addToHistory', false))
}

export function removeComment(editor: Editor, id: string) {
  const tr = editor.state.tr.setMeta(anchorKey, { drop: id } satisfies AnchorMeta)
  const range = commentRanges(editor.state.doc).get(id)
  if (range) tr.removeMark(range.from, range.to, editor.schema.marks.comment.create({ id }))
  editor.view.dispatch(tr.setMeta(TRACK_META, { skip: true } satisfies TrackMeta).setMeta('addToHistory', false))
}

/** Find a quoted excerpt in the document text: the places it occurs, up to `max`. */
export function findQuotes(doc: PMNode, quote: string, max: number): Range[] {
  const squash = (s: string) => s.replace(/[\u200b*_`~]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
  const needle = squash(quote)
  const found: Range[] = []
  if (!needle) return found
  doc.descendants((node, pos) => {
    if (found.length >= max) return false
    if (!node.isTextblock) return true
    // Map each character of the squashed block text back to a document position.
    let text = ''
    const map: number[] = []
    let lastSpace = true
    node.forEach((child, offset) => {
      if (!child.isText || child.marks.some((m) => m.type.name === 'deletion')) return
      const raw = child.text!
      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i]
        if ('\u200b*_`~'.includes(ch)) continue
        if (/\s/.test(ch)) {
          if (lastSpace) continue
          lastSpace = true
          text += ' '
        } else {
          lastSpace = false
          const low = ch.toLowerCase()
          text += low.length === 1 ? low : ch
        }
        map.push(pos + 1 + offset + i)
      }
    })
    for (let at = text.indexOf(needle); at >= 0 && found.length < max; at = text.indexOf(needle, at + needle.length))
      found.push({ from: map[at], to: map[at + needle.length - 1] + 1 })
    return false
  })
  return found
}

/** Where a comment's text is, when there is no doubt about it. */
export function onlyPlace(doc: PMNode, quote: string): Range | null {
  if (quote.trim().length < 4) return null
  const all = findQuotes(doc, quote, 2)
  return all.length === 1 ? all[0] : null
}

export const newId = (kind: string) => kind + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36)

export function newThread(author: Author, text: string, quote: string): CommentThread {
  return { id: newId('c'), author, text, ts: Date.now(), quote, replies: [], resolved: false }
}
