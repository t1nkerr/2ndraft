import { isAgent } from '../../shared/agents'
import { Extension, Mark, mergeAttributes } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Document } from '@tiptap/extension-document'
import { Blockquote } from '@tiptap/extension-blockquote'
import { CodeBlock } from '@tiptap/extension-code-block'
import { BulletList, OrderedList, ListItem, TaskList, TaskItem } from '@tiptap/extension-list'
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table'
import { Image } from '@tiptap/extension-image'
import { Placeholder } from '@tiptap/extension-placeholder'
import { TextSelection, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { Markdown } from 'tiptap-markdown'
import { suggestChanges, suggestChangesKey, transformToSuggestionTransaction } from '../vendor/suggest-changes/index.js'
import type { Author, EditMode } from '../../shared/types'
import { Anchors } from './comments'
import { Find } from './find'
import { FootnoteDef, FootnoteRef, SmartText, cellAlign, insertFootnote, tableMarkdown } from './markdownExtras'

/** Marks that record a tracked change. Block nodes carry them as node marks. */
const TRACK_MARKS = 'insertion modification deletion'

export const TRACK_META = '2ndraft-track'
export interface TrackMeta {
  /** Apply as-is, even in suggesting mode. */
  skip?: boolean
  mode?: EditMode
  author?: Author
}

let idCounter = 0
/** Suggestion ids carry their author and time: "claude:m3x9k2:7". */
export function makeIdGenerator(author: Author) {
  return () => `${author}:${Date.now().toString(36)}:${(idCounter++).toString(36)}`
}

export function authorOf(id: unknown): Author {
  const a = String(id).split(':')[0]
  return a === 'external' || isAgent(a) ? a : 'user'
}

export function timeOf(id: unknown): number {
  return parseInt(String(id).split(':')[1] || '', 36) || 0
}

const silentMarkdown = () => ({
  markdown: { serialize: { open: '', close: '', mixable: true, expelEnclosingWhitespace: false }, parse: {} },
})

function trackMark(name: 'insertion' | 'deletion', tag: 'ins' | 'del') {
  return Mark.create({
    name,
    inclusive: false,
    excludes: TRACK_MARKS,
    addAttributes() {
      return {
        id: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-id'),
          renderHTML: (attrs) => ({ 'data-id': attrs.id, 'data-author': authorOf(attrs.id) }),
        },
      }
    },
    parseHTML() {
      return [{ tag: `${tag}[data-id]` }]
    },
    renderHTML({ HTMLAttributes }) {
      return [tag, mergeAttributes({ class: `track track-${name}` }, HTMLAttributes), 0]
    },
    addStorage: silentMarkdown,
  })
}

export const Insertion = trackMark('insertion', 'ins')
export const Deletion = trackMark('deletion', 'del')

/** A tracked change to formatting, a node attribute or a block type. */
export const Modification = Mark.create({
  name: 'modification',
  inclusive: false,
  excludes: 'deletion insertion',
  addAttributes() {
    const hidden = { default: null, rendered: false }
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-id'),
        renderHTML: (attrs) => ({ 'data-id': attrs.id, 'data-author': authorOf(attrs.id) }),
      },
      type: { ...hidden, default: 'attr' },
      attrName: hidden,
      previousValue: hidden,
      newValue: hidden,
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-modification]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ class: 'track track-modification', 'data-modification': '' }, HTMLAttributes), 0]
  },
  addStorage: silentMarkdown,
})

export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-comment-id'),
        renderHTML: (attrs) => ({ 'data-comment-id': attrs.id }),
      },
    }
  },
  parseHTML() {
    return [{ tag: 'span[data-comment-id]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ class: 'comment-anchor' }, HTMLAttributes), 0]
  },
  addStorage: silentMarkdown,
})

export interface TrackingStorage {
  mode: EditMode
  onAskAI: () => void
  onComment: () => void
  onToggleMode: () => void
  onLink: () => void
  /** Follows the link the cursor is in, if it is in one. */
  onOpenLink: () => boolean
}

/**
 * Routes every document change through the track-changes transform when the
 * change should be a suggestion: the user is in suggesting mode, or the
 * transaction says so (an AI or external edit).
 */
export const Tracking = Extension.create<{}, TrackingStorage>({
  name: 'tracking',
  priority: 1000,

  addStorage() {
    return { mode: 'direct', onAskAI: () => {}, onComment: () => {}, onToggleMode: () => {}, onLink: () => {}, onOpenLink: () => false }
  },

  addProseMirrorPlugins() {
    return [suggestChanges()]
  },

  addKeyboardShortcuts() {
    return {
      // Mostly the keys Google Docs uses. The list shown to the user is in shortcuts.ts.
      'Mod-k': () => (this.storage.onLink(), true),
      'Alt-Enter': () => this.storage.onOpenLink(),
      'Mod-Shift-k': () => (this.storage.onAskAI(), true),
      // Not every mark: suggestions and comments are marks too.
      'Mod-\\': () => this.editor.chain().unsetBold().unsetItalic().unsetUnderline().unsetStrike().unsetCode().run(),
      'Mod-Alt-Enter': () => this.editor.isActive('taskItem') && this.editor.commands.updateAttributes('taskItem', { checked: !this.editor.getAttributes('taskItem').checked }),
      'Mod-Alt-f': () => (insertFootnote(this.editor), true),
      'Mod-Alt-m': () => (this.storage.onComment(), true),
      'Mod-Shift-e': () => (this.storage.onToggleMode(), true),
    }
  },

  dispatchTransaction({ transaction: tr, next }) {
    const meta = tr.getMeta(TRACK_META) as TrackMeta | undefined
    const libMeta = tr.getMeta(suggestChangesKey)
    const untracked =
      !tr.docChanged ||
      meta?.skip ||
      tr.getMeta('history$') ||
      (libMeta && 'skip' in libMeta) ||
      (meta?.mode ?? this.storage.mode) !== 'suggest'
    if (untracked) return next(tr)
    try {
      const tracked = transformToSuggestionTransaction(tr, this.editor.state, makeIdGenerator(meta?.author ?? 'user'))
      // Text the user deletes stays in view, struck through. It must not stay selected as well: the cursor goes to its start.
      if (!meta && tr.selection.empty && !tracked.selection.empty) tracked.setSelection(TextSelection.near(tracked.doc.resolve(tracked.selection.from)))
      next(tracked)
    } catch (e) {
      // Never lose an edit because tracking failed on an unusual step.
      console.warn('Tracking failed for a change; applying it directly.', e)
      next(tr)
    }
  },
})

export const focusKey = new PluginKey<{ kind: 'suggestion' | 'comment'; id: string } | null>('2ndraft-focus')

/**
 * Editor decorations that aren't part of the document: the highlighted
 * suggestion or comment, and the selection while focus is in the chat.
 */
export const Highlights = Extension.create({
  name: 'highlights',
  addProseMirrorPlugins() {
    const blurKey = new PluginKey<boolean>('2ndraft-blur')
    return [
      new Plugin({
        key: focusKey,
        state: {
          init: () => null,
          apply: (tr, value) => (tr.getMeta(focusKey) !== undefined ? tr.getMeta(focusKey) : value),
        },
        props: {
          decorations(state) {
            const focus = focusKey.getState(state)
            if (!focus) return null
            const decos: Decoration[] = []
            state.doc.descendants((node, pos) => {
              const hit = node.marks.some((m) =>
                focus.kind === 'comment'
                  ? m.type.name === 'comment' && m.attrs.id === focus.id
                  : ['insertion', 'deletion', 'modification'].includes(m.type.name) && m.attrs.id === focus.id,
              )
              if (!hit) return true
              decos.push(
                node.isInline
                  ? Decoration.inline(pos, pos + node.nodeSize, { class: 'is-focused' })
                  : Decoration.node(pos, pos + node.nodeSize, { class: 'is-focused' }),
              )
              return true
            })
            return DecorationSet.create(state.doc, decos)
          },
        },
      }),
      new Plugin({
        key: blurKey,
        state: {
          init: () => false,
          apply: (tr, value) => (tr.getMeta(blurKey) !== undefined ? tr.getMeta(blurKey) : value),
        },
        props: {
          decorations(state) {
            const { from, to, empty } = state.selection
            if (!blurKey.getState(state) || empty) return null
            return DecorationSet.create(state.doc, [Decoration.inline(from, to, { class: 'blurred-selection' })])
          },
          handleDOMEvents: {
            blur(view) {
              view.dispatch(view.state.tr.setMeta(blurKey, true))
              return false
            },
            focus(view) {
              view.dispatch(view.state.tr.setMeta(blurKey, false))
              return false
            },
          },
        },
      }),
    ]
  },
})

/** Images keep the path written in the Markdown; the browser loads them from the workspace, from the folder their document is in. */
function docImage() {
  // Held here, not in the storage: Tiptap gives the attributes a copy of that, which would never learn the folder.
  const where = { baseDir: '' }
  return Image.extend({
    addStorage: () => ({ setBaseDir: (dir: string) => void (where.baseDir = dir) }),
    addAttributes() {
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-src') || el.getAttribute('src'),
          renderHTML: (attrs) => {
            const src: string = attrs.src || ''
            if (!src || /^([a-z]+:|\/\/|\/)/i.test(src)) return { src }
            // Markdown may have the path encoded already.
            let path = (where.baseDir ? where.baseDir + '/' : '') + src
            try {
              path = decodeURI(path)
            } catch {}
            return { src: '/ws-file/' + encodeURI(path), 'data-src': src }
          },
        },
      }
    },
  })
}

export function buildExtensions(placeholder: () => string) {
  return [
    StarterKit.configure({
      document: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      codeBlock: false,
      text: false,
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer' } },
      dropcursor: { color: 'var(--accent)', width: 2 },
    }),
    Document.extend({ marks: TRACK_MARKS }),
    Blockquote.extend({ marks: TRACK_MARKS }),
    CodeBlock.extend({ marks: TRACK_MARKS }),
    BulletList.extend({ marks: TRACK_MARKS }),
    OrderedList.extend({ marks: TRACK_MARKS }),
    ListItem.extend({ marks: TRACK_MARKS }),
    TaskList.extend({ marks: TRACK_MARKS }),
    TaskItem.extend({ marks: TRACK_MARKS }).configure({ nested: true }),
    SmartText,
    FootnoteRef,
    FootnoteDef,
    Table.extend({
      marks: TRACK_MARKS,
      addStorage() {
        return { ...this.parent?.(), markdown: { serialize: tableMarkdown, parse: {} } }
      },
    }).configure({ resizable: false }),
    TableRow.extend({ marks: TRACK_MARKS }),
    TableCell.extend({
      marks: TRACK_MARKS,
      addAttributes() {
        return { ...this.parent?.(), ...cellAlign }
      },
    }),
    TableHeader.extend({
      marks: TRACK_MARKS,
      addAttributes() {
        return { ...this.parent?.(), ...cellAlign }
      },
    }),
    docImage().configure({ inline: true, allowBase64: true }),
    Placeholder.configure({ placeholder }),
    Insertion,
    Deletion,
    Modification,
    CommentMark,
    Anchors,
    Find,
    Tracking,
    Highlights,
    Markdown.configure({
      html: true,
      tightLists: true,
      bulletListMarker: '-',
      linkify: false,
      breaks: false,
      transformPastedText: true,
      transformCopiedText: false,
    }),
  ]
}
