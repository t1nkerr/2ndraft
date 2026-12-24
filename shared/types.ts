// Types shared by the server and the browser.

export type EditMode = 'direct' | 'suggest'

import type { AgentId } from './agents'
export type { AgentId }

/** Who made a change: the user, one of the agents, or something else that edited the file. */
export type Author = 'user' | 'external' | AgentId

/** A prompt kept under a name, for the selected text or for the whole document. */
export interface QuickAsk {
  id: string
  name: string
  /** What is sent, and shown in the chat. Without it, the name is. */
  more?: string
}

/** What the user has set, where it differs from the usual. */
export interface Settings {
  /** Other keys for an action, by its id; '' for none. */
  keys?: Record<string, string>
  /** For selected text. */
  asks?: QuickAsk[]
  /** For the whole document. */
  docAsks?: QuickAsk[]
  /** Names of hidden folders to show all the same, like “.claude”. */
  folders?: string[]
}

export interface CommentReply {
  id: string
  author: Author
  text: string
  ts: number
}

export interface CommentThread {
  id: string
  author: Author
  text: string
  ts: number
  quote: string
  replies: CommentReply[]
  resolved: boolean
  /** Where its text was in the document, for when that text is gone. */
  at?: number
}

export interface Sidecar {
  /** ProseMirror document JSON, including pending suggestions and comment anchors. */
  doc: unknown
  comments: CommentThread[]
  /** Hash of the file content this state was last in sync with. */
  syncedHash: string
  /** The app's own Markdown rendering of the document at that sync. */
  normalizedMd: string
  /** How many suggestions wait for the user. */
  pending?: number
  /** The document's full path, filled in by the server. */
  file?: string
}

export interface SelectionContext {
  text: string
  /** The block of text the selection sits in, for disambiguation. */
  block: string
}

export interface ReviewEvent {
  action: 'accepted' | 'rejected'
  /** The agent whose suggestion it was, and the document it was in. */
  by: AgentId
  doc: string
  /** The change, as the agent is shown it. */
  shown: string
}

export type ChatPart =
  | { type: 'text'; text: string }
  | {
      type: 'tool'
      id: string
      name: string
      label: string
      detail?: string
      status: 'running' | 'done' | 'error'
      result?: string
    }

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'notice'
  /** user + notice */
  text?: string
  /** user: images sent with it, by the names they are kept under. */
  images?: string[]
  /** user: other files sent with it, by the names they are kept under. */
  files?: string[]
  selection?: string
  /** user: the document that was in view when it was sent. */
  doc?: string
  /** What kind of user action started this turn. */
  kind?: 'chat' | 'inline' | 'comment'
  error?: boolean
  /** assistant */
  parts?: ChatPart[]
  /** The documents this turn changed, and in how many places when that is known. */
  edits?: { path: string; changes: number }[]
  thinking?: boolean
}

export interface ChatState {
  messages: ChatMessage[]
  running: boolean
}

/** An agent session in the workspace folder. */
export interface SessionMeta {
  id: string
  agent: AgentId
  title: string
  lastModified: number
  /** Nothing has been sent in it yet. */
  fresh?: boolean
  /** Has a name, rather than a stand-in for one. */
  named?: boolean
  /** Open in a terminal on this computer right now. */
  live?: boolean
  /** Has been used from 2ndraft before. */
  inApp?: boolean
  /** A copy that continues from this other session. */
  forkOf?: string
}

export interface ModelChoice {
  id: string
  name: string
  /** Another name it goes by, such as "opus" for the newest Opus. */
  alias?: string
  /** The effort levels it can work at, lowest first. */
  efforts?: string[]
  /** The level the agent itself is set to. */
  effort?: string
}

/** What an agent can be run with, as the agent itself reports it. */
export interface AgentModels {
  models: ModelChoice[]
  /** The model it uses when none is picked. */
  current?: string
}

/** The model a turn runs on: the one picked, or the agent's own when that is not on offer. */
export const modelFor = (offer: AgentModels, picked?: string): ModelChoice | undefined =>
  offer.models.find((m) => m.id === picked || (!!picked && m.alias === picked)) ?? offer.models.find((m) => m.id === offer.current)
/** The effort it runs at: the one picked, if the model has it; else medium, whatever the agent's own setting is; else that setting. */
export const effortFor = (m: ModelChoice | undefined, picked?: string) => [picked, 'medium'].find((e) => e && m?.efforts?.includes(e)) ?? m?.effort

export interface TreeNode {
  name: string
  path: string
  dir: boolean
  children?: TreeNode[]
}

/** One change to a table. Rows and columns are named by what they say, or by number. */
export interface TableEdit {
  action: 'set_cell' | 'add_row' | 'delete_row' | 'move_row' | 'add_column' | 'delete_column' | 'move_column' | 'align_column'
  row?: string | number
  column?: string | number
  after?: string | number
  text?: string
  cells?: string[] | Record<string, string>
  align?: 'left' | 'center' | 'right'
}

export interface SuggestionInfo {
  id: string
  author: Author
  kind: 'insert' | 'delete' | 'replace' | 'format' | 'move'
  deleted: string
  inserted: string
}

/** What stands beside a document's text, each in the words an agent is shown. */
export interface ReviewState {
  comments: { id: string; shown: string; messages: { author: Author; text: string }[] }[]
  suggestions: { id: string; author: Author; shown: string }[]
}

// ---- WebSocket protocol ----

export type ClientMsg =
  | { t: 'open'; path: string }
  | { t: 'close'; path: string }
  | { t: 'save'; path: string; markdown: string | null; sidecar: Sidecar }
  | {
      t: 'chat.send'
      chat: string
      /** The document in view, if any. */
      path: string | null
      /** The other documents open in tabs. */
      others: string[]
      text: string
      images?: string[]
      files?: string[]
      /** The comment this was written in, by its id. */
      thread?: string
      kind?: 'chat' | 'inline' | 'comment'
      selection?: SelectionContext
      model?: string
      effort?: string
      events: ReviewEvent[]
    }
  /** A message for an agent that is at work. It shows up among the messages under the id given here, or `chat.unsteered` comes back. */
  | { t: 'chat.steer'; chat: string; id: string; path: string | null; others: string[]; text: string; images?: string[]; files?: string[]; thread?: string; kind?: 'chat' | 'inline' | 'comment'; selection?: SelectionContext }
  | { t: 'chat.stop'; chat: string }
  | { t: 'chat.close'; chat: string }
  | { t: 'chat.rename'; chat: string; title: string }
  /** Show a session in a chat tab: a given one, a new one, or the folder's last one. The answer names the tab. */
  | { t: 'chat.open'; tab: string; id?: string; fresh?: boolean; /** Which agent a new session is with. */ agent?: AgentId; /** The name a new session was already given. */ title?: string }
  | { t: 'rpc.result'; id: string; ok: boolean; result?: unknown; error?: string }

export type ServerMsg =
  | {
      t: 'opened'
      path: string
      markdown: string
      fileHash: string
      sidecar: Sidecar | null
    }
  /** The file changed on disk, or a save was turned down because the file has newer text than it was made from. `author` is set when an agent working in the chat made the change. */
  | { t: 'external'; path: string; markdown: string; fileHash: string; author?: AgentId }
  /** Another window saved the document. */
  | { t: 'peer'; path: string; markdown: string; fileHash: string; sidecar: Sidecar }
  | { t: 'saved'; path: string; fileHash: string }
  /** The documents of the folder with suggestions waiting, and how many each has. */
  | { t: 'review'; counts: Record<string, number> }
  /** The document could not be opened. */
  | { t: 'unopened'; path: string; message: string }
  /** An agent is about to work on this document: open it in a tab, without leaving the one in view. */
  | { t: 'show'; path: string }
  | { t: 'chat.msg'; session: string; msg: ChatMessage }
  /** A session is now known by another id. */
  | { t: 'chat.moved'; from: string; to: string }
  /** The agent could not take this message while it worked. */
  | { t: 'chat.unsteered'; id: string }
  /** The session asked for is not there any more. */
  | { t: 'chat.gone'; tab: string; message: string }
  | { t: 'chat.state'; tab?: string; session: SessionMeta; chat: ChatState }
  | { t: 'rpc'; id: string; path: string; method: string; params: any }
  | { t: 'error'; message: string }

/** The name of a file sent in the chat, without the folder of its own that it is kept in. */
export const sentName = (kept: string) => kept.slice(kept.indexOf('/') + 1)
