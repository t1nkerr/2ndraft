import { Node, type Editor } from '@tiptap/core'
import { Text } from '@tiptap/extension-text'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'

/**
 * Markdown the stock Tiptap bridge does not round-trip: footnotes, table
 * column alignment, and text escaping that leaves ordinary prose alone.
 */

// ---------- text escaping ----------

const WORD = /[\p{L}\p{N}]/u

/** Escape only what would otherwise be read back as Markdown syntax. */
export function escapeText(text: string, startOfLine: boolean): string {
  let s = text.replace(/[\\`*]/g, '\\$&')
  s = s.replace(/_/g, (m, i: number, str: string) => (i > 0 && i + 1 < str.length && WORD.test(str[i - 1]) && WORD.test(str[i + 1]) ? m : '\\_'))
  s = s.replace(/~~/g, '\\~\\~')
  // A bracket matters only where it could open a link, a reference or a footnote.
  s = s.replace(/\[(?=\^|[^\]]*\](?:\(|\[|:))/g, '\\[')
  s = s.replace(/&(?=#?\w+;)/g, '&amp;').replace(/</g, '&lt;')
  if (startOfLine)
    s = s
      .replace(/^(\+[ ]|[-*>])/, '\\$&')
      .replace(/^(\s*)(#{1,6})(\s|$)/, '$1\\$2$3')
      .replace(/^(\s*\d+)([.)])\s/, '$1\\$2 ')
  return s
}

export const SmartText = Text.extend({
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: PMNode) {
          if (state.inAutolink) return state.text(node.text, false)
          const lines = node.text!.split('\n')
          for (let i = 0; i < lines.length; i++) {
            state.write()
            state.append(escapeText(lines[i], state.atBlockStart && i === 0))
            if (i !== lines.length - 1) state.append('\n')
          }
        },
        parse: {},
      },
    }
  },
})

// ---------- footnotes ----------

function footnotePlugin(md: any) {
  if (md.__2ndraftFootnotes) return
  md.__2ndraftFootnotes = true

  md.block.ruler.before(
    'reference',
    'footnote_def_2ndraft',
    (state: any, startLine: number, endLine: number, silent: boolean) => {
      if (state.sCount[startLine] - state.blkIndent >= 4) return false
      const lineAt = (n: number) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
      const m = /^\[\^([^\]\s]+)\]:[ \t]*(.*)$/.exec(lineAt(startLine))
      if (!m) return false
      if (silent) return true
      const parts = [m[2]]
      let next = startLine + 1
      while (next < endLine && !state.isEmpty(next)) {
        const l = lineAt(next)
        if (/^\[\^[^\]\s]+\]:/.test(l)) break
        parts.push(l)
        next++
      }
      let t = state.push('footnote_def_2ndraft_open', 'div', 1)
      t.attrSet('data-footnote-def', m[1])
      t.map = [startLine, next]
      t = state.push('inline', '', 0)
      t.content = parts.join('\n').trim()
      t.map = [startLine, next]
      t.children = []
      state.push('footnote_def_2ndraft_close', 'div', -1)
      state.line = next
      return true
    },
    { alt: ['paragraph', 'reference'] },
  )

  md.inline.ruler.before('link', 'footnote_ref_2ndraft', (state: any, silent: boolean) => {
    if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5e) return false
    const m = /^\[\^([^\]\s]+)\]/.exec(state.src.slice(state.pos, state.pos + 120))
    if (!m) return false
    if (!silent) state.push('footnote_ref_2ndraft', 'sup', 0).meta = { id: m[1] }
    state.pos += m[0].length
    return true
  })

  md.renderer.rules.footnote_ref_2ndraft = (tokens: any[], i: number) => {
    const id = md.utils.escapeHtml(tokens[i].meta.id)
    return `<sup data-footnote-ref="${id}">${id}</sup>`
  }
}

export const FootnoteRef = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { id: { default: '1', parseHTML: (el) => el.getAttribute('data-footnote-ref') } }
  },
  parseHTML() {
    return [{ tag: 'sup[data-footnote-ref]' }]
  },
  renderHTML({ node }) {
    return ['sup', { class: 'fn-ref', 'data-footnote-ref': node.attrs.id }, String(node.attrs.id)]
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: PMNode) {
          state.write(`[^${node.attrs.id}]`)
        },
        parse: { setup: footnotePlugin },
      },
    }
  },
})

export const FootnoteDef = Node.create({
  name: 'footnoteDef',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes() {
    return { id: { default: '1', parseHTML: (el) => el.getAttribute('data-footnote-def') } }
  },
  parseHTML() {
    return [{ tag: 'div[data-footnote-def]' }]
  },
  renderHTML({ node }) {
    return ['div', { class: 'fn-def', 'data-footnote-def': node.attrs.id }, 0]
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: PMNode) {
          state.write(`[^${node.attrs.id}]: `)
          state.renderInline(node)
          state.closeBlock(node)
        },
        parse: {},
      },
    }
  },
})

/** Add a numbered footnote at the cursor and put the cursor in its text. */
export function insertFootnote(editor: Editor) {
  const { state } = editor
  const used = new Set<string>()
  state.doc.descendants((n) => {
    if (n.type.name === 'footnoteRef' || n.type.name === 'footnoteDef') used.add(String(n.attrs.id))
  })
  let n = 1
  while (used.has(String(n))) n++
  const id = String(n)
  const { footnoteRef, footnoteDef } = state.schema.nodes
  if (!state.selection.$to.parent.inlineContent) return false
  const tr = state.tr.insert(state.selection.to, footnoteRef.create({ id }))
  const end = tr.doc.content.size
  tr.insert(end, footnoteDef.create({ id }))
  tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView()
  editor.view.dispatch(tr)
  editor.view.focus()
  return true
}

// ---------- tables ----------

export const cellAlign = {
  align: {
    default: null as string | null,
    parseHTML: (el: HTMLElement) => el.style.textAlign || el.getAttribute('align') || null,
    renderHTML: (attrs: Record<string, any>) => (attrs.align ? { style: `text-align: ${attrs.align}` } : {}),
  },
}

const DELIM: Record<string, string> = { left: ':---', right: '---:', center: ':---:' }

/** Pipe table with the alignment row kept. A cell with several paragraphs is joined with <br>. */
export function tableMarkdown(state: any, node: PMNode) {
  state.inTable = true
  node.forEach((row, _o, i) => {
    state.write('| ')
    row.forEach((cell, _p, j) => {
      if (j) state.write(' | ')
      const start = state.out.length
      cell.forEach((block, _q, k) => {
        if (k) state.write('<br>')
        if (block.inlineContent && block.childCount) state.renderInline(block)
        else if (!block.inlineContent) state.write(escapeText(block.textContent.replace(/\s+/g, ' '), false))
      })
      // Written as it is, it would start another cell.
      state.out = state.out.slice(0, start) + state.out.slice(start).replace(/\|/g, '\\|')
    })
    state.write(' |')
    state.ensureNewLine()
    if (!i) {
      const cells: string[] = []
      row.forEach((cell) => cells.push(DELIM[cell.attrs.align] || '---'))
      state.write(`| ${cells.join(' | ')} |`)
      state.ensureNewLine()
    }
  })
  state.closeBlock(node)
  state.inTable = false
}
