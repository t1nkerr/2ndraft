import { keepFile, keepImage } from './images'
import { promptText } from './settings'
import { isAgent, type AgentId } from '../shared/agents'
import { useSyncExternalStore } from 'react'
import type { Editor } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { diff3Merge } from 'node-diff3'
import type {
  QuickAsk,
  Author,
  ChatMessage,
  ClientMsg,
  CommentThread,
  ReviewEvent,
  SelectionContext,
  ServerMsg,
  SessionMeta,
  Sidecar,
  ReviewState,
} from '../shared/types'
import {
  applyMarkdown,
  collectSuggestions,
  getMarkdown,
  normalizeMarkdown,
  parseMarkdown,
  resolveAllSuggestions,
  resolveSuggestion,
  showCommented,
  showSuggestion,
  splitFrontmatter,
  type Suggestion,
} from './editor/doc'
import { editTable } from './editor/tableTool'
import { commentPlaces, commentRanges, findQuotes, newId, newThread, onlyPlace, placeComment, removeComment } from './editor/comments'

/** A comment that calls on an agent: a particular one, or whichever the chat is with. */
export const MENTION = /@(claude|codex|pi|kimi|agy|antigravity|agent|ai)\b/i

/** Something components can watch. */
class Store {
  private listeners = new Set<() => void>()
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  protected notify() {
    for (const fn of [...this.listeners]) fn()
  }
}

// ---------- a document in a tab ----------

/** Two changed versions of one text as one: paragraph by paragraph, and word by word within one both changed. Where even that collides, what the user typed stays. */
function merge(mine: string, base: string, theirs: string): string {
  const words = (lines: string[]) => lines.join('\n').split(/(\s+)/)
  const out: string[] = []
  for (const r of diff3Merge(mine.split('\n'), base.split('\n'), theirs.split('\n'))) {
    if (!r.conflict) out.push(...(r.ok ?? []))
    else {
      const { a, o, b } = r.conflict
      const text = diff3Merge(words(a), words(o), words(b)).flatMap((w) => w.ok ?? w.conflict!.a).join('')
      if (text || (a.length && b.length)) out.push(...text.split('\n'))
    }
  }
  return out.join('\n')
}

export interface DocSnapshot {
  /** 'idle' until its tab is first looked at or an agent needs it. */
  state: 'idle' | 'loading' | 'ready'
  status: 'saved' | 'saving' | 'unsaved'
  comments: CommentThread[]
  /** Suggestions waiting for an answer. */
  pending: number
}

/**
 * One open document: loading and saving it, merging edits that arrive from an
 * agent or from the file on disk, its suggestions and its comments. Each keeps
 * its own editor for as long as its tab is open, so its cursor, scroll position
 * and undo history survive a look at another tab.
 */
export class Doc extends Store {
  editor: Editor | null = null
  snapshot: DocSnapshot = { state: 'idle', status: 'saved', comments: [], pending: 0 }
  /** Opens the find bar of its editor, or steps through what it found. */
  onFind: (step?: 1 | -1) => void = () => {}
  /** Put the cursor in it once it has loaded: for a document the user just made. */
  focusOnLoad = false
  /** Show the first suggestion once it has loaded. */
  private reviewOnLoad = false

  private saveTimer: number | undefined
  private frontmatter = ''
  /** File content as last seen on disk. */
  private diskMd = ''
  /** Our rendering of the document at the last sync with disk. */
  private syncedMd = ''
  private fileHash = ''
  /** The two texts above as of the last save the server confirmed, and as of the one it has yet to. */
  private safe = { disk: '', synced: '' }
  private sent = { disk: '', synced: '' }
  /** Saves on their way that the server has not answered. */
  private onWay = 0
  private loading = false
  private settled: (() => void)[] = []

  constructor(
    readonly path: string,
    private session: Session,
  ) {
    super()
  }

  getSnapshot = () => this.snapshot
  private set(patch: Partial<DocSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch }
    if (this.snapshot.status === 'saved') for (const fn of this.settled.splice(0)) fn()
    this.notify()
  }

  attach(editor: Editor) {
    this.editor = editor
    editor.on('update', this.onUpdate)
    this.set({ state: 'loading' })
    this.request()
  }

  detach() {
    clearTimeout(this.saveTimer)
    this.editor?.off('update', this.onUpdate)
    this.editor = null
  }

  /** Ask the server for the document: the first time, and again after the connection was lost. */
  request() {
    if (this.editor) this.session.send({ t: 'open', path: this.path })
  }

  private onUpdate = () => {
    if (this.loading || this.snapshot.state !== 'ready') return
    this.count()
    this.touch(500)
  }

  private count() {
    const pending = this.editor ? collectSuggestions(this.editor.state.doc).length : 0
    if (pending !== this.snapshot.pending) this.set({ pending })
  }

  private touch(delay: number) {
    if (this.snapshot.status !== 'unsaved') this.set({ status: 'unsaved' })
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save(), delay)
  }

  /** Whether the server has everything there is to save. */
  get dirty() {
    return this.snapshot.state === 'ready' && this.snapshot.status === 'unsaved'
  }

  save() {
    clearTimeout(this.saveTimer)
    const editor = this.editor
    // With the server away the text stays unsaved here, and goes out when it is back.
    if (!editor || this.snapshot.state !== 'ready' || this.loading || !this.session.online) return
    const md = getMarkdown(editor, this.frontmatter)
    const changed = md !== this.syncedMd
    const places = commentPlaces(editor.state)
    const sidecar: Sidecar = {
      doc: editor.getJSON(),
      comments: this.snapshot.comments.map((c) => (c.resolved ? c : { ...c, at: places.get(c.id)?.from ?? c.at })),
      syncedHash: this.fileHash,
      normalizedMd: md,
      pending: collectSuggestions(editor.state.doc).length,
    }
    if (changed) {
      this.syncedMd = md
      this.diskMd = md
    }
    this.sent = { disk: this.diskMd, synced: this.syncedMd }
    this.onWay++
    this.session.send({ t: 'save', path: this.path, markdown: changed ? md : null, sidecar })
    this.set({ status: 'saving' })
  }

  /** The connection went away, or the save was refused: what was sent is not on disk. */
  lost() {
    if (!this.onWay) return
    this.onWay = 0
    this.diskMd = this.safe.disk
    this.syncedMd = this.safe.synced
    this.set({ status: 'unsaved' })
  }

  /** Save, and wait until it is on disk. */
  flush(): Promise<void> {
    if (this.dirty) this.save()
    if (this.snapshot.status === 'saved') return Promise.resolve()
    return new Promise((resolve) => {
      this.settled.push(resolve)
      window.setTimeout(resolve, 3000)
    })
  }

  opened(msg: Extract<ServerMsg, { t: 'opened' }>) {
    // Already here: the connection was lost and is back. Take in what changed on disk, then send what was typed.
    if (this.snapshot.state === 'ready') {
      if (msg.markdown !== this.diskMd) this.external(msg.markdown, msg.fileHash)
      else this.save()
      return
    }
    this.load(msg)
  }

  private load(msg: Extract<ServerMsg, { t: 'opened' }>, fromPeer = false) {
    const editor = this.editor
    if (!editor) return
    this.loading = true
    try {
      const { frontmatter, body } = splitFrontmatter(msg.markdown)
      this.frontmatter = frontmatter
      const dir = msg.path.includes('/') ? msg.path.slice(0, msg.path.lastIndexOf('/')) : ''
      ;(editor.storage as any).image.setBaseDir(dir)

      let doc: PMNode | null = null
      const sc = msg.sidecar
      if (sc?.doc) {
        try {
          doc = editor.schema.nodeFromJSON(sc.doc)
          doc.check()
        } catch {
          doc = null
        }
      }
      const fresh = !doc
      if (!doc) doc = parseMarkdown(editor, body)
      // A document just made has only its title: give the cursor a line under it to start on.
      if (this.focusOnLoad && doc.lastChild?.type.name === 'heading') doc = doc.copy(doc.content.addToEnd(editor.schema.nodes.paragraph.create()))

      // A fresh state also clears undo history, so undo can't reach back past the document's own text.
      editor.view.updateState(EditorState.create({ schema: editor.schema, doc, plugins: editor.state.plugins }))

      // The file changed while it wasn't open here: fold those changes in.
      if (!fresh && sc!.syncedHash !== msg.fileHash) applyMarkdown(editor, msg.markdown, { author: 'external', mode: 'direct' })
      // Outside changes used to be held as suggestions. Any still pending are already in the file: settle them.
      const settled = resolveAllSuggestions(editor, 'accept', (who) => who === 'external')

      this.diskMd = msg.markdown
      this.fileHash = msg.fileHash
      this.syncedMd = getMarkdown(editor, frontmatter)
      this.safe = { disk: this.diskMd, synced: this.syncedMd }
      const anchored = commentRanges(editor.state.doc)
      // Comments used to leave the page when their text was rewritten, without being marked as resolved (they have no `at`).
      // To the user those were dealt with: they go with the resolved ones, and do not come back.
      const old = (c: CommentThread) => !c.resolved && c.at === undefined && !anchored.has(c.id)
      const comments = (sc?.comments ?? []).map((c) => (old(c) ? { ...c, resolved: true } : c))
      const adrift = comments.filter((c) => !c.resolved && !anchored.has(c.id))
      for (const c of adrift) this.anchor(c)
      this.set({ state: 'ready', status: 'saved', comments })
      this.count()
      if (this.focusOnLoad) editor.commands.focus('end')
      if (this.reviewOnLoad) requestAnimationFrame(() => this.review())
      this.focusOnLoad = this.reviewOnLoad = false
      // Keep the settled state, so the old suggestions don't come back on the next load.
      const found = commentRanges(editor.state.doc)
      if (!fromPeer && (settled || adrift.some((c) => found.has(c.id)))) queueMicrotask(() => this.save())
    } finally {
      this.loading = false
    }
  }

  /** The file on disk was changed by something else (an agent, another editor). */
  external(markdown: string, fileHash: string, by?: AgentId) {
    const editor = this.editor
    if (!editor || this.snapshot.state !== 'ready') return
    // A save still on its way was made without knowing of this, so the server turns it down.
    this.lost()
    const local = getMarkdown(editor, this.frontmatter)
    const dirty = local !== this.syncedMd
    let target = markdown
    // Unsaved typing and an outside edit at the same moment.
    if (dirty) target = merge(local, normalizeMarkdown(editor, this.diskMd), normalizeMarkdown(editor, markdown))
    this.frontmatter = splitFrontmatter(target).frontmatter
    // An agent that edits the file itself has made suggestions.
    // Anything else that changes the file is simply the file's new state. The
    // text is already on disk, so offering it as a suggestion would be wrong
    // twice over: nothing is pending, and rejecting it would undo someone else's work.
    applyMarkdown(editor, target, by ? { author: by, mode: 'suggest' } : { author: 'external', mode: 'direct' })
    this.diskMd = markdown
    this.fileHash = fileHash
    this.syncedMd = dirty ? normalizeMarkdown(editor, markdown) : getMarkdown(editor, this.frontmatter)
    this.safe = { disk: this.diskMd, synced: this.syncedMd }
    this.save()
  }

  /** Another window has the document open too, and saved it: show the same here. */
  peer(msg: Extract<ServerMsg, { t: 'peer' }>) {
    const editor = this.editor
    if (!editor || this.snapshot.state !== 'ready') return
    if (this.snapshot.status !== 'saved') {
      // Comments made here and not saved yet go in with theirs.
      const ids = new Set(msg.sidecar.comments.map((c) => c.id))
      const mine = this.snapshot.comments.filter((c) => !ids.has(c.id))
      this.external(msg.markdown, msg.fileHash)
      const have = commentPlaces(editor.state)
      for (const c of msg.sidecar.comments) if (!c.resolved && !have.has(c.id)) this.anchor(c)
      return this.setComments([...msg.sidecar.comments, ...mine])
    }
    const { from, to } = editor.state.selection
    this.load({ ...msg, t: 'opened' }, true)
    const size = editor.state.doc.content.size
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.between(editor.state.doc.resolve(Math.min(from, size)), editor.state.doc.resolve(Math.min(to, size)))))
  }

  saved(fileHash: string) {
    this.fileHash = fileHash
    this.onWay = Math.max(0, this.onWay - 1)
    if (this.onWay) return
    this.safe = this.sent
    if (this.snapshot.status === 'saving') this.set({ status: 'saved' })
  }

  /** Do something an agent asked for, and answer it. */
  rpc(method: string, p: any): unknown {
    const editor = this.editor
    if (!editor || this.snapshot.state !== 'ready') throw new Error('The document is not open in the editor.')
    switch (method) {
      case 'getMarkdown':
        return { markdown: getMarkdown(editor, this.frontmatter) }
      case 'applyMarkdown': {
        this.frontmatter = splitFrontmatter(p.markdown).frontmatter
        const res = applyMarkdown(editor, p.markdown, { author: p.author, mode: p.mode })
        this.save()
        return { markdown: getMarkdown(editor, this.frontmatter), changes: res.changes }
      }
      case 'editTable': {
        const res = editTable(editor, p.table, p.edits, { author: p.author, mode: p.mode })
        this.save()
        return { ...res, markdown: getMarkdown(editor, this.frontmatter) }
      }
      case 'addComment': {
        const quote = String(p.quote || '')
        const range = findQuotes(editor.state.doc, quote, 1)[0] ?? findQuotes(editor.state.doc, quote.slice(0, 60), 1)[0]
        if (!range) throw new Error('That quote was not found in the document. Quote a short exact excerpt from one paragraph.')
        const thread = newThread(p.author, p.text, editor.state.doc.textBetween(range.from, range.to, ' '))
        placeComment(editor, thread.id, range.from, range.to)
        this.setComments([...this.snapshot.comments, thread])
        return { id: thread.id }
      }
      case 'replyComment': {
        if (!this.snapshot.comments.some((c) => c.id === p.id)) throw new Error('No comment thread with that id.')
        if (p.text) this.reply(p.id, p.text, p.author)
        if (p.resolve) this.resolveComment(p.id)
        return { ok: true }
      }
      case 'reviewState': {
        const { doc } = editor.state
        const places = commentPlaces(editor.state)
        return {
          suggestions: collectSuggestions(doc).map((s) => ({ id: s.id, author: s.author, shown: showSuggestion(editor, doc, s) })),
          comments: this.snapshot.comments
            .filter((c) => !c.resolved)
            .map((c) => ({ id: c.id, at: places.get(c.id), shown: showCommented(doc, c.quote, places.get(c.id)), messages: [c, ...c.replies].map(({ author, text }) => ({ author, text })) }))
            .sort((a, b) => (a.at?.from ?? Infinity) - (b.at?.from ?? Infinity))
            .map(({ at, ...c }) => c),
        } satisfies ReviewState
      }
      case 'resolveSuggestions': {
        let count = 0
        if (Array.isArray(p.ids)) for (const id of p.ids) count += resolveSuggestion(editor, id, p.action) ? 1 : 0
        else count = resolveAllSuggestions(editor, p.action)
        this.save()
        return { count, markdown: getMarkdown(editor, this.frontmatter) }
      }
      default:
        throw new Error(`Unknown request: ${method}`)
    }
  }

  // ---------- suggestions ----------

  /** `doc` is the document as it was with the suggestion in it. */
  private tell(doc: PMNode, s: Suggestion, action: 'accept' | 'reject') {
    if (isAgent(s.author))
      this.session.events.push({ action: action === 'accept' ? 'accepted' : 'rejected', by: s.author, doc: this.path, shown: showSuggestion(this.editor!, doc, s) })
  }

  /** Accept or reject, remembering what happened to an agent's suggestions so it can learn from it. */
  resolve(s: Suggestion, action: 'accept' | 'reject') {
    const doc = this.editor?.state.doc
    if (doc && resolveSuggestion(this.editor!, s.id, action)) this.tell(doc, s, action)
  }

  /** Everything pending, or with `agents` only what agents proposed. */
  resolveAll(action: 'accept' | 'reject', agents = false) {
    if (!this.editor) return
    const { doc } = this.editor.state
    for (const s of collectSuggestions(doc)) this.tell(doc, s, action)
    resolveAllSuggestions(this.editor, action, agents ? isAgent : undefined)
  }

  /** Go to the first suggestion, or on to the next or previous one from the cursor. */
  /** The review went to this suggestion. */
  onReview: (id: string) => void = () => {}
  /** Go to the comment after the cursor, or the one before. */
  onComment: (step: 1 | -1) => void = () => {}

  review(step: 'first' | 'next' | 'prev' = 'first') {
    const editor = this.editor
    if (!editor || this.snapshot.state !== 'ready') {
      this.reviewOnLoad = true
      return
    }
    const all = collectSuggestions(editor.state.doc)
    if (!all.length) return
    const at = editor.state.selection.from
    const inside = all.findIndex((s) => at >= s.from && at <= s.to)
    let i = 0
    if (step === 'next') i = inside >= 0 ? inside + 1 : all.findIndex((s) => s.from > at)
    if (step === 'prev') i = inside >= 0 ? inside - 1 : all.findLastIndex((s) => s.to < at)
    const s = all[step === 'next' && (i < 0 || i >= all.length) ? 0 : i < 0 ? all.length - 1 : i]
    const $pos = editor.state.doc.resolve(Math.min(s.from + 1, editor.state.doc.content.size))
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near($pos)).scrollIntoView())
    editor.view.focus()
    this.onReview(s.id)
  }

  // ---------- comments ----------

  private setComments(comments: CommentThread[]) {
    this.set({ comments })
    this.touch(300)
  }
  private changeThread(id: string, change: (t: CommentThread) => CommentThread) {
    this.setComments(this.snapshot.comments.map((c) => (c.id === id ? change(c) : c)))
  }

  addComment(from: number, to: number, text: string) {
    const editor = this.editor
    if (!editor) return
    const thread = newThread('user', text, editor.state.doc.textBetween(from, to, ' '))
    placeComment(editor, thread.id, from, to)
    this.setComments([...this.snapshot.comments, thread])
    if (MENTION.test(text)) this.askAboutComment(thread.id, text)
  }

  reply(id: string, text: string, author: Author = 'user') {
    const thread = this.snapshot.comments.find((c) => c.id === id)
    if (!thread) return
    this.changeThread(id, (t) => ({ ...t, replies: [...t.replies, { id: newId('r'), author, text, ts: Date.now() }] }))
    // In a thread an agent takes part in, an answer to it is an answer to the agent.
    if (author === 'user' && (MENTION.test(text) || [thread, ...thread.replies].some((r) => isAgent(r.author)))) this.askAboutComment(id, text)
  }

  /** Change what a comment, or a reply in its thread, says. Naming an agent in it now puts it to that agent. */
  editComment(id: string, reply: string | null, text: string) {
    const thread = this.snapshot.comments.find((c) => c.id === id)
    const before = reply ? thread?.replies.find((r) => r.id === reply)?.text : thread?.text
    if (before === undefined || before === text) return
    this.changeThread(id, (t) => (reply ? { ...t, replies: t.replies.map((r) => (r.id === reply ? { ...r, text } : r)) } : { ...t, text }))
    if (MENTION.test(text) && !MENTION.test(before)) this.askAboutComment(id, text)
  }

  resolveComment(id: string) {
    const at = this.editor ? commentPlaces(this.editor.state).get(id)?.from : undefined
    if (this.editor) removeComment(this.editor, id)
    this.changeThread(id, (t) => ({ ...t, resolved: true, at }))
  }

  reopenComment(id: string) {
    const thread = this.snapshot.comments.find((c) => c.id === id)
    if (!thread || !this.editor) return
    this.anchor(thread)
    this.changeThread(id, (t) => ({ ...t, resolved: false }))
  }

  /** Delete a reply, or with none named the whole thread. */
  deleteComment(id: string, reply: string | null = null) {
    if (reply) return this.changeThread(id, (t) => ({ ...t, replies: t.replies.filter((r) => r.id !== reply) }))
    if (this.editor) removeComment(this.editor, id)
    this.setComments(this.snapshot.comments.filter((c) => c.id !== id))
  }

  /** Put a comment back on its text, or where that was. */
  private anchor(thread: CommentThread) {
    const range = onlyPlace(this.editor!.state.doc, thread.quote)
    placeComment(this.editor!, thread.id, range?.from ?? thread.at ?? 0, range?.to ?? thread.at ?? 0)
  }

  /** Put a comment to an agent: the one it names, else the one last in the thread, else the one in the chat. */
  askAboutComment(id: string, said: string) {
    const thread = this.snapshot.comments.find((c) => c.id === id)
    if (!thread) return
    const named = MENTION.exec(said)?.[1].toLowerCase()
    const agent = named === 'antigravity' ? 'agy' : isAgent(named) ? named : named ? undefined : [thread, ...thread.replies].map((c) => c.author).findLast(isAgent)
    this.session.ask(
      {
        text: said.replace(MENTION, '').trim() || thread.text,
        path: this.path,
        kind: 'comment',
        selection: { text: thread.quote, block: '' },
        thread: thread.id,
      },
      this.session.chatWith(agent),
    )
  }
}

// ---------- a chat in a tab ----------

/** A document as it is named in a message. */
export const mention = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`) + ' '

/** Something to ask an agent, with what was in view when it was asked. */
export interface Ask {
  /** Set once it is being given to an agent at work: the id its message will have. */
  sending?: string
  /** The connection broke while it was on its way. */
  lost?: boolean
  text: string
  images?: string[]
  files?: string[]
  path: string | null
  kind?: ChatMessage['kind']
  selection?: SelectionContext
  /** The comment it was written in. */
  thread?: string
}

export interface ChatTab {
  /** Stays the same while the session's own id may change. */
  key: string
  id: string | null
  info: SessionMeta | null
  /** What to call it before the session has loaded. */
  title: string
  agent: AgentId
  messages: ChatMessage[]
  running: boolean
  /** Finished, or failed, while another tab was in front. */
  unseen: boolean
  /** Nothing is remembered of this folder's chats: show whichever it used last. */
  last?: boolean
  /** Typed but not sent. */
  text: string
  /** Images to go with it. */
  images: string[]
  /** Other files to go with it, by the names they are kept under. */
  files: string[]
  /** Sent while the agent was busy: goes out when it is done. */
  queue: Ask[]
}

/** A new session nothing has been said in. */
/** A new chat in which nothing was said. */
export const untouched = (c: ChatTab) => !c.running && !c.queue.length && !c.messages.length && (c.info ? !!c.info.fresh : !c.id)

/** The tabs of a folder, as they are remembered between visits. */
interface Saved {
  docs: string[]
  doc: string | null
  chats: { id: string | null; title: string; agent: AgentId }[]
  chat: number
}

const savedTabs = (): Record<string, Saved> => {
  try {
    return JSON.parse(localStorage.getItem('2ndraft.tabs') || '{}')
  } catch {
    return {}
  }
}

let keys = 0

/** The window: its connection to the local server, and the documents and chats open in it. */
export class Session extends Store {
  /** The model and effort picked for each agent; none means the agent's own. */
  models: Partial<Record<AgentId, string>> = {}
  efforts: Partial<Record<AgentId, string>> = {}
  /** The agent new sessions are with. */
  agent: AgentId = 'claude'

  docs: Doc[] = []
  doc: Doc | null = null
  chats: ChatTab[] = []
  /** The key of the chat in front. */
  chatKey: string | null = null
  online = true
  /** What the user did with agents' suggestions that has not been passed on yet. */
  events: ReviewEvent[] = []

  /** The folder's documents with suggestions waiting, open or not, and how many each has. */
  review: Record<string, number> = {}

  onError: (message: string) => void = () => {}
  /** Files may have come or gone. */
  onFolderChange: () => void = () => {}

  private ws: WebSocket | null = null
  private wasOpen = false
  private folder: string | null = null

  constructor() {
    super()
    this.connect()
    window.addEventListener('beforeunload', () => this.saveAll())
  }

  get chat(): ChatTab | null {
    return this.chats.find((c) => c.key === this.chatKey) ?? null
  }

  private changed() {
    this.remember()
    this.notify()
  }

  private remember() {
    if (!this.folder) return
    const all = savedTabs()
    all[this.folder] = {
      docs: this.docs.map((d) => d.path),
      doc: this.doc?.path ?? null,
      // A copy that was never written in is not a session yet; what it was copied from is.
      chats: this.chats.map((c) => ({ id: c.info?.fresh ? null : (c.info?.forkOf ?? c.id), title: c.info?.title ?? c.title, agent: c.agent })),
      chat: this.chats.findIndex((c) => c.key === this.chatKey),
    }
    try {
      localStorage.setItem('2ndraft.tabs', JSON.stringify(all))
    } catch {}
  }

  // ---------- connection ----------

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws`)
    this.ws = ws
    ws.onopen = () => {
      this.online = true
      if (this.wasOpen || this.docs.length || this.chats.length) {
        // Whether one that was on its way got there shows once the chat is back.
        for (const c of this.chats) c.queue = c.queue.map((a) => ({ ...a, lost: !!a.sending }))
        for (const d of this.docs) d.request()
        for (const c of this.chats) this.requestChat(c)
      }
      this.wasOpen = true
      this.notify()
    }
    ws.onmessage = (e) => {
      try {
        this.handle(JSON.parse(e.data))
      } catch (err) {
        console.error(err)
      }
    }
    ws.onclose = () => {
      this.online = false
      for (const d of this.docs) d.lost()
      this.notify()
      setTimeout(() => this.connect(), 1000)
    }
  }

  /** Nothing is kept for later: whatever matters is asked for again when the connection is back. */
  send(msg: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  // ---------- the folder ----------

  /** Bring back the tabs a folder had. */
  restore(folder: string, fallbackDoc: string | null) {
    this.folder = folder
    const saved = savedTabs()[folder]
    const paths = saved?.docs ?? (fallbackDoc ? [fallbackDoc] : [])
    this.docs = paths.map((p) => new Doc(p, this))
    this.doc = this.docs.find((d) => d.path === (saved?.doc ?? fallbackDoc)) ?? this.docs[0] ?? null
    this.chats = (saved?.chats ?? []).map((c) => this.blank(c.agent, c.id, c.title))
    if (!this.chats.length) this.chats = [{ ...this.blank(this.agent, null, ''), last: true }]
    this.chatKey = (this.chats[saved?.chat ?? 0] ?? this.chats[0]).key
    if (this.doc) this.wake(this.doc)
    for (const c of this.chats) this.requestChat(c)
    this.changed()
    this.wakeRest(folder)
  }

  /** Load the other tabs' documents one by one, so each can say what it has to review and shows at once. */
  private wakeRest(folder: string) {
    window.setTimeout(() => {
      const next = this.docs.find((d) => !this.awake.has(d))
      if (!next || this.folder !== folder || this.awake.size >= 15) return
      this.wake(next)
      this.notify()
      this.wakeRest(folder)
    }, 250)
  }

  /** Put everything away before another folder opens. */
  async leave() {
    await this.flushAll()
    for (const d of this.docs) this.send({ t: 'close', path: d.path })
    for (const c of this.chats) if (c.id) this.send({ t: 'chat.close', chat: c.id })
    this.folder = null
    this.docs = []
    this.awake = new Set()
    this.doc = null
    this.chats = []
    this.chatKey = null
    this.events = []
    this.notify()
  }

  saveAll() {
    for (const d of this.docs) if (d.dirty) d.save()
  }
  flushAll() {
    return Promise.all(this.docs.map((d) => d.flush()))
  }

  // ---------- documents ----------

  openDoc(path: string, opts: { background?: boolean; focus?: boolean; review?: boolean } = {}): Doc {
    let doc = this.docs.find((d) => d.path === path)
    if (!doc) {
      doc = new Doc(path, this)
      doc.focusOnLoad = !!opts.focus
      // Beside the one in view, where it is easy to find.
      const at = this.doc ? this.docs.indexOf(this.doc) + 1 : this.docs.length
      this.docs = opts.background ? [...this.docs, doc] : [...this.docs.slice(0, at), doc, ...this.docs.slice(at)]
    }
    // Opened by an agent with nothing in view: it may as well be in view.
    if (!opts.background || !this.doc) this.doc = doc
    // An editor is made for a tab when it is first needed.
    doc.snapshot.state === 'idle' && this.wake(doc)
    this.changed()
    if (opts.review) requestAnimationFrame(() => doc.review())
    return doc
  }

  /** Documents whose editor exists. */
  awake = new Set<Doc>()
  private wake(doc: Doc) {
    this.awake = new Set(this.awake).add(doc)
  }

  closeDocs(paths: string[], save = true) {
    const gone = this.docs.filter((d) => paths.includes(d.path))
    if (!gone.length) return
    for (const d of gone) {
      if (save && d.dirty) d.save()
      this.send({ t: 'close', path: d.path })
    }
    const left = this.docs.filter((d) => !gone.includes(d))
    if (this.doc && gone.includes(this.doc)) {
      const at = this.docs.indexOf(this.doc)
      this.doc = this.docs.slice(at + 1).find((d) => left.includes(d)) ?? this.docs.slice(0, at).findLast((d) => left.includes(d)) ?? null
      if (this.doc?.snapshot.state === 'idle') this.wake(this.doc)
    }
    this.docs = left
    this.awake = new Set([...this.awake].filter((d) => !gone.includes(d)))
    this.changed()
  }

  /** The document's file has a new name: its tab follows. */
  renamedDoc(from: string, to: string) {
    const at = this.docs.findIndex((d) => d.path === from)
    if (at < 0) return
    const inView = this.doc?.path === from
    this.send({ t: 'close', path: from })
    const doc = new Doc(to, this)
    this.docs = this.docs.with(at, doc)
    if (inView) {
      this.doc = doc
      this.wake(doc)
    }
    this.changed()
  }

  moveDoc(from: number, to: number) {
    this.docs = moved(this.docs, from, to)
    this.changed()
  }

  // ---------- chats ----------

  private blank(agent: AgentId, id: string | null, title: string): ChatTab {
    return { key: `c${++keys}`, id, info: null, title, agent, messages: [], running: false, unseen: false, text: '', images: [], files: [], queue: [] }
  }

  patchChat(key: string, patch: Partial<ChatTab>) {
    const at = this.chats.findIndex((c) => c.key === key)
    if (at < 0) return
    this.chats = this.chats.with(at, { ...this.chats[at], ...patch })
    // Only what is remembered is worth writing down.
    if ('info' in patch || 'id' in patch) this.remember()
    this.notify()
  }

  private requestChat(c: ChatTab) {
    const id = c.info?.fresh ? undefined : (c.id ?? undefined)
    this.send({ t: 'chat.open', tab: c.key, id, fresh: !id && !c.last, agent: c.agent, title: c.info?.fresh ? undefined : c.title || undefined })
  }

  showChat(key: string) {
    this.chatKey = key
    this.patchChat(key, { unseen: false })
    this.remember()
  }

  /** A tab with a new session. One that has not been used yet will do. */
  newChat(agent: AgentId = this.chat?.agent ?? this.agent): string {
    const have = this.chats.find((c) => untouched(c) && !c.info?.named)
    if (have) {
      if (have.agent !== agent) this.setAgent(have.key, agent)
      this.showChat(have.key)
      return have.key
    }
    const c = this.blank(agent, null, '')
    this.chats = [...this.chats, c]
    this.chatKey = c.key
    this.requestChat(c)
    this.changed()
    return c.key
  }

  /** Give an unused session to another agent. */
  setAgent(key: string, agent: AgentId) {
    const c = this.chats.find((x) => x.key === key)
    if (!c || !untouched(c)) return
    if (c.id) this.send({ t: 'chat.close', chat: c.id })
    const title = c.info?.named ? c.info.title : ''
    this.patchChat(key, { agent, id: null, info: null, title })
    this.requestChat({ ...c, agent, id: null, info: null, title })
  }

  renameChat(key: string, title: string) {
    const c = this.chats.find((x) => x.key === key)
    title = title.trim()
    if (!c?.id || !title || title === c.info?.title) return
    this.send({ t: 'chat.rename', chat: c.id, title })
    if (c.info) this.patchChat(key, { info: { ...c.info, title, named: true } })
  }

  /** Show an existing session: in the tab it already has, in an unused one, or in a new one. */
  openChat(s: SessionMeta) {
    const have = this.chats.find((c) => c.id === s.id || c.info?.forkOf === s.id)
    if (have) return this.showChat(have.key)
    const c = this.blank(s.agent, s.id, s.title)
    const here = this.chat
    if (here && untouched(here) && !here.info?.named && !here.text && !here.images.length && !here.files.length) {
      if (here.id) this.send({ t: 'chat.close', chat: here.id })
      this.chats = this.chats.map((x) => (x === here ? c : x))
    } else this.chats = [...this.chats, c]
    this.chatKey = c.key
    this.requestChat(c)
    this.changed()
  }

  closeChats(which: string[]) {
    for (const c of this.chats) {
      if (!which.includes(c.key) || !c.id) continue
      if (c.running) this.send({ t: 'chat.stop', chat: c.id })
      this.send({ t: 'chat.close', chat: c.id })
    }
    // A chat that takes the place of the last one is with the same agent, not one picked some time before.
    const agent = this.chat?.agent ?? this.agent
    const at = this.chats.findIndex((c) => c.key === this.chatKey)
    const left = this.chats.filter((c) => !which.includes(c.key))
    if (which.includes(this.chatKey ?? '')) this.chatKey = (this.chats.slice(at + 1).find((c) => left.includes(c)) ?? left[left.length - 1])?.key ?? null
    this.chats = left
    if (!left.length) this.newChat(agent)
    else if (this.chatKey) this.showChat(this.chatKey)
    this.changed()
  }

  moveChat(from: number, to: number) {
    this.chats = moved(this.chats, from, to)
    this.changed()
  }

  /** The chat to put a question for this agent to: the one in front if it will do, another open one, or a new one. */
  chatWith(agent?: AgentId): string {
    if (!agent || this.chat?.agent === agent) return this.chat?.key ?? this.newChat(agent)
    const other = this.chats.findLast((c) => c.agent === agent)
    if (!other) return this.newChat(agent)
    this.showChat(other.key)
    return other.key
  }

  /** Ask now, or when the agent is done with what it is doing; with `now`, give it to the agent even then. */
  ask(a: Ask, key = this.chatKey, now = false) {
    const c = this.chats.find((x) => x.key === key)
    if (!c) return
    if (c.running || !c.info || !c.id || !this.online) {
      this.patchChat(c.key, { queue: [...c.queue, a] })
      if (now) this.steer(c.key, a)
    } else this.post(c, a)
  }

  /** Give a waiting message to the agent now, while it works. */
  steer(key: string, a: Ask) {
    const c = this.chats.find((x) => x.key === key)
    if (!c?.id || !c.running || !this.online || a.sending || !c.queue.includes(a)) return
    const id = crypto.randomUUID()
    this.saveAll()
    this.patchChat(key, { queue: c.queue.map((x) => (x === a ? { ...a, sending: id } : x)) })
    this.send({ t: 'chat.steer', chat: c.id, id, path: a.path, others: this.docs.map((d) => d.path).filter((p) => p !== a.path), text: a.text, images: a.images, files: a.files, thread: a.thread, kind: a.kind ?? 'chat', selection: a.selection })
  }

  /** Send what has waited longest, if the agent is done. */
  private sendNext(key: string) {
    const c = this.chats.find((x) => x.key === key)
    if (!c || c.running || !c.queue.length || c.queue[0].sending) return
    const [next, ...rest] = c.queue
    this.patchChat(key, { queue: rest })
    this.post(c, next)
  }

  /** Send a quick prompt about the whole document in view, as if it had been typed. What is selected does not come along. */
  askWhole(q: QuickAsk, key = this.chatKey) {
    this.ask({ text: promptText(q), path: this.doc?.path ?? null, kind: 'chat' }, key)
  }

  private post(c: ChatTab, a: Ask) {
    this.saveAll()
    this.send({
      t: 'chat.send',
      chat: c.id!,
      path: a.path,
      others: this.docs.map((d) => d.path).filter((p) => p !== a.path),
      text: a.text,
      images: a.images,
      files: a.files,
      thread: a.thread,
      kind: a.kind ?? 'chat',
      selection: a.selection,
      model: this.models[c.agent] || undefined,
      effort: this.efforts[c.agent] || undefined,
      events: this.events.filter((e) => e.by === c.agent),
    })
    this.events = this.events.filter((e) => e.by !== c.agent)
    this.patchChat(c.key, { running: true })
  }

  /** Stop the agent. What was waiting its turn goes back to being typed, not sent. */
  stopChat(key: string) {
    const c = this.chats.find((x) => x.key === key)
    if (!c?.id) return
    this.send({ t: 'chat.stop', chat: c.id })
    const waiting = c.queue.filter((a) => a.kind !== 'comment')
    if (c.queue.length)
      this.patchChat(key, { queue: [], text: [...waiting.map((a) => a.text), c.text].filter(Boolean).join('\n\n'), images: [...waiting.flatMap((a) => a.images ?? []), ...c.images], files: [...waiting.flatMap((a) => a.files ?? []), ...c.files] })
  }

  /** Put images and other files in the message being written. */
  async addFiles(key: string, files: File[]) {
    for (const f of files) {
      try {
        // An image the browser cannot show goes as a file: the agent may know what to do with it.
        const image = f.type.startsWith('image/') ? await keepImage(f).catch(() => null) : null
        const { name, doc } = image ? {} : await keepFile(f)
        const c = this.chats.find((x) => x.key === key)
        if (!c) continue
        if (image) this.patchChat(key, { images: [...c.images, image] })
        else if (name) this.patchChat(key, { files: [...c.files, name] })
        else if (doc) this.patchChat(key, { text: `${c.text}${c.text && !/\s$/.test(c.text) ? ' ' : ''}${mention(doc)}` })
      } catch (e: any) {
        this.onError(e.message)
      }
    }
  }

  unqueue(key: string, a: Ask) {
    const c = this.chats.find((x) => x.key === key)
    if (c) this.patchChat(key, { queue: c.queue.filter((x) => x !== a) })
  }

  private chatState(msg: Extract<ServerMsg, { t: 'chat.state' }>) {
    const c = this.chats.find((x) => (msg.tab ? x.key === msg.tab : x.id === msg.session.id))
    if (!c) {
      // The tab was closed, or given to another session, while this one was loading.
      if (!this.chats.some((x) => x.id === msg.session.id)) this.send({ t: 'chat.close', chat: msg.session.id })
      return
    }
    const twin = this.chats.find((x) => x !== c && x.id === msg.session.id)
    if (twin) {
      this.chats = this.chats.filter((x) => x !== c)
      if (this.chatKey === c.key) this.chatKey = twin.key
      return this.changed()
    }
    const done = c.running && !msg.chat.running
    this.patchChat(c.key, {
      id: msg.session.id,
      info: msg.session,
      last: undefined,
      agent: msg.session.agent,
      messages: msg.chat.messages,
      running: msg.chat.running,
      unseen: c.unseen || (done && c.key !== this.chatKey),
      queue: c.queue.filter((a) => !a.sending || !msg.chat.messages.some((m) => m.id === a.sending)).map((a) => (a.lost ? { ...a, sending: undefined, lost: undefined } : a)),
    })
    if (done) this.onFolderChange()
    this.sendNext(c.key)
  }

  // ---------- server messages ----------

  private handle(msg: ServerMsg) {
    switch (msg.t) {
      case 'opened':
        this.docs.find((d) => d.path === msg.path)?.opened(msg)
        break
      case 'unopened':
        this.closeDocs([msg.path], false)
        this.onError(msg.message)
        break
      case 'external': {
        const d = this.docs.find((d) => d.path === msg.path)
        d?.external(msg.markdown, msg.fileHash, msg.author)
        break
      }
      case 'peer':
        this.docs.find((d) => d.path === msg.path)?.peer(msg)
        break
      case 'saved':
        this.docs.find((d) => d.path === msg.path)?.saved(msg.fileHash)
        break
      case 'review':
        this.review = msg.counts
        this.notify()
        break
      case 'show':
        this.openDoc(msg.path, { background: true })
        this.onFolderChange()
        break
      case 'chat.state':
        this.chatState(msg)
        break
      case 'chat.moved': {
        const c = this.chats.find((x) => x.id === msg.from)
        if (c) this.patchChat(c.key, { id: msg.to })
        break
      }
      case 'chat.unsteered': {
        const c = this.chats.find((x) => x.queue.some((a) => a.sending === msg.id))
        if (!c) break
        this.patchChat(c.key, { queue: c.queue.map((a) => (a.sending === msg.id ? { ...a, sending: undefined } : a)) })
        this.sendNext(c.key)
        break
      }
      case 'chat.gone': {
        const c = this.chats.find((x) => x.key === msg.tab)
        if (!c) break
        this.patchChat(c.key, { id: null })
        this.closeChats([c.key])
        this.onError(msg.message)
        break
      }
      case 'chat.msg': {
        const c = this.chats.find((x) => x.id === msg.session)
        if (!c) return
        const at = c.messages.findIndex((m) => m.id === msg.msg.id)
        this.patchChat(c.key, { messages: at >= 0 ? c.messages.with(at, msg.msg) : [...c.messages, msg.msg] })
        break
      }
      case 'rpc':
        try {
          const doc = this.docs.find((d) => d.path === msg.path)
          if (!doc) throw new Error('The document is not open in the editor.')
          this.send({ t: 'rpc.result', id: msg.id, ok: true, result: doc.rpc(msg.method, msg.params || {}) })
        } catch (e: any) {
          this.send({ t: 'rpc.result', id: msg.id, ok: false, error: String(e?.message || e) })
        }
        break
      case 'error':
        this.onError(msg.message)
        break
    }
  }
}

function moved<T>(list: T[], from: number, to: number): T[] {
  const out = list.slice()
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

export const chatTitle = (c: ChatTab) => ((c.info?.fresh && !c.info.named) || (!c.info && (!c.title || c.title === 'New session')) ? 'New chat' : c.info?.title || c.title)

// ---------- hooks ----------

/** Something of the window's, watched. The selector must give back the same value while nothing changed. */
export const useSession = <T,>(session: Session, pick: (s: Session) => T): T => useSyncExternalStore(session.subscribe, () => pick(session))
export const useDoc = (doc: Doc): DocSnapshot => useSyncExternalStore(doc.subscribe, doc.getSnapshot)
