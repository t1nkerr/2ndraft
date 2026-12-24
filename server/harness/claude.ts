import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import {
  query,
  createSdkMcpServer,
  tool,
  listSessions,
  getSessionMessages,
  type EffortLevel,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { ChatMessage, ChatPart } from '../../shared/types'
import type { Harness, HarnessSession, Out, Turn } from './types'
import { cleanEnv, findBin, MAC } from '../platform'
import { cleanTitle, clip, isDocTool, toolLabel, uid, userText } from './util'

const READ_ONLY = new Set(['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'ToolSearch'])
const TRANSCRIPT_TAIL = 500

/** Sessions that are open in a terminal on this computer right now. */
function liveSessions(): Set<string> {
  const out = new Set<string>()
  const dir = path.join(os.homedir(), '.claude', 'sessions')
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n))
  } catch {}
  for (const n of names) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))
      if (!s.sessionId || !s.pid) continue
      process.kill(s.pid, 0)
      // A recycled process id is not the session. Claude Code records the start time in UTC, elsewhere than on a Mac in
      // other forms; there a running process is taken for the session, at worst making a copy that was not needed.
      if (MAC && s.procStart) {
        const started = execSync(`ps -p ${Number(s.pid)} -o lstart=`, { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }).trim().replace(/\s+/g, ' ')
        if (started !== String(s.procStart).trim().replace(/\s+/g, ' ')) continue
      }
      out.add(s.sessionId)
    } catch {}
  }
  return out
}

/** A failed request, in words that say what to do about it. */
function failureText(raw: string): string {
  if (/prompt is too long/i.test(raw)) return 'This session has grown too long for Claude to take in. Start a new session to carry on; the document and its comments stay as they are.'
  if (/login|logged in|authenticat|api key/i.test(raw)) return `Claude is not signed in. Run \`claude\` in a terminal and sign in, then try again. (${clip(raw, 160)})`
  return raw ? `Claude could not answer: ${clip(raw, 300)}` : 'Claude stopped with an error.'
}

export const claude: Harness = {
  id: 'claude',
  bin: findBin('claude', process.env.SECOND_DRAFT_CLAUDE_PATH),
  edits: 'tools',
  ownsInstructions: true,
  canFork: true,
  steers: true,

  /** What Claude Code's own model menu offers, older versions included. Asking starts it but sends no message. */
  async models() {
    let end!: () => void
    const ended = new Promise<void>((r) => (end = r))
    async function* silent(): AsyncGenerator<SDKUserMessage> {
      await ended
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 20000)
    const q = query({ prompt: silent(), options: { cwd: os.tmpdir(), env: cleanEnv(), pathToClaudeCodeExecutable: claude.bin ?? undefined, abortController: abort } })
    try {
      const rows = await q.supportedModels()
      let own: any = {}
      try {
        own = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf8'))
      } catch {}
      const models = rows
        .filter((m) => m.value !== 'default')
        .map((m) => {
          const id = m.resolvedModel ?? m.value
          const effort = own.modelSettings?.[id]?.effortLevel ?? own.effortLevel
          const efforts: string[] | undefined = m.supportedEffortLevels
          return { id, name: m.displayName, alias: m.value === id ? undefined : m.value, efforts, effort: efforts?.includes(effort) ? effort : undefined }
        })
      const mine = own.model && own.model !== 'default' ? models.find((m) => m.id === own.model || m.alias === own.model)?.id : rows.find((m) => m.value === 'default')?.resolvedModel
      return { models, current: mine }
    } finally {
      clearTimeout(timer)
      end()
      abort.abort()
    }
  },

  async list(cwd): Promise<HarnessSession[]> {
    const infos = await listSessions({ dir: cwd, includeWorktrees: false, limit: 300 })
    const live = liveSessions()
    return infos.map((s) => ({
      sid: s.sessionId,
      title: cleanTitle(s.customTitle || s.summary || s.firstPrompt || ''),
      lastModified: s.lastModified,
      live: live.has(s.sessionId),
    }))
  },

  /** The chat as it reads in Claude Code's transcript. */
  async history(sid, cwd): Promise<ChatMessage[] | null> {
    const all = await getSessionMessages(sid, { dir: cwd })
    const rows = all.slice(-TRANSCRIPT_TAIL)
    const out: ChatMessage[] = []
    if (all.length > rows.length) out.push({ id: uid(), role: 'notice', text: 'Earlier messages in this session are not shown here. Claude still remembers them.' })
    let cur: ChatMessage | null = null
    const tools = new Map<string, Extract<ChatPart, { type: 'tool' }>>()
    for (const r of rows) {
      if (r.parent_tool_use_id) continue
      const content = (r.message as any)?.content
      const blocks: any[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
      if (r.type === 'user') {
        for (const b of blocks) {
          if (b.type !== 'tool_result') continue
          const part = tools.get(b.tool_use_id)
          if (part && b.is_error) part.status = 'error'
        }
        const shown = userText(
          blocks
            .filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('\n'),
        )
        if (shown) {
          out.push({ id: r.uuid, role: 'user', text: shown.text, selection: shown.selection, doc: shown.doc, kind: 'chat' })
          cur = null
        }
      } else if (r.type === 'assistant') {
        for (const b of blocks) {
          if (b.type !== 'text' && b.type !== 'tool_use') continue
          if (b.type === 'text' && !String(b.text || '').trim()) continue
          if (!cur) {
            cur = { id: r.uuid, role: 'assistant', parts: [] }
            out.push(cur)
          }
          if (b.type === 'text') cur.parts!.push({ type: 'text', text: b.text })
          else {
            const part: Extract<ChatPart, { type: 'tool' }> = { type: 'tool', id: b.id, name: b.name, status: 'done', ...toolLabel(b.name, b.input) }
            tools.set(b.id, part)
            cur.parts!.push(part)
          }
        }
      }
    }
    return out
  },

  async run(turn: Turn, out: Out) {
    let over = false
    let wake = () => {}
    const finish = () => {
      over = true
      turn.steerable(null)
      wake()
    }
    const sessionId = turn.sid ?? turn.wantSid ?? uid()
    const message = (text: string, images: Turn['images']) =>
      ({
        type: 'user',
        uuid: uid(),
        message: {
          role: 'user',
          content: [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: fs.readFileSync(i.path, 'base64') } })), { type: 'text', text }],
        },
        parent_tool_use_id: null,
        session_id: sessionId,
      }) as SDKUserMessage
    const toSay = [message(turn.prompt, turn.images)]
    /** Messages sent while it worked that it has not taken up yet. */
    const unheard = new Set<string>()
    async function* input(): AsyncGenerator<SDKUserMessage> {
      // Kept open until the turn ends: in-process tools and
      // permission checks are answered over it.
      while (!over) {
        const next = toSay.shift()
        if (next) yield next
        else await new Promise<void>((r) => (wake = r))
      }
    }

    const abort = new AbortController()
    const q = query({
      prompt: input(),
      options: {
        cwd: turn.cwd,
        env: cleanEnv(),
        // A session keeps one id for life: ours for a new one, the original's for one picked from the list.
        ...(turn.sid ? { resume: turn.sid } : turn.forkOf ? { resume: turn.forkOf, forkSession: true, sessionId } : { sessionId, title: turn.title }),
        model: turn.model || undefined,
        effort: turn.effort as EffortLevel | undefined,
        includePartialMessages: true,
        // Says when a message sent while it worked is taken up.
        extraArgs: { 'replay-user-messages': null },
        pathToClaudeCodeExecutable: claude.bin ?? undefined,
        abortController: abort,
        // No permissionMode: Claude Code then starts in the one from the user's settings, as in their terminal.
        systemPrompt: { type: 'preset', preset: 'claude_code', append: turn.instructions },
        mcpServers: {
          doc: createSdkMcpServer({
            name: 'doc',
            version: '1.0.0',
            alwaysLoad: true,
            tools: turn.tools.map((t) => tool(t.name, t.description, t.shape, t.handler)),
          }),
        },
        // Reached only for what the user's own permission mode leaves open. The user is never interrupted with a prompt:
        // Claude says in the chat what it wanted, and the user can answer there.
        canUseTool: async (toolName, toolInput) =>
          isDocTool(toolName) || READ_ONLY.has(toolName)
            ? { behavior: 'allow', updatedInput: toolInput }
            : { behavior: 'deny', message: '2ndraft has no prompts. If you need the user to decide something or approve this, say so in your reply and end your turn.' },
      },
    })
    // Stopping asks Claude to wind down first, and cuts it off if it does not.
    const onStop = () => {
      void q.interrupt().catch(() => {})
      setTimeout(() => abort.abort(), 1500).unref()
    }
    turn.signal.addEventListener('abort', onStop, { once: true })

    turn.steerable(async (text, images) => {
      if (over) return false
      const more = message(text, images)
      unheard.add(more.uuid!)
      toSay.push(more)
      wake()
      return true
    })
    let patience: NodeJS.Timeout | undefined

    // Tool calls being streamed for the current API message, by content block index.
    let blocks = new Map<number, { id: string; name: string; json: string } | null>()
    const streamedText = new Set<string>()
    let currentApiId = ''

    try {
      for await (const m of q as AsyncIterable<any>) {
        clearTimeout(patience)
        if (m.type === 'system' && m.subtype === 'init') {
          if (m.session_id) out.session(m.session_id)
        } else if (m.type === 'stream_event') {
          if (m.parent_tool_use_id) continue
          const ev = m.event
          if (ev.type === 'message_start') {
            blocks = new Map()
            currentApiId = ev.message?.id || ''
          } else if (ev.type === 'content_block_start') {
            const b = ev.content_block
            if (b.type === 'text') {
              out.text(b.text || '', true)
              blocks.set(ev.index, null)
              streamedText.add(currentApiId)
            } else if (b.type === 'tool_use') {
              out.tool(b.id, b.name)
              blocks.set(ev.index, { id: b.id, name: b.name, json: '' })
            }
          } else if (ev.type === 'content_block_delta') {
            if (!blocks.has(ev.index)) continue
            const blk = blocks.get(ev.index)
            if (ev.delta.type === 'text_delta' && !blk) out.text(ev.delta.text)
            else if (ev.delta.type === 'input_json_delta' && blk) blk.json += ev.delta.partial_json
          } else if (ev.type === 'content_block_stop') {
            const blk = blocks.get(ev.index)
            if (blk) {
              try {
                out.tool(blk.id, blk.name, JSON.parse(blk.json || '{}'))
              } catch {}
            }
          }
        } else if (m.type === 'assistant') {
          if (m.parent_tool_use_id) continue
          // A message that stands in for a failed request is the failure's wording, not something Claude said.
          if (m.error) {
            out.fail(failureText((m.message?.content || []).map((b: any) => b.text || '').join(' ').trim() || String(m.error)))
            continue
          }
          for (const b of m.message?.content || []) {
            if (b.type === 'tool_use') out.tool(b.id, b.name, b.input)
            else if (b.type === 'text' && b.text && !streamedText.has(m.message.id)) out.text(b.text, true)
          }
        } else if (m.type === 'user') {
          if (m.isReplay) unheard.delete(m.uuid)
          if (m.parent_tool_use_id) continue
          const content = m.message?.content
          if (!Array.isArray(content)) continue
          for (const b of content) {
            if (b.type !== 'tool_result') continue
            const txt = typeof b.content === 'string' ? b.content : (b.content || []).map((x: any) => x.text || '').join(' ')
            out.toolDone(b.tool_use_id, !b.is_error, clip(txt, 400))
          }
        } else if (m.type === 'result') {
          if (m.subtype !== 'success' && !out.stopped) {
            out.fail(
              m.subtype === 'error_max_turns'
                ? 'Claude stopped after reaching the turn limit.'
                : `Claude stopped with an error${m.errors?.length ? ': ' + m.errors.join('; ') : '.'}`,
            )
          } else if (m.is_error && !out.stopped) {
            out.fail(failureText(typeof m.result === 'string' ? m.result : ''))
          } else if (unheard.size && !out.stopped) {
            // One came just as it finished: it answers that next.
            patience = setTimeout(finish, 15000)
            continue
          }
          finish()
        }
      }
    } finally {
      clearTimeout(patience)
      finish()
      turn.signal.removeEventListener('abort', onStop)
    }
  },
}
