import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import readline from 'node:readline'
import type { AgentId, ChatMessage, ChatPart } from '../../shared/types'
import { agentName } from '../../shared/agents'
import type { Harness, HarnessSession, Out, Turn } from './types'
import { findBin, sameFolder, start, stop } from '../platform'
import { cleanTitle, clip, isDocTool, lastLine, toolLabel, uid, userText } from './util'

/**
 * Harnesses that speak the Agent Client Protocol: JSON-RPC over the process's
 * stdin and stdout. One adapter serves every such harness; they differ only in
 * the command that starts them.
 */

class Connection {
  private child: ChildProcessWithoutNullStreams
  private nextId = 1
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private stderr = ''
  private closed = false
  caps: any = {}
  onUpdate: (update: any) => void = () => {}
  onRequest: (method: string, params: any) => Promise<any> = async () => {
    throw new Error('Not supported')
  }

  constructor(bin: string, args: string[], cwd: string) {
    this.child = start(bin, args, cwd)
    this.child.stdin.on('error', () => {})
    this.child.stderr.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)))
    const fail = (why: string) => {
      this.closed = true
      for (const w of this.waiting.values()) w.reject(new Error(why))
      this.waiting.clear()
    }
    this.child.on('error', (e) => fail(e.message))
    this.child.on('close', () => fail(lastLine(this.stderr) || 'The agent exited.'))
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.method && msg.id !== undefined) {
        // The agent is asking us something.
        this.onRequest(msg.method, msg.params).then(
          (result) => this.write({ jsonrpc: '2.0', id: msg.id, result }),
          (e) => this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: String(e?.message || e) } }),
        )
      } else if (msg.method) {
        if (msg.method === 'session/update') this.onUpdate(msg.params?.update ?? {})
      } else if (msg.id !== undefined) {
        const w = this.waiting.get(msg.id)
        if (!w) return
        this.waiting.delete(msg.id)
        if (msg.error) w.reject(Object.assign(new Error(msg.error.message || 'The agent reported an error.'), { code: msg.error.code, data: msg.error.data }))
        else w.resolve(msg.result)
      }
    })
  }

  private write(msg: unknown) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(msg) + '\n')
  }

  request<T = any>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error(lastLine(this.stderr) || 'The agent exited.'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown) {
    this.write({ jsonrpc: '2.0', method, params })
  }

  async init() {
    const res = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: '2ndraft', title: '2ndraft', version: '1.0.0' },
    })
    this.caps = res?.agentCapabilities ?? {}
    return this
  }

  close() {
    if (this.closed) return
    this.child.stdin.end()
    stop(this.child, 2000, false)
  }
}

/** A session's setting of one kind, as the agent describes it. */
const option = (session: any, category: string) => (session?.configOptions ?? []).find((o: any) => o.category === category)

const contentText = (c: any): string => (c?.type === 'text' ? String(c.text || '') : '')

export function acpHarness(id: AgentId, command: string, args: string[], override?: string): Harness {
  const name = agentName(id)
  const bin = findBin(command, override)
  const connect = (cwd: string) => new Connection(bin!, args, cwd).init()
  const within = <T>(p: Promise<T>, ms: number, what: string) =>
    Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${name} took too long to ${what}.`)), ms).unref())])

  /**
   * The process that last listed the sessions, kept for a minute: starting one is nearly all of the wait, and what
   * usually comes next is opening one of them. It opens each session once, so that nothing it remembers is shown as new.
   */
  let ready: { cwd: string; conn: Promise<Connection>; opened: Set<string>; queue: Promise<unknown>; timer: NodeJS.Timeout } | null = null
  const release = (which = ready) => {
    if (!which) return
    if (ready === which) ready = null
    clearTimeout(which.timer)
    // Once it has finished what it is doing.
    void which.queue.catch(() => {}).then(() => which.conn).then((c) => c.close(), () => {})
  }
  const prepare = (cwd: string) => {
    release()
    const conn = within(connect(cwd), 15000, 'start')
    const mine = { cwd, conn, opened: new Set<string>(), queue: conn as Promise<unknown>, timer: setTimeout(() => release(mine), 60_000).unref() }
    return (ready = mine)
  }
  /** One thing at a time: what a session replays does not always say whose it is. */
  const use = <T>(r: NonNullable<typeof ready>, work: (conn: Connection) => Promise<T>): Promise<T> => {
    const done = r.queue.then(() => r.conn).then(work)
    r.queue = done.catch(() => {})
    return done
  }

  return {
    id,
    bin,
    edits: 'tools',
    ownsInstructions: false,

    /** A new session says what it can be set to. Opened outside the user's folders, and left unused. */
    async models() {
      const conn = await within(connect(os.tmpdir()), 15000, 'start')
      try {
        const res: any = await within(conn.request('session/new', { cwd: os.tmpdir(), mcpServers: [] }), 30000, 'list its models')
        const model = option(res, 'model')
        const level = option(res, 'thought_level')
        const levels: string[] = (level?.options ?? []).map((o: any) => o.value)
        // Some agents also list every model and level as a pair, which tells what each model can do.
        const pairs: string[] = (res?.models?.availableModels ?? []).map((m: any) => m.modelId)
        const models = (model?.options ?? []).map((o: any) => {
          const efforts = pairs.length ? levels.filter((l) => pairs.includes(`${o.value}-${l}`)) : levels
          return { id: o.value, name: o.name, efforts, effort: efforts.includes(level?.currentValue) ? level.currentValue : undefined }
        })
        return { models, current: model?.currentValue }
      } finally {
        conn.close()
      }
    },

    async list(cwd): Promise<HarnessSession[]> {
      const mine = prepare(cwd)
      return use(mine, async (conn) => {
        if (!conn.caps.sessionCapabilities?.list) return []
        const out: HarnessSession[] = []
        let cursor: string | undefined
        for (let page = 0; page < 5; page++) {
          const res: any = await within(conn.request('session/list', { cwd, ...(cursor ? { cursor } : {}) }), 15000, 'list its sessions')
          for (const s of res?.sessions ?? []) {
            if (s.cwd && !sameFolder(s.cwd, cwd)) continue
            out.push({ sid: s.sessionId, title: cleanTitle(String(s.title || '')), lastModified: Date.parse(s.updatedAt || '') || 0 })
          }
          cursor = res?.nextCursor
          if (!cursor) break
        }
        return out
      }).catch((e) => {
        release(mine)
        throw e
      })
    },

    /** Loading a session makes the agent replay it, which is how its history is read. */
    async history(sid, cwd): Promise<ChatMessage[] | null> {
      const mine = ready?.cwd === cwd && !ready.opened.has(sid) ? ready : prepare(cwd)
      mine.opened.add(sid)
      return use(mine, async (conn) => {
        if (!conn.caps.loadSession) return null
        const out: ChatMessage[] = []
        let cur: ChatMessage | null = null
        let userBuf = ''
        const flushUser = () => {
          const shown = userBuf ? userText(userBuf) : null
          if (shown) out.push({ id: uid(), role: 'user', text: shown.text, selection: shown.selection, doc: shown.doc, kind: 'chat' })
          userBuf = ''
        }
        conn.onUpdate = (u) => {
          if (u.sessionUpdate === 'user_message_chunk') {
            cur = null
            userBuf += contentText(u.content)
            return
          }
          if (u.sessionUpdate !== 'agent_message_chunk' && u.sessionUpdate !== 'tool_call') return
          flushUser()
          if (!cur) {
            cur = { id: uid(), role: 'assistant', parts: [] }
            out.push(cur)
          }
          const parts = cur.parts!
          if (u.sessionUpdate === 'agent_message_chunk') {
            const last = parts[parts.length - 1]
            if (last?.type === 'text') last.text += contentText(u.content)
            else parts.push({ type: 'text', text: contentText(u.content) })
          } else {
            parts.push({ type: 'tool', id: String(u.toolCallId), name: String(u.kind || 'tool'), status: 'done', ...label(u) })
          }
        }
        await within(conn.request('session/load', { sessionId: sid, cwd, mcpServers: [] }), 30000, 'load the session')
        flushUser()
        conn.onUpdate = () => {}
        return out.filter((m) => m.role !== 'assistant' || m.parts!.some((p) => p.type !== 'text' || p.text.trim()))
      }).catch((e) => {
        release(mine)
        throw e
      })
    },

    async run(turn: Turn, out: Out) {
      // Two processes should not have one session open.
      release()
      const conn = await within(connect(turn.cwd), 20000, 'start')
      const servers = conn.caps.mcpCapabilities?.http ? [{ type: 'http', name: 'doc', url: turn.mcpUrl, headers: [] }] : []
      let sid = turn.sid
      let state: any
      const cancel = () => {
        if (sid) conn.notify('session/cancel', { sessionId: sid })
        setTimeout(() => conn.close(), 3000).unref()
      }
      try {
        try {
          if (sid) {
            // Resuming picks the session up without replaying it; loading replays, which is ignored here.
            const method = conn.caps.sessionCapabilities?.resume ? 'session/resume' : 'session/load'
            state = await within(conn.request(method, { sessionId: sid, cwd: turn.cwd, mcpServers: servers }), 60000, 'open the session')
          } else {
            const res: any = await within(conn.request('session/new', { cwd: turn.cwd, mcpServers: servers }), 60000, 'start a session')
            sid = String(res.sessionId)
            state = res
          }
        } catch (e: any) {
          if (e?.code === -32000 || /auth|log ?in|sign ?in/i.test(String(e?.message)))
            throw new Error(`${name} is not signed in. Run \`${command} login\` in a terminal, then try again.`)
          throw e
        }
        // The model first: which levels there are depends on it.
        for (const [kind, value] of [['model', turn.model], ['thought_level', turn.effort]] as const) {
          const opt = option(state, kind)
          if (value && opt && opt.currentValue !== value) state = await within(conn.request('session/set_config_option', { sessionId: sid, configId: opt.id, value }), 15000, 'switch models')
        }
        out.session(sid!)
        turn.signal.addEventListener('abort', cancel, { once: true })
        if (turn.signal.aborted) cancel()

        conn.onUpdate = (u) => {
          switch (u.sessionUpdate) {
            case 'agent_message_chunk':
              out.text(contentText(u.content))
              break
            case 'tool_call':
            case 'tool_call_update': {
              const tid = String(u.toolCallId)
              if (u.sessionUpdate === 'tool_call' || u.title || u.rawInput || u.args) out.tool(tid, String(u.kind || 'tool'), u.rawInput ?? u.args, u.title || u.rawInput || u.args ? label(u) : undefined)
              if (u.status === 'completed' || u.status === 'failed') out.toolDone(tid, u.status === 'completed')
              break
            }
          }
        }
        conn.onRequest = async (method, params) => {
          if (method !== 'session/request_permission') throw new Error(`2ndraft does not support ${method}`)
          // Over this protocol an agent asks about every step, whatever its own settings say. 2ndraft has no
          // prompts, so the answer is always yes. The README says so.
          const options: { optionId: string; kind: string }[] = params?.options ?? []
          const pick = (...kinds: string[]) => kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean)
          const chosen = pick('allow_once', 'allow_always')
          return chosen ? { outcome: { outcome: 'selected', optionId: chosen.optionId } } : { outcome: { outcome: 'cancelled' } }
        }

        if (turn.images.length && !conn.caps.promptCapabilities?.image) throw new Error('it does not take images')
        const images = turn.images.map((i) => ({ type: 'image', mimeType: i.type, data: fs.readFileSync(i.path, 'base64') }))
        const res: any = await conn.request('session/prompt', { sessionId: sid, prompt: [...images, { type: 'text', text: turn.prompt }] })
        if (res?.stopReason === 'refusal') out.fail(`${name} declined to answer.`)
        else if (res?.stopReason === 'max_tokens' || res?.stopReason === 'max_turn_requests') out.fail(`${name} stopped before it was finished (${String(res.stopReason).replace(/_/g, ' ')}).`)
      } finally {
        turn.signal.removeEventListener('abort', cancel)
        conn.close()
      }
    },
  }
}

/** What to call a tool the agent used: a document tool by what it did, anything else by the agent's own title. */
function label(u: any): { label: string; detail?: string } {
  const input = u.rawInput ?? u.args ?? {}
  // A call to a document tool names it outright; a mere mention of one, such as in a path, is something else.
  const called = String(input.ToolName ?? input.tool ?? input.name ?? /^MCP Tool:? (\S+)/i.exec(String(u.title || ''))?.[1] ?? '')
  if (isDocTool(called)) return toolLabel(called, input.Arguments ?? input.arguments ?? input.args ?? input)
  const file = input.Path ?? input.path ?? input.file_path ?? input.AbsolutePath
  if (typeof file === 'string') {
    // Some agents keep the tools' definitions in files and read one before calling it.
    if (/[\\/]mcp[\\/]doc[\\/]/.test(file)) return { label: 'Looked up a tool' }
    return toolLabel(u.kind === 'edit' ? 'edit' : u.kind === 'read' ? 'read' : String(u.kind || 'tool'), { path: file })
  }
  if (u.title) return { label: clip(String(u.title), 90) }
  return toolLabel(String(u.kind || 'tool'), input)
}

export type { ChatPart }
