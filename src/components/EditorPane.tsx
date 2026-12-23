import { keys } from '../keys'
import type { SettingsAt } from './Settings'
import { keysFor, keysForPrompt, onPromptKeys, withKeys } from '../shortcuts'
import { promptText, quickAsks, useSettings } from '../settings'
import { agentName, isAgent } from '../../shared/agents'
import { MENTION, useDoc, useSession, type Doc, type Session } from '../session'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import {
  Minus,
  Bold,
  Italic,
  Strikethrough,
  Code,
  List,
  ListOrdered,
  ListChecks,
  Quote,
  SquareCode,
  Link2, 
  Superscript,
  MessageSquarePlus,
  PenLine,
  Undo2,
  Redo2,
  ArrowUp,
  Check,
  X,
  ExternalLink,
  Pencil,
  Plus,
  Unlink,
  ChevronDown,
  ChevronUp,
  PencilLine,
  GitPullRequestDraft,
} from 'lucide-react'
import { imagesIn, pastedImages } from '../images'
import type { EditMode, SelectionContext } from '../../shared/types'
import { TRACK_META, buildExtensions, type TrackingStorage } from '../editor/extensions'
import { insertFootnote } from '../editor/markdownExtras'
import { collectSuggestions, setFocus, type Suggestion } from '../editor/doc'
import { commentPlaces } from '../editor/comments'
import { endFind, findNext, found } from '../editor/find'
import { FindBar } from './FindBar'
import { Margin, Resolved, type MarginItem } from './Margin'
import { Menu } from './Menu'
import { Picker } from './Picker'
import { TableButton, TableHandles } from './TableTools'
import { FONTS, SIZES, fitSize, fontOf } from '../fonts'

const TRACK = ['insertion', 'deletion', 'modification']

function useTick(editor: Editor | null) {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!editor) return
    let raf = 0
    const bump = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setTick((n) => n + 1))
    }
    editor.on('transaction', bump)
    editor.on('focus', bump)
    editor.on('blur', bump)
    window.addEventListener('resize', bump)
    return () => {
      cancelAnimationFrame(raf)
      editor.off('transaction', bump)
      editor.off('focus', bump)
      editor.off('blur', bump)
      window.removeEventListener('resize', bump)
    }
  }, [editor])
}

/** The keys of the suggestions and comments the cursor is in or beside. */
function keysAtCursor(state: EditorState): Set<string> {
  const { $from } = state.selection
  const marks = [...$from.marks(), ...($from.nodeAfter?.marks ?? []), ...($from.nodeBefore?.marks ?? [])]
  for (let d = $from.depth; d > 0; d--) marks.push(...$from.node(d).marks)
  return new Set(marks.flatMap((m) => (TRACK.includes(m.type.name) ? ['s:' + m.attrs.id] : m.type.name === 'comment' ? ['c:' + m.attrs.id] : [])))
}

export function selectionContext(editor: Editor): SelectionContext {
  const { from, to, empty, $from } = editor.state.selection
  return {
    text: empty ? '' : editor.state.doc.textBetween(from, to, '\n\n').replace(/​/g, ''),
    block: $from.parent.isTextblock ? $from.parent.textContent.replace(/​/g, '') : '',
  }
}

export function countWords(text: string): number {
  const cjk = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0
  const words = text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0
  return cjk + words
}

function ToolbarButton(p: { title: string; active?: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      className={`tool ${p.active ? 'on' : ''}`}
      title={p.title}
      aria-label={p.title}
      aria-pressed={p.active}
      disabled={p.disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  )
}

const STYLES = [{ id: 'p', name: 'Body' }, ...[1, 2, 3, 4].map((n) => ({ id: `h${n}`, name: `Heading ${n}` }))]

/** Room for the arrow. */
const ARROW = 30

function Toolbar({ editor, font, setFont, size, setSize, onComment, onLink }: { editor: Editor; font: string; setFont: (id: string) => void; size: number; setSize: (size: number) => void; onComment: () => void; onLink: () => void }) {
  const c = () => editor.chain().focus()
  const level = editor.isActive('heading') ? editor.getAttributes('heading').level : 0
  const block = level ? `h${level}` : 'p'
  const I = 16
  const [more, setMore] = useState(false)
  /** These open a box of their own at the text. */
  const away = (open: () => void) => () => {
    setMore(false)
    open()
  }
  /** Every tool in its order; null is a line between groups. */
  const tools: React.ReactNode[] = [
    <ToolbarButton key="Undo" title={withKeys('Undo', 'undo')} disabled={!editor.can().undo()} onClick={() => c().undo().run()}>
      <Undo2 size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Redo" title={withKeys('Redo', 'redo')} disabled={!editor.can().redo()} onClick={() => c().redo().run()}>
      <Redo2 size={I} />
    </ToolbarButton>,
    null,
    <Picker key="Font" className="font-select" label="Font" title="Font for reading and writing. Not saved in the file." value={fontOf(font).id} choices={FONTS.map((f) => ({ id: f.id, name: f.name, font: f.family }))} onPick={setFont}>
      <span className="pill-value">{fontOf(font).name}</span>
    </Picker>,
    <span key="Text size" className="size-tool">
      <ToolbarButton title={withKeys('Smaller text', 'smaller')} disabled={fitSize(size - 1) === size} onClick={() => setSize(fitSize(size - 1))}>
        <Minus size={13} />
      </ToolbarButton>
      <Picker className="size-select" label="Text size" title="Text size for reading and writing. Not saved in the file." value={String(size)} choices={(SIZES.includes(size) ? SIZES : [...SIZES, size].sort((a, b) => a - b)).map((n) => ({ id: String(n), name: String(n) }))} onPick={(v) => setSize(Number(v))}>
        {size}
      </Picker>
      <ToolbarButton title={withKeys('Larger text', 'larger')} disabled={fitSize(size + 1) === size} onClick={() => setSize(fitSize(size + 1))}>
        <Plus size={13} />
      </ToolbarButton>
    </span>,
    <Picker
      key="Text style"
      className="block-select"
      label="Text style"
      title="Text style"
      value={block}
      choices={STYLES}
      onPick={(v) => {
        if (v === 'p') c().setParagraph().run()
        else c().setHeading({ level: Number(v[1]) as 1 | 2 | 3 | 4 }).run()
      }}
    >
      <span className="pill-value">{level ? `Heading ${level}` : 'Body'}</span>
    </Picker>,
    null,
    <ToolbarButton key="Bold" title={withKeys('Bold', 'bold')} active={editor.isActive('bold')} onClick={() => c().toggleBold().run()}>
      <Bold size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Italic" title={withKeys('Italic', 'italic')} active={editor.isActive('italic')} onClick={() => c().toggleItalic().run()}>
      <Italic size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Strikethrough" title={withKeys('Strikethrough', 'strike')} active={editor.isActive('strike')} onClick={() => c().toggleStrike().run()}>
      <Strikethrough size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Inline code" title={withKeys('Inline code', 'code')} active={editor.isActive('code')} onClick={() => c().toggleCode().run()}>
      <Code size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Link" title={withKeys('Link', 'link')} active={editor.isActive('link')} onClick={away(onLink)}>
      <Link2 size={I} />
    </ToolbarButton>,
    null,
    <ToolbarButton key="Bulleted list" title={withKeys('Bulleted list', 'bulleted')} active={editor.isActive('bulletList')} onClick={() => c().toggleBulletList().run()}>
      <List size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Numbered list" title={withKeys('Numbered list', 'numbered')} active={editor.isActive('orderedList')} onClick={() => c().toggleOrderedList().run()}>
      <ListOrdered size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Checklist" title={withKeys('Checklist', 'checklist')} active={editor.isActive('taskList')} onClick={() => c().toggleTaskList().run()}>
      <ListChecks size={I} />
    </ToolbarButton>,
    <TableButton key="Table" editor={editor} onDone={() => setMore(false)} />,
    <ToolbarButton key="Footnote" title={withKeys('Footnote', 'footnote')} onClick={() => insertFootnote(editor)}>
      <Superscript size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Quote" title={withKeys('Quote', 'quote')} active={editor.isActive('blockquote')} onClick={() => c().toggleBlockquote().run()}>
      <Quote size={I} />
    </ToolbarButton>,
    <ToolbarButton key="Code block" title="Code block" active={editor.isActive('codeBlock')} onClick={() => c().toggleCodeBlock().run()}>
      <SquareCode size={I} />
    </ToolbarButton>,
    null,
    <ToolbarButton key="Comment" title={withKeys('Comment', 'comment')} disabled={editor.state.selection.empty} onClick={away(onComment)}>
      <MessageSquarePlus size={I} />
    </ToolbarButton>,
  ]
  // What does not fit in the row waits behind the arrow at its end.
  const row = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState({ count: tools.length, end: 0 })
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const measure = () => {
      const kids = [...el.children] as HTMLElement[]
      const right = (k: HTMLElement) => k.offsetLeft + k.offsetWidth
      let count = kids.length
      if (right(kids[count - 1]) > el.clientWidth) {
        count = kids.filter((k) => right(k) + ARROW <= el.clientWidth).length
        while (count && kids[count - 1].classList.contains('sep')) count--
      }
      const end = count ? right(kids[count - 1]) : 0
      setFit((was) => (was.count === count && was.end === end ? was : { count, end }))
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const rest = tools.slice(fit.count)
  while (rest.length && !rest[0]) rest.shift()
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!more) return
    // The lists of the font and the text style open outside of it.
    const onDown = (e: MouseEvent) => !pop.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.menu.picker') && setMore(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMore(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [more])
  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <div className="toolbar-row" ref={row}>
        {tools.map((t, i) =>
          t ? (
            <span key={i} className="tool-slot" inert={i >= fit.count}>
              {t}
            </span>
          ) : (
            <span key={i} className={`sep ${i >= fit.count ? 'out' : ''}`} />
          ),
        )}
      </div>
      {rest.length > 0 && (
        <div className="tool-more" ref={pop} style={{ left: fit.end }}>
          <button className={`tool ${more ? 'on' : ''}`} title="More tools" aria-label="More tools" aria-expanded={more} onMouseDown={(e) => e.preventDefault()} onClick={() => setMore(!more)}>
            <ChevronDown size={15} />
          </button>
          {more && (
            <div className="tool-pop" style={fit.end < 220 ? { left: -fit.end } : { right: 0, maxWidth: fit.end + ARROW }}>
              {rest.map((t, i) => t ?? <span key={i} className="sep" />)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** What is waiting for an answer in the document: step through it, or settle it all at once. */
function Review({ doc, suggestions }: { doc: Doc; suggestions: Suggestion[] }) {
  const byAgents = suggestions.filter((s) => isAgent(s.author))
  const some = byAgents.length > 0 && byAgents.length < suggestions.length
  /** "Claude’s" when one agent made them all, otherwise "agents’". */
  const whose = new Set(byAgents.map((s) => s.author)).size === 1 ? `${agentName(byAgents[0].author)}’s` : 'agents’'
  return (
    <div className="review">
      <button className="icon-btn" title="Previous suggestion" aria-label="Previous suggestion" onClick={() => doc.review('prev')}>
        <ChevronUp size={15} />
      </button>
      <button className="icon-btn" title="Next suggestion" aria-label="Next suggestion" onClick={() => doc.review('next')}>
        <ChevronDown size={15} />
      </button>
      <Menu
        button={() => (
          <button className="review-button" title="Suggestions waiting for you">
            <span className="count">{suggestions.length}</span>
            <span className="review-word">to review</span>
            <ChevronDown size={13} />
          </button>
        )}
      >
        {(close) => {
          const act = (action: 'accept' | 'reject', agents?: boolean) => () => {
            doc.resolveAll(action, agents)
            close()
          }
          return (
            <>
              <button onClick={act('accept')}>
                <Check size={14} /> Accept all
              </button>
              <button onClick={act('reject')}>
                <X size={14} /> Reject all
              </button>
              {some && (
                <>
                  <hr />
                  <button onClick={act('accept', true)}>
                    <Check size={14} /> Accept {whose} ({byAgents.length})
                  </button>
                  <button onClick={act('reject', true)}>
                    <X size={14} /> Reject {whose} ({byAgents.length})
                  </button>
                </>
              )}
            </>
          )
        }}
      </Menu>
    </div>
  )
}

interface Props {
  session: Session
  doc: Doc
  /** Its tab is the one in front. */
  active: boolean
  userMode: EditMode
  setUserMode: (m: EditMode) => void
  font: string
  setFont: (id: string) => void
  size: number
  setSize: (size: number) => void
  onSettings: (at: SettingsAt) => void
  onUseChat: () => void
  onError: (message: string) => void
  /** The document's menu, at the end of the toolbar. */
  menu: React.ReactNode
}

const slug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-')

/** Where a link written in the document at `docPath` leads, inside the open folder. Null when it leads out of it. */
export function resolveInFolder(docPath: string, target: string): string | null {
  const parts = target.startsWith('/') ? [] : docPath.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(seg)
  }
  return parts.join('/')
}

export const EditorPane = memo(function EditorPane({ session, doc: file, active, userMode, setUserMode, font, setFont, size, setSize, onSettings, onUseChat, onError, menu }: Props) {
  useSettings()
  const snap = useDoc(file)
  const canvasRef = useRef<HTMLDivElement>(null)
  const agentId = useSession(session, (s) => s.chat?.agent ?? s.agent)
  const busy = useSession(session, (s) => !!s.chat?.running)
  const agent = agentName(agentId)
  const followRef = useRef<(href: string) => void>(() => {})
  const editorRef = useRef<Editor | null>(null)

  /** Keep images beside the document and show them in it, at `pos` or at the cursor. */
  const placeImages = (images: File[], pos?: number) => {
    if (!images.length) return false
    void (async () => {
      const kept: { type: 'image'; attrs: { src: string } }[] = []
      for (const image of images) {
        const ext = image.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
        const r = await fetch(`/api/upload?doc=${encodeURIComponent(file.path)}&ext=${ext}`, { method: 'POST', body: image }).then((r) => r.json())
        if (!r.src) throw new Error(r.error || 'The image could not be added.')
        kept.push({ type: 'image', attrs: { src: r.src } })
      }
      const ed = editorRef.current
      if (!ed) return
      const at = pos === undefined ? ed.state.selection : Math.min(pos, ed.state.doc.content.size)
      ed.chain().focus().insertContentAt(at, kept).run()
    })().catch((e) => onError(e.message))
    return true
  }

  const extensions = useMemo(() => buildExtensions(() => (keysFor('ask') ? `Start writing, or press ${keysFor('ask')} to have it drafted for you…` : 'Start writing…')), [])
  const editor = useEditor({
    extensions,
    content: '',
    editorProps: {
      attributes: { class: 'prose', spellcheck: 'true' },
      // A plain click puts the cursor in a link, as in any text; ⌘-click follows it.
      handleClick(_view, _pos, event) {
        const a = (event.target as HTMLElement | null)?.closest?.('a[href]')
        if (!a || !(event.metaKey || event.ctrlKey)) return false
        followRef.current(a.getAttribute('href') || '')
        return true
      },
      handlePaste: (_view, event) => placeImages(pastedImages(event.clipboardData)),
      handleDrop(view, event) {
        const images = imagesIn(event.dataTransfer)
        return placeImages(images, images.length ? view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos : undefined)
      },
    },
  })
  editorRef.current = editor
  useTick(editor)

  followRef.current = (href: string) => {
    href = href.trim()
    if (!href) return
    if (href.startsWith('#')) {
      const want = slug(decodeURIComponent(href.slice(1)))
      const heading = Array.from(editor?.view.dom.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []).find((h) => slug(h.textContent || '') === want)
      if (heading) heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      else onError('This document has no heading for that link.')
      return
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      if (/^(https?|mailto|tel):/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
      else onError('2ndraft does not open this kind of link.')
      return
    }
    // Anything else is a file beside this document.
    let target = href.split(/[?#]/)[0]
    try {
      target = decodeURIComponent(target)
    } catch {}
    const rel = resolveInFolder(file.path, target)
    if (!rel) return onError('This link leads outside the open folder.')
    const url = '/ws-file/' + rel.split('/').map(encodeURIComponent).join('/')
    fetch(url, { method: 'HEAD' })
      .then((r) => {
        if (!r.ok) onError(`“${rel}” is not in this folder.`)
        else if (/\.(md|markdown|mdx)$/i.test(rel)) session.openDoc(rel)
        else window.open(url, '_blank', 'noopener')
      })
      .catch(() => onError('Could not open the link.'))
  }

  const [draft, setDraft] = useState<{ from: number; to: number } | null>(null)
  const [ask, setAsk] = useState<{ from: number; to: number } | null>(null)
  const [askText, setAskText] = useState('')
  const [linkEdit, setLinkEdit] = useState<string | null>(null)
  const [mouseDown, setMouseDown] = useState(false)
  /** The card the user turned to, for as long as they do not move on in the text. */
  const [picked, setPicked] = useState<string | null>(null)
  const [finding, setFinding] = useState<{ rev: number; initial: string } | null>(null)

  useEffect(() => {
    if (!editor) return
    // What a box was opened on moves when the text around it changes, as when an agent is writing.
    const follow = ({ transaction: tr }: { transaction: Transaction }) => {
      if (!tr.docChanged) return
      const move = (r: { from: number; to: number } | null) => {
        if (!r) return r
        const from = tr.mapping.map(r.from, 1)
        return { from, to: Math.max(from, tr.mapping.map(r.to, -1)) }
      }
      setDraft(move)
      setAsk(move)
    }
    // The user went elsewhere in the text. An agent's edit can shift the cursor too, but that is no reason to put a card away.
    const moveOn = ({ transaction: tr }: { transaction: Transaction }) => {
      if (editor.isFocused && !tr.getMeta(TRACK_META)) setPicked(null)
    }
    editor.on('transaction', follow)
    editor.on('selectionUpdate', moveOn)
    return () => {
      editor.off('transaction', follow)
      editor.off('selectionUpdate', moveOn)
    }
  }, [editor])

  useEffect(() => {
    if (!editor) return
    file.onReview = (id) => setPicked('s:' + id)
    file.onFind = (step) => {
      if (step && found(editor).query) return findNext(editor, step)
      const { from, to } = editor.state.selection
      const chosen = editor.state.doc.textBetween(from, to, '\n')
      setFinding((f) => ({ rev: (f?.rev ?? 0) + 1, initial: chosen.length < 100 && !chosen.includes('\n') ? chosen.trim() : '' }))
    }
    return () => {
      file.onFind = () => {}
      file.onReview = () => {}
    }
  }, [editor, file])

  // The ask and link boxes go away as soon as the user turns to anything else, by mouse or by keyboard.
  const boxOpen = !!ask || linkEdit !== null
  useEffect(() => {
    if (!boxOpen) return
    const close = () => {
      setAsk(null)
      setLinkEdit(null)
    }
    if (!active) return close()
    const onAway = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('.ask-pop, .bubble-link, .modal-back')) close()
    }
    document.addEventListener('mousedown', onAway, true)
    document.addEventListener('focusin', onAway, true)
    return () => {
      document.removeEventListener('mousedown', onAway, true)
      document.removeEventListener('focusin', onAway, true)
    }
  }, [boxOpen, active])

  useEffect(() => {
    if (!editor) return
    file.attach(editor)
    return () => file.detach()
  }, [editor, file])

  const startComment = useCallback(() => {
    if (!editor) return
    const { from, to, empty } = editor.state.selection
    if (empty) return
    setAsk(null)
    setDraft({ from, to })
  }, [editor])

  const startAsk = useCallback(() => {
    if (!editor) return
    const { from, to } = editor.state.selection
    setDraft(null)
    setAsk({ from, to })
  }, [editor])

  useEffect(() => {
    if (!editor) return
    const storage = (editor.storage as any).tracking as TrackingStorage
    storage.mode = userMode
    storage.onAskAI = startAsk
    storage.onComment = startComment
    storage.onToggleMode = () => setUserMode(userMode === 'suggest' ? 'direct' : 'suggest')
    storage.onLink = () => setLinkEdit(editor.getAttributes('link').href || '')
    storage.onOpenLink = () => {
      const href = editor.getAttributes('link').href
      if (href) followRef.current(href)
      return !!href
    }
  }, [editor, userMode, startAsk, startComment, setUserMode])

  // The keys of a button ask about the selection at once, without the box.
  useEffect(() => {
    if (!editor || !active) return
    onPromptKeys('asks', (q) => {
      if (editor.state.selection.empty) return onError('Select some text first.')
      session.ask({ text: promptText(q), path: file.path, kind: 'inline', selection: selectionContext(editor) })
      setAsk(null)
      onUseChat()
    })
    return () => onPromptKeys('asks', () => {})
  }, [editor, active, session, file, onError, onUseChat])

  const doc = editor?.state.doc
  const suggestions = useMemo(() => (doc ? collectSuggestions(doc) : []), [doc])
  const places = editor ? commentPlaces(editor.state) : null

  const items = ((): MarginItem[] => {
    const out: MarginItem[] = suggestions.map((s) => ({ key: 's:' + s.id, kind: 'suggestion', pos: s.from, end: s.to, suggestion: s }))
    for (const t of snap.comments) {
      const r = places?.get(t.id)
      if (!t.resolved) out.push({ key: 'c:' + t.id, kind: 'comment', pos: r?.from ?? 0, end: r?.to ?? 0, thread: t, gone: !r || r.from === r.to })
    }
    if (draft) out.push({ key: 'draft', kind: 'draft', pos: draft.from, end: draft.to })
    return out.sort((a, b) => a.pos - b.pos)
  })()

  /** The suggestion or comment the cursor is in. */
  const keyAtCursor = (): string | null => {
    if (!editor) return null
    // Where several overlap, the one about the least text is the one meant.
    const here = keysAtCursor(editor.state)
    const span = (it: MarginItem) => {
      if (it.kind === 'suggestion') return it.suggestion.to - it.suggestion.from
      const r = it.kind === 'comment' ? places?.get(it.thread.id) : null
      return r ? r.to - r.from - 0.5 : Infinity
    }
    return items.filter((it) => here.has(it.key)).sort((a, b) => span(a) - span(b))[0]?.key ?? null
  }
  const chosen = draft ? 'draft' : picked && items.some((it) => it.key === picked) ? picked : null
  const [pointed, setPointed] = useState<string | null>(null)
  const activeKey = chosen ?? keyAtCursor()
  // What the pointer is on lights up in the text for as long as it is there.
  const litKey = pointed && items.some((it) => it.key === pointed) ? pointed : activeKey
  const focusId = litKey && litKey !== 'draft' ? litKey.slice(2) : null
  const focusKind = litKey?.startsWith('c:') ? 'comment' : 'suggestion'
  useEffect(() => {
    if (editor) setFocus(editor, focusId ? { kind: focusKind, id: focusId } : null)
  }, [editor, focusId, focusKind])

  const topOf = useCallback(
    (pos: number) => {
      const canvas = canvasRef.current
      if (!editor || !canvas) return 0
      try {
        const size = editor.state.doc.content.size
        return editor.view.coordsAtPos(Math.max(0, Math.min(pos, size))).top - canvas.getBoundingClientRect().top - 4
      } catch {
        return 0
      }
    },
    [editor],
  )

  // Cards go beside the page only where that leaves it a comfortable width.
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ro = new ResizeObserver(() => setCompact(canvas.clientWidth < 900))
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [editor])

  if (!editor) return null

  /** Clicking a change or a commented text opens its card. */
  const openClicked = (e: React.MouseEvent) => {
    // Between two lines of the same text there is a sliver that belongs to neither: look just above and below as well.
    const at = [0, -8, 8].map((dy) => document.elementFromPoint(e.clientX, e.clientY + dy)?.closest('.prose :is(.track, .track-modification, .comment-anchor)')).find(Boolean)
    if (!at) return
    const comment = at.getAttribute('data-comment-id')
    const key = comment ? 'c:' + comment : 's:' + at.getAttribute('data-id')
    // After the editor has moved its cursor there, which counts as moving on from the card before.
    setTimeout(() => editor.state.selection.empty && setPicked(key), 30)
  }

  const rel = (pos: number, side: -1 | 1 = 1) => {
    const canvas = canvasRef.current!.getBoundingClientRect()
    const c = editor.view.coordsAtPos(pos, side)
    return { top: c.top - canvas.top, bottom: c.bottom - canvas.top, left: c.left - canvas.left }
  }

  const sel = editor.state.selection
  const page = canvasRef.current?.querySelector('.page') as HTMLElement | null
  const showBubble = !sel.empty && editor.isFocused && !ask && !draft && !mouseDown && linkEdit === null && !!canvasRef.current
  let bubble: { top: number; left: number } | null = null
  // The cursor resting in a link offers to follow it.
  const linkHref: string = sel.empty && editor.isFocused && !ask && !draft && !mouseDown && linkEdit === null ? editor.getAttributes('link').href || '' : ''
  if ((showBubble || linkEdit !== null || linkHref) && canvasRef.current && page) {
    try {
      const a = rel(sel.from)
      const b = rel(sel.to, -1)
      const mid = a.top === b.top ? (a.left + b.left) / 2 : page.offsetLeft + page.offsetWidth / 2
      bubble = {
        top: Math.max(4, a.top - 46),
        left: Math.max(page.offsetLeft + 150, Math.min(mid, page.offsetLeft + page.offsetWidth - 150)),
      }
    } catch {}
  }
  let askPos: { top: number; left: number; width: number } | null = null
  if (ask && canvasRef.current && page) {
    try {
      const b = rel(Math.min(ask.to, editor.state.doc.content.size), -1)
      const width = Math.min(520, page.offsetWidth - 48)
      askPos = { top: b.bottom + 10, left: page.offsetLeft + (page.offsetWidth - width) / 2, width }
    } catch {}
  }

  const boxOf = (from: number, to: number) => {
    try {
      const size = editor.state.doc.content.size
      const a = rel(Math.min(from, size))
      const b = rel(Math.min(to, size), -1)
      return { left: b.top > a.top + 4 ? 0 : a.left, top: a.top, bottom: Math.max(a.bottom, b.bottom), line: a.bottom }
    } catch {
      return null
    }
  }

  const submitAsk = (text: string) => {
    if (!text.trim() || !ask) return
    editor.commands.setTextSelection({ from: ask.from, to: ask.to })
    session.ask({ text: text.trim(), path: file.path, kind: 'inline', selection: selectionContext(editor) })
    setAsk(null)
    setAskText('')
    onUseChat()
  }

  const openLink = () => setLinkEdit(editor.getAttributes('link').href || '')
  const applyLink = () => {
    const href = (linkEdit || '').trim()
    if (!href) editor.chain().focus().extendMarkRange('link').unsetLink().run()
    // With nothing selected the address is its own text.
    else if (editor.state.selection.empty && !editor.isActive('link')) editor.chain().focus().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href: /^[a-z]+:|^[/#]/i.test(href) ? href : 'https://' + href } }] }).run()
    else editor.chain().focus().extendMarkRange('link').setLink({ href: /^[a-z]+:|^[/#]/i.test(href) ? href : 'https://' + href }).run()
    setLinkEdit(null)
  }

  const activate = (it: MarginItem) => {
    if (it.kind === 'draft') return
    if (it.kind === 'comment' && it.gone) return setPicked(it.key)
    const size = editor.state.doc.content.size
    const $pos = editor.state.doc.resolve(Math.min(it.pos + 1, size))
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near($pos)).scrollIntoView())
    editor.view.focus()
    setPicked(it.key)
  }
  const closeFind = () => {
    setFinding(null)
    endFind(editor)
    editor.view.focus()
  }
  const resolved = snap.comments.filter((c) => c.resolved)

  const words = countWords(editor.state.doc.textContent)

  file.onComment = (step) => {
    const all = items.filter((it) => it.kind === 'comment' && !it.gone)
    const at = all.findIndex((it) => it.key === activeKey)
    const from = editor.state.selection.from
    const next = at >= 0 ? all[at + step] : step > 0 ? all.find((it) => it.pos > from) : all.findLast((it) => it.pos < from)
    const it = next ?? all.at(step > 0 ? 0 : -1)
    if (it) activate(it)
  }

  return (
    <div className={`editor-pane ${active ? '' : 'behind'}`} aria-hidden={!active}>
      <div className="docbar">
        <Toolbar editor={editor} font={font} setFont={setFont} size={size} setSize={setSize} onComment={startComment} onLink={openLink} />
        <span className="spacer" />
        {resolved.length > 0 && <Resolved threads={resolved} onReopen={(id) => file.reopenComment(id)} />}
        {suggestions.length > 0 && <Review doc={file} suggestions={suggestions} />}
        <Picker
          className={`mode-pick ${userMode}`}
          label="Your editing mode"
          title={withKeys('How your own typing is treated', 'suggesting')}
          value={userMode}
          choices={[
            { id: 'direct', name: 'Editing', note: 'Your typing changes the text' },
            { id: 'suggest', name: 'Suggesting', note: 'Your typing is a tracked change' },
          ]}
          onPick={(id) => setUserMode(id as EditMode)}
        >
          {userMode === 'direct' ? <PencilLine size={13} /> : <GitPullRequestDraft size={13} />}
          <span className="pill-value">{userMode === 'direct' ? 'Editing' : 'Suggesting'}</span>
        </Picker>
        {menu}
      </div>
      {finding && <FindBar editor={editor} {...finding} onClose={closeFind} />}
      <div className="doc-scroll" onScroll={() => ask && setAsk({ ...ask })}>
        <div
          className={`doc-canvas ${compact ? 'compact' : items.length ? 'has-margin' : ''}`}
          ref={canvasRef}
          onMouseDown={(e) => compact && !(e.target as Element).closest('.card, .marker') && setPicked(null)}
          onKeyDown={(e) => compact && e.key === 'Escape' && setPicked(null)}
        >
          <div
            className={`page mode-${userMode}`}
            onMouseDown={() => setMouseDown(true)}
            onMouseUp={() => setMouseDown(false)}
            onMouseLeave={() => setMouseDown(false)}
            onClick={openClicked}
          >
            {snap.state !== 'ready' && <div className="page-loading">Opening…</div>}
            <EditorContent editor={editor} />
            <div className="page-foot">
              {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
            </div>
          </div>

          <TableHandles editor={editor} canvas={canvasRef} />
          <Margin
            items={items}
            activeKey={activeKey}
            topOf={topOf}
            compact={compact}
            openKey={chosen}
            onPoint={setPointed}
            onOpen={(key) => {
              const it = items.find((x) => x.key === key)
              if (it) activate(it)
              else setPicked(null)
            }}
            boxOf={boxOf}
            agent={agentId}
            onActivate={activate}
            onFocusCard={setPicked}
            onResolveSuggestion={(s: Suggestion, action) => file.resolve(s, action)}
            onPostDraft={(text) => {
              if (draft) file.addComment(draft.from, draft.to, text)
              setDraft(null)
              if (MENTION.test(text)) onUseChat()
            }}
            onCancelDraft={() => {
              setDraft(null)
              editor.commands.focus()
            }}
            onReply={(id, text) => file.reply(id, text)}
            onResolveComment={(id) => file.resolveComment(id)}
            onEdit={(id, reply, text) => {
              file.editComment(id, reply, text)
              if (MENTION.test(text)) onUseChat()
            }}
            onDelete={(id, reply) => file.deleteComment(id, reply)}
          />

          {bubble && linkEdit === null && showBubble && (
            <div className="bubble" style={{ top: bubble.top, left: bubble.left }} onMouseDown={(e) => e.preventDefault()}>
              <button className="bubble-ask" onClick={startAsk}>
                <PenLine size={14} /> Ask {agent}
              </button>
              <button onClick={startComment} title={withKeys('Comment', 'comment')}>
                <MessageSquarePlus size={15} /> Comment
              </button>
              <span className="sep" />
              <button className={editor.isActive('bold') ? 'on' : ''} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="Bold">
                <Bold size={15} />
              </button>
              <button className={editor.isActive('italic') ? 'on' : ''} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="Italic">
                <Italic size={15} />
              </button>
              <button className={editor.isActive('link') ? 'on' : ''} onClick={openLink} aria-label="Link">
                <Link2 size={15} />
              </button>
            </div>
          )}

          {bubble && linkHref && (
            <div className="bubble bubble-follow" style={{ top: bubble.top, left: bubble.left }} onMouseDown={(e) => e.preventDefault()}>
              <button className="follow" title={`Open the link (${keys('⌘-click')})`} onClick={() => followRef.current(linkHref)}>
                <ExternalLink size={14} />
                <span>{linkHref.replace(/^https?:\/\/(www\.)?/i, '')}</span>
              </button>
              <span className="sep" />
              <button onClick={openLink} title="Change the link" aria-label="Change the link">
                <Pencil size={14} />
              </button>
              <button onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()} title="Remove the link" aria-label="Remove the link">
                <Unlink size={14} />
              </button>
            </div>
          )}

          {bubble && linkEdit !== null && (
            <div className="bubble bubble-link" style={{ top: bubble.top, left: bubble.left }}>
              <input
                autoFocus
                value={linkEdit}
                placeholder="Paste or type a link"
                onChange={(e) => setLinkEdit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyLink()
                  if (e.key === 'Escape') {
                    setLinkEdit(null)
                    editor.commands.focus()
                  }
                }}
              />
              <button onClick={applyLink} aria-label="Apply link">
                <Check size={15} />
              </button>
              <button
                onClick={() => {
                  setLinkEdit('')
                  editor.chain().focus().extendMarkRange('link').unsetLink().run()
                  setLinkEdit(null)
                }}
                aria-label="Remove link"
              >
                <X size={15} />
              </button>
            </div>
          )}

          {ask && askPos && (
            <div className="ask-pop" style={askPos}>
              <div className="ask-row">
                <PenLine size={16} className="ask-icon" />
                <input
                  autoFocus
                  value={askText}
                  placeholder={ask.from === ask.to ? `Ask ${agent} to write or change something here…` : `Ask ${agent} about the selection…`}
                  onChange={(e) => setAskText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitAsk(askText)
                    const again = e.key.toLowerCase() === 'k' && e.shiftKey && (e.metaKey || e.ctrlKey)
                    if (e.key === 'Escape' || again) {
                      e.preventDefault()
                      if (!again) setAskText('')
                      setAsk(null)
                      editor.commands.focus()
                    }
                  }}
                />
                <button className="send" disabled={!askText.trim()} onClick={() => submitAsk(askText)} aria-label={`Send to ${agent}`}>
                  <ArrowUp size={16} />
                </button>
              </div>
              {ask.from !== ask.to && (
                <div className="ask-chips">
                  {quickAsks().map((q) => (
                    <button
                      key={q.id}
                      title={[keysForPrompt('asks', q), 'Right-click to edit'].filter(Boolean).join(' · ')}
                      onClick={() => submitAsk(promptText(q))}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        onSettings({ prompt: q.id })
                      }}
                    >
                      {q.name}
                    </button>
                  ))}
                  <button className="ask-add" title="Add a quick prompt" aria-label="Add a quick prompt" onClick={() => onSettings({ prompt: 'new' })}>
                    <Plus size={14} />
                  </button>
                </div>
              )}
              {busy && <div className="ask-busy">{agent} is still working. This goes out when it is done.</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  )
})
