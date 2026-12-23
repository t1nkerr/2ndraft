import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import type { ChatMessage } from '../../shared/types'
import type { Harness, HarnessSession, Out, Turn } from './types'
import { findBin, sameFolder } from '../platform'
import { cleanTitle, clip, lastLine, spawnJsonLines, toolLabel, uid, userText } from './util'

/**
 * Codex, driven through `codex exec --json`: one process per turn, which
 * prints what it does as JSON lines. Its sessions are the "rollout" files it
 * keeps under ~/.codex/sessions.
 */

const SESSIONS = path.join(os.homedir(), '.codex', 'sessions')

async function rollouts(): Promise<string[]> {
  const out: string[] = []
  const walk = async (dir: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.isDirectory() && depth < 3) await walk(path.join(dir, e.name), depth + 1)
      else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(path.join(dir, e.name))
    }
  }
  await walk(SESSIONS, 0)
  // The name starts with the time the session began.
  return out.sort((a, b) => path.basename(b).localeCompare(path.basename(a)))
}

async function head(file: string, bytes: number): Promise<string> {
  const fh = await fsp.open(file, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

const messageText = (payload: any): string =>
  (Array.isArray(payload?.content) ? payload.content : [])
    .map((c: any) => (c.type === 'input_text' || c.type === 'output_text' || c.type === 'text' ? c.text || '' : ''))
    .join('')

/** What a rollout file says about its session, remembered until the file changes. */
const seen = new Map<string, { mtime: number; sid: string; cwd: string; title: string }>()

async function describe(file: string): Promise<{ mtime: number; sid: string; cwd: string; title: string } | null> {
  const mtime = (await fsp.stat(file)).mtimeMs
  const have = seen.get(file)
  if (have && have.mtime === mtime) return have
  const text = await head(file, 600_000)
  let sid = ''
  let cwd = ''
  let title = ''
  for (const line of text.split('\n')) {
    let row: any
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (row.type === 'session_meta') {
      sid = row.payload?.id || ''
      cwd = row.payload?.cwd || ''
    } else if (row.type === 'response_item' && row.payload?.type === 'message' && row.payload.role === 'user') {
      title = cleanTitle(messageText(row.payload))
      if (title) break
    }
  }
  if (!sid) return null
  const info = { mtime, sid, cwd, title }
  seen.set(file, info)
  return info
}

export const codex: Harness = {
  id: 'codex',
  bin: findBin('codex', process.env.SECOND_DRAFT_CODEX_PATH),
  edits: 'tools',
  ownsInstructions: false,

  /** The list Codex keeps for its own model menu, and the choices in its settings. */
  async models() {
    const home = path.join(os.homedir(), '.codex')
    const { models: rows } = JSON.parse(await fsp.readFile(path.join(home, 'models_cache.json'), 'utf8'))
    // Only the settings above the first [section] are Codex's general ones.
    const config = (await fsp.readFile(path.join(home, 'config.toml'), 'utf8').catch(() => '')).split(/^\s*\[/m)[0]
    const own = (key: string) => new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`, 'm').exec(config)?.[1]
    const level = own('model_reasoning_effort')
    const models = rows
      .filter((m: any) => m.visibility === 'list')
      .map((m: any) => {
        const efforts: string[] = (m.supported_reasoning_levels ?? []).map((l: any) => l.effort)
        return { id: m.slug, name: m.display_name || m.slug, efforts, effort: level && efforts.includes(level) ? level : m.default_reasoning_level }
      })
    return { models, current: own('model') }
  },

  async list(cwd): Promise<HarnessSession[]> {
    const out: HarnessSession[] = []
    for (const file of (await rollouts()).slice(0, 500)) {
      const info = await describe(file).catch(() => null)
      if (info && sameFolder(info.cwd, cwd)) out.push({ sid: info.sid, title: info.title, lastModified: info.mtime })
    }
    return out
  },

  async history(sid): Promise<ChatMessage[] | null> {
    const file = (await rollouts()).find((f) => f.endsWith(`${sid}.jsonl`))
    if (!file) return null
    const out: ChatMessage[] = []
    let cur: ChatMessage | null = null
    for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
      let row: any
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      const p = row.payload
      if (row.type !== 'response_item' || !p) continue
      if (p.type === 'message' && p.role === 'user') {
        const shown = userText(messageText(p))
        if (shown) {
          out.push({ id: uid(), role: 'user', text: shown.text, selection: shown.selection, doc: shown.doc, kind: 'chat' })
          cur = null
        }
      } else if ((p.type === 'message' && p.role === 'assistant') || p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        if (!cur) {
          cur = { id: uid(), role: 'assistant', parts: [] }
          out.push(cur)
        }
        if (p.type === 'message') {
          const text = messageText(p)
          if (text.trim()) cur.parts!.push({ type: 'text', text })
        } else {
          let input: unknown = p.action ?? {}
          try {
            if (typeof p.arguments === 'string') input = JSON.parse(p.arguments)
          } catch {}
          const name = String(p.name || 'shell')
          cur.parts!.push({ type: 'tool', id: String(p.call_id || p.id || uid()), name, status: 'done', ...toolLabel(name, input) })
        }
      }
    }
    return out.filter((m) => m.role !== 'assistant' || m.parts!.length)
  },

  async run(turn: Turn, out: Out) {
    // Images come first: the option takes every word up to the next option.
    const options = [...turn.images.flatMap((i) => ['-i', i.path]), '--json', '--skip-git-repo-check', '-c', `mcp_servers.doc.url=${JSON.stringify(turn.mcpUrl)}`]
    if (turn.model) options.push('-m', turn.model)
    if (turn.effort) options.push('-c', `model_reasoning_effort=${JSON.stringify(turn.effort)}`)
    // The prompt goes in on stdin, which "-" asks for.
    const args = turn.sid ? ['exec', 'resume', turn.sid, ...options, '-'] : ['exec', ...options, '-']
    let failed = false
    const fail = (message: string) => {
      failed = true
      out.fail(message)
    }
    const { done } = spawnJsonLines(codex.bin!, args, { cwd: turn.cwd, signal: turn.signal, stdin: turn.prompt }, (ev) => {
      if (ev.type === 'thread.started' && ev.thread_id) return out.session(String(ev.thread_id))
      if (ev.type === 'turn.failed') return fail(`Codex stopped: ${ev.error?.message || 'unknown error'}`)
      if (ev.type === 'error') {
        if (!/^Reconnecting/i.test(String(ev.message || ''))) fail(`Codex reported an error: ${ev.message}`)
        return
      }
      const item = ev.item
      if (!item || !/^item\./.test(ev.type)) return
      const finished = ev.type === 'item.completed'
      const id = String(item.id)
      switch (item.type) {
        case 'agent_message':
          if (finished && item.text) out.text(String(item.text), true)
          break
        case 'command_execution':
          out.tool(id, 'shell', { command: item.command })
          if (finished) out.toolDone(id, item.status !== 'failed' && (item.exit_code ?? 0) === 0, clip(String(item.aggregated_output || ''), 400))
          break
        case 'file_change': {
          const files = (item.changes || []).map((c: any) => path.basename(String(c.path)))
          out.tool(id, 'edit', {}, { label: files.length ? `Edited ${files.slice(0, 3).join(', ')}${files.length > 3 ? '…' : ''}` : 'Edited files' })
          if (finished) out.toolDone(id, item.status !== 'failed')
          break
        }
        case 'mcp_tool_call':
          out.tool(id, `mcp__${item.server}__${item.tool}`, item.arguments)
          if (finished) out.toolDone(id, item.status !== 'failed' && !item.error, item.error?.message ? clip(String(item.error.message), 400) : undefined)
          break
        case 'web_search':
          out.tool(id, 'websearch', { query: item.query })
          if (finished) out.toolDone(id, true)
          break
        case 'todo_list':
          out.tool(id, 'update_plan')
          if (finished) out.toolDone(id, true)
          break
        case 'error':
          if (item.severity !== 'warning' && finished) fail(`Codex reported an error: ${item.message}`)
          break
      }
    })
    const { code, stderr } = await done
    if (code !== 0 && !failed && !out.stopped) out.fail(`Codex stopped unexpectedly${lastLine(stderr) ? ': ' + lastLine(stderr) : '.'}`)
  },
}
