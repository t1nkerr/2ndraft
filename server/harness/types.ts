import type { AgentId, AgentModels, ChatMessage } from '../../shared/types'
import type { DocTool } from '../doctools'

/** A session as the harness itself has it on record. */
export interface HarnessSession {
  /** The harness's own id for the session. */
  sid: string
  title: string
  lastModified: number
  /** Open in a terminal on this computer right now. */
  live?: boolean
}

/** Gives the agent another message while it works. False when it came too late, or cannot be taken. */
export type Steer = (prompt: string, images: Turn['images']) => Promise<boolean>

/** Everything a harness needs to run one turn. */
export interface Turn {
  cwd: string
  /** The session to continue, or null to start one. */
  sid: string | null
  /** Start as a copy of this other session. Only where the harness can. */
  forkOf?: string
  /** The id a new session should get, where the harness lets the caller choose. */
  wantSid?: string
  /** What a new session is listed as in the agent's own store. */
  title?: string
  /** The user's message, with the editor context in front. */
  prompt: string
  /** Images that go with it. */
  images: { path: string; type: string }[]
  /** How to work inside 2ndraft. Sent out of band where the harness allows, else in front of the prompt. */
  instructions: string
  model?: string
  effort?: string
  /** The open document. */
  doc: string | null
  /** The document tools, as an MCP server over HTTP and as plain definitions. */
  mcpUrl: string
  tools: DocTool[]
  signal: AbortSignal
  /** Called once the agent can take more messages, and with null when it no longer can. */
  steerable(steer: Steer | null): void
}

/** What a harness reports back while a turn runs. */
export interface Out {
  /** The session exists now, under this id. */
  session(sid: string): void
  /** More of the reply. `fresh` starts a new paragraph of its own. */
  text(chunk: string, fresh?: boolean): void
  /** A tool call started, or more is known about it. */
  tool(id: string, name: string, input?: unknown, label?: { label: string; detail?: string }): void
  toolDone(id: string, ok: boolean, result?: string): void
  fail(message: string): void
  readonly stopped: boolean
}

export interface Harness {
  id: AgentId
  /** The command it runs, or null when it is not installed. */
  bin: string | null
  /** 'tools': edits go through the document tools. 'files': it edits the file, and the editor tracks what changed. */
  edits: 'tools' | 'files'
  /** Whether `instructions` travel outside the prompt. */
  ownsInstructions: boolean
  /** Whether it takes messages while it works. */
  steers?: boolean
  list(cwd: string): Promise<HarnessSession[]>
  /** The conversation so far, for a session that was used outside the app. Null when it cannot be read. */
  history(sid: string, cwd: string): Promise<ChatMessage[] | null>
  run(turn: Turn, out: Out): Promise<void>
  /** Sessions that are open elsewhere and must be continued from a copy. */
  canFork?: boolean
  /** The models that can be chosen for a turn, with their effort levels. */
  models(): Promise<AgentModels>
}
