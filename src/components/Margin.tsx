import { agentName, isAgent, type AgentId } from '../../shared/agents'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, X, Trash2, CornerDownLeft, Pencil, PencilLine, MessageSquare, MessageSquareCheck } from 'lucide-react'
import type { Author, CommentThread } from '../../shared/types'
import type { Suggestion } from '../editor/doc'
import { AgentIcon } from './AgentIcon'
import { Menu } from './Menu'

/** `pos` to `end` is the text it is about. */
export type MarginItem = { end: number } & (
  | { key: string; kind: 'suggestion'; pos: number; suggestion: Suggestion }
  | { key: string; kind: 'comment'; pos: number; thread: CommentThread; /** Its text is not in the document any more. */ gone: boolean }
  | { key: string; kind: 'draft'; pos: number }
)

const nameOf = (a: Author) => (a === 'user' ? 'You' : a === 'external' ? 'Outside edit' : agentName(a))

export function Avatar({ author }: { author: Author }) {
  if (isAgent(author)) return <AgentIcon agent={author} size={20} named />
  return (
    <span className={`avatar avatar-${author}`} aria-hidden>
      {author === 'user' ? 'Y' : '↯'}
    </span>
  )
}

function ago(ts: number): string {
  if (!ts) return ''
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const clip = (s: string, n = 140) => {
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

function SuggestionBody({ s }: { s: Suggestion }) {
  if (s.kind === 'format' || s.kind === 'move')
    return (
      <p className="card-text">
        <span className="verb">{s.kind === 'move' ? 'Move' : 'Format'}</span> {clip(s.inserted)}
      </p>
    )
  return (
    <p className="card-text">
      {s.kind === 'replace' && <span className="verb">Replace</span>}
      {s.kind === 'delete' && <span className="verb">Delete</span>}
      {s.kind === 'insert' && <span className="verb">Add</span>}{' '}
      {s.deleted && <del>{clip(s.deleted) || 'paragraph break'}</del>}
      {s.kind === 'replace' && <span className="arrow"> → </span>}
      {s.kind !== 'delete' && <ins>{clip(s.inserted) || 'paragraph break'}</ins>}
      {s.kind === 'delete' && !s.deleted && <del>paragraph break</del>}
    </p>
  )
}

function ReplyBox({
  placeholder,
  onSubmit,
  onCancel,
  autoFocus,
  submitLabel,
  initial = '',
}: {
  placeholder: string
  onSubmit: (text: string) => void
  onCancel?: () => void
  autoFocus?: boolean
  submitLabel: string
  initial?: string
}) {
  const [text, setText] = useState(initial)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!autoFocus) return
    box.current?.focus({ preventScroll: true })
    box.current?.setSelectionRange(initial.length, initial.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFocus])
  const submit = () => {
    if (!text.trim()) return
    onSubmit(text.trim())
    setText('')
  }
  return (
    <div className="reply-box">
      <textarea
        ref={box}
        rows={1}
        value={text}
        placeholder={placeholder}
        aria-label={submitLabel}
        onChange={(e) => setText(e.target.value)}
        // Left with nothing in it, by turning to something else in the window: never mind.
        onBlur={() => !text.trim() && document.hasFocus() && onCancel?.()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          } else if (e.key === 'Escape') {
            if (onCancel) onCancel()
            else box.current?.blur()
          }
        }}
      />
      {(text.trim() || autoFocus) && (
        <div className="reply-actions">
          {onCancel && (
            <button className="btn ghost small" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button className="btn primary small" disabled={!text.trim()} onClick={submit}>
            {submitLabel} <CornerDownLeft size={12} />
          </button>
        </div>
      )}
    </div>
  )
}

/** One thing someone said in a thread. What the user said they can change; anything can be deleted. */
function Said({ by, ts, text, tail, onEdit, onDelete, deletes }: { by: Author; ts: number; text: string; tail?: ReactNode; onEdit: (text: string) => void; onDelete: () => void; /** How many replies go with it. */ deletes: number }) {
  const [editing, setEditing] = useState(false)
  const [sure, setSure] = useState(false)
  return (
    <div className="said" onMouseLeave={() => setSure(false)}>
      <div className="card-head">
        <Avatar author={by} />
        <span className="who">{nameOf(by)}</span>
        <span className="when">{ago(ts)}</span>
        <span className="spacer" />
        {!editing && (
          <span className="said-tools">
            {by === 'user' && (
              <button className="icon-btn" title="Edit" aria-label="Edit comment" onClick={() => setEditing(true)}>
                <Pencil size={13} />
              </button>
            )}
            {sure ? (
              <button className="btn small danger" onClick={onDelete}>
                Delete thread
              </button>
            ) : (
              <button className="icon-btn" title="Delete" aria-label="Delete comment" onClick={() => (deletes ? setSure(true) : onDelete())}>
                <Trash2 size={13} />
              </button>
            )}
          </span>
        )}
        {tail}
      </div>
      {editing ? (
        <ReplyBox
          autoFocus
          initial={text}
          placeholder="Comment"
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={(next) => {
            setEditing(false)
            onEdit(next)
          }}
        />
      ) : (
        <p className="card-text comment-text">{text}</p>
      )}
    </div>
  )
}

export interface MarginProps {
  items: MarginItem[]
  activeKey: string | null
  /** Vertical position of a document position, relative to the canvas. */
  topOf: (pos: number) => number
  /** There is no room beside the page: it has markers at its edge, and the open card lies over it. */
  compact: boolean
  /** The card that is open when compact. */
  openKey: string | null
  onOpen: (key: string | null) => void
  /** The pointer is on a marker: show which text it is about. */
  onPoint: (key: string | null) => void
  /** Where a stretch of text begins and ends, relative to the canvas. */
  boxOf: (from: number, to: number) => { left: number; top: number; bottom: number; line: number } | null
  /** The agent the chat is with, which is who a comment can call on. */
  agent: AgentId
  /** Go to a card's place in the text. */
  onActivate: (item: MarginItem) => void
  /** Something in a card has the keyboard. */
  onFocusCard: (key: string) => void
  onResolveSuggestion: (s: Suggestion, action: 'accept' | 'reject') => void
  onPostDraft: (text: string) => void
  onCancelDraft: () => void
  onReply: (id: string, text: string) => void
  onEdit: (id: string, reply: string | null, text: string) => void
  onDelete: (id: string, reply: string | null) => void
  onResolveComment: (id: string) => void
}

const GAP = 10

/** The distance from one marker at the edge of the page to the next. */
const STEP = 23

/** Tops for markers that each want to be level with their text: in order, never overlapping, and as near to it as that allows. */
function spread(want: number[], min: number): number[] {
  // Where several compete they form a run, centred on where they would like to be on average.
  const runs: { sum: number; n: number }[] = []
  const top = (r: { sum: number; n: number }) => r.sum / r.n
  want.forEach((w, i) => {
    runs.push({ sum: w - i * STEP, n: 1 })
    while (runs.length > 1 && top(runs[runs.length - 2]) > top(runs[runs.length - 1])) {
      const last = runs.pop()!
      const before = runs[runs.length - 1]
      before.sum += last.sum
      before.n += last.n
    }
  })
  return runs.flatMap((r) => Array<number>(r.n).fill(Math.max(min, top(r)))).map((t, i) => Math.round(t + i * STEP))
}

/** The others move up when one is settled, so the second half of a double click would land on the next: it does not count. */
let settledAt = 0
const once = (run: () => void) => () => {
  if (Date.now() - settledAt < 250) return
  settledAt = Date.now()
  run()
}

/** What a marker stands for, in a line. */
function gist(it: MarginItem): string {
  if (it.kind === 'draft') return ''
  if (it.kind === 'comment') return `${nameOf(it.thread.author)}: ${clip(it.thread.text, 80)}`
  const { kind, deleted, inserted, author } = it.suggestion
  const what = kind === 'replace' ? `replace “${clip(deleted, 40)}” with “${clip(inserted, 40)}”` : kind === 'delete' ? `delete “${clip(deleted, 80)}”` : kind === 'insert' ? `add “${clip(inserted, 80)}”` : `format ${inserted}`
  return `${nameOf(author)}: ${what}`
}

const byOf = (it: MarginItem) => (it.kind !== 'suggestion' ? 'comment' : isAgent(it.suggestion.author) ? 'agent' : it.suggestion.author)

export function Margin(p: MarginProps) {
  const root = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLDivElement>())
  const markers = useRef(new Map<string, HTMLDivElement>())
  const shown = p.compact ? p.items.filter((it) => it.key === p.openKey) : p.items

  // Cards sit level with their text and push each other apart; the active card gets its exact spot
  // unless that would push those before it off the top. Set on the elements themselves, so that a
  // card can never be left waiting for a render to show up.
  const layoutCompact = () => {
    const page = root.current?.parentElement?.querySelector<HTMLElement>('.page')
    if (!root.current || !page) return
    root.current.style.minHeight = ''
    const left = page.offsetLeft + page.offsetWidth - 72
    const marked = p.items.filter((it) => it.kind !== 'draft')
    const tops = spread(marked.map((it) => Math.max(page.offsetTop + 8, p.topOf(it.pos) + 3)), page.offsetTop + 8)
    marked.forEach((it, i) => {
      const el = markers.current.get(it.key)
      if (el) Object.assign(el.style, { top: `${tops[i]}px`, left: `${left}px` })
    })
    const it = shown[0]
    const el = it && cards.current.get(it.key)
    if (!el) return
    el.style.maxWidth = `${Math.min(340, page.offsetWidth - 92)}px`
    const box = p.boxOf(it.pos, it.end)
    const inner = parseFloat(getComputedStyle(page).paddingLeft)
    const min = page.offsetLeft + Math.min(inner, page.offsetWidth / 4)
    const max = page.offsetLeft + page.offsetWidth - el.offsetWidth - 80
    el.style.left = `${Math.round(Math.max(min, Math.min(box?.left ?? min, max)))}px`
    // Right under its text; under the first line of a text too long to see the end of.
    const under = !box ? page.offsetTop + 40 : box.bottom - box.top > 280 ? box.line : box.bottom
    el.style.top = `${Math.round(under + 7)}px`
  }

  const layout = () => {
    if (p.compact) return layoutCompact()
    const rows = shown
      .flatMap((it) => {
        const el = cards.current.get(it.key)
        return el ? [{ key: it.key, el, anchor: p.topOf(it.pos), h: el.offsetHeight }] : []
      })
      .sort((a, b) => a.anchor - b.anchor)
    if (!rows.length) {
      if (root.current) root.current.style.minHeight = ''
      return
    }
    const top = rows.map((r) => Math.max(0, r.anchor))
    const lead = Math.max(0, rows.findIndex((r) => r.key === p.activeKey))
    for (let i = lead - 1; i >= 0; i--) top[i] = Math.min(top[i], top[i + 1] - rows[i].h - GAP)
    top[0] = Math.max(0, top[0])
    for (let i = 1; i < rows.length; i++) top[i] = Math.max(top[i], top[i - 1] + rows[i - 1].h + GAP)
    rows.forEach((r, i) => (r.el.style.top = `${Math.round(top[i])}px`))
    const end = rows.length - 1
    // Room to scroll to the last one, however far past the text it was pushed.
    if (root.current) root.current.style.minHeight = `${Math.round(top[end] + rows[end].h + GAP)}px`
  }
  const latest = useRef(layout)
  latest.current = layout

  // The text and the cards change height on their own too: a column is resized, an image loads, a reply grows.
  const watch = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => latest.current())
    watch.current = ro
    const page = root.current?.parentElement?.querySelector('.page')
    if (page) ro.observe(page)
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    for (const el of cards.current.values()) watch.current?.observe(el)
    layout()
  })

  useEffect(() => {
    if (p.compact && p.openKey) cards.current.get(p.openKey)?.scrollIntoView({ block: 'nearest' })
  }, [p.compact, p.openKey])

  const card = (it: MarginItem, cls: string, children: ReactNode) => (
    <div
      key={it.key}
      data-key={it.key}
      ref={(el) => {
        if (el) cards.current.set(it.key, el)
        else cards.current.delete(it.key)
      }}
      className={`card ${cls} ${p.activeKey === it.key ? 'active' : ''}`}
      onFocus={() => p.onFocusCard(it.key)}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('button, textarea')) return
        e.preventDefault()
        p.onActivate(it)
      }}
    >
      {children}
    </div>
  )

  return (
    <div className="margin" ref={root}>
      {p.compact &&
        p.items.map((it) => {
          if (it.kind === 'draft') return null
          const open = p.openKey === it.key
          return (
            <div
              key={'m' + it.key}
              ref={(el) => {
                if (el) markers.current.set(it.key, el)
                else markers.current.delete(it.key)
              }}
              className={`marker by-${byOf(it)} ${p.activeKey === it.key ? 'on' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => p.onPoint(it.key)}
              onMouseLeave={() => p.onPoint(null)}
            >
              <button className="marker-open" title={gist(it)} aria-label={gist(it)} aria-expanded={open} onClick={() => p.onOpen(open ? null : it.key)}>
                {it.kind === 'comment' ? <MessageSquare size={12} /> : <PencilLine size={12} />}
              </button>
              {it.kind === 'comment' ? (
                <button className="marker-yes" title="Resolve" aria-label="Resolve comment" onClick={once(() => p.onResolveComment(it.thread.id))}>
                  <Check size={13} strokeWidth={2.4} />
                </button>
              ) : (
                <>
                  <button className="marker-yes" title="Accept" aria-label="Accept suggestion" onClick={once(() => p.onResolveSuggestion(it.suggestion, 'accept'))}>
                    <Check size={13} strokeWidth={2.4} />
                  </button>
                  <button className="marker-no" title="Reject" aria-label="Reject suggestion" onClick={once(() => p.onResolveSuggestion(it.suggestion, 'reject'))}>
                    <X size={13} strokeWidth={2.4} />
                  </button>
                </>
              )}
            </div>
          )
        })}
      {shown.map((it) => {
        if (it.kind === 'suggestion') {
          const s = it.suggestion
          // The card lies right under the text, which already shows what it says.
          const plain = p.compact && (s.kind === 'delete' || s.kind === 'insert')
          return card(
            it,
            `card-suggestion by-${byOf(it)}`,
            <>
              <div className="card-head">
                <Avatar author={s.author} />
                <span className="who">{nameOf(s.author)}</span>
                {plain && <span className="what">{s.kind === 'delete' ? 'deleted this' : 'added this'}</span>}
                <span className="when">{ago(s.ts)}</span>
                <span className="spacer" />
                <button className="icon-btn accept" title="Accept" aria-label="Accept suggestion" onClick={() => p.onResolveSuggestion(s, 'accept')}>
                  <Check size={15} strokeWidth={2.4} />
                </button>
                <button className="icon-btn reject" title="Reject" aria-label="Reject suggestion" onClick={() => p.onResolveSuggestion(s, 'reject')}>
                  <X size={15} strokeWidth={2.4} />
                </button>
              </div>
              {!plain && <SuggestionBody s={s} />}
            </>,
          )
        }
        if (it.kind === 'draft')
          return card(
            it,
            'card-comment card-draft',
            <>
              <div className="card-head">
                <Avatar author="user" />
                <span className="who">You</span>
              </div>
              <ReplyBox autoFocus placeholder={`Comment, or @${p.agent} to ask`} submitLabel="Comment" onSubmit={p.onPostDraft} onCancel={p.onCancelDraft} />
            </>,
          )
        const t = it.thread
        return card(
          it,
          'card-comment',
          <>
            {it.gone && (
              <p className="card-gone" title="The text this comment was on is no longer in the document">
                {t.quote.trim() ? <del>{clip(t.quote, 90)}</del> : 'Its text was removed'}
              </p>
            )}
            <Said
              by={t.author}
              ts={t.ts}
              text={t.text}
              deletes={t.replies.length}
              onEdit={(text) => p.onEdit(t.id, null, text)}
              onDelete={() => p.onDelete(t.id, null)}
              tail={
                <button className="icon-btn accept" title="Resolve" aria-label="Resolve comment" onClick={() => p.onResolveComment(t.id)}>
                  <Check size={15} strokeWidth={2.4} />
                </button>
              }
            />
            {t.replies.length > 1 && <p className="more-replies">{t.replies.length - 1} earlier {t.replies.length === 2 ? 'reply' : 'replies'}</p>}
            {t.replies.map((r, i) => (
              <div className={`reply ${i === t.replies.length - 1 ? 'last' : ''}`} key={r.id}>
                <Said by={r.author} ts={r.ts} text={r.text} deletes={0} onEdit={(text) => p.onEdit(t.id, r.id, text)} onDelete={() => p.onDelete(t.id, r.id)} />
              </div>
            ))}
            <ReplyBox placeholder={`Reply, or @${p.agent}`} submitLabel="Reply" onSubmit={(text) => p.onReply(t.id, text)} />
          </>,
        )
      })}
    </div>
  )
}

/** The comments that were settled: to look back at, or take up again. */
export function Resolved({ threads, onReopen }: { threads: CommentThread[]; onReopen: (id: string) => void }) {
  return (
    <Menu
      button={() => (
        <button className="icon-btn" title={`Resolved comments (${threads.length})`} aria-label="Resolved comments">
          <MessageSquareCheck size={16} />
        </button>
      )}
    >
      {() => (
        <div className="resolved">
          <h4>Resolved comments</h4>
          {[...threads].reverse().map((t) => (
            <div className="resolved-row" key={t.id}>
              {t.quote.trim() && <q>{clip(t.quote, 90)}</q>}
              {[t, ...t.replies].map((m) => (
                <p key={m.id}>
                  <b>{nameOf(m.author)}</b> {m.text}
                </p>
              ))}
              <button className="btn small" onClick={() => onReopen(t.id)}>
                Reopen
              </button>
            </div>
          ))}
        </div>
      )}
    </Menu>
  )
}
