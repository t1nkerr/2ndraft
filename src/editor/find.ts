import { Extension, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** Find in the document: every match is marked, one of them is the current one. */
export interface Found {
  query: string
  hits: { from: number; to: number }[]
  /** Which of them is current; -1 when there are none. */
  at: number
}

const NOTHING: Found = { query: '', hits: [], at: -1 }
const findKey = new PluginKey<Found>('2ndraft-find')

/** One character for one character, so positions keep counting. Straight and curly quotes are the same to a reader. */
const fold = (ch: string) => {
  if (ch === '’' || ch === '‘') return "'"
  if (ch === '“' || ch === '”') return '"'
  if (ch === '\u00a0') return ' '
  const low = ch.toLowerCase()
  return low.length === 1 ? low : ch
}

function search(doc: PMNode, query: string): Found['hits'] {
  const needle = Array.from({ length: query.length }, (_, i) => fold(query[i])).join('')
  const hits: Found['hits'] = []
  if (!needle) return hits
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true
    let text = ''
    const map: number[] = []
    block.forEach((child, offset) => {
      const raw = child.isText ? child.text! : '\ufffc'
      for (let i = 0; i < raw.length; i++) {
        if (raw[i] === '\u200b') continue
        text += fold(raw[i])
        map.push(pos + 1 + offset + i)
      }
    })
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) hits.push({ from: map[at], to: map[at + needle.length - 1] + 1 })
    return false
  })
  return hits
}

export const Find = Extension.create({
  name: 'find',
  addProseMirrorPlugins() {
    return [
      new Plugin<Found>({
        key: findKey,
        state: {
          init: () => NOTHING,
          apply(tr, value) {
            const next = tr.getMeta(findKey) as Found | undefined
            if (next) return next
            if (!tr.docChanged || !value.query) return value
            const hits = search(tr.doc, value.query)
            return { ...value, hits, at: Math.min(Math.max(value.at, 0), hits.length - 1) }
          },
        },
        props: {
          decorations(state) {
            const { hits, at } = findKey.getState(state)!
            if (!hits.length) return null
            return DecorationSet.create(
              state.doc,
              hits.map((h, i) => Decoration.inline(h.from, h.to, { class: i === at ? 'found found-on' : 'found' })),
            )
          },
        },
      }),
    ]
  },
})

export const found = (editor: Editor): Found => findKey.getState(editor.state) ?? NOTHING

function show(editor: Editor, next: Found) {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, next))
  editor.view.dom.querySelector('.found-on')?.scrollIntoView({ block: 'center' })
}

/** Look for something, starting from where the cursor is. */
export function find(editor: Editor, query: string) {
  const hits = search(editor.state.doc, query)
  const from = editor.state.selection.from
  const ahead = hits.findIndex((h) => h.from >= from)
  show(editor, { query, hits, at: hits.length ? Math.max(ahead, 0) : -1 })
}

export function findNext(editor: Editor, step: 1 | -1) {
  const now = found(editor)
  if (now.hits.length) show(editor, { ...now, at: (now.at + step + now.hits.length) % now.hits.length })
}

/** Stop finding. The current match is left selected, ready to be worked on. */
export function endFind(editor: Editor) {
  const { hits, at } = found(editor)
  editor.view.dispatch(editor.state.tr.setMeta(findKey, NOTHING))
  if (hits[at]) editor.commands.setTextSelection(hits[at])
}
