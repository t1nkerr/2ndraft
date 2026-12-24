import type { SettingsAt } from './Settings'
import { prompts, useSettings } from '../settings'
import { keys, mod } from '../keys'
import { keysFor, keysForPrompt } from '../shortcuts'
import { AgentIcon } from './AgentIcon'
import { Logo } from './Logo'
import { agentName, type AgentId } from '../../shared/agents'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  Zap,
  ArrowUp,
  Square,
  TextSelect,
  X,
  Check,
  CircleAlert,
  LoaderCircle,
  MessageSquare,
  FileText,
  PenLine,
  Search,
  Globe,
  Terminal,
  Wrench,
  ChevronRight,
  Plus,
  History,
  Clock,
  AtSign,
  Paperclip,
} from 'lucide-react'
import { type QuickAsk, sentName, effortFor, modelFor, type AgentModels, type ChatMessage, type ChatPart, type SessionMeta } from '../../shared/types'
import { chatTitle, mention as mentionOf, useSession, type ChatTab, type Doc, type Session } from '../session'
import { imageUrl, pastedImages } from '../images'
import { resolveInFolder, selectionContext } from './EditorPane'
import { confirm } from './Confirm'
import { Picker } from './Picker'
import { DocList, useDocSearch } from './QuickOpen'
import { api, stem, type WorkspaceState } from './Sidebar'
import { Tabs } from './Tabs'

marked.setOptions({ gfm: true, breaks: true })

const MarkdownText = memo(function MarkdownText({ text }: { text: string }) {
  const html = useMemo(
    () =>
      DOMPurify.sanitize(marked.parse(text, { async: false }) as string)
        // A document named in passing can be clicked, like a link to it.
        .replace(/<code>([^<>\n]+\.(?:md|markdown|mdx))<\/code>/gi, '<code class="doc-ref" role="link" tabindex="0">$1</code>'),
    [text],
  )
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />
})

/** Harnesses name their tools differently; the icon goes by what the tool is for. */
function toolIcon(name: string) {
  const n = name.toLowerCase()
  if (/edit_(document|table)$/.test(n)) return <PenLine size={13} />
  if (n.endsWith('read_document') || n === 'read') return <FileText size={13} />
  if (/comment$/.test(n)) return <MessageSquare size={13} />
  if (/^web|fetch/.test(n)) return <Globe size={13} />
  if (/^(grep|glob|search|find|ls)$/.test(n)) return <Search size={13} />
  if (/^(bash|shell|execute|exec)$/.test(n)) return <Terminal size={13} />
  if (/^(edit|write|multiedit)$/.test(n)) return <PenLine size={13} />
  return <Wrench size={13} />
}

function Part({ part }: { part: ChatPart }) {
  if (part.type === 'text') return part.text.trim() ? <MarkdownText text={part.text} /> : null
  if (part.type === 'tool')
    return (
      <div className={`tool-chip ${part.status}`} title={part.status === 'error' ? part.result : undefined}>
        <span className="tool-icon">
          {part.status === 'running' ? <LoaderCircle size={13} className="spin" /> : part.status === 'error' ? <CircleAlert size={13} /> : toolIcon(part.name)}
        </span>
        <span className="tool-label">{part.status === 'error' && /edit_(document|table)$/.test(part.name) ? 'Edit did not apply' : part.label}</span>
        {part.detail && <span className="tool-detail">{part.detail}</span>}
      </div>
    )
  // Chats from before may hold permission prompts, which 2ndraft no longer has.
  return null
}

/** A document's name with the folder it is in: many share a name, such as "draft". */
function DocName({ path }: { path: string }) {
  const at = path.split('/')
  return (
    <span className="doc-label">
      {stem(at[at.length - 1])}
      {at.length > 1 && <small>{at[at.length - 2]}</small>}
    </span>
  )
}
const none = () => () => {}

type ToolPart = Extract<ChatPart, { type: 'tool' }>

/** Several tool calls in a row read as one line of work. */
function grouped(parts: ChatPart[]): (ChatPart | ToolPart[])[] {
  const out: (ChatPart | ToolPart[])[] = []
  for (const p of parts) {
    if (p.type === 'text' && !p.text.trim()) continue
    const last = out[out.length - 1]
    if (p.type !== 'tool') out.push(p)
    else if (Array.isArray(last)) last.push(p)
    else out.push([p])
  }
  return out.map((g) => (Array.isArray(g) && g.length === 1 ? g[0] : g))
}

/** What the agent did, folded away; while it is at it, the step it is on. */
function Steps({ steps, live }: { steps: ToolPart[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="steps">
      {live && !open && <Part part={steps[steps.length - 1]} />}
      <button className="steps-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
        {steps.length} steps
      </button>
      {open && steps.map((p) => <Part key={p.id} part={p} />)}
    </div>
  )
}

/** A document the turn changed: what is left to review in it, and the way there. */
function EditCard({ path, changes, session }: { path: string; changes: number; session: Session }) {
  const doc = useSession(session, (s) => s.docs.find((d) => d.path === path))
  const pending = useSyncExternalStore(doc?.subscribe ?? none, () => (doc?.snapshot.state === 'ready' ? doc.snapshot.pending : null))
  const say = pending ? `${pending} to review` : changes ? `${changes} ${changes === 1 ? 'change' : 'changes'}` : 'Changed'
  return (
    <button className="edit-card" title={path} onClick={() => session.openDoc(path, { review: true })}>
      <FileText size={15} />
      <DocName path={path} />
      <span className={`edit-say ${pending ? 'pending' : ''}`}>{say}</span>
      <span className="edit-go">{pending ? 'Review' : 'Open'}</span>
    </button>
  )
}

const Message = memo(function Message({ m, session, live, agent, about }: { m: ChatMessage; session: Session; live: boolean; agent: string; /** The document it was about, when that is news. */ about?: string }) {
  if (m.role === 'notice') return <div className={`notice ${m.error ? 'error' : ''}`}>{m.text}</div>
  if (m.role === 'user')
    return (
      <div className="msg user">
        {about && (
          <button className="about" title={about} onClick={() => session.openDoc(about)}>
            <FileText size={11} /> <DocName path={about} />
          </button>
        )}
        {m.selection && (
          <div className="quote-chip">
            {m.kind === 'comment' ? <MessageSquare size={12} /> : <TextSelect size={12} />}
            <span>{m.selection}</span>
          </div>
        )}
        {m.images && (
          <div className="sent-images">
            {m.images.map((n) => (
              <a key={n} href={imageUrl(n)} target="_blank" rel="noreferrer" title="Open the image">
                <img src={imageUrl(n)} alt="Sent image" />
              </a>
            ))}
          </div>
        )}
        {m.files && (
          <div className="sent-files">
            {m.files.map((f) => (
              <span key={f} className="file-chip">
                <Paperclip size={12} />
                <span title={sentName(f)}>{sentName(f)}</span>
              </span>
            ))}
          </div>
        )}
        {m.text && <div className="bubble-user">{m.text}</div>}
      </div>
    )
  const parts = m.parts || []
  const last = parts[parts.length - 1]
  const waiting = live && (!last || last.type !== 'text' || !last.text)
  return (
    <div className="msg assistant">
      {grouped(parts).map((g, i) => (Array.isArray(g) ? <Steps key={i} steps={g} live={live && g.includes(last as ToolPart)} /> : <Part key={i} part={g} />))}
      {waiting && (
        <div className="thinking" aria-label={`${agent} is working`}>
          <i />
          <i />
          <i />
        </div>
      )}
      {m.edits?.map((e) => (
        <EditCard key={e.path} {...e} session={session} />
      ))}
    </div>
  )
})

function ago(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Every session of the folder, from every agent, to carry one on here. */
function SessionPicker({
  currentId,
  onPick,
  onClose,
  onError,
}: {
  currentId: string | null
  onPick: (s: SessionMeta) => void
  onClose: () => void
  onError: (message: string) => void
}) {
  const [sessions, setSessions] = useState<SessionMeta[] | null>(null)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // What was there last time at once, and what is there now as soon as every agent has said.
    let fresh = false
    api<{ sessions: SessionMeta[] | null }>('/api/sessions?last=1')
      .then((r) => !fresh && r.sessions && setSessions(r.sessions))
      .catch(() => {})
    api<{ sessions: SessionMeta[] }>('/api/sessions')
      .then((r) => {
        fresh = true
        setSessions(r.sessions)
      })
      .catch((e) => {
        setSessions((s) => s ?? [])
        onError(e.message)
      })
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!ref.current?.contains(t) && !t.closest('.session-open')) onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const needle = q.trim().toLowerCase()
  const shown = (sessions || []).filter((s) => !needle || s.title.toLowerCase().includes(needle) || agentName(s.agent).toLowerCase().includes(needle))
  return (
    <div className="session-pop" ref={ref} role="dialog" aria-label="Sessions in this folder">
      <input className="session-search" autoFocus value={q} placeholder="Find a session…" onChange={(e) => setQ(e.target.value)} aria-label="Find a session" />
      <div className="session-list">
        {sessions === null && <div className="session-empty">Loading…</div>}
        {sessions !== null && !shown.length && <div className="session-empty">{q.trim() ? 'No session matches.' : 'No earlier sessions in this folder.'}</div>}
        {shown.map((s) => (
          <button key={s.id} className={`session-row ${s.id === currentId ? 'current' : ''}`} onClick={() => onPick(s)}>
            <span className="session-name">{s.title}</span>
            <span className="session-meta">
              <AgentIcon agent={s.agent} size={14} />
              {s.live && <span className="live-dot" />}
              {s.live ? 'Open in a terminal · ' : ''}
              {ago(s.lastModified)}
              {!s.inApp && !s.live ? ' · from a terminal' : ''}
            </span>
            {s.id === currentId && <Check size={14} className="session-check" />}
          </button>
        ))}
      </div>
    </div>
  )
}

const effortName = (id: string) => (id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1))

interface PanelProps {
  session: Session
  ws: WorkspaceState | null
  /** No document is open, and the chat has the window. */
  alone: boolean
  lead: ReactNode
  tail: ReactNode
  onError: (message: string) => void
  /** Look for a document. */
  onFind: () => void
  onSettings: (at: SettingsAt) => void
  /** The model chosen for each agent. */
  models: Partial<Record<AgentId, string>>
  setModels: (m: Partial<Record<AgentId, string>>) => void
  efforts: Partial<Record<AgentId, string>>
  setEfforts: (e: Partial<Record<AgentId, string>>) => void
  /** Remember the agent picked for new sessions. */
  setAgent: (a: AgentId) => void
  focusRev: number
}

/** Which agent a tab is with, and how it is doing. */
function Mark({ c }: { c: ChatTab }) {
  if (c.running)
    return (
      <span className="chat-mark" title="Working">
        <LoaderCircle size={13} className="spin" />
      </span>
    )
  return <AgentIcon agent={c.agent} />
}

/** Close chats, asking first when an agent is at work in one. */
export async function closeChats(session: Session, keys: string[]) {
  const busy = session.chats.filter((c) => keys.includes(c.key) && c.running)
  if (busy.length && !(await confirm(`${busy.length === 1 ? `${agentName(busy[0].agent)} is` : `${busy.length} agents are`} still working.`, 'Stop and close'))) return
  session.closeChats(keys)
}

/** The chats: a tab for each session, and the one in front. */
export function ChatPanel(p: PanelProps) {
  const { session } = p
  const chats = useSession(session, (s) => s.chats)
  const key = useSession(session, (s) => s.chatKey)
  const [picking, setPicking] = useState(false)
  const [focus, setFocus] = useState(0)
  const chat = chats.find((c) => c.key === key)
  /** Files are being dragged over the panel. */
  const [over, setOver] = useState(false)

  const close = (keys: string[]) => closeChats(session, keys)

  return (
    <aside
      className={`chat ${p.alone ? 'alone' : ''} ${over ? 'dropping' : ''}`}
      aria-label="Chats"
      onDragOver={(e) => {
        if (!chat || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        setOver(false)
        if (!chat || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        const files = Array.from(e.dataTransfer.items).flatMap((i) => (i.kind !== 'file' || i.webkitGetAsEntry?.()?.isDirectory ? [] : (i.getAsFile() ?? [])))
        if (!files.length) return p.onError('Folders cannot be dropped into the chat, only files.')
        void session.addFiles(chat.key, files)
        setFocus((n) => n + 1)
      }}
    >
      <header className="chat-head">
        {p.lead}
        <Tabs
          label="Open chats"
          active={key}
          onSelect={(k) => {
            session.showChat(k)
            setFocus((n) => n + 1)
          }}
          onClose={close}
          onMove={(a, b) => session.moveChat(a, b)}
          onRename={(k, name) => session.renameChat(k, name)}
          tabs={chats.map((c) => ({
            key: c.key,
            mark: <Mark c={c} />,
            label: chatTitle(c),
            name: c.info?.fresh && !c.info.named ? '' : chatTitle(c),
            tip: `${agentName(c.agent)}: ${chatTitle(c)}`,
            badge: c.unseen && !c.running && <span className="unseen" title="Finished" />,
          }))}
        />
        <button
          className="icon-btn"
          title="New chat"
          aria-label="New chat"
          onClick={() => {
            session.newChat()
            setFocus((n) => n + 1)
          }}
        >
          <Plus size={17} />
        </button>
        <button className="icon-btn session-open" title="Earlier sessions" aria-label="Earlier sessions" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking(!picking)}>
          <History size={16} />
        </button>
        {p.tail}
      </header>
      {picking && (
        <SessionPicker
          currentId={chat?.info?.forkOf ?? chat?.id ?? null}
          onError={p.onError}
          onClose={() => setPicking(false)}
          onPick={(s) => {
            setPicking(false)
            session.openChat(s)
            setFocus((n) => n + 1)
          }}
        />
      )}
      {chat && <Chat key={chat.key} {...p} chat={chat} focusRev={p.focusRev + focus} onHistory={() => setPicking(true)} />}
    </aside>
  )
}

/** What is selected in the document in view. */
function useSelection(doc: Doc | null): { text: string; block: string } {
  const [sel, setSel] = useState({ text: '', block: '' })
  const state = useSyncExternalStore(doc?.subscribe ?? none, () => doc?.snapshot.state)
  useEffect(() => {
    const editor = doc?.editor
    if (!editor || state !== 'ready') return setSel({ text: '', block: '' })
    let raf = 0
    const read = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        if (editor.isDestroyed) return
        const next = selectionContext(editor)
        setSel((was) => (was.text === next.text && was.block === next.block ? was : next))
      })
    }
    read()
    editor.on('transaction', read)
    return () => {
      cancelAnimationFrame(raf)
      editor.off('transaction', read)
    }
  }, [doc, state])
  return sel
}

function Chat({ session, chat, ws, onError, onFind, onSettings, onHistory, models, setModels, efforts, setEfforts, setAgent, focusRev }: PanelProps & { chat: ChatTab; onHistory: () => void }) {
  const doc = useSession(session, (s) => s.doc)
  const others = useSession(session, (s) => s.docs).length - 1
  const sel = useSelection(doc)
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => {
    if (!sel.text) setDismissed(null)
  }, [sel.text])
  const selected = sel.text && sel.text !== dismissed ? sel.text : ''

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const { messages, running, info, text, images, files } = chat
  const setText = (t: string) => session.patchChat(chat.key, { text: t })
  const agentId = chat.agent
  const agent = agentName(agentId)
  const agents = ws?.agents ?? []
  const noAgent = !!ws && !agents.some((a) => a.available)
  const [offered, setOffered] = useState<AgentModels>({ models: [] })
  useEffect(() => {
    let stale = false
    setOffered({ models: [] })
    api<AgentModels>(`/api/models?agent=${agentId}`)
      .then((r) => !stale && setOffered(r))
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [agentId])
  const model = modelFor(offered, models[agentId])
  const effort = effortFor(model, efforts[agentId])

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages, running, info?.id])

  // Not on arrival by itself: only when the user asked for the chat.
  useEffect(() => {
    if (focusRev) inputRef.current?.focus()
  }, [focusRev])

  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }, [text])

  // "@" followed by letters looks for a document to name.
  const [mention, setMention] = useState<{ from: number; q: string } | null>(null)
  const [at, setAt] = useState(0)
  const found = useDocSearch(session, mention?.q ?? null).slice(0, 30)
  useEffect(() => setAt(0), [mention?.q])
  const readMention = (value: string, caret: number) => {
    const m = /(?:^|\s)@([^\s@"]*)$/.exec(value.slice(0, caret))
    setMention(m ? { from: caret - m[1].length - 1, q: m[1] } : null)
  }
  const naming = mention && found.length > 0

  // The prompts for the whole document: behind the lightning bolt, or found by name after a “/”.
  useSettings()
  const [prompting, setPrompting] = useState<'menu' | 'slash' | null>(null)
  const [atPrompt, setAtPrompt] = useState(0)
  const slash = prompting === 'slash' ? text.slice(1).toLowerCase() : ''
  const offer: (QuickAsk | 'edit')[] = prompts('docAsks').filter((q) => q.name.toLowerCase().includes(slash))
  if (!slash) offer.push('edit')
  const choosing = !!prompting && !!doc && !noAgent && offer.length > 0
  const pickPrompt = (q: QuickAsk | 'edit') => {
    setPrompting(null)
    // The “/” and what follows only looked for it. Anything else that was typed stays.
    if (prompting === 'slash') setText('')
    if (q === 'edit') return onSettings('docPrompts')
    session.askWhole(q, chat.key)
    stick.current = true
  }
  const insert = (path: string) => {
    const el = inputRef.current
    if (!mention || !el) return
    const name = mentionOf(path)
    const end = mention.from + 1 + mention.q.length
    setText(text.slice(0, mention.from) + name + text.slice(end))
    setMention(null)
    const caret = mention.from + name.length
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(caret, caret)
    })
  }

  /** Whether it takes messages while it works. */
  const steers = running && !!agents.find((a) => a.id === agentId)?.steers
  const send = (value: string, now = false) => {
    const t = value.trim()
    if (!t && !images.length && !files.length) return
    session.ask({ text: t, images: images.length ? images : undefined, files: files.length ? files : undefined, path: doc?.path ?? null, kind: 'chat', selection: doc && (selected || sel.block) ? { text: selected, block: sel.block } : undefined }, chat.key, now && steers)
    session.patchChat(chat.key, { text: '', images: [], files: [] })
    setMention(null)
    setPrompting(null)
    stick.current = true
  }

  /** Follow a link or a document's name in what the agent said. */
  const follow = useCallback(
    async (target: string) => {
      if (/^(https?|mailto):/i.test(target)) return void window.open(target, '_blank', 'noopener,noreferrer')
      let rel: string | null = target.replace(/^file:\/\//, '').replace(/(?:#.*|:\d+(?::\d+)?)$/, '')
      try {
        rel = decodeURIComponent(rel)
      } catch {}
      const root = `${ws?.workspace ?? ''}/`
      if (rel.startsWith(root)) rel = rel.slice(root.length)
      else if (/^([/~\\]|[a-z]:)/i.test(rel)) return onError('That file is outside the open folder.')
      const said = resolveInFolder('', rel)
      if (!said) return onError('That file is outside the open folder.')
      const at = (p: string) => '/ws-file/' + p.split('/').map(encodeURIComponent).join('/')
      const there = (p: string) => fetch(at(p), { method: 'HEAD' }).then((r) => r.ok, () => false)
      let path = said
      if (!(await there(said))) {
        // Agents often give only a document's name: an open one of that name, or the only one there is.
        const ends = (p: string) => p === said || p.endsWith('/' + said)
        const known = session.docs.map((d) => d.path).filter(ends)
        const all = known.length ? known : (await api<{ results: { path: string }[] }>(`/api/find?q=${encodeURIComponent(said)}`).catch(() => ({ results: [] }))).results.map((r) => r.path).filter(ends)
        if (all.length !== 1) return onError(all.length ? `There are ${all.length} documents named “${said}”. Use ${keysFor('open') || 'Find document'} to pick one.` : `“${said}” is not in this folder.`)
        path = all[0]
      }
      if (/\.(md|markdown|mdx)$/i.test(path)) session.openDoc(path)
      else window.open(at(path), '_blank', 'noopener')
    },
    [session, ws?.workspace, onError],
  )

  let before: string | undefined

  return (
    <>
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
        onClick={(e) => {
          const t = e.target as HTMLElement
          const a = t.closest('.md a[href]')
          const ref = a ? a.getAttribute('href') : t.closest('.md .doc-ref')?.textContent
          if (!ref) return
          e.preventDefault()
          void follow(ref)
        }}
        onKeyDown={(e) => {
          const t = e.target as HTMLElement
          if (e.key === 'Enter' && t.classList.contains('doc-ref')) void follow(t.textContent ?? '')
        }}
      >
        {!messages.length && !info && <div className="notice">Opening the session…</div>}
        {!messages.length && info && (
          <div className="chat-empty">
            <Logo />
            {noAgent && <h3>2ndraft needs an agent</h3>}
            {noAgent && (
              <p>
                None was found on this computer. Install <a href="https://claude.com/claude-code" target="_blank" rel="noreferrer">Claude Code</a> or{' '}
                <a href="https://github.com/openai/codex" target="_blank" rel="noreferrer">Codex</a>, sign in to it in a terminal, then start 2ndraft again. You can write without one.
              </p>
            )}
            {doc && !noAgent && (
              <div className="starters">
                {prompts('docAsks').map((q) => (
                  <button
                    key={q.id}
                    title={[keysForPrompt('docAsks', q), 'Right-click to edit'].filter(Boolean).join(' · ')}
                    onClick={() => session.askWhole(q, chat.key)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      onSettings({ prompt: q.id })
                    }}
                  >
                    {q.name}
                  </button>
                ))}
              </div>
            )}
            <div className="chat-ways">
              {!doc && (
                <button className="link-btn" onClick={onFind}>
                  <Search size={13} /> Find document <kbd>{keysFor('open')}</kbd>
                </button>
              )}
              <button className="link-btn" onClick={onHistory}>
                <History size={13} /> Earlier sessions
              </button>
            </div>
          </div>
        )}
        {messages.map((m, i) => {
          const about = m.role === 'user' && m.doc && m.doc !== before ? m.doc : undefined
          if (m.role === 'user' && m.doc) before = m.doc
          return <Message key={m.id} m={m} session={session} agent={agent} live={running && i === messages.length - 1} about={about} />
        })}
      </div>

      <div className="composer-wrap">
        {chat.queue.map((a, i) => (
          <div className="queued" key={i}>
            {a.sending ? <LoaderCircle size={12} className="spin" /> : <Clock size={12} />}
            <span title={a.text}>{a.text || a.files?.map(sentName).join(', ') || (a.images!.length > 1 ? `${a.images!.length} images` : 'Image')}</span>
            {!a.sending && steers && (
              <button className="send-now" title={`Without waiting for ${agent} to finish (${keys('⌘↩')})`} onClick={() => session.steer(chat.key, a)}>
                Send now
              </button>
            )}
            {!a.sending && (
              <button className="icon-btn tiny" aria-label="Don't send this" title="Don't send this" onClick={() => session.unqueue(chat.key, a)}>
                <X size={12} />
              </button>
            )}
          </div>
        ))}
        <div className="composer">
          {naming && (
            <div className="mention-pop" aria-label="Documents">
              <DocList paths={found} at={at} onPick={insert} onHover={setAt} />
            </div>
          )}
          {choosing && (
            <div className={`prompt-pop from-${prompting}`} role="listbox" aria-label="Quick prompts" onMouseDown={(e) => e.preventDefault()}>
              {offer.map((q, i) => (
                <button key={q === 'edit' ? q : q.id} role="option" aria-selected={i === atPrompt} className={`${i === atPrompt ? 'at' : ''} ${q === 'edit' ? 'edit' : ''}`} onMouseMove={() => setAtPrompt(i)} onClick={() => pickPrompt(q)}>
                  {q === 'edit' ? 'Customize prompts…' : q.name}
                  {q !== 'edit' && <kbd>{keysForPrompt('docAsks', q)}</kbd>}
                </button>
              ))}
            </div>
          )}
          {doc && (
            <div className="context" title={`${agent} is told that ${doc.path} is in view${others > 0 ? `, and that ${others} more ${others === 1 ? 'is' : 'are'} open` : ''}.`}>
              <span className="ctx-doc">
                <FileText size={12} />
                <DocName path={doc.path} />
              </span>
              {selected && (
                <span className="ctx-sel">
                  <TextSelect size={12} />
                  <span className="sel-text">{clipText(selected)}</span>
                  <button className="icon-btn tiny" aria-label="Don't include the selection" onClick={() => setDismissed(sel.text)}>
                    <X size={12} />
                  </button>
                </span>
              )}
            </div>
          )}
          {images.length > 0 && (
            <div className="held-images">
              {images.map((n) => (
                <span key={n}>
                  <img src={imageUrl(n)} alt="Image to send" />
                  <button aria-label="Remove image" title="Remove" onClick={() => session.patchChat(chat.key, { images: images.filter((x) => x !== n) })}>
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {files.length > 0 && (
            <div className="held-files">
              {files.map((f) => (
                <span key={f} className="file-chip">
                  <Paperclip size={12} />
                  <span title={sentName(f)}>{sentName(f)}</span>
                  <button className="icon-btn tiny" aria-label={`Remove ${sentName(f)}`} title="Remove" onClick={() => session.patchChat(chat.key, { files: files.filter((x) => x !== f) })}>
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            onPaste={(e) => {
              const pasted = pastedImages(e.clipboardData)
              if (!pasted.length) return
              e.preventDefault()
              void session.addFiles(chat.key, pasted)
            }}
            rows={1}
            value={text}
            aria-label={`Message ${agent}`}
            onChange={(e) => {
              setText(e.target.value)
              readMention(e.target.value, e.target.selectionStart)
              setPrompting(/^\/[^\n]*$/.test(e.target.value) ? 'slash' : null)
              setAtPrompt(0)
            }}
            onBlur={() => {
              setMention(null)
              setPrompting(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (naming) {
                const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
                if (move) setAt((at + move + found.length) % found.length)
                else if (e.key === 'Enter' || e.key === 'Tab') insert(found[at])
                else if (e.key === 'Escape') setMention(null)
                if (move || ['Enter', 'Tab', 'Escape'].includes(e.key)) return e.preventDefault()
              }
              if (choosing) {
                const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
                if (move) setAtPrompt((atPrompt + move + offer.length) % offer.length)
                else if (e.key === 'Enter' || e.key === 'Tab') pickPrompt(offer[Math.min(atPrompt, offer.length - 1)])
                else if (e.key === 'Escape') setPrompting(null)
                if (move || ['Enter', 'Tab', 'Escape'].includes(e.key)) return e.preventDefault()
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send(text, mod(e))
              }
            }}
          />
          <div className="composer-foot">
            {info?.fresh && !running ? (
              <Picker
                className="agent-pick"
                label="Agent"
                value={agentId}
                choices={agents.map((a) => ({ id: a.id, name: a.name, icon: <AgentIcon agent={a.id} named />, note: a.available ? undefined : 'Not installed', disabled: !a.available }))}
                onPick={(id) => {
                  setAgent(id as AgentId)
                  session.setAgent(chat.key, id as AgentId)
                }}
              >
                <AgentIcon agent={agentId} size={15} named />
                <span className="pill-value">{agent}</span>
              </Picker>
            ) : (
              <span className="pill-select agent-pick fixed">
                <AgentIcon agent={agentId} size={15} named />
                <span className="pill-value">{agent}</span>
              </span>
            )}
            {offered.models.length > 0 && (
              <Picker
                className="model-pick"
                label="Model"
                value={model?.id ?? ''}
                choices={offered.models}
                onPick={(id) => setModels({ ...models, [agentId]: id })}
              >
                <span className="pill-value">{model?.name ?? 'Model'}</span>
              </Picker>
            )}
            {!!model?.efforts?.length && (
              <Picker
                label="Effort"
                value={effort ?? ''}
                choices={model.efforts.map((id) => ({ id, name: effortName(id) }))}
                onPick={(id) => setEfforts({ ...efforts, [agentId]: id })}
              >
                <span className="pill-value">{effort ? effortName(effort) : 'Effort'}</span>
              </Picker>
            )}
            <span className="spacer" />
            {doc && !noAgent && (
              <button
                className="icon-btn"
                title="Quick prompts (/)"
                aria-label="Quick prompts"
                aria-haspopup="listbox"
                aria-expanded={choosing}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  inputRef.current?.focus()
                  setMention(null)
                  setAtPrompt(0)
                  setPrompting(choosing ? null : 'menu')
                }}
              >
                <Zap size={15} />
              </button>
            )}
            <button
              className="icon-btn"
              title="Name a document (@)"
              aria-label="Name a document"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const el = inputRef.current
                if (!el) return
                const caret = document.activeElement === el ? el.selectionStart : text.length
                const lead = caret && !/\s/.test(text[caret - 1]) ? ' @' : '@'
                setText(text.slice(0, caret) + lead + text.slice(caret))
                setMention({ from: caret + lead.length - 1, q: '' })
                requestAnimationFrame(() => {
                  el.focus()
                  el.setSelectionRange(caret + lead.length, caret + lead.length)
                })
              }}
            >
              <AtSign size={15} />
            </button>
            {running && (
              <button className="send stop" onClick={() => session.stopChat(chat.key)} aria-label="Stop" title="Stop">
                <Square size={12} fill="currentColor" />
              </button>
            )}
            {(!running || text.trim() || images.length > 0 || files.length > 0) && (
              <button className="send" disabled={!text.trim() && !images.length && !files.length} onClick={() => send(text)} aria-label="Send" title={running ? 'Send when it is done' : 'Send'}>
                <ArrowUp size={16} />
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

const clipText = (s: string) => (s.length > 200 ? s.slice(0, 200) + '…' : s)
