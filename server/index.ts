import express from 'express'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { WebSocketServer, WebSocket } from 'ws'
import chokidar, { type FSWatcher } from 'chokidar'
import type { ClientMsg, ServerMsg, Settings, Sidecar, TreeNode } from '../shared/types'
import { ChatManager, chatImage, folderSetup, keepChatFile, keepChatImage } from './agent'
import { DocToolServer } from './doctools'
import { isAgent } from '../shared/agents'
import { sessionDir as piSessions } from './harness/pi'
import { checkName, MAC, WIN, within } from './platform'
import trash from 'trash'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = process.env.SECOND_DRAFT_DATA ? path.resolve(process.env.SECOND_DRAFT_DATA) : path.join(ROOT, '.data')
const CONFIG_FILE = path.join(DATA_DIR, 'config.json')
const PORT = Number(process.env.PORT || 4747)

// ---------- config + workspace ----------

interface Config {
  workspace: string
  /** Folders opened before, most recent first. */
  recents?: string[]
}

/** Stands in, empty, for the folder of the user until one has been opened. */
const NOWHERE = path.join(DATA_DIR, 'empty')

function loadConfig(): Config {
  let recents: string[] | undefined
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
    if (c.workspace && fs.existsSync(c.workspace)) return c
    // It was moved or deleted. The others can still be picked.
    recents = c.recents
  } catch {}
  return { workspace: NOWHERE, recents }
}

let config = loadConfig()
const chosen = () => config.workspace !== NOWHERE
const cliDir = process.argv[2]
if (cliDir) {
  const abs = path.resolve(cliDir).replace(/^[a-z]:/, (d) => d.toUpperCase())
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) config.workspace = abs
  else console.warn(`Ignoring "${cliDir}": not a folder`)
}

function saveConfig() {
  config.recents = [config.workspace, ...(config.recents || []).filter((p) => p !== config.workspace)].slice(0, 8)
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2))
}

if (chosen()) saveConfig()
else fs.mkdirSync(NOWHERE, { recursive: true })

export const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex')

/** Resolve a workspace-relative path, refusing anything that escapes the workspace. */
function resolveInWorkspace(rel: string): string {
  const abs = path.resolve(config.workspace, rel)
  const root = path.resolve(config.workspace)
  if (abs !== root && !within(root, abs)) throw new Error('Path is outside the workspace')
  return abs
}

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', '.git', ...(WIN ? ['AppData', '$RECYCLE.BIN', 'System Volume Information'] : [])])
/** Hidden folders the user wants to see. */
let shown = new Set<string>()
const isHidden = (name: string) => name.startsWith('.') && !shown.has(name)
const MD_RE = /\.(md|markdown|mdx)$/i

// ---------- folders, as the folder chooser shows them ----------

const HOME = os.homedir()
const tilde = (p: string) => (p === HOME ? '~' : p.startsWith(HOME + path.sep) ? '~' + p.slice(HOME.length) : p)
const folderName = (p: string) => (p === HOME ? 'Home' : path.basename(p) || (MAC ? 'Macintosh HD' : p))
const expandPath = (p: string) => {
  p = p.trim().replace(/^"(.*)"$/, '$1')
  // "C:" alone would mean wherever that drive was last used.
  if (WIN && /^[a-z]:$/i.test(p)) p += '\\'
  return path.resolve(p.replace(/^~(?=$|[\\/])/, () => HOME)).replace(/^[a-z]:/, (d) => d.toUpperCase())
}

// macOS asks the user before a program reads these. Only go in when the user does.
const GUARDED = new Set((MAC ? ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'] : []).map((n) => path.join(HOME, n)))

/** Sessions kept for a folder by the agents whose stores can be counted at a glance. */
function sessionCount(dir: string): number {
  let n = 0
  try {
    n += fs.readdirSync(path.join(HOME, '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'))).filter((x) => x.endsWith('.jsonl')).length
  } catch {}
  try {
    n += fs.readdirSync(piSessions(dir)).filter((x) => x.endsWith('.jsonl')).length
  } catch {}
  return n
}

function folderFacts(dir: string) {
  const setup = GUARDED.has(dir) ? { instructions: null, skills: [] } : folderSetup(dir)
  return {
    path: dir,
    name: folderName(dir),
    display: tilde(dir),
    instructions: setup.instructions,
    skills: setup.skills.length,
    sessions: sessionCount(dir),
  }
}

/**
 * Count the documents under a folder without wandering: a home folder or a disk
 * is not counted at all, and a very large folder is counted up to a limit.
 */
async function countDocs(root: string): Promise<{ docs: number | null; more: boolean }> {
  if (root === HOME || path.dirname(root) === root || path.dirname(path.dirname(root)) === path.dirname(root)) return { docs: null, more: false }
  const until = Date.now() + 250
  let docs = 0
  let seen = 0
  const queue: [string, number][] = [[root, 0]]
  while (queue.length) {
    if (seen++ > 1500 || Date.now() > until) return { docs, more: true }
    const [dir, depth] = queue.shift()!
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) {
        if (depth < 6 && !IGNORED_DIRS.has(e.name)) queue.push([path.join(dir, e.name), depth + 1])
      } else if (MD_RE.test(e.name)) docs++
    }
  }
  return { docs, more: false }
}

function recentFolders() {
  return (config.recents || []).filter((p) => fs.existsSync(p)).map((p) => ({ path: p, parent: path.dirname(p), name: folderName(p), display: tilde(p) }))
}

/** A folder, or a link to one. */
function isFolder(e: fs.Dirent, parent: string): boolean {
  if (e.isDirectory()) return true
  if (!e.isSymbolicLink()) return false
  try {
    return fs.statSync(path.join(parent, e.name)).isDirectory()
  } catch {
    return false
  }
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

/**
 * What the sidebar shows inside one folder: every folder that is not hidden,
 * then the Markdown documents. Folders are listed one level at a time, as they
 * are opened, so a folder with tens of thousands of files costs nothing until
 * someone looks inside it.
 */
async function listDir(rel: string): Promise<TreeNode[]> {
  const dir = rel ? resolveInWorkspace(rel) : config.workspace
  const entries = await fsp.readdir(dir, { withFileTypes: true })
  const dirs: TreeNode[] = []
  const docs: TreeNode[] = []
  for (const e of entries) {
    if (isHidden(e.name)) continue
    const childRel = rel ? `${rel}/${e.name}` : e.name
    if (isFolder(e, dir)) {
      if (!IGNORED_DIRS.has(e.name) && !GUARDED.has(path.join(dir, e.name))) dirs.push({ name: e.name, path: childRel, dir: true })
    } else if (MD_RE.test(e.name)) docs.push({ name: e.name, path: childRel, dir: false })
  }
  return [...dirs.sort(byName), ...docs.sort(byName)]
}

/** Every document in the folder, for finding one by name. Walked once, then kept for a short while. */
let docIndex: { root: string; at: number; files: Promise<{ paths: string[]; complete: boolean }> } | null = null
function allDocs(): Promise<{ paths: string[]; complete: boolean }> {
  const root = config.workspace
  if (docIndex && docIndex.root === root && Date.now() - docIndex.at < 20_000) return docIndex.files
  const walk = async () => {
    const paths: string[] = []
    const until = Date.now() + 4000
    const queue: string[] = ['']
    while (queue.length) {
      if (paths.length > 200_000 || Date.now() > until) return { paths, complete: false }
      const rel = queue.shift()!
      let entries: fs.Dirent[]
      try {
        entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        if (isHidden(e.name)) continue
        const childRel = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (!IGNORED_DIRS.has(e.name) && !GUARDED.has(path.join(root, childRel))) queue.push(childRel)
        } else if (MD_RE.test(e.name)) paths.push(childRel)
      }
    }
    return { paths, complete: true }
  }
  docIndex = { root, at: Date.now(), files: walk() }
  return docIndex.files
}

/** The hidden folders in this one, at any depth, that have documents to show. Looks for a few seconds at most. */
async function hiddenFolders(): Promise<string[]> {
  const root = config.workspace
  const found = new Set<string>()
  const until = Date.now() + 3000
  // `of` is the hidden folder something is in, which has been told of once it has a document.
  const queue: { rel: string; of: string | null }[] = [{ rel: '', of: null }]
  while (queue.length && Date.now() < until) {
    const { rel, of } = queue.shift()!
    if (of && found.has(of) && !shown.has(of)) continue
    const entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name
      if (isFolder(e, path.join(root, rel))) {
        if (IGNORED_DIRS.has(e.name) || GUARDED.has(path.join(root, childRel))) continue
        // A link is shown, but could lead round in a circle.
        if (e.isSymbolicLink() && rel.split('/').length > 6) continue
        const dot = e.name.startsWith('.')
        // One inside another can only be seen when that one is.
        if (dot && of && !shown.has(of)) continue
        queue.push({ rel: childRel, of: dot ? e.name : of })
      } else if (of && MD_RE.test(e.name) && !e.name.startsWith('.')) found.add(of)
    }
  }
  return [...found].sort()
}

/** The document to show when a folder opens: the one last open there, else the first at its top level. */
async function startingDoc(top: TreeNode[], last: string): Promise<string | null> {
  if (last && MD_RE.test(last)) {
    try {
      if ((await fsp.stat(resolveInWorkspace(last))).isFile()) return last
    } catch {}
  }
  return top.find((n) => !n.dir)?.path ?? null
}

// ---------- per-document state on disk ----------

const sidecarFile = (abs: string) => path.join(DATA_DIR, 'docs', sha(abs) + '.json')

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as T
  } catch {
    return null
  }
}

async function writeJson(file: string, data: unknown) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${crypto.randomUUID().slice(0, 8)}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(data))
  // On Windows a file someone is reading, a virus scanner say, cannot be replaced for a moment.
  for (let tries = 0; ; tries++)
    try {
      return await fsp.rename(tmp, file)
    } catch (e) {
      if (!WIN || tries >= 8) throw e
      await new Promise((r) => setTimeout(r, 25 * (tries + 1)))
    }
}

/** How a file on disk ends its lines and begins. The app works with plain \n and puts these back when it writes. */
const formats = new Map<string, { crlf: boolean; bom: boolean }>()
async function readDoc(abs: string): Promise<string> {
  const raw = await fsp.readFile(abs, 'utf8')
  const crlf = raw.split('\r\n').length - 1
  formats.set(abs, { crlf: crlf > (raw.split('\n').length - 1) / 2, bom: raw.startsWith('\ufeff') })
  return raw.replace(/^\ufeff/, '').replaceAll('\r\n', '\n')
}
async function writeDoc(abs: string, markdown: string) {
  const f = formats.get(abs)
  await fsp.writeFile(abs, (f?.bom ? '\ufeff' : '') + (f?.crlf ? markdown.replace(/\r?\n/g, '\r\n') : markdown))
}

/** Documents with suggestions waiting, by full path, as last saved. */
const waiting = new Map<string, number>()
function loadWaiting() {
  const dir = path.join(DATA_DIR, 'docs')
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith('.json')) continue
    try {
      const { file, pending } = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Sidecar
      if (file && pending) waiting.set(file, pending)
    } catch {}
  }
}
loadWaiting()

// ---------- hub: browser connections, file watching, RPC to the editor ----------

interface Client {
  ws: WebSocket
  /** The sessions open in this window's chat tabs. */
  chats: Set<string>
  /** The documents open in its tabs, by the path the window knows them under. */
  docs: Map<string, { abs: string; openedAt: number; /** The text this window itself last put on disk, as a hash. */ wrote?: string }>
}

export class Hub {
  clients = new Set<Client>()
  watchers = new Map<string, FSWatcher>()
  /** Last file content we wrote or delivered, to tell our own writes from external ones. */
  lastKnown = new Map<string, string>()
  pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()

  get workspace() {
    return config.workspace
  }

  send(c: Client, msg: ServerMsg) {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg))
  }

  /** Tell windows which documents of the folder have suggestions waiting. */
  sendReview(to: Iterable<Client> = this.clients) {
    const root = path.resolve(config.workspace)
    const counts: Record<string, number> = {}
    for (const [abs, n] of waiting) {
      const rel = within(root, abs)
      if (rel && fs.existsSync(abs)) counts[rel] = n
    }
    for (const c of to) this.send(c, { t: 'review', counts })
  }

  /** The window a document is open in. Of several, the one the chat is in, else the one that opened it last. */
  private holder(abs: string, chat?: string): { client: Client; rel: string } | null {
    let best: { client: Client; rel: string; at: number } | null = null
    const rank = (c: Client, openedAt: number) => (chat && c.chats.has(chat) ? 1e15 : 0) + openedAt
    for (const client of this.clients)
      for (const [rel, d] of client.docs) if (d.abs === abs && (!best || rank(client, d.openedAt) > best.at)) best = { client, rel, at: rank(client, d.openedAt) }
    return best
  }

  isOpen(abs: string) {
    return !!this.holder(abs)
  }

  toChat(id: string, msg: ServerMsg) {
    for (const c of this.clients) if (c.chats.has(id)) this.send(c, msg)
  }

  moveChat(from: string, to: string) {
    for (const c of this.clients)
      if (c.chats.delete(from)) {
        c.chats.add(to)
        this.send(c, { t: 'chat.moved', from, to })
      }
  }

  /** Have a document open in the editor, asking the window the chat is in to open it if it is not. */
  async ensureOpen(abs: string, chat: string) {
    if (this.isOpen(abs)) return
    const rel = within(config.workspace, abs)
    if (!rel) throw new Error('That document is not in the folder open in 2ndraft.')
    const windows = [...this.clients]
    const c = windows.find((w) => w.chats.has(chat)) ?? windows[0]
    if (!c) throw new Error('2ndraft is not open in a browser window.')
    this.send(c, { t: 'show', path: rel })
    for (let i = 0; i < 200 && !this.isOpen(abs); i++) await new Promise((r) => setTimeout(r, 40))
    if (!this.isOpen(abs)) throw new Error('The editor did not open the document in time.')
  }

  /** Ask the editor showing this document to do something and wait for its answer. */
  rpc<T = any>(abs: string, chat: string, method: string, params: any = {}, timeoutMs = 20000): Promise<T> {
    const at = this.holder(abs, chat)
    if (!at) return Promise.reject(new Error('The document is not open in the editor.'))
    const id = crypto.randomUUID()
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('The editor did not respond in time.'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.send(at.client, { t: 'rpc', id, path: at.rel, method, params })
    })
  }

  watch(abs: string) {
    if (this.watchers.has(abs)) return
    const w = chokidar.watch(abs, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 60, pollInterval: 20 },
    })
    w.on('change', async () => {
      let content: string
      try {
        content = await readDoc(abs)
      } catch {
        return
      }
      if (content !== this.lastKnown.get(abs)) this.changedOnDisk(abs, content)
    })
    this.watchers.set(abs, w)
  }

  /** Something other than the editor changed the file: every window with it open takes that in. */
  changedOnDisk(abs: string, content: string) {
    this.lastKnown.set(abs, content)
    // An agent at work in the chat signs its own edits; anything else is an outside edit.
    const by = chats.editing(abs)
    const msg = { t: 'external' as const, markdown: content, fileHash: sha(content), author: by ?? undefined }
    for (const c of this.clients) for (const [rel, d] of c.docs) if (d.abs === abs) this.send(c, { ...msg, path: rel })
  }

  private queues = new Map<string, Promise<unknown>>()
  /** One thing at a time per file, so that saves land in the order they were sent. */
  inTurn<T>(abs: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(abs) ?? Promise.resolve()).then(fn, fn)
    this.queues.set(abs, next)
    const done = () => void (this.queues.get(abs) === next && this.queues.delete(abs))
    next.then(done, done)
    return next
  }

  /** Save what a window has, unless the text has moved on without it: then it gets the newer text to merge. */
  async save(c: Client, msg: Extract<ClientMsg, { t: 'save' }>) {
    // The document is the one this client opened, even if the folder has been switched since.
    const entry = c.docs.get(msg.path)
    const abs = entry?.abs ?? resolveInWorkspace(msg.path)
    const onDisk = await readDoc(abs).catch(() => null)
    const known = this.lastKnown.get(abs)
    if (entry && onDisk !== null && onDisk !== msg.markdown) {
      if (onDisk !== known) return this.changedOnDisk(abs, onDisk)
      const now = sha(onDisk)
      if (msg.sidecar.syncedHash !== now && entry.wrote !== now) {
        this.send(c, { t: 'external', path: msg.path, markdown: onDisk, fileHash: now })
        return
      }
    }
    if (msg.markdown !== null && msg.markdown !== onDisk) {
      this.lastKnown.set(abs, msg.markdown)
      await writeDoc(abs, msg.markdown)
    }
    const markdown = msg.markdown ?? onDisk ?? ''
    this.lastKnown.set(abs, markdown)
    const fileHash = sha(markdown)
    if (entry) entry.wrote = fileHash
    const sidecar = { ...msg.sidecar, syncedHash: fileHash, file: abs }
    await writeJson(sidecarFile(abs), sidecar)
    const pending = sidecar.pending ?? 0
    if (pending !== (waiting.get(abs) ?? 0)) {
      if (pending) waiting.set(abs, pending)
      else waiting.delete(abs)
      this.sendReview()
    }
    this.send(c, { t: 'saved', path: msg.path, fileHash })
    for (const other of this.clients) if (other !== c) for (const [rel, d] of other.docs) if (d.abs === abs) this.send(other, { t: 'peer', path: rel, markdown, fileHash, sidecar })
  }

  /** Put the editor's text on disk now, for an agent that is about to read the file. */
  writeThrough(abs: string, chat: string, markdown: string) {
    return this.inTurn(abs, async () => {
      if (this.lastKnown.get(abs) === markdown) return
      this.lastKnown.set(abs, markdown)
      const at = this.holder(abs, chat)
      const entry = at?.client.docs.get(at.rel)
      if (entry) entry.wrote = sha(markdown)
      await writeDoc(abs, markdown)
    })
  }

  unwatchUnused() {
    for (const [abs, w] of this.watchers) {
      if (!this.isOpen(abs)) {
        void w.close()
        this.watchers.delete(abs)
      }
    }
  }
}

const hub = new Hub()
const docServer = new DocToolServer(PORT)
const chats = new ChatManager(hub, DATA_DIR, docServer)

async function handle(c: Client, msg: ClientMsg) {
  switch (msg.t) {
    case 'open': {
      const abs = resolveInWorkspace(msg.path)
      let markdown: string
      try {
        markdown = await readDoc(abs)
      } catch (e: any) {
        hub.send(c, { t: 'unopened', path: msg.path, message: e?.code === 'ENOENT' ? `“${msg.path}” is no longer in this folder.` : `Could not open “${msg.path}”.` })
        break
      }
      hub.lastKnown.set(abs, markdown)
      hub.watch(abs)
      const sidecar = await readJson<Sidecar>(sidecarFile(abs))
      // Counted as open only once its text is on the way, so nothing asks the editor about it sooner.
      c.docs.set(msg.path, { abs, openedAt: Date.now() })
      hub.send(c, {
        t: 'opened',
        path: msg.path,
        markdown,
        fileHash: sha(markdown),
        sidecar,
      })
      break
    }
    case 'close':
      c.docs.delete(msg.path)
      hub.unwatchUnused()
      break
    case 'save':
      await hub.inTurn(c.docs.get(msg.path)?.abs ?? msg.path, () => hub.save(c, msg))
      break
    case 'chat.open': {
      const cwd = config.workspace
      let chat
      if (msg.fresh) chat = chats.draft(cwd, msg.agent, msg.title)
      else if (msg.id) {
        chat = await chats.open(msg.id, cwd).catch(() => null)
        if (!chat) {
          hub.send(c, { t: 'chat.gone', tab: msg.tab, message: 'That session is not in this folder any more.' })
          break
        }
      }
      else chat = await chats.currentFor(cwd, msg.agent)
      c.chats.add(chat.id)
      if (chat.started) chats.setCurrent(cwd, chat.id)
      hub.send(c, { ...chats.stateMsg(chat), tab: msg.tab })
      break
    }
    case 'chat.send':
      void chats.send(msg.chat, msg.path ? resolveInWorkspace(msg.path) : null, msg.others.map(resolveInWorkspace), msg)
      break
    case 'chat.steer': {
      const taken = await chats.steer(msg.chat, msg.path ? resolveInWorkspace(msg.path) : null, msg.others.map(resolveInWorkspace), msg).catch(() => false)
      if (!taken) hub.send(c, { t: 'chat.unsteered', id: msg.id })
      break
    }
    case 'chat.stop':
      chats.stop(msg.chat)
      break
    case 'chat.rename':
      await chats.rename(msg.chat, msg.title)
      break
    case 'chat.close':
      c.chats.delete(msg.chat)
      break
    case 'rpc.result': {
      const p = hub.pending.get(msg.id)
      if (!p) break
      hub.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.ok) p.resolve(msg.result)
      else p.reject(new Error(msg.error || 'Editor error'))
      break
    }
  }
}

// ---------- HTTP ----------

// This server can edit files and run an agent, so only pages it served itself
// may talk to it: no other website open in the browser, and no rebound hostname.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/
function isLocalRequest(headers: http.IncomingHttpHeaders): boolean {
  if (!LOCAL_HOST.test(String(headers.host || ''))) return false
  const origin = headers.origin
  if (!origin) return true
  try {
    return new URL(String(origin)).host === headers.host
  } catch {
    return false
  }
}

const app = express()
app.use((req, res, next) => {
  if (isLocalRequest(req.headers)) return next()
  res.status(403).json({ error: '2ndraft only accepts requests from this computer.' })
})
app.use(express.json({ limit: '2mb' }))
docServer.mount(app)
// Creating, renaming or deleting a document makes the list of documents stale.
app.use((req, _res, next) => {
  if (req.method === 'POST') docIndex = null
  next()
})

const wrap =
  (fn: (req: express.Request, res: express.Response) => Promise<unknown>) =>
  (req: express.Request, res: express.Response) => {
    fn(req, res).catch((e) => res.status(400).json({ error: String(e?.message || e) }))
  }

app.get(
  '/api/state',
  wrap(async (req, res) => {
    const tree = await listDir('').catch(() => [])
    res.json({
      first: !chosen(),
      workspace: config.workspace,
      workspaceName: folderName(config.workspace),
      workspaceDisplay: tilde(config.workspace),
      tree,
      ...(await countDocs(config.workspace)),
      start: await startingDoc(tree, String(req.query.last || '')),
      setup: folderSetup(config.workspace),
      agents: chats.agents(),
      recents: recentFolders().filter((r) => r.path !== config.workspace),
    })
  }),
)

app.post(
  '/api/file',
  wrap(async (req, res) => {
    let rel = String(req.body.path || '').trim()
    if (!rel) throw new Error('Name is required')
    if (!MD_RE.test(rel)) rel += '.md'
    checkName(rel)
    const abs = resolveInWorkspace(rel)
    if (fs.existsSync(abs)) throw new Error('A file with that name already exists')
    await fsp.mkdir(path.dirname(abs), { recursive: true })
    await fsp.writeFile(abs, req.body.content ?? '')
    res.json({ path: rel })
  }),
)

app.post(
  '/api/rename',
  wrap(async (req, res) => {
    const from = resolveInWorkspace(String(req.body.from))
    let toRel = String(req.body.to || '').trim()
    if (!toRel) throw new Error('Name is required')
    if (!MD_RE.test(toRel)) toRel += '.md'
    checkName(toRel)
    const to = resolveInWorkspace(toRel)
    // Changing only capitals finds the document itself, on disks that ignore them.
    if (fs.existsSync(to) && from.toLowerCase() !== to.toLowerCase()) throw new Error('A file with that name already exists')
    await fsp.mkdir(path.dirname(to), { recursive: true })
    await fsp.rename(from, to)
    // Carry review state and chat over to the new name.
    const sidecar = await readJson<Sidecar>(sidecarFile(from))
    if (sidecar) {
      await writeJson(sidecarFile(to), { ...sidecar, file: to })
      await fsp.unlink(sidecarFile(from))
    }
    const pending = waiting.get(from)
    waiting.delete(from)
    if (pending) waiting.set(to, pending)
    hub.sendReview()
    res.json({ path: toRel })
  }),
)

app.post(
  '/api/delete',
  wrap(async (req, res) => {
    const abs = resolveInWorkspace(String(req.body.path))
    await trash(abs, { glob: false })
    hub.sendReview()
    res.json({ ok: true })
  }),
)

app.get(
  '/api/models',
  wrap(async (req, res) => {
    const agent = String(req.query.agent || '')
    res.json(isAgent(agent) ? await chats.models(agent) : { models: [] })
  }),
)

app.get(
  '/api/ls',
  wrap(async (req, res) => {
    res.json({ entries: await listDir(String(req.query.dir || '')) })
  }),
)

app.get(
  '/api/find',
  wrap(async (req, res) => {
    const words = String(req.query.q || '').toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return void res.json({ results: [], more: false, complete: true })
    const { paths, complete } = await allDocs()
    const hits: { path: string; rank: number }[] = []
    for (const p of paths) {
      const low = p.toLowerCase()
      if (!words.every((w) => low.includes(w))) continue
      // A match in the document's own name counts for more than one in a folder name.
      const name = low.slice(low.lastIndexOf('/') + 1)
      hits.push({ path: p, rank: (words.every((w) => name.includes(w)) ? 0 : 1000) + p.split('/').length * 10 + p.length / 1000 })
    }
    hits.sort((a, b) => a.rank - b.rank)
    res.json({ results: hits.slice(0, 100).map((h) => ({ name: h.path.slice(h.path.lastIndexOf('/') + 1), path: h.path, dir: false })), more: hits.length > 100, complete })
  }),
)

app.get(
  '/api/sessions',
  wrap(async (req, res) => {
    res.json({ sessions: req.query.last ? chats.lastList(config.workspace) : await chats.list(config.workspace) })
  }),
)

/** On Windows, the drives, and OneDrive, where Documents often really is. A network drive that does not answer is left out. */
async function drives(): Promise<{ name: string; path: string }[]> {
  if (!WIN) return []
  const letters = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`)
  const there = await Promise.all(letters.map((d) => Promise.race([fsp.access(d).then(() => true, () => false), new Promise<boolean>((r) => setTimeout(r, 400, false))])))
  const cloud = process.env.OneDrive
  return [...(cloud && fs.existsSync(cloud) ? [{ name: 'OneDrive', path: cloud }] : []), ...letters.filter((_, i) => there[i]).map((d) => ({ name: d.slice(0, 2), path: d }))]
}

app.get(
  '/api/dirs',
  wrap(async (req, res) => {
    let dir = expandPath(String(req.query.path || (chosen() ? path.dirname(config.workspace) : HOME)))
    let entries: fs.Dirent[]
    try {
      // A path to a file means the folder it is in.
      if (fs.statSync(dir).isFile()) dir = path.dirname(dir)
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch (e: any) {
      throw new Error(
        e?.code === 'ENOENT'
          ? `There is no folder at ${tilde(dir)}`
          : e?.code === 'EACCES' || e?.code === 'EPERM'
            ? !MAC ? `2ndraft is not allowed to read ${tilde(dir)}.` : `macOS is not letting 2ndraft read ${tilde(dir)}. You can allow it in System Settings, under Privacy & Security, Files and Folders.`
            : `Could not open ${tilde(dir)}`,
      )
    }
    const isDir = (e: fs.Dirent) => {
      if (e.isDirectory()) return true
      if (!e.isSymbolicLink()) return false
      try {
        return fs.statSync(path.join(dir, e.name)).isDirectory()
      } catch {
        return false
      }
    }
    const crumbs: { name: string; path: string }[] = []
    for (let p = dir; ; p = path.dirname(p)) {
      crumbs.unshift({ name: folderName(p), path: p })
      if (p === HOME || path.dirname(p) === p) break
    }
    res.json({
      ...folderFacts(dir),
      parent: path.dirname(dir) === dir ? null : path.dirname(dir),
      crumbs,
      current: config.workspace,
      dirs: entries
        .filter((e) => !e.name.startsWith('.') && !IGNORED_DIRS.has(e.name) && isDir(e))
        .map((e) => folderFacts(path.join(dir, e.name)))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })),
      places: [
        { name: 'Home', path: HOME },
        ...['Desktop', 'Documents', 'Downloads'].map((n) => ({ name: n, path: path.join(HOME, n) })).filter((x) => fs.existsSync(x.path)),
        ...(await drives()),
      ],
      recents: recentFolders(),
    })
  }),
)

// How many documents a folder holds, counted the way the sidebar lists them.
app.get(
  '/api/folder',
  wrap(async (req, res) => {
    const dir = expandPath(String(req.query.path || ''))
    res.json({ path: dir, ...(await countDocs(dir)) })
  }),
)

app.post(
  '/api/mkdir',
  wrap(async (req, res) => {
    const parent = expandPath(String(req.body.parent || ''))
    const name = String(req.body.name || '').trim()
    if (!name || name === '.' || name === '..' || /[/\\:]/.test(name)) throw new Error('That name cannot be used for a folder')
    checkName(name)
    const dir = path.join(parent, name)
    if (fs.existsSync(dir)) throw new Error(`“${name}” already exists here`)
    await fsp.mkdir(dir)
    res.json({ path: dir })
  }),
)

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json')
function loadSettings(): Settings {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
  } catch (e: any) {
    if (e.code === 'ENOENT') return {}
    // Not to be taken for “nothing set”: the next change would write over it.
    throw new Error(`Your settings could not be read (${SETTINGS_FILE}).`)
  }
}

try {
  shown = new Set(loadSettings().folders)
} catch {}

app.get(
  '/api/hidden',
  wrap(async (_req, res) => void res.json({ folders: await hiddenFolders() })),
)

app.get(
  '/api/settings',
  wrap(async (_req, res) => void res.json(loadSettings())),
)

app.post(
  '/api/settings',
  wrap(async (req, res) => {
    const { keys, asks, docAsks, folders } = req.body as Settings
    const isText = (v: unknown) => typeof v === 'string'
    const maybeText = (v: unknown) => v === undefined || isText(v)
    if (keys !== undefined && !(keys && typeof keys === 'object' && !Array.isArray(keys) && Object.values(keys).every(isText))) throw new Error('Those are not shortcuts')
    for (const list of [asks, docAsks])
      if (list !== undefined && !(Array.isArray(list) && list.every((a) => a && isText(a.id) && isText(a.name) && maybeText(a.more)))) throw new Error('Those are not prompts')
    if (folders !== undefined && !(Array.isArray(folders) && folders.every((f) => isText(f) && /^\.[^/\\]+$/.test(f)))) throw new Error('Those are not hidden folders')
    const next: Settings = { ...loadSettings(), ...(keys && { keys }), ...(asks && { asks }), ...(docAsks && { docAsks }), ...(folders && { folders }) }
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(SETTINGS_FILE + '.new', JSON.stringify(next, null, 2))
    fs.renameSync(SETTINGS_FILE + '.new', SETTINGS_FILE)
    if (folders) shown = new Set(folders)
    res.json({ ok: true })
  }),
)

app.post(
  '/api/workspace',
  wrap(async (req, res) => {
    const dir = expandPath(String(req.body.path))
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Not a folder')
    config.workspace = dir
    saveConfig()
    hub.sendReview()
    chats.lookAhead(dir)
    res.json({ ok: true })
  }),
)

// Word export through pandoc, when it is installed.
app.get(
  '/api/export',
  wrap(async (req, res) => {
    const abs = resolveInWorkspace(String(req.query.path))
    const out = path.join(os.tmpdir(), `2ndraft-${Date.now()}.docx`)
    await new Promise<void>((resolve, reject) =>
      execFile('pandoc', [abs, '-f', 'gfm', '-o', out, '--resource-path', path.dirname(abs)], (err) =>
        err ? reject(new Error((err as any).code === 'ENOENT' ? 'Word export needs pandoc (pandoc.org/installing).' : err.message)) : resolve(),
      ),
    )
    res.download(out, path.basename(abs).replace(MD_RE, '') + '.docx', () => void fsp.unlink(out).catch(() => {}))
  }),
)

// Pasted or dropped images are stored next to the document.
app.post(
  '/api/upload',
  express.raw({ type: () => true, limit: '25mb' }),
  wrap(async (req, res) => {
    const docAbs = resolveInWorkspace(String(req.query.doc))
    const ext = (String(req.query.ext || 'png').match(/^[a-z0-9]{1,5}$/i) || ['png'])[0]
    const dir = path.join(path.dirname(docAbs), 'assets')
    await fsp.mkdir(dir, { recursive: true })
    const name = `image-${Date.now().toString(36)}.${ext}`
    await fsp.writeFile(path.join(dir, name), req.body as Buffer)
    res.json({ src: `assets/${name}` })
  }),
)

// Images put in a chat message.
app.post(
  '/api/chat-image',
  express.raw({ type: () => true, limit: '25mb' }),
  wrap(async (req, res) => {
    res.json({ name: await keepChatImage(DATA_DIR, String(req.headers['content-type']), req.body as Buffer) })
  }),
)
// Any other file put in one. The browser does not say where it is, so an agent gets a copy; but a document
// of the open folder is recognized, and named instead: a change to a copy of it would be lost.
app.post(
  '/api/chat-file',
  express.raw({ type: () => true, limit: '100mb' }),
  wrap(async (req, res) => {
    const name = String(req.query.name || 'file')
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
    if (MD_RE.test(name) && data.length)
      for (const rel of (await allDocs()).paths) {
        if (path.posix.basename(rel) !== name) continue
        const same = await fsp.readFile(resolveInWorkspace(rel)).then((there) => there.equals(data), () => false)
        if (same) return void res.json({ doc: rel })
      }
    res.json({ name: await keepChatFile(DATA_DIR, name, data) })
  }),
)

app.get('/chat-image/:name', (req, res) => {
  const image = chatImage(DATA_DIR, String(req.params.name))
  if (image) res.sendFile(image.path, { dotfiles: 'allow' })
  else res.status(404).end()
})

// Files inside the workspace (images referenced by relative path).
app.get(/^\/ws-file\/(.*)$/, (req, res) => {
  try {
    const file = resolveInWorkspace(decodeURIComponent((req.params as any)[0]))
    // A web page in the folder may be shown, but not act as 2ndraft, which can run an agent.
    if (/\.(html?|xhtml|xml|svg)$/i.test(file)) res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups')
    res.sendFile(file, { dotfiles: 'allow' })
  } catch {
    res.status(404).end()
  }
})

const DIST = path.join(ROOT, 'dist')
app.use(express.static(DIST))
app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
  const index = path.join(DIST, 'index.html')
  if (fs.existsSync(index)) res.sendFile(index)
  else res.status(503).send('The app has not been built yet. Run: npm run build')
})

const server = http.createServer(app)
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 * 1024, verifyClient: (info: { req: http.IncomingMessage }) => isLocalRequest(info.req.headers) })

wss.on('connection', (ws) => {
  const c: Client = { ws, chats: new Set(), docs: new Map() }
  hub.clients.add(c)
  hub.sendReview([c])
  ws.on('message', (raw) => {
    let msg: ClientMsg
    try {
      msg = JSON.parse(String(raw))
    } catch {
      return
    }
    handle(c, msg).catch((e) => hub.send(c, { t: 'error', message: String(e?.message || e) }))
  })
  ws.on('close', () => {
    hub.clients.delete(c)
    hub.unwatchUnused()
  })
})

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e
  console.error(`\n  Port ${PORT} is taken. 2ndraft may already be running: http://localhost:${PORT}\n  To use another port, set PORT, for example to 5000.\n`)
  process.exit(1)
})
// The web socket server passes the same error on.
wss.on('error', () => {})
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  2ndraft is running at  http://localhost:${PORT}\n  ${chosen() ? `Workspace: ${config.workspace}` : 'Open it in your browser to choose a folder.'}\n`)
  if (chosen()) chats.lookAhead(config.workspace)
})
