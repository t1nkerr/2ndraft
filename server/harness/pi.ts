import path from 'node:path'
import os from 'node:os'
import fsp from 'node:fs/promises'
import type { ChatMessage } from '../../shared/types'
import type { Harness, HarnessSession, Out, Turn } from './types'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cleanEnv, commandFor, findBin } from '../platform'
import { cleanTitle, clip, lastLine, spawnJsonLines, toolLabel, uid, userText } from './util'

/**
 * Pi, driven through `pi -p --mode json`: one process per turn. Pi has no
 * per-run way to be handed extra tools, so it changes the document by editing
 * the file, and the editor shows what changed as tracked changes.
 */

/** The thinking levels Pi takes; it brings one a model does not have to the nearest it has. */
const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const execFileP = promisify(execFile)

/** Where Pi keeps a folder's sessions: the path with its separators turned into dashes. */
export const sessionDir = (cwd: string) => path.join(os.homedir(), '.pi', 'agent', 'sessions', `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)

const blocks = (m: any): any[] => (typeof m?.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m?.content) ? m.content : [])
const textOf = (m: any) =>
  blocks(m)
    .map((b) => (b.type === 'text' ? b.text || '' : ''))
    .join('')

async function rows(file: string): Promise<any[]> {
  const out: any[] = []
  for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
    try {
      out.push(JSON.parse(line))
    } catch {}
  }
  return out
}

async function files(cwd: string): Promise<string[]> {
  try {
    return (await fsp.readdir(sessionDir(cwd))).filter((n) => n.endsWith('.jsonl')).map((n) => path.join(sessionDir(cwd), n))
  } catch {
    return []
  }
}

export const pi: Harness = {
  id: 'pi',
  bin: findBin('pi', process.env.SECOND_DRAFT_PI_PATH),
  edits: 'files',
  ownsInstructions: true,

  /** Whatever Pi is signed in to: the table `pi --list-models` prints. */
  async models() {
    const { stdout } = await execFileP(...commandFor(pi.bin!, ['--list-models']), { timeout: 15000, env: cleanEnv() as NodeJS.ProcessEnv })
    let own: any = {}
    try {
      own = JSON.parse(await fsp.readFile(path.join(os.homedir(), '.pi', 'agent', 'settings.json'), 'utf8'))
    } catch {}
    const [head = '', ...rows] = stdout.split('\n').map((line) => line.trim().split(/\s+/)).filter((cols) => cols.length >= 2) as any[]
    const thinks = head.indexOf('thinking')
    const models = rows.map((cols: string[]) => ({
      id: `${cols[0]}/${cols[1]}`,
      name: `${cols[1]} (${cols[0]})`,
      ...(cols[thinks] === 'yes' ? { efforts: LEVELS, effort: LEVELS.includes(own.defaultThinkingLevel) ? own.defaultThinkingLevel : undefined } : {}),
    }))
    return { models, current: own.defaultModel ? `${own.defaultProvider}/${own.defaultModel}` : undefined }
  },

  async list(cwd): Promise<HarnessSession[]> {
    const out: HarnessSession[] = []
    for (const file of await files(cwd)) {
      try {
        const all = await rows(file)
        const head = all.find((r) => r.type === 'session')
        if (!head?.id) continue
        const named = [...all].reverse().find((r) => r.type === 'session_info' && r.name)
        const first = all.find((r) => r.type === 'message' && r.message?.role === 'user' && cleanTitle(textOf(r.message)))
        out.push({ sid: head.id, title: named?.name || (first ? cleanTitle(textOf(first.message)) : ''), lastModified: (await fsp.stat(file)).mtimeMs })
      } catch {}
    }
    return out
  },

  async history(sid, cwd): Promise<ChatMessage[] | null> {
    const file = (await files(cwd)).find((f) => f.endsWith(`_${sid}.jsonl`))
    if (!file) return null
    const out: ChatMessage[] = []
    let cur: ChatMessage | null = null
    for (const r of await rows(file)) {
      const m = r.type === 'message' ? r.message : null
      if (!m) continue
      if (m.role === 'user') {
        const shown = userText(textOf(m))
        if (shown) {
          out.push({ id: uid(), role: 'user', text: shown.text, selection: shown.selection, doc: shown.doc, kind: 'chat' })
          cur = null
        }
      } else if (m.role === 'assistant') {
        for (const b of blocks(m)) {
          if (b.type !== 'text' && b.type !== 'toolCall') continue
          if (b.type === 'text' && !String(b.text || '').trim()) continue
          if (!cur) {
            cur = { id: uid(), role: 'assistant', parts: [] }
            out.push(cur)
          }
          if (b.type === 'text') cur.parts!.push({ type: 'text', text: b.text })
          else cur.parts!.push({ type: 'tool', id: String(b.id || uid()), name: String(b.name), status: 'done', ...toolLabel(String(b.name), b.arguments) })
        }
      }
    }
    return out
  },

  async run(turn: Turn, out: Out) {
    const args = ['-p', '--mode', 'json', '--append-system-prompt', turn.instructions]
    if (turn.sid) args.push('--session', turn.sid)
    if (turn.model) args.push('--model', turn.model)
    if (turn.effort) args.push('--thinking', turn.effort)
    if (turn.title && !turn.sid) args.push('--name', turn.title)
    args.push(...turn.images.map((i) => '@' + i.path))
    let failed = false
    // The prompt goes in on stdin: Windows takes only so much on a command line.
    const { done } = spawnJsonLines(pi.bin!, args, { cwd: turn.cwd, signal: turn.signal, stdin: turn.prompt }, (ev) => {
      switch (ev.type) {
        case 'session':
          if (ev.id) out.session(String(ev.id))
          break
        case 'message_update': {
          const e = ev.assistantMessageEvent
          if (e?.type === 'text_start') out.text('', true)
          else if (e?.type === 'text_delta') out.text(String(e.delta || ''))
          break
        }
        case 'tool_execution_start':
          out.tool(String(ev.toolCallId), String(ev.toolName), ev.args)
          break
        case 'tool_execution_end':
          out.toolDone(String(ev.toolCallId), !ev.isError, clip(blocks(ev.result).map((b) => b.text || '').join(' '), 400))
          break
        case 'message_end':
          if (ev.message?.role === 'assistant' && ev.message.stopReason === 'error' && !out.stopped) {
            failed = true
            out.fail(`Pi could not answer: ${clip(String(ev.message.errorMessage || 'unknown error'), 400)}`)
          }
          break
      }
    })
    const { code, stderr } = await done
    if (code !== 0 && !failed && !out.stopped) out.fail(`Pi stopped unexpectedly${lastLine(stderr) ? ': ' + lastLine(stderr) : '.'}`)
  },
}
