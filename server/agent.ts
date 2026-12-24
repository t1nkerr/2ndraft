import path from 'node:path'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { sentName, effortFor, modelFor } from '../shared/types'
import type { AgentId, AgentModels, ChatMessage, ClientMsg, ReviewEvent, ServerMsg, SessionMeta } from '../shared/types'
import { AGENTS, agentName, agentProduct, isAgent } from '../shared/agents'
import type { Hub } from './index'
import { docTools, type DocToolServer } from './doctools'
import { harnesses, type Harness, type HarnessSession, type Out, type Steer, type Turn } from './harness'
import { checkName, WIN, within } from './platform'
import { clip, isDocTool, toolLabel, uid } from './harness/util'

/**
 * The chat: sessions with agent harnesses, each belonging to the workspace
 * folder. Everything here is the same for every harness; what differs between
 * them lives in ./harness.
 */

/** What an agent is told about 2ndraft, once. The tools' own descriptions say the rest. */
const INTRO_TOOLS =
  "This chat is in 2ndraft, a writing app: the user has Markdown documents open in an editor beside it. Read, edit and comment on them with the doc tools."

/** For a harness that cannot be given tools: it edits the file, and the app shows the user what changed. */
const INTRO_FILES =
  "This chat is in 2ndraft, a writing app: the user has Markdown documents open in an editor beside it, and sees each edit you make to their files there. Change only what changes; don't rewrite a file."

const introFor = (h: Harness) => (h.edits === 'files' ? INTRO_FILES : INTRO_TOOLS)

/** One conversation with an agent. It is a session of that agent's harness, in the workspace folder. */
interface Chat {
  /** How the app refers to it: the agent and the harness's session id together. */
  id: string
  agent: AgentId
  /** The harness's own id for the session, once it has one. */
  sid: string | null
  cwd: string
  /** Whether the session exists in the harness's own store yet. */
  started: boolean
  /** Set on a copy: the first message continues from this other session. */
  forkOf?: string
  title?: string
  messages: ChatMessage[]
  /** Per document, the text the agent last saw, used to send only diffs. */
  views: Record<string, string>
  /** When our messages were last in step with the harness's own record. */
  syncedAt: number
  /** Turns sent from here. A harness that takes instructions in the prompt gets them on the first. */
  turns: number
  /** What the user did with this agent's suggestions that it has not been told in detail yet. */
  events: ReviewEvent[]
  run: Run | null
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** Keep an image that goes with a chat message. */
export async function keepChatImage(dataDir: string, type: string, data: Buffer): Promise<string> {
  const ext = Object.keys(IMAGE_TYPES).find((e) => IMAGE_TYPES[e] === type)
  if (!ext || !data.length) throw new Error('That is not an image 2ndraft can send.')
  const name = `${uid()}.${ext}`
  await fsp.mkdir(path.join(dataDir, 'images'), { recursive: true })
  await fsp.writeFile(path.join(dataDir, 'images', name), data)
  return name
}

/** A kept image by its name, or null when there is none. */
export function chatImage(dataDir: string, name: string): { path: string; type: string } | null {
  const ext = /^[\w-]+\.(png|jpg|gif|webp)$/.exec(name)?.[1]
  const file = path.join(dataDir, 'images', name)
  return ext && fs.existsSync(file) ? { path: file, type: IMAGE_TYPES[ext] } : null
}

/** Keep any other file that goes with a chat message, under its own name in a folder of its own. */
export async function keepChatFile(dataDir: string, name: string, data: Buffer): Promise<string> {
  // The end of a long name says what it is.
  const safe = path.basename(name.replace(/[<>:"|?*\\/\x00-\x1f]/g, '_')).slice(-120).replace(/^[. ]+|[. ]+$/g, '') || 'file'
  const kept = `${uid()}/${safe}`
  await fsp.mkdir(path.join(dataDir, 'files', path.dirname(kept)), { recursive: true })
  await fsp.writeFile(path.join(dataDir, 'files', kept), data)
  return kept
}

/** Where a kept file is, or null when there is none. */
function chatFile(dataDir: string, kept: string): string | null {
  const file = path.join(dataDir, 'files', kept)
  return /^[\w-]+\/[^\\/]+$/.test(kept) && !kept.endsWith('/..') && fs.existsSync(file) ? file : null
}

interface Run {
  abort: AbortController
  stopped: boolean
  /** The document the turn is about. */
  doc: string | null
  /** The other documents that were open when it was sent. */
  others: string[]
  byFile: boolean
  /** Gives the agent another message. Null while it cannot take one. */
  steer: Steer | null
  /** Settled once it is known whether it can. */
  ready: Promise<void>
  /** Show a message it was given, and what it does from then on below it. */
  heard: (msg: ChatMessage) => void
  /** Note that the turn changed a document. */
  edited: (abs: string, changes: number) => void
}

type SendMsg = Extract<ClientMsg, { t: 'chat.send' }>
type SteerMsg = Extract<ClientMsg, { t: 'chat.steer' }>


/** Claude sessions keep their bare id, as they always have here; the others carry their agent in front. */
const keyOf = (agent: AgentId, sid: string) => (agent === 'claude' ? sid : `${agent}~${sid}`)
function parseKey(id: string): { agent: AgentId; sid: string } | null {
  const at = id.indexOf('~')
  if (at < 0) return /^[\w-]{8,}$/.test(id) ? { agent: 'claude', sid: id } : null
  const agent = id.slice(0, at)
  const sid = id.slice(at + 1)
  return isAgent(agent) && /^[\w.:-]{1,200}$/.test(sid) ? { agent, sid } : null
}

// ---------- the folder's own setup ----------

const exists = (p: string) => {
  try {
    fs.statSync(p)
    return true
  } catch {
    return false
  }
}

/** What an agent picks up from a folder: its instructions file and its skills. */
export function folderSetup(cwd: string): { instructions: string | null; skills: string[] } {
  const instructions = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'].find((f) => exists(path.join(cwd, f))) ?? null
  const skills = new Set<string>()
  for (const dir of ['.claude/skills', '.agents/skills', 'skills']) {
    try {
      for (const n of fs.readdirSync(path.join(cwd, dir))) if (!n.startsWith('.') && exists(path.join(cwd, dir, n, 'SKILL.md'))) skills.add(n)
    } catch {}
  }
  return { instructions, skills: [...skills].sort() }
}

/** Claude Code reads CLAUDE.md on its own. A folder that only has AGENTS.md gets it passed along. */
function agentsMdForClaude(cwd: string): string {
  if (exists(path.join(cwd, 'CLAUDE.md')) || exists(path.join(cwd, '.claude', 'CLAUDE.md')) || !exists(path.join(cwd, 'AGENTS.md'))) return ''
  try {
    const body = fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8').slice(0, 40_000)
    return `\n\n## Instructions from this folder's AGENTS.md\n\n${body}`
  } catch {
    return ''
  }
}

/** The Markdown document an agent named, made empty first if it is to write a new one. */
async function findDoc(cwd: string, named: string, create: boolean): Promise<{ doc: string; created: boolean }> {
  const doc = path.resolve(cwd, named)
  if (!within(cwd, doc)) throw new Error(`${named} is outside this folder.`)
  if (!/\.(md|markdown|mdx)$/i.test(doc)) throw new Error(`${named} is not a Markdown document. Use your own file tools for it.`)
  if (exists(doc)) return { doc, created: false }
  if (!create) throw new Error(`There is no document at ${named}.`)
  checkName(within(cwd, doc)!)
  await fsp.mkdir(path.dirname(doc), { recursive: true })
  await fsp.writeFile(doc, '', { flag: 'wx' })
  return { doc, created: true }
}

export class ChatManager {
  chats = new Map<string, Chat>()
  flushTimers = new Map<string, NodeJS.Timeout>()
  /** Per folder, the session the chat last showed. */
  private current: Record<string, string> = {}
  /** What each harness last said its sessions were, kept briefly: asking can mean starting the harness. */
  private listed = new Map<string, { at: number; sessions: Promise<HarnessSession[]> }>()
  /** The last answer of each, however old, kept on disk: something to show while asking again. */
  private last: Record<string, HarnessSession[]> = {}

  constructor(
    private hub: Hub,
    private dataDir: string,
    private docServer: DocToolServer,
  ) {
    try {
      this.current = JSON.parse(fs.readFileSync(path.join(dataDir, 'current.json'), 'utf8'))
    } catch {}
    try {
      this.last = JSON.parse(fs.readFileSync(path.join(dataDir, 'listed.json'), 'utf8'))
    } catch {}
  }

  /** The agents that can be talked to on this computer. */
  agents() {
    return AGENTS.map((a) => ({ ...a, available: !!harnesses[a.id].bin, edits: harnesses[a.id].edits, steers: !!harnesses[a.id].steers }))
  }

  private offers = new Map<AgentId, { at: number; offer: Promise<AgentModels> }>()
  /** The models an agent offers, kept for a while. One that cannot say offers none, and uses its own default. */
  models(agent: AgentId): Promise<AgentModels> {
    const h = harnesses[agent]
    if (!h.bin) return Promise.resolve({ models: [] })
    const have = this.offers.get(agent)
    if (have && Date.now() - have.at < 10 * 60_000) return have.offer
    const offer = h.models().catch((e) => {
      console.warn(`Could not list the models of ${agentName(agent)}: ${e?.message || e}`)
      this.offers.delete(agent)
      return { models: [] }
    })
    this.offers.set(agent, { at: Date.now(), offer })
    return offer
  }

  private file(id: string) {
    return path.join(this.dataDir, 'sessions', (WIN ? id.replaceAll(':', '%3A') : id) + '.json')
  }

  private async load(id: string): Promise<Chat | null> {
    const have = this.chats.get(id)
    if (have) return have
    const key = parseKey(id)
    if (!key) return null
    try {
      const saved = JSON.parse(await fsp.readFile(this.file(id), 'utf8'))
      const chat: Chat = {
        id,
        agent: key.agent,
        sid: key.sid,
        cwd: saved.cwd,
        started: true,
        title: saved.title,
        messages: saved.messages || [],
        views: saved.views || {},
        syncedAt: saved.syncedAt || 0,
        turns: saved.turns || 0,
        events: [],
        run: null,
      }
      // A turn that was running when the server stopped can't still be running.
      for (const m of chat.messages)
        for (const p of m.parts || []) {
          if (p.type === 'tool' && p.status === 'running') p.status = 'error'
        }
      this.chats.set(id, chat)
      return chat
    } catch {
      return null
    }
  }

  /** The sessions used from here, by id: enough to list them without opening each file. */
  private known: Map<string, { cwd: string; title?: string; syncedAt: number }> | null = null
  private index() {
    if (this.known) return this.known
    this.known = new Map()
    let names: string[] = []
    try {
      names = fs.readdirSync(path.join(this.dataDir, 'sessions'))
    } catch {}
    for (const n of names) {
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(this.dataDir, 'sessions', n), 'utf8'))
        this.known.set(n.replace(/\.json$/, '').replaceAll('%3A', ':'), { cwd: saved.cwd, title: saved.title, syncedAt: saved.syncedAt || 0 })
      } catch {}
    }
    return this.known
  }

  private async persist(chat: Chat) {
    if (!chat.started) return
    this.index().set(chat.id, { cwd: chat.cwd, title: chat.title, syncedAt: chat.syncedAt })
    await fsp.mkdir(path.dirname(this.file(chat.id)), { recursive: true })
    await fsp.writeFile(
      this.file(chat.id),
      JSON.stringify({ cwd: chat.cwd, title: chat.title, messages: chat.messages, views: chat.views, syncedAt: chat.syncedAt, turns: chat.turns }),
    )
  }

  setCurrent(cwd: string, id: string) {
    if (this.current[cwd] === id) return
    this.current[cwd] = id
    fs.mkdirSync(this.dataDir, { recursive: true })
    fs.writeFileSync(path.join(this.dataDir, 'current.json'), JSON.stringify(this.current))
  }

  private remember(key: string, sessions: HarnessSession[]) {
    if (JSON.stringify(this.last[key]) === JSON.stringify(sessions)) return
    this.last[key] = sessions
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      fs.writeFileSync(path.join(this.dataDir, 'listed.json'), JSON.stringify(this.last))
    } catch {}
  }

  /** A harness's sessions for a folder. Slow or broken harnesses give their last answer rather than hold the others up. */
  private sessionsOf(agent: AgentId, cwd: string, patience = 8000): Promise<HarnessSession[]> {
    const h = harnesses[agent]
    if (!h.bin) return Promise.resolve([])
    const key = `${agent}\n${cwd}`
    let entry = this.listed.get(key)
    if (!entry || Date.now() - entry.at > 5000) {
      const asked = h.list(cwd).then((sessions) => {
        this.remember(key, sessions)
        return sessions
      })
      entry = { at: Date.now(), sessions: asked.catch(() => this.last[key] ?? []) }
      this.listed.set(key, entry)
    }
    return Promise.race([entry.sessions, new Promise<HarnessSession[]>((r) => setTimeout(() => r(this.last[key] ?? []), patience).unref())])
  }

  /** The agent a new session is with when nothing says otherwise. */
  private defaultAgent(want?: AgentId): AgentId {
    if (want && harnesses[want].bin) return want
    return AGENTS.find((a) => harnesses[a.id].bin)?.id ?? 'claude'
  }

  /** A new session that exists only here until its first message is sent. */
  draft(cwd: string, want?: AgentId, title?: string): Chat {
    const agent = this.defaultAgent(want)
    if (!title) for (const c of this.chats.values()) if (c.cwd === cwd && c.agent === agent && !c.started && !c.forkOf && !c.title && !c.messages.length && !c.run) return c
    // Claude Code lets the caller choose the id of a new session; the others assign their own once it starts.
    const id = agent === 'claude' ? uid() : `${agent}~new-${uid()}`
    const chat: Chat = { id, agent, sid: null, cwd, started: false, title, messages: [], views: {}, syncedAt: 0, turns: 0, events: [], run: null }
    this.chats.set(chat.id, chat)
    return chat
  }

  /** Bring up an existing session: one used here before, or any session a harness has for this folder. */
  async open(id: string, cwd: string): Promise<Chat> {
    const key = parseKey(id)
    if (!key) throw new Error('Unknown session.')
    let chat = await this.load(id)
    if (chat && (chat.run || !chat.started)) return chat
    const h = harnesses[key.agent]
    const home = chat?.cwd ?? cwd
    const now = this.sessionsOf(key.agent, home, 15000)
    // Only an agent that can say a session is open in a terminal has to be asked first. For the others the last answer
    // will do, and a chat that turns out to have moved on since is brought up to date where it stands.
    const before = h.canFork ? undefined : this.last[`${key.agent}\n${home}`]?.find((s) => s.sid === key.sid)
    const info = before ?? (await now).find((s) => s.sid === key.sid)
    if (!info) {
      if (chat) return chat
      throw new Error('That session was not found in this folder.')
    }
    const name = agentName(key.agent)

    // Two programs writing one session would talk past each other, so a
    // session that is open in a terminal is continued from a copy.
    if (info.live && h.canFork) {
      for (const c of this.chats.values()) if (c.forkOf === key.sid && c.agent === key.agent && !c.started) return c
      const copy: Chat = {
        id: uid(),
        agent: key.agent,
        sid: null,
        cwd,
        started: false,
        forkOf: key.sid,
        title: info.title ? `${info.title} (in 2ndraft)` : undefined,
        messages: [
          ...((await h.history(key.sid, cwd).catch(() => null)) ?? []),
          {
            id: uid(),
            role: 'notice',
            text: `This session is open in a terminal, so 2ndraft carries on from a copy of it. ${name} remembers everything above; what you say here stays out of the terminal.`,
          },
        ],
        views: {},
        syncedAt: 0,
        turns: 0,
        events: [],
        run: null,
      }
      this.chats.set(copy.id, copy)
      return copy
    }

    if (!chat) {
      chat = { id, agent: key.agent, sid: key.sid, cwd, started: true, title: info.title || undefined, messages: [], views: {}, syncedAt: 0, turns: 0, events: [], run: null }
      this.chats.set(id, chat)
    }
    await this.catchUp(chat, info)
    if (before) {
      const shown = chat
      void now.then(async (all) => {
        const s = all.find((s) => s.sid === key.sid)
        if (s && !shown.run && (await this.catchUp(shown, s))) this.pushState(shown)
      })
    }
    return chat
  }

  /** Show a session as its harness has it, if it moved on outside the app (or was never here). */
  private async catchUp(chat: Chat, info: HarnessSession): Promise<boolean> {
    if (info.lastModified <= chat.syncedAt + 1500) return false
    const h = harnesses[chat.agent]
    const name = agentName(chat.agent)
    const theirs = await h.history(info.sid, chat.cwd).catch(() => null)
    // A turn that began meanwhile has the newer messages.
    if (chat.run) return false
    if (theirs) chat.messages = theirs
    else if (!chat.messages.length) chat.messages = [{ id: uid(), role: 'notice', text: `Earlier messages in this session cannot be shown here. ${name} still remembers them.` }]
    chat.syncedAt = Date.now()
    if (!chat.title) chat.title = info.title || undefined
    await this.persist(chat)
    return true
  }

  /** The session the chat should show for a folder: the last one used there, else a new one. */
  async currentFor(cwd: string, want?: AgentId): Promise<Chat> {
    const id = this.current[cwd]
    if (id) {
      try {
        const chat = await this.open(id, cwd)
        if (chat.cwd === cwd) return chat
      } catch {}
    }
    return this.draft(cwd, want)
  }

  /** Every session of a folder, from every harness, newest first, whether it began here or in a terminal. */
  async list(cwd: string): Promise<SessionMeta[]> {
    return this.merge(cwd, await Promise.all(AGENTS.map(async ({ id }) => [id, await this.sessionsOf(id, cwd)] as const)))
  }

  /** The same as it was last time, without asking anyone; null when nobody was asked yet. */
  lastList(cwd: string): SessionMeta[] | null {
    const had = AGENTS.filter((a) => harnesses[a.id].bin && this.last[`${a.id}\n${cwd}`])
    return had.length ? this.merge(cwd, had.map((a) => [a.id, this.last[`${a.id}\n${cwd}`]] as const)) : null
  }

  /** Have a folder's sessions at hand before anyone asks for them. */
  lookAhead(cwd: string) {
    if (!this.lastList(cwd)) void this.list(cwd).catch(() => {})
  }

  private merge(cwd: string, lists: (readonly [AgentId, HarnessSession[]])[]): SessionMeta[] {
    const known = this.index()
    const out: SessionMeta[] = []
    for (const [agent, sessions] of lists)
      for (const s of sessions) {
        const id = keyOf(agent, s.sid)
        const mine = known.get(id)
        out.push({
          id,
          agent,
          title: mine?.title || s.title || 'Untitled session',
          lastModified: s.lastModified || mine?.syncedAt || 0,
          live: !!s.live && !this.chats.get(id)?.run,
          inApp: !!mine,
        })
      }
    // A harness can leave a session out of its list; the ones used here are still ours to show.
    for (const [id, k] of known) {
      const key = parseKey(id)
      if (key && k.cwd === cwd && !out.some((s) => s.id === id)) out.push({ id, agent: key.agent, title: k.title || 'Untitled session', lastModified: k.syncedAt, inApp: true })
    }
    return out.sort((a, b) => b.lastModified - a.lastModified)
  }

  meta(chat: Chat): SessionMeta {
    return {
      id: chat.id,
      agent: chat.agent,
      title: chat.title || (chat.started || chat.forkOf ? 'Untitled session' : 'New chat'),
      lastModified: chat.syncedAt || Date.now(),
      fresh: !chat.started && !chat.forkOf && !chat.messages.length,
      forkOf: chat.started ? undefined : chat.forkOf,
      inApp: true,
      named: !!chat.title,
    }
  }

  stateMsg(chat: Chat): Extract<ServerMsg, { t: 'chat.state' }> {
    return { t: 'chat.state', session: this.meta(chat), chat: { messages: chat.messages, running: !!chat.run } }
  }

  private pushState(chat: Chat) {
    this.hub.toChat(chat.id, this.stateMsg(chat))
  }

  /** Send one message to the browser, coalescing rapid streaming updates. */
  private emit(chat: Chat, msg: ChatMessage, now = false) {
    const key = msg.id
    const flush = () => {
      this.flushTimers.delete(key)
      this.hub.toChat(chat.id, { t: 'chat.msg', session: chat.id, msg })
    }
    if (now) {
      clearTimeout(this.flushTimers.get(key))
      flush()
    } else if (!this.flushTimers.has(key)) {
      this.flushTimers.set(key, setTimeout(flush, 40))
    }
  }

  /** The harness gave the session its id, or a different one than was asked for: follow it. */
  private rekey(chat: Chat, sid: string) {
    chat.sid = sid
    const id = keyOf(chat.agent, sid)
    if (id === chat.id) return
    const old = chat.id
    this.chats.delete(old)
    chat.id = id
    this.chats.set(id, chat)
    this.hub.moveChat(old, id)
    this.pushState(chat)
  }

  /** Give a session another name in 2ndraft. The agent's own session keeps the name it has there. */
  async rename(id: string, title: string) {
    const chat = await this.load(id)
    title = clip(title, 120)
    if (!chat || !title || title === chat.title) return
    chat.title = title
    this.pushState(chat)
    await this.persist(chat)
  }

  stop(id: string) {
    const run = this.chats.get(id)?.run
    if (!run) return
    run.stopped = true
    run.abort.abort()
  }

  /**
   * Who is changing a file right now, if it is an agent at work in the chat:
   * lets an edit an agent makes on disk be shown as that agent's.
   */
  editing(abs: string): AgentId | null {
    const at = [...this.chats.values()].filter((c) => c.run && !c.run.stopped)
    // The turn about this very document, else one by an agent that works through files while it is open.
    const c = at.find((c) => c.run!.doc === abs) ?? at.find((c) => c.run!.byFile && c.run!.others.includes(abs))
    if (!c) return null
    c.run!.edited(abs, 0)
    return c.agent
  }

  /**
   * The note in front of each message: only what the agent cannot find out for
   * itself, which is what is open and what the user is pointing at. The document's text is not sent; the agent reads it when it needs to.
   */
  private buildContext(abs: string | null, chat: Chat, md: string | null, msg: Pick<SendMsg, 'text' | 'files' | 'thread' | 'kind' | 'selection' | 'events'>, byFile: boolean, intro: string | null) {
    const lines: string[] = []
    if (intro) lines.push(intro)
    if (!abs) lines.push('No document is open.')
    else lines.push(`In view: ${abs}`)

    const seen = abs ? chat.views[abs] : undefined
    if (abs && md !== null && seen !== undefined && seen !== md) lines.push('The document in view has changed since you last read it.')
    // What came with this message, so it is said once. The detail is kept for when the agent reads the document.
    const news: string[] = []
    chat.events.push(...msg.events)
    const count = (action: string) => msg.events.filter((e) => e.action === action).length
    if (count('accepted')) news.push(`the user accepted ${count('accepted')} of your suggestions`)
    if (count('rejected')) news.push(`the user rejected ${count('rejected')} of your suggestions`)
    if (news.length) lines.push(`Since your last turn: ${news.join('; ')}`)
    if (byFile) {
      chat.events = []
      if (abs && md !== null) chat.views[abs] = md
    }

    const files = (msg.files ?? []).flatMap((f) => chatFile(this.dataDir, f) ?? [])
    if (files.length) lines.push(`<attached_files>\n${files.join('\n')}\n</attached_files>`)
    if (msg.selection?.text) lines.push(`<selected_text>\n${clip(msg.selection.text, 4000)}\n</selected_text>`)
    // Asked from a spot in the document with nothing selected: "here" means there.
    else if (msg.kind === 'inline' && msg.selection?.block) lines.push(`The cursor is in the passage that begins: “${clip(msg.selection.block, 160)}”`)
    // An agent that works through files has no tool to answer there with.
    if (msg.thread && !byFile) lines.push(`The user left the comment below on the selected text. Answer under it, not in the chat: use the comment tool with reply_to "${msg.thread}".`)
    else if (msg.thread) lines.push('The user left the comment below on the selected text.')
    const [open, close] = msg.thread ? [`<comment id="${msg.thread}">`, '</comment>'] : ['<user_message>', '</user_message>']
    return `<second_draft>\n${lines.join('\n')}\n</second_draft>\n\n${open}\n${msg.text}\n${close}`
  }

  /** Ask the editor about a document. One whose tab was closed in the meantime is opened again. */
  private async askEditor<T>(chat: Chat, doc: string, method: string, params?: any): Promise<T> {
    await this.hub.ensureOpen(doc, chat.id)
    return this.hub.rpc<T>(doc, chat.id, method, params)
  }

  private imagesOf = (msg: { images?: string[] }) => (msg.images ?? []).flatMap((name) => chatImage(this.dataDir, name) ?? [])

  private userMessage = (id: string, msg: SendMsg | SteerMsg, images: { path: string }[]): ChatMessage => ({
    id,
    role: 'user',
    text: msg.text,
    images: images.length ? images.map((i) => path.basename(i.path)) : undefined,
    files: msg.files?.length ? msg.files : undefined,
    kind: msg.kind || 'chat',
    selection: msg.selection?.text ? clip(msg.selection.text, 280) : undefined,
    doc: msg.path ?? undefined,
  })

  /** Give the agent another message while it works. False when it finished first, or cannot take one. */
  async steer(id: string, abs: string | null, others: string[], msg: SteerMsg): Promise<boolean> {
    const chat = this.chats.get(id)
    const run = chat?.run
    if (!chat || !run) return false
    await run.ready
    const markdown = abs ? (await this.askEditor<{ markdown: string }>(chat, abs, 'getMarkdown')).markdown : null
    if (!run.steer || run.stopped) return false
    const images = this.imagesOf(msg)
    // What the user did with suggestions is told with the next message that starts a turn.
    if (!(await run.steer(this.buildContext(abs, chat, markdown, { ...msg, events: [] }, run.byFile, null), images))) return false
    run.doc = abs
    run.others = others
    run.heard(this.userMessage(msg.id, msg, images))
    return true
  }

  async send(id: string, abs: string | null, others: string[], msg: SendMsg) {
    const loaded = await this.load(id)
    if (!loaded || loaded.run) return
    const chat: Chat = loaded
    const h = harnesses[chat.agent]
    const name = agentName(chat.agent)
    const title = clip(msg.text, 70) || (msg.files?.length ? sentName(msg.files[0]) : 'Image')
    if (!chat.title) chat.title = title

    const byFile = h.edits === 'files'
    const blank = (): ChatMessage => ({ id: uid(), role: 'assistant', parts: [] })
    let reply = blank()
    /** One for each message it was given. */
    let replies = [reply]
    let settle!: () => void
    const run: Run = {
      steer: null,
      ready: new Promise((r) => (settle = r)),
      heard: (msg) => {
        // Nothing was said to the one before yet.
        if (!reply.parts!.length && !reply.edits) {
          clearTimeout(this.flushTimers.get(reply.id))
          this.flushTimers.delete(reply.id)
          chat.messages = chat.messages.filter((m) => m !== reply)
          replies = replies.filter((m) => m !== reply)
        }
        reply = blank()
        replies.push(reply)
        chat.messages.push(msg, reply)
        this.pushState(chat)
      },
      abort: new AbortController(),
      stopped: false,
      doc: abs,
      others,
      byFile,
      edited: (doc, changes) => {
        const rel = within(chat.cwd, doc) ?? doc
        const edits = (reply.edits ??= [])
        const have = edits.find((e) => e.path === rel)
        if (have) have.changes += changes
        else edits.push({ path: rel, changes })
        this.emit(chat, reply)
      },
    }
    chat.run = run

    const images = this.imagesOf(msg)
    chat.messages.push(this.userMessage(uid(), msg, images), reply)
    this.pushState(chat)

    // One failure is reported once, however many layers pass it along.
    let failed = false
    const fail = (message: string) => {
      if (failed) return
      failed = true
      const notice: ChatMessage = { id: uid(), role: 'notice', text: message, error: true }
      chat.messages.push(notice)
      this.emit(chat, notice, true)
    }
    /** A tool call may end, and a paragraph go on, above a message that came in between. */
    const findTool = (tid: string) => {
      for (const at of replies) for (const part of at.parts!) if (part.type === 'tool' && part.id === tid) return { at, part }
    }
    const out: Out = {
      session: (sid) => {
        if (sid !== chat.sid || keyOf(chat.agent, sid) !== chat.id) this.rekey(chat, sid)
        chat.started = true
        this.setCurrent(chat.cwd, chat.id)
      },
      text: (chunk, fresh) => {
        const at = replies.findLast((r) => r.parts!.length) ?? reply
        const last = at.parts!.at(-1)
        if (!fresh && last?.type === 'text') {
          last.text += chunk
          return this.emit(chat, at)
        }
        if (chunk || fresh) reply.parts!.push({ type: 'text', text: chunk })
        this.emit(chat, reply)
      },
      tool: (tid, toolName, input, label) => {
        const have = findTool(tid)
        const words = label ?? (have && input === undefined ? null : toolLabel(toolName, input))
        if (have) {
          if (words) Object.assign(have.part, { detail: undefined }, words)
          return this.emit(chat, have.at)
        }
        reply.parts!.push({ type: 'tool', id: tid, name: toolName, status: 'running', ...(words ?? toolLabel(toolName, input)) })
        this.emit(chat, reply)
      },
      toolDone: (tid, ok, result) => {
        const have = findTool(tid)
        if (!have) return
        have.part.status = ok ? 'done' : 'error'
        if (result) have.part.result = result
        this.emit(chat, have.at)
      },
      fail,
      get stopped() {
        return run.stopped
      },
    }

    let offered: { url: string; close: () => void } | null = null
    try {
      if (!h.bin) throw new Error(`${agentProduct(chat.agent)} is not installed on this computer.`)
      const ask = <T>(doc: string, method: string, params?: any) => this.askEditor<T>(chat, doc, method, params)
      const markdown = abs ? (await ask<{ markdown: string }>(abs, 'getMarkdown')).markdown : null
      // An agent that edits the file must find in it what the editor shows.
      if (abs && markdown !== null && byFile) await this.hub.writeThrough(abs, chat.id, markdown)

      // A harness with a place for standing instructions gets the introduction there, once and
      // out of sight. The others get it in the note on their first message from here.
      const prompt = this.buildContext(abs, chat, markdown, msg, byFile, !h.ownsInstructions && chat.turns === 0 ? introFor(h) : null)
      let instructions = introFor(h)
      if (chat.agent === 'claude') instructions += agentsMdForClaude(chat.cwd)
      chat.turns++

      // Always said outright, so that a session last used with another model runs on the one shown.
      const model = modelFor(await this.models(chat.agent), msg.model)
      const tools = docTools({
        agent: chat.agent,
        doc: async (named, create) => {
          const { doc, created } = named ? await findDoc(chat.cwd, named, !!create) : { doc: run.doc, created: false }
          if (!doc) throw new Error('No document is open in the editor. Name one with `path`, relative to the folder.')
          return {
            name: within(chat.cwd, doc) ?? doc,
            path: doc,
            created,
            rpc: (method, params) => ask(doc, method, params),
            getView: () => (doc in chat.views ? chat.views[doc] : null),
            setView: (md) => {
              chat.views[doc] = md
            },
            edited: (changes) => run.edited(doc, changes),
          }
        },
        takeEvents: (doc) => {
          const told = chat.events.filter((e) => e.doc === doc)
          chat.events = chat.events.filter((e) => e.doc !== doc)
          return told
        },
      })
      offered = this.docServer.offer(tools)
      const turn: Turn = {
        cwd: chat.cwd,
        sid: chat.started ? chat.sid : null,
        forkOf: chat.started ? undefined : chat.forkOf,
        wantSid: chat.agent === 'claude' ? chat.id : undefined,
        // What it is about, never the name the user gave it here.
        title,
        prompt,
        images,
        instructions,
        model: model?.id ?? msg.model,
        effort: effortFor(model, msg.effort),
        doc: abs,
        mcpUrl: offered.url,
        tools,
        signal: run.abort.signal,
        steerable: (steer) => {
          run.steer = steer
          settle()
        },
      }
      if (!h.bin) throw new Error(`${agentProduct(chat.agent)} was not found on this computer. Install it, sign in, then start 2ndraft again.`)
      await h.run(turn, out)

      if (abs && byFile) {
        // Let the editor take in the last write, then note what the agent has now seen.
        await new Promise((r) => setTimeout(r, 400))
        const now = await ask<{ markdown: string }>(abs, 'getMarkdown').catch(() => null)
        if (now) chat.views[abs] = now.markdown
      }
      if (!run.stopped && !replies.some((r) => r.parts!.length)) fail(`${name} finished without saying anything.`)
    } catch (e: any) {
      if (!run.stopped) fail(`Could not reach ${name}: ${e?.message || e}`)
    } finally {
      offered?.close()
      run.steer = null
      settle()
      for (const r of replies)
        for (const p of r.parts!) {
          if (p.type === 'tool' && p.status === 'running') p.status = run.stopped ? 'error' : 'done'
        }
      if (run.stopped) chat.messages.push({ id: uid(), role: 'notice', text: 'Stopped.' })
      chat.run = null
      chat.syncedAt = Date.now()
      this.listed.delete(`${chat.agent}\n${chat.cwd}`)
      await this.persist(chat).catch(() => {})
      this.pushState(chat)
    }
  }
}

export { isDocTool }
